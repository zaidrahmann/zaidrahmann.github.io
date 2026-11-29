-- ─────────────────────────────────────────────────────────────────────────────
-- Migration 006: Automatic PDF ingestion from Supabase Storage
--
-- Creates:
--   Extensions  : pg_cron, pg_net
--   Schema      : rag_private (not exposed via Data API)
--   New columns : documents.*  (generation, metadata, identity)
--                 knowledge_chunks.generation
--   New tables  : pdf_ingestion_jobs, pdf_chunk_staging
--   New functions: record_pdf_metadata, open_pdf_verification,
--                  resolve_pdf_verification, claim_pdf_job,
--                  renew_pdf_job_lease, checkpoint_pdf_staging,
--                  apply_pdf_metadata, execute_pdf_purge,
--                  reconcile_pdf_ingestion, rag_private.on_storage_object_change
--   Updated     : replace_document_chunks, mark_document_failed,
--                 match_knowledge_chunks
--   New trigger : rag_pdf_storage_trigger AFTER INSERT OR UPDATE OR DELETE
--                 ON storage.objects
--   pg_cron job : reconcile every 1 minute
--
-- Safe to apply:
--   - Only adds columns with constant defaults; no table rewrites.
--   - Backfill queries are restricted to source_kind = 'pdf' (zero rows live).
--   - Markdown documents, chunks, and existing behavior are unchanged.
--   - Drop or truncate of any new table is NOT part of this migration.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 0. Extensions ─────────────────────────────────────────────────────────────

CREATE EXTENSION IF NOT EXISTS pg_net    WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_cron   WITH SCHEMA extensions;

-- ── 1. Private schema ─────────────────────────────────────────────────────────

CREATE SCHEMA IF NOT EXISTS rag_private;
REVOKE ALL ON SCHEMA rag_private FROM PUBLIC, anon, authenticated;

-- ── 2. Document columns ───────────────────────────────────────────────────────
-- PostgreSQL 17 adds columns with constant defaults as a metadata change only.
-- No table rewrite occurs for these.

ALTER TABLE public.documents
  ADD COLUMN IF NOT EXISTS is_active                boolean     NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS content_generation       integer     NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS metadata_revision        integer     NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS searchable_generation    integer,
  ADD COLUMN IF NOT EXISTS chunks_metadata_revision integer,
  ADD COLUMN IF NOT EXISTS verification_basis_hash  text,
  ADD COLUMN IF NOT EXISTS verification_basis_generation integer,
  ADD COLUMN IF NOT EXISTS deleted_at               timestamptz,
  ADD COLUMN IF NOT EXISTS storage_bucket           text,
  ADD COLUMN IF NOT EXISTS storage_path_key         text,
  ADD COLUMN IF NOT EXISTS storage_etag             text,
  ADD COLUMN IF NOT EXISTS storage_version_id       text;

-- For existing PDF rows (zero in production), set searchable_generation so they
-- remain findable after the new retrieval predicate is applied.
UPDATE public.documents
SET    searchable_generation = content_generation
WHERE  source_kind = 'pdf'
  AND  active_content_hash IS NOT NULL
  AND  ingest_status = 'completed';

-- Natural-key index: one document per storage path.
CREATE UNIQUE INDEX IF NOT EXISTS documents_storage_path_key_idx
  ON public.documents (storage_bucket, storage_path_key)
  WHERE storage_path_key IS NOT NULL;

-- ── 3. evidence_class: add unspecified ───────────────────────────────────────

ALTER TABLE public.documents
  DROP CONSTRAINT IF EXISTS documents_evidence_class_check;

ALTER TABLE public.documents
  ADD  CONSTRAINT documents_evidence_class_check CHECK (
    evidence_class IN (
      'published', 'under-review', 'in-progress',
      'interest', 'proposed', 'unspecified'
    )
  );

-- ── 4. knowledge_chunks.generation ───────────────────────────────────────────

ALTER TABLE public.knowledge_chunks
  ADD COLUMN IF NOT EXISTS generation integer;

CREATE INDEX IF NOT EXISTS knowledge_chunks_doc_gen_idx
  ON public.knowledge_chunks (document_id, generation)
  WHERE generation IS NOT NULL;

-- ── 5. pdf_ingestion_jobs ─────────────────────────────────────────────────────
-- job_kind  : 'ingest' | 'metadata' | 'purge'
-- job_purpose: 'embed' | 'verify'   (ingest only)
-- Uniqueness per kind:
--   ingest/purge : (document_id, content_generation, job_kind)
--   metadata     : one per document, reopened in place

CREATE TABLE IF NOT EXISTS public.pdf_ingestion_jobs (
  id                       bigint        GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  document_id              uuid          NOT NULL
                             REFERENCES public.documents(id) ON DELETE RESTRICT,
  job_kind                 text          NOT NULL
                             CHECK (job_kind IN ('ingest', 'metadata', 'purge')),
  job_purpose              text          CHECK (job_purpose IN ('embed', 'verify')),
  content_generation       integer,
  status                   text          NOT NULL DEFAULT 'queued'
                             CHECK (status IN ('queued', 'running', 'succeeded',
                                               'failed', 'cancelled')),
  failure_class            text          CHECK (failure_class IN ('retryable', 'permanent')),
  attempts                 integer       NOT NULL DEFAULT 0,
  max_attempts             integer       NOT NULL DEFAULT 5,
  lock_token               uuid,
  locked_until             timestamptz,
  next_attempt_at          timestamptz   NOT NULL DEFAULT now(),
  last_error               text,
  target_metadata_revision integer,      -- metadata jobs only
  applied_metadata_revision integer,     -- metadata jobs only
  created_at               timestamptz   NOT NULL DEFAULT now(),
  updated_at               timestamptz   NOT NULL DEFAULT now()
);

-- One ingest or purge job per (document, generation, kind).
CREATE UNIQUE INDEX IF NOT EXISTS pdf_jobs_ingest_purge_key
  ON public.pdf_ingestion_jobs (document_id, content_generation, job_kind)
  WHERE job_kind IN ('ingest', 'purge');

-- One metadata job per document.
CREATE UNIQUE INDEX IF NOT EXISTS pdf_jobs_metadata_key
  ON public.pdf_ingestion_jobs (document_id)
  WHERE job_kind = 'metadata';

-- Polling index for the reconcile function.
CREATE INDEX IF NOT EXISTS pdf_jobs_poll_idx
  ON public.pdf_ingestion_jobs (status, next_attempt_at)
  WHERE status IN ('queued', 'running');

ALTER TABLE public.pdf_ingestion_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pdf_ingestion_jobs FROM public, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.pdf_ingestion_jobs TO service_role;

-- ── 6. pdf_chunk_staging ──────────────────────────────────────────────────────
-- Holds partially-embedded chunks between checkpoints.
-- Cascades with the document so orphaned staging is cleaned automatically.

CREATE TABLE IF NOT EXISTS public.pdf_chunk_staging (
  id                 bigint   GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  document_id        uuid     NOT NULL
                       REFERENCES public.documents(id) ON DELETE CASCADE,
  content_generation integer  NOT NULL,
  chunk_index        integer  NOT NULL,
  content            text     NOT NULL,
  heading            text,
  page_start         integer,
  page_end           integer,
  metadata           jsonb    NOT NULL DEFAULT '{}',
  content_hash       text     NOT NULL,
  embedding          vector(768),          -- null until embedded
  created_at         timestamptz NOT NULL DEFAULT now(),

  UNIQUE (document_id, content_generation, chunk_index)
);

CREATE INDEX IF NOT EXISTS pdf_chunk_staging_doc_gen_idx
  ON public.pdf_chunk_staging (document_id, content_generation);

ALTER TABLE public.pdf_chunk_staging ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pdf_chunk_staging FROM public, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.pdf_chunk_staging TO service_role;

-- ── 7. record_pdf_metadata ────────────────────────────────────────────────────
-- Called by the trigger (same-eTag, changed classification) and the CLI
-- `metadata` command. Increments metadata_revision, writes the new fields,
-- and reopens or inserts the metadata job.
-- Lock order: advisory → document → job.

CREATE OR REPLACE FUNCTION public.record_pdf_metadata(
  p_document_id   uuid,
  p_title         text,
  p_category      text,
  p_evidence_class text,
  p_description   text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_revision   integer;
BEGIN
  -- 1. Advisory lock (document_key-scoped, same hash used by Markdown ingest).
  PERFORM pg_advisory_xact_lock(
    hashtext((SELECT document_key FROM public.documents WHERE id = p_document_id))::bigint
  );

  -- 2. Lock document row.
  UPDATE public.documents
  SET    title            = COALESCE(NULLIF(p_title, ''),          title),
         category         = COALESCE(NULLIF(p_category, ''),       category),
         evidence_class   = COALESCE(
                              NULLIF(p_evidence_class, ''),
                              CASE WHEN p_evidence_class IN (
                                'published','under-review','in-progress',
                                'interest','proposed','unspecified'
                              ) THEN p_evidence_class ELSE NULL END,
                              evidence_class),
         description      = COALESCE(p_description, description),
         metadata_revision = metadata_revision + 1,
         updated_at       = now()
  WHERE  id = p_document_id
    AND  source_kind = 'pdf'
  RETURNING metadata_revision INTO v_revision;

  IF v_revision IS NULL THEN
    RAISE EXCEPTION 'record_pdf_metadata: document % not found or not a PDF', p_document_id;
  END IF;

  -- 3. Upsert metadata job.
  INSERT INTO public.pdf_ingestion_jobs
    (document_id, job_kind, status, target_metadata_revision, next_attempt_at)
  VALUES
    (p_document_id, 'metadata', 'queued', v_revision, now())
  ON CONFLICT ON CONSTRAINT pdf_jobs_metadata_key DO UPDATE
    SET target_metadata_revision = v_revision,
        status = CASE
          WHEN pdf_ingestion_jobs.status IN ('queued', 'running')
          THEN pdf_ingestion_jobs.status   -- leave running workers alone
          ELSE 'queued'
        END,
        attempts   = CASE
          WHEN pdf_ingestion_jobs.status IN ('queued', 'running')
          THEN pdf_ingestion_jobs.attempts
          ELSE 0
        END,
        lock_token   = CASE
          WHEN pdf_ingestion_jobs.status IN ('queued', 'running')
          THEN pdf_ingestion_jobs.lock_token
          ELSE NULL
        END,
        locked_until = CASE
          WHEN pdf_ingestion_jobs.status IN ('queued', 'running')
          THEN pdf_ingestion_jobs.locked_until
          ELSE NULL
        END,
        failure_class = NULL,
        next_attempt_at = now(),
        updated_at      = now();
END;
$$;

REVOKE ALL  ON FUNCTION public.record_pdf_metadata(uuid, text, text, text, text)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_pdf_metadata(uuid, text, text, text, text)
  TO service_role;

-- ── 8. open_pdf_verification ──────────────────────────────────────────────────
-- Called by the trigger when the content fingerprint changed and the eTag is
-- absent. Increments content_generation, records the verification basis,
-- cancels the previous ingest job, and inserts one verify job.
-- Lock order: advisory → document → job.

CREATE OR REPLACE FUNCTION public.open_pdf_verification(
  p_document_id uuid
)
RETURNS integer   -- new content_generation
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_new_gen   integer;
  v_basis_hash text;
  v_basis_gen  integer;
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtext((SELECT document_key FROM public.documents WHERE id = p_document_id))::bigint
  );

  UPDATE public.documents
  SET    verification_basis_hash       = active_content_hash,
         verification_basis_generation = searchable_generation,
         content_generation            = content_generation + 1,
         searchable_generation         = NULL,
         ingest_status                 = 'pending',
         updated_at                    = now()
  WHERE  id = p_document_id
    AND  source_kind = 'pdf'
  RETURNING content_generation, verification_basis_hash, verification_basis_generation
         INTO v_new_gen, v_basis_hash, v_basis_gen;

  IF v_new_gen IS NULL THEN
    RAISE EXCEPTION 'open_pdf_verification: document % not found', p_document_id;
  END IF;

  -- Cancel any queued or running ingest job for the previous generation.
  UPDATE public.pdf_ingestion_jobs
  SET    status       = 'cancelled',
         lock_token   = NULL,
         locked_until = NULL,
         last_error   = 'superseded by verification generation ' || v_new_gen,
         updated_at   = now()
  WHERE  document_id = p_document_id
    AND  job_kind    = 'ingest'
    AND  content_generation = v_new_gen - 1
    AND  status IN ('queued', 'running');

  -- Insert verify job for the new generation (idempotent via unique index).
  INSERT INTO public.pdf_ingestion_jobs
    (document_id, job_kind, job_purpose, content_generation, status, next_attempt_at)
  VALUES
    (p_document_id, 'ingest', 'verify', v_new_gen, 'queued', now())
  ON CONFLICT (document_id, content_generation, job_kind)
  WHERE job_kind IN ('ingest', 'purge')
  DO NOTHING;

  RETURN v_new_gen;
END;
$$;

REVOKE ALL  ON FUNCTION public.open_pdf_verification(uuid)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.open_pdf_verification(uuid)
  TO service_role;

-- ── 9. resolve_pdf_verification ───────────────────────────────────────────────
-- Called by the worker after download + SHA-256 for a 'verify' job, before
-- extraction or Gemini.
-- Returns: (action text, generation integer)
--   action = 'reused'  → chunks retagged, document searchable, job succeeded
--   action = 'embed'   → worker must extract + embed this same generation

CREATE OR REPLACE FUNCTION public.resolve_pdf_verification(
  p_document_id       uuid,
  p_job_id            bigint,
  p_expected_generation integer,
  p_lock_token        uuid,
  p_downloaded_hash   text
)
RETURNS TABLE (action text, generation integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_basis_hash  text;
  v_basis_gen   integer;
  v_retagged    integer;
BEGIN
  -- 1. Advisory lock → document lock.
  PERFORM pg_advisory_xact_lock(
    hashtext((SELECT document_key FROM public.documents WHERE id = p_document_id))::bigint
  );

  -- Verify document state under the document lock.
  PERFORM 1 FROM public.documents
  WHERE  id               = p_document_id
    AND  is_active        = true
    AND  deleted_at       IS NULL
    AND  content_generation = p_expected_generation
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION
      'resolve_pdf_verification: document % not found, inactive, deleted, or generation mismatch',
      p_document_id;
  END IF;

  -- 2. Lock the job row (must be running with matching token).
  PERFORM 1 FROM public.pdf_ingestion_jobs
  WHERE  id          = p_job_id
    AND  document_id = p_document_id
    AND  job_kind    = 'ingest'
    AND  job_purpose = 'verify'
    AND  status      = 'running'
    AND  lock_token  = p_lock_token
    AND  content_generation = p_expected_generation
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION
      'resolve_pdf_verification: job % not running or lock token mismatch', p_job_id;
  END IF;

  SELECT verification_basis_hash, verification_basis_generation
  INTO   v_basis_hash, v_basis_gen
  FROM   public.documents
  WHERE  id = p_document_id;

  -- Null basis hash → first upload without eTag; fall through to embed.
  IF v_basis_hash IS NULL THEN
    RETURN QUERY SELECT 'embed'::text, p_expected_generation;
    RETURN;
  END IF;

  IF p_downloaded_hash <> v_basis_hash THEN
    -- Content changed: worker will embed this same generation.
    RETURN QUERY SELECT 'embed'::text, p_expected_generation;
    RETURN;
  END IF;

  -- Bytes are identical: retag chunks from the basis generation.
  UPDATE public.knowledge_chunks
  SET    generation  = p_expected_generation,
         updated_at  = now()
  WHERE  document_id = p_document_id
    AND  generation  = v_basis_gen;

  GET DIAGNOSTICS v_retagged = ROW_COUNT;

  IF v_retagged = 0 THEN
    -- No basis chunks to retag (they may have been purged); fall through.
    RETURN QUERY SELECT 'embed'::text, p_expected_generation;
    RETURN;
  END IF;

  -- Publish: same active_content_hash (bytes unchanged), just new generation.
  UPDATE public.documents
  SET    searchable_generation = p_expected_generation,
         ingest_status         = 'completed',
         updated_at            = now()
  WHERE  id = p_document_id;

  -- Mark verify job succeeded.
  UPDATE public.pdf_ingestion_jobs
  SET    status     = 'succeeded',
         lock_token = NULL,
         updated_at = now()
  WHERE  id = p_job_id;

  RETURN QUERY SELECT 'reused'::text, p_expected_generation;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_pdf_verification(uuid, bigint, integer, uuid, text)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_pdf_verification(uuid, bigint, integer, uuid, text)
  TO service_role;

-- ── 10. claim_pdf_job ─────────────────────────────────────────────────────────
-- Peeks at a due job WITHOUT locking, then re-checks under the full lock order.
-- Returns the claimed job row or NULL.

CREATE OR REPLACE FUNCTION public.claim_pdf_job()
RETURNS TABLE (
  job_id            bigint,
  document_id       uuid,
  document_key      text,
  job_kind          text,
  job_purpose       text,
  content_generation integer,
  lock_token        uuid,
  storage_bucket    text,
  storage_path_key  text,
  target_metadata_revision integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_candidate bigint;
  v_doc_id    uuid;
  v_gen       integer;
  v_kind      text;
  v_token     uuid;
  v_doc_key   text;
BEGIN
  -- Peek: find any due job without a lock (no deadlock risk).
  SELECT j.id, j.document_id, j.content_generation, j.job_kind
  INTO   v_candidate, v_doc_id, v_gen, v_kind
  FROM   public.pdf_ingestion_jobs j
  WHERE  j.status IN ('queued')
    AND  j.next_attempt_at <= now()
  ORDER  BY j.next_attempt_at
  LIMIT  1;

  IF v_candidate IS NULL THEN
    RETURN;
  END IF;

  -- Full lock order: advisory → document → job.
  SELECT d.document_key INTO v_doc_key
  FROM   public.documents d
  WHERE  d.id = v_doc_id;

  PERFORM pg_advisory_xact_lock(hashtext(v_doc_key)::bigint);

  PERFORM 1 FROM public.documents WHERE id = v_doc_id FOR UPDATE;

  -- Re-check the job under the lock (another worker may have claimed it).
  PERFORM 1
  FROM   public.pdf_ingestion_jobs
  WHERE  id     = v_candidate
    AND  status = 'queued'
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;  -- race: another worker got it; caller should retry
  END IF;

  v_token := gen_random_uuid();

  UPDATE public.pdf_ingestion_jobs
  SET    status       = 'running',
         lock_token   = v_token,
         locked_until = now() + interval '60 seconds',
         updated_at   = now()
  WHERE  id = v_candidate;

  RETURN QUERY
    SELECT j.id,
           j.document_id,
           d.document_key,
           j.job_kind,
           j.job_purpose,
           j.content_generation,
           v_token,
           d.storage_bucket,
           d.storage_path_key,
           j.target_metadata_revision
    FROM   public.pdf_ingestion_jobs j
    JOIN   public.documents d ON d.id = j.document_id
    WHERE  j.id = v_candidate;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_pdf_job() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_pdf_job() TO service_role;

-- ── 11. renew_pdf_job_lease ───────────────────────────────────────────────────
-- Simple token-guarded lease renewal.  Does NOT acquire the document lock.

CREATE OR REPLACE FUNCTION public.renew_pdf_job_lease(
  p_job_id     bigint,
  p_lock_token uuid
)
RETURNS boolean    -- true if still running and token matched
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
  UPDATE public.pdf_ingestion_jobs
  SET    locked_until = now() + interval '60 seconds',
         updated_at   = now()
  WHERE  id          = p_job_id
    AND  lock_token  = p_lock_token
    AND  status      = 'running'
  RETURNING true;
$$;

REVOKE ALL ON FUNCTION public.renew_pdf_job_lease(bigint, uuid)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.renew_pdf_job_lease(bigint, uuid)
  TO service_role;

-- ── 12. checkpoint_pdf_staging ────────────────────────────────────────────────
-- Writes or updates a single staging row (called after each embedding).
-- Lock order: advisory → document → job → staging.

CREATE OR REPLACE FUNCTION public.checkpoint_pdf_staging(
  p_job_id            bigint,
  p_lock_token        uuid,
  p_document_id       uuid,
  p_content_generation integer,
  p_chunk_index       integer,
  p_content           text,
  p_heading           text,
  p_page_start        integer,
  p_page_end          integer,
  p_metadata          jsonb,
  p_content_hash      text,
  p_embedding         vector(768)
)
RETURNS boolean    -- false if the job was superseded
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_doc_key text;
BEGIN
  SELECT document_key INTO v_doc_key
  FROM   public.documents WHERE id = p_document_id;

  PERFORM pg_advisory_xact_lock(hashtext(v_doc_key)::bigint);
  PERFORM 1 FROM public.documents WHERE id = p_document_id FOR UPDATE;

  -- Verify job is still ours.
  PERFORM 1 FROM public.pdf_ingestion_jobs
  WHERE  id          = p_job_id
    AND  lock_token  = p_lock_token
    AND  status      = 'running'
  FOR UPDATE;

  IF NOT FOUND THEN RETURN false; END IF;

  INSERT INTO public.pdf_chunk_staging
    (document_id, content_generation, chunk_index, content,
     heading, page_start, page_end, metadata, content_hash, embedding)
  VALUES
    (p_document_id, p_content_generation, p_chunk_index, p_content,
     p_heading, p_page_start, p_page_end, p_metadata, p_content_hash, p_embedding)
  ON CONFLICT (document_id, content_generation, chunk_index)
  DO UPDATE SET embedding   = EXCLUDED.embedding,
               content_hash = EXCLUDED.content_hash;

  -- Renew lease.
  UPDATE public.pdf_ingestion_jobs
  SET    locked_until = now() + interval '60 seconds',
         updated_at   = now()
  WHERE  id = p_job_id;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.checkpoint_pdf_staging(
  bigint, uuid, uuid, integer, integer, text, text, integer, integer, jsonb, text, vector(768))
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.checkpoint_pdf_staging(
  bigint, uuid, uuid, integer, integer, text, text, integer, integer, jsonb, text, vector(768))
  TO service_role;

-- ── 13. apply_pdf_metadata ────────────────────────────────────────────────────
-- Copies title/category/evidence_class from the locked document onto its
-- existing active chunks.  Called by the metadata worker.
-- Returns the revision it applied; NULL if the job was superseded.
-- Lock order: advisory → document → job → chunks.

CREATE OR REPLACE FUNCTION public.apply_pdf_metadata(
  p_job_id     bigint,
  p_lock_token uuid,
  p_document_id uuid
)
RETURNS integer   -- applied revision, or NULL
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_doc_key    text;
  v_revision   integer;
  v_title      text;
  v_category   text;
  v_ev_class   text;
  v_target_rev integer;
BEGIN
  SELECT document_key INTO v_doc_key FROM public.documents WHERE id = p_document_id;
  PERFORM pg_advisory_xact_lock(hashtext(v_doc_key)::bigint);

  -- Lock document, read current revision.
  SELECT title, category, evidence_class, metadata_revision
  INTO   v_title, v_category, v_ev_class, v_revision
  FROM   public.documents
  WHERE  id = p_document_id
  FOR UPDATE;

  IF v_title IS NULL THEN RETURN NULL; END IF;

  -- Lock job row; verify token.
  SELECT target_metadata_revision INTO v_target_rev
  FROM   public.pdf_ingestion_jobs
  WHERE  id         = p_job_id
    AND  lock_token = p_lock_token
    AND  status     = 'running'
  FOR UPDATE;

  IF v_target_rev IS NULL THEN RETURN NULL; END IF;

  -- Apply to chunks (all generations, only this document).
  UPDATE public.knowledge_chunks
  SET    title      = v_title,
         category   = v_category,
         metadata   = jsonb_set(
                        COALESCE(metadata, '{}'),
                        '{evidence_class}',
                        to_jsonb(v_ev_class)
                      ),
         updated_at = now()
  WHERE  document_id = p_document_id
    AND  is_active   = true;

  UPDATE public.documents
  SET    chunks_metadata_revision = v_revision,
         updated_at               = now()
  WHERE  id = p_document_id;

  -- Succeed job if the target is still covered.
  IF v_target_rev <= v_revision THEN
    UPDATE public.pdf_ingestion_jobs
    SET    status                  = 'succeeded',
           applied_metadata_revision = v_revision,
           lock_token              = NULL,
           updated_at              = now()
    WHERE  id = p_job_id;
  END IF;

  RETURN v_revision;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_pdf_metadata(bigint, uuid, uuid)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_pdf_metadata(bigint, uuid, uuid)
  TO service_role;

-- ── 14. execute_pdf_purge ─────────────────────────────────────────────────────
-- Deletes chunks and staging rows for the retired generation.
-- Guards: document must be inactive OR content_generation > purge_generation.
-- Lock order: advisory → document → job → staging → chunks.

CREATE OR REPLACE FUNCTION public.execute_pdf_purge(
  p_job_id         bigint,
  p_lock_token     uuid,
  p_document_id    uuid,
  p_purge_generation integer
)
RETURNS boolean    -- false if superseded
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_doc_key    text;
  v_is_active  boolean;
  v_cur_gen    integer;
BEGIN
  SELECT document_key INTO v_doc_key FROM public.documents WHERE id = p_document_id;
  PERFORM pg_advisory_xact_lock(hashtext(v_doc_key)::bigint);

  SELECT is_active, content_generation INTO v_is_active, v_cur_gen
  FROM   public.documents WHERE id = p_document_id FOR UPDATE;

  -- Refuse to purge if the document is active on this exact generation.
  IF v_is_active AND v_cur_gen = p_purge_generation THEN
    RETURN false;
  END IF;

  -- Lock job.
  PERFORM 1 FROM public.pdf_ingestion_jobs
  WHERE  id         = p_job_id
    AND  lock_token = p_lock_token
    AND  status     = 'running'
  FOR UPDATE;

  IF NOT FOUND THEN RETURN false; END IF;

  -- Delete only the retired generation.
  DELETE FROM public.pdf_chunk_staging
  WHERE  document_id        = p_document_id
    AND  content_generation = p_purge_generation;

  DELETE FROM public.knowledge_chunks
  WHERE  document_id = p_document_id
    AND  generation  = p_purge_generation;

  UPDATE public.pdf_ingestion_jobs
  SET    status     = 'succeeded',
         lock_token = NULL,
         updated_at = now()
  WHERE  id = p_job_id;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.execute_pdf_purge(bigint, uuid, uuid, integer)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.execute_pdf_purge(bigint, uuid, uuid, integer)
  TO service_role;

-- ── 15. fail_pdf_job ─────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.fail_pdf_job(
  p_job_id       bigint,
  p_lock_token   uuid,
  p_error        text,
  p_permanent    boolean DEFAULT false,
  p_backoff_secs integer DEFAULT 30
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
  UPDATE public.pdf_ingestion_jobs
  SET    status        = CASE WHEN p_permanent THEN 'failed' ELSE 'queued' END,
         failure_class = CASE WHEN p_permanent THEN 'permanent' ELSE 'retryable' END,
         attempts      = attempts + 1,
         last_error    = p_error,
         lock_token    = NULL,
         locked_until  = NULL,
         next_attempt_at = CASE
           WHEN p_permanent THEN next_attempt_at
           ELSE now() + (p_backoff_secs || ' seconds')::interval
         END,
         updated_at    = now()
  WHERE  id         = p_job_id
    AND  lock_token = p_lock_token
    AND  status     = 'running';
$$;

REVOKE ALL ON FUNCTION public.fail_pdf_job(bigint, uuid, text, boolean, integer)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fail_pdf_job(bigint, uuid, text, boolean, integer)
  TO service_role;

-- ── 16. yield_pdf_job ─────────────────────────────────────────────────────────
-- Voluntary checkpoint yield (deadline approaching). Does NOT count as failure.

CREATE OR REPLACE FUNCTION public.yield_pdf_job(
  p_job_id     bigint,
  p_lock_token uuid
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
  UPDATE public.pdf_ingestion_jobs
  SET    status        = 'queued',
         lock_token    = NULL,
         locked_until  = NULL,
         next_attempt_at = now(),
         updated_at    = now()
  WHERE  id         = p_job_id
    AND  lock_token = p_lock_token
    AND  status     = 'running';
$$;

REVOKE ALL ON FUNCTION public.yield_pdf_job(bigint, uuid)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.yield_pdf_job(bigint, uuid)
  TO service_role;

-- ── 17. reconcile_pdf_ingestion ───────────────────────────────────────────────
-- Scheduled once per minute by pg_cron.
-- Implements the idempotent transition table from the design.
-- Only touches job rows; never acquires document, staging, or chunk locks.

CREATE OR REPLACE FUNCTION public.reconcile_pdf_ingestion()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_worker_url  text;
  v_bearer      text;
  v_has_net     boolean;
BEGIN
  -- ── a. Expire stale running leases ──────────────────────────────────────────
  UPDATE public.pdf_ingestion_jobs
  SET    status       = CASE
                          WHEN attempts + 1 >= max_attempts THEN 'failed'
                          ELSE 'queued'
                        END,
         failure_class = CASE
                           WHEN attempts + 1 >= max_attempts THEN 'permanent'
                           ELSE 'retryable'
                         END,
         attempts      = attempts + 1,
         lock_token    = NULL,
         locked_until  = NULL,
         last_error    = COALESCE(last_error, '') || ' [lease expired]',
         next_attempt_at = now(),
         updated_at    = now()
  WHERE  status       = 'running'
    AND  locked_until < now();

  -- ── b. Promote retryable failures whose backoff has elapsed ─────────────────
  UPDATE public.pdf_ingestion_jobs
  SET    status       = CASE
                          WHEN attempts >= max_attempts THEN 'failed'
                          ELSE 'queued'
                        END,
         failure_class = CASE
                           WHEN attempts >= max_attempts THEN 'permanent'
                           ELSE failure_class
                         END,
         updated_at   = now()
  WHERE  status         = 'failed'
    AND  failure_class  = 'retryable'
    AND  next_attempt_at <= now()
    AND  attempts       < max_attempts;

  -- ── c. Insert missing ingest jobs ────────────────────────────────────────────
  -- For each active PDF document that is not yet searchable on its current
  -- generation and has no live ingest job for that generation.
  INSERT INTO public.pdf_ingestion_jobs
    (document_id, job_kind, job_purpose, content_generation, status, next_attempt_at)
  SELECT d.id, 'ingest', 'embed', d.content_generation, 'queued', now()
  FROM   public.documents d
  WHERE  d.source_kind    = 'pdf'
    AND  d.is_active      = true
    AND  d.deleted_at     IS NULL
    AND  (d.searchable_generation IS NULL
          OR d.searchable_generation <> d.content_generation)
    AND  NOT EXISTS (
           SELECT 1 FROM public.pdf_ingestion_jobs j
           WHERE  j.document_id        = d.id
             AND  j.job_kind           = 'ingest'
             AND  j.content_generation = d.content_generation
             AND  j.status NOT IN ('cancelled', 'failed')
         )
  ON CONFLICT (document_id, content_generation, job_kind)
  WHERE job_kind IN ('ingest', 'purge')
  DO NOTHING;

  -- ── d. Insert missing purge jobs ─────────────────────────────────────────────
  INSERT INTO public.pdf_ingestion_jobs
    (document_id, job_kind, content_generation, status, next_attempt_at)
  SELECT DISTINCT d.id, 'purge', kc.generation, 'queued', now()
  FROM   public.documents d
  JOIN   public.knowledge_chunks kc ON kc.document_id = d.id
  WHERE  d.source_kind   = 'pdf'
    AND  (d.is_active     = false OR kc.generation < d.searchable_generation)
    AND  kc.generation IS NOT NULL
    AND  NOT EXISTS (
           SELECT 1 FROM public.pdf_ingestion_jobs j
           WHERE  j.document_id        = d.id
             AND  j.job_kind           = 'purge'
             AND  j.content_generation = kc.generation
             AND  j.status NOT IN ('cancelled', 'failed')
         )
  ON CONFLICT (document_id, content_generation, job_kind)
  WHERE job_kind IN ('ingest', 'purge')
  DO NOTHING;

  -- ── e. Wake the worker via pg_net if any queued jobs remain ──────────────────
  SELECT EXISTS(
    SELECT 1 FROM pg_extension WHERE extname = 'pg_net'
  ) INTO v_has_net;

  IF NOT v_has_net THEN RETURN; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.pdf_ingestion_jobs
    WHERE status = 'queued' AND next_attempt_at <= now()
  ) THEN RETURN; END IF;

  BEGIN
    SELECT decrypted_secret INTO v_worker_url
    FROM   vault.decrypted_secrets
    WHERE  name = 'pdf_ingest_worker_url';

    SELECT decrypted_secret INTO v_bearer
    FROM   vault.decrypted_secrets
    WHERE  name = 'pdf_ingest_webhook_secret';
  EXCEPTION WHEN OTHERS THEN
    -- Vault not configured yet; silently skip the HTTP wake.
    RETURN;
  END;

  IF v_worker_url IS NULL OR v_bearer IS NULL THEN RETURN; END IF;

  PERFORM extensions.net.http_post(
    url     := v_worker_url,
    headers := jsonb_build_object(
                 'Content-Type',  'application/json',
                 'Authorization', 'Bearer ' || v_bearer
               ),
    body    := '{"trigger":"reconcile"}'::jsonb,
    timeout_milliseconds := 2000
  );
END;
$$;

REVOKE ALL ON FUNCTION public.reconcile_pdf_ingestion() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_pdf_ingestion() TO service_role;

-- ── 18. Update replace_document_chunks ───────────────────────────────────────
-- Adds p_document_id and p_expected_generation (both default null).
-- For PDF:  verifies identity under the document lock, reads title/category
--           from the locked row, inserts chunks with generation stamp, and
--           marks the metadata job succeeded when covered.
-- For Markdown: behaviour unchanged (omit new args; NULL defaults skip PDF path).

DROP FUNCTION IF EXISTS public.replace_document_chunks(
  text, text, text, text, integer, text, text, text, text, text, jsonb
);

CREATE OR REPLACE FUNCTION public.replace_document_chunks(
  p_document_key         text,
  p_expected_hash        text,     -- NULL = brand-new Markdown document
  p_new_hash             text,
  p_embedding_model      text,
  p_embedding_dimensions integer,
  p_title                text,
  p_category             text,
  p_source_kind          text,
  p_evidence_class       text,
  p_description          text      DEFAULT NULL,
  p_chunks               jsonb     DEFAULT '[]',
  -- PDF-only guards (omit for Markdown calls):
  p_document_id          uuid      DEFAULT NULL,
  p_expected_generation  integer   DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_document_id     uuid;
  v_current_hash    text;
  v_space_model     text;
  v_space_dim       integer;
  v_chunk           jsonb;
  v_idx             integer := 0;
  v_embedding_text  text;
  -- PDF-only locals
  v_title           text;
  v_category        text;
  v_evidence_class  text;
  v_generation      integer;
  v_meta_revision   integer;
  v_target_rev      integer;
BEGIN
  -- ── 1. Verify active embedding space ───────────────────────────────────────
  SELECT model, dimensions
  INTO   v_space_model, v_space_dim
  FROM   embedding_spaces
  LIMIT  1;

  IF v_space_model IS NULL THEN
    RAISE EXCEPTION 'No active embedding space. Apply SQL migration 002 first.';
  END IF;
  IF v_space_model <> p_embedding_model THEN
    RAISE EXCEPTION 'Embedding model mismatch. Active: %, provided: %',
      v_space_model, p_embedding_model;
  END IF;
  IF v_space_dim <> p_embedding_dimensions THEN
    RAISE EXCEPTION 'Embedding dimensions mismatch. Active: %, provided: %',
      v_space_dim, p_embedding_dimensions;
  END IF;

  -- ── 2. Advisory lock ───────────────────────────────────────────────────────
  PERFORM pg_advisory_xact_lock(hashtext(p_document_key)::bigint);

  -- ── 3a. PDF path: verify identity and read locked metadata ────────────────
  IF p_document_id IS NOT NULL AND p_expected_generation IS NOT NULL THEN
    SELECT d.id,
           d.active_content_hash,
           d.title,
           d.category,
           d.evidence_class,
           d.content_generation,
           d.metadata_revision
    INTO   v_document_id,
           v_current_hash,
           v_title,
           v_category,
           v_evidence_class,
           v_generation,
           v_meta_revision
    FROM   public.documents d
    WHERE  d.id          = p_document_id
      AND  d.source_kind = 'pdf'
      AND  d.is_active   = true
      AND  d.deleted_at  IS NULL
    FOR UPDATE;

    IF v_document_id IS NULL THEN
      RAISE EXCEPTION
        'replace_document_chunks: PDF document % not found, inactive, or deleted',
        p_document_id;
    END IF;

    IF v_generation <> p_expected_generation THEN
      RAISE EXCEPTION
        'replace_document_chunks: generation mismatch for %. Expected %, found %',
        p_document_key, p_expected_generation, v_generation;
    END IF;
  ELSE
    -- ── 3b. Markdown path: original upsert behaviour ────────────────────────
    INSERT INTO public.documents (
      document_key, title, filename, source_kind, category,
      evidence_class, description, ingest_status, created_at, updated_at
    ) VALUES (
      p_document_key, p_title, p_document_key, p_source_kind, p_category,
      p_evidence_class, p_description, 'processing', now(), now()
    )
    ON CONFLICT (document_key) DO UPDATE
      SET title          = EXCLUDED.title,
          category       = EXCLUDED.category,
          evidence_class = EXCLUDED.evidence_class,
          description    = COALESCE(EXCLUDED.description, documents.description),
          ingest_status  = 'processing',
          updated_at     = now()
    RETURNING id, active_content_hash
    INTO v_document_id, v_current_hash;

    v_title          := p_title;
    v_category       := p_category;
    v_evidence_class := p_evidence_class;
  END IF;

  -- ── 4. Verify content hash ─────────────────────────────────────────────────
  IF p_expected_hash IS NOT NULL THEN
    IF v_current_hash IS DISTINCT FROM p_expected_hash THEN
      RAISE EXCEPTION
        'Hash conflict for document %. Expected %, found %. Concurrent update?',
        p_document_key, p_expected_hash, v_current_hash;
    END IF;
  END IF;

  -- ── 5. Validate chunks ─────────────────────────────────────────────────────
  IF p_chunks IS NULL OR jsonb_array_length(p_chunks) = 0 THEN
    RAISE EXCEPTION 'Chunks array is empty for document %.', p_document_key;
  END IF;

  -- ── 6. Delete old active chunks ─────────────────────────────────────────────
  IF p_document_id IS NOT NULL THEN
    -- PDF: delete ALL chunks for this document (new generation replaces all).
    DELETE FROM knowledge_chunks WHERE document_id = v_document_id;
  ELSE
    -- Markdown: delete only currently active chunks.
    DELETE FROM knowledge_chunks
    WHERE  document_id = v_document_id AND is_active = true;
  END IF;

  -- ── 7. Insert new chunks ───────────────────────────────────────────────────
  FOR v_chunk IN SELECT value FROM jsonb_array_elements(p_chunks)
  LOOP
    IF COALESCE(trim(v_chunk->>'content'), '') = '' THEN
      RAISE EXCEPTION 'Chunk index % has empty content in document %.', v_idx, p_document_key;
    END IF;
    IF v_chunk->'embedding' IS NULL THEN
      RAISE EXCEPTION 'Chunk index % has no embedding in document %.', v_idx, p_document_key;
    END IF;
    IF jsonb_array_length(v_chunk->'embedding') <> p_embedding_dimensions THEN
      RAISE EXCEPTION
        'Chunk index % has wrong embedding length: % (expected %) in document %.',
        v_idx, jsonb_array_length(v_chunk->'embedding'), p_embedding_dimensions, p_document_key;
    END IF;

    v_embedding_text := v_chunk->>'embedding';

    INSERT INTO knowledge_chunks (
      id, document_id, document_key, chunk_index, content,
      embedding, category, source_kind, title, heading,
      page_start, page_end, metadata, content_hash,
      embedding_model, embedding_dimensions, is_active, generation,
      created_at, updated_at
    ) VALUES (
      gen_random_uuid(),
      v_document_id,
      p_document_key,
      (v_chunk->>'chunk_index')::integer,
      v_chunk->>'content',
      v_embedding_text::vector(768),
      v_category,
      p_source_kind,
      v_title,
      v_chunk->>'heading',
      (v_chunk->>'page_start')::integer,
      (v_chunk->>'page_end')::integer,
      COALESCE(v_chunk->'metadata', '{}'::jsonb),
      v_chunk->>'content_hash',
      p_embedding_model,
      p_embedding_dimensions,
      true,
      p_expected_generation,  -- NULL for Markdown
      now(),
      now()
    );

    v_idx := v_idx + 1;
  END LOOP;

  -- ── 8. Mark document completed ─────────────────────────────────────────────
  IF p_document_id IS NOT NULL THEN
    -- PDF: set searchable_generation and cover metadata job.
    SELECT target_metadata_revision
    INTO   v_target_rev
    FROM   public.pdf_ingestion_jobs
    WHERE  document_id = v_document_id
      AND  job_kind    = 'metadata'
      AND  status      IN ('queued', 'running');

    UPDATE public.documents
    SET    active_content_hash      = p_new_hash,
           embedding_model          = p_embedding_model,
           embedding_dimensions     = p_embedding_dimensions,
           ingest_status            = 'completed',
           ingest_error             = NULL,
           searchable_generation    = p_expected_generation,
           chunks_metadata_revision = COALESCE(v_meta_revision, 1),
           updated_at               = now()
    WHERE  id = v_document_id;

    -- Mark the metadata job succeeded if its target is already covered.
    IF v_target_rev IS NOT NULL AND v_target_rev <= COALESCE(v_meta_revision, 1) THEN
      UPDATE public.pdf_ingestion_jobs
      SET    status                   = 'succeeded',
             applied_metadata_revision = COALESCE(v_meta_revision, 1),
             lock_token               = NULL,
             updated_at               = now()
      WHERE  document_id = v_document_id
        AND  job_kind    = 'metadata';
    END IF;
  ELSE
    -- Markdown: original update.
    UPDATE documents
    SET    active_content_hash  = p_new_hash,
           embedding_model      = p_embedding_model,
           embedding_dimensions = p_embedding_dimensions,
           ingest_status        = 'completed',
           ingest_error         = NULL,
           updated_at           = now()
    WHERE  id = v_document_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.replace_document_chunks(
  text, text, text, text, integer, text, text, text, text, text, jsonb, uuid, integer
) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replace_document_chunks(
  text, text, text, text, integer, text, text, text, text, text, jsonb, uuid, integer
) TO service_role;

-- ── 19. Update mark_document_failed ──────────────────────────────────────────
-- Now generation-scoped for PDFs; Markdown ignores the new args.

DROP FUNCTION IF EXISTS public.mark_document_failed(text, text);

CREATE OR REPLACE FUNCTION public.mark_document_failed(
  p_document_key      text,
  p_error             text,
  p_document_id       uuid    DEFAULT NULL,
  p_expected_generation integer DEFAULT NULL
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.documents
  SET    ingest_status = 'failed',
         ingest_error  = p_error,
         updated_at    = now()
  WHERE  document_key = p_document_key
    AND  (
           -- Markdown: no generation guard
           p_document_id IS NULL
           OR
           -- PDF: guard against stale workers
           (id = p_document_id AND content_generation = p_expected_generation)
         );
$$;

REVOKE ALL ON FUNCTION public.mark_document_failed(text, text, uuid, integer)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_document_failed(text, text, uuid, integer)
  TO service_role;

-- ── 20. Update match_knowledge_chunks ─────────────────────────────────────────
-- Keeps its signature. Markdown predicate is unchanged.
-- PDF chunks: extra guards on is_active, deleted_at, generation, and live
-- storage.objects row.

DROP FUNCTION IF EXISTS public.match_knowledge_chunks(
  vector(768), integer, text[], float, text
);

CREATE OR REPLACE FUNCTION public.match_knowledge_chunks(
  query_embedding   vector(768),
  match_count       integer   DEFAULT 20,
  filter_categories text[]    DEFAULT NULL,
  min_similarity    float     DEFAULT 0.30,
  query_model       text      DEFAULT 'gemini-embedding-001'
)
RETURNS TABLE (
  id                uuid,
  document_key      text,
  title             text,
  category          text,
  source_kind       text,
  heading           text,
  page_start        integer,
  page_end          integer,
  content           text,
  metadata          jsonb,
  similarity        float,
  chunk_index       integer,
  content_hash      text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
  -- ── Markdown chunks (unchanged predicate) ───────────────────────────────────
  SELECT
    kc.id, kc.document_key, kc.title, kc.category, kc.source_kind,
    kc.heading, kc.page_start, kc.page_end, kc.content, kc.metadata,
    (1.0 - (kc.embedding <=> query_embedding))::float AS similarity,
    kc.chunk_index, kc.content_hash
  FROM   knowledge_chunks kc
  JOIN   documents d ON kc.document_id = d.id
  WHERE  kc.source_kind            = 'markdown'
    AND  kc.is_active              = true
    AND  kc.embedding_model        = query_model
    AND  kc.embedding_dimensions   = 768
    AND  d.active_content_hash     IS NOT NULL
    AND  (filter_categories IS NULL OR kc.category = ANY(filter_categories))
    AND  (1.0 - (kc.embedding <=> query_embedding)) >= min_similarity

  UNION ALL

  -- ── PDF chunks (generation + live storage object required) ──────────────────
  SELECT
    kc.id, kc.document_key, kc.title, kc.category, kc.source_kind,
    kc.heading, kc.page_start, kc.page_end, kc.content, kc.metadata,
    (1.0 - (kc.embedding <=> query_embedding))::float AS similarity,
    kc.chunk_index, kc.content_hash
  FROM   knowledge_chunks kc
  JOIN   documents d ON kc.document_id = d.id
  WHERE  kc.source_kind            = 'pdf'
    AND  kc.is_active              = true
    AND  kc.embedding_model        = query_model
    AND  kc.embedding_dimensions   = 768
    AND  d.is_active               = true
    AND  d.deleted_at              IS NULL
    AND  d.ingest_status           = 'completed'
    AND  d.searchable_generation   IS NOT NULL
    AND  d.content_generation      = d.searchable_generation
    AND  kc.generation             = d.searchable_generation
    AND  d.active_content_hash     IS NOT NULL
    AND  EXISTS (
           SELECT 1 FROM storage.objects so
           WHERE  so.bucket_id     = d.storage_bucket
             AND  so.name          = d.storage_path_key
             AND  so.archived_at   IS NULL
             AND  so.is_delete_marker = false
         )
    AND  (filter_categories IS NULL OR kc.category = ANY(filter_categories))
    AND  (1.0 - (kc.embedding <=> query_embedding)) >= min_similarity

  ORDER  BY similarity DESC
  LIMIT  match_count;
$$;

REVOKE ALL ON FUNCTION public.match_knowledge_chunks(vector(768), integer, text[], float, text)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.match_knowledge_chunks(vector(768), integer, text[], float, text)
  TO service_role;

-- ── 21. rag_private.on_storage_object_change ─────────────────────────────────
-- Trigger function: fires AFTER INSERT OR UPDATE OR DELETE on storage.objects.
-- Writes only to public.documents and public.pdf_ingestion_jobs.
-- Never modifies storage rows.
-- Lock order: advisory → document (→ job handled inside called functions).

CREATE OR REPLACE FUNCTION rag_private.on_storage_object_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog   -- all references are schema-qualified
AS $$
DECLARE
  v_name         text;
  v_bucket       text;
  v_etag         text;
  v_size         bigint;
  v_mime         text;
  v_user_meta    jsonb;
  v_doc_id       uuid;
  v_doc_key      text;
  v_stored_etag  text;
  v_stored_size  bigint;
  v_stored_mime  text;
  v_title        text;
  v_category     text;
  v_ev_class     text;
  v_new_gen      integer;
  v_worker_url   text;
  v_bearer       text;
  v_fp_changed   boolean;
  v_etag_changed boolean;
BEGIN
  -- ── Filter: only INSERT/UPDATE/DELETE; ignore internal table events ──────────
  IF TG_OP NOT IN ('INSERT', 'UPDATE', 'DELETE') THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  -- ── Determine row and bucket ─────────────────────────────────────────────────
  IF TG_OP = 'DELETE' THEN
    v_name   := OLD.name;
    v_bucket := OLD.bucket_id;
  ELSE
    v_name   := NEW.name;
    v_bucket := NEW.bucket_id;
    -- Skip archived rows and delete markers (except the marker itself is a delete).
    IF NEW.archived_at IS NOT NULL THEN RETURN NEW; END IF;
    IF NEW.is_delete_marker AND TG_OP = 'UPDATE' THEN RETURN NEW; END IF;
  END IF;

  -- ── Bucket guard ─────────────────────────────────────────────────────────────
  IF v_bucket <> 'portfolio-documents' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  -- ── Object name safety ───────────────────────────────────────────────────────
  IF v_name IS NULL
     OR length(v_name) > 1024
     OR v_name ~ E'\\.\\.| |\\\\|\x00'
     OR left(v_name, 1) = '/'
     OR lower(v_name) NOT LIKE '%.pdf'
     OR lower(v_name) !~ '^[a-z0-9._ ()\-/]+\.pdf$'
  THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  -- ── DELETE path ───────────────────────────────────────────────────────────────
  IF TG_OP = 'DELETE' OR (TG_OP = 'INSERT' AND NEW.is_delete_marker) THEN
    -- Look up document by path.
    SELECT id, public.documents.content_generation, public.documents.searchable_generation
    INTO   v_doc_id, v_new_gen, v_new_gen  -- reusing v_new_gen for prev gen
    FROM   public.documents
    WHERE  storage_bucket    = v_bucket
      AND  storage_path_key  = v_name
      AND  source_kind       = 'pdf';

    IF v_doc_id IS NULL THEN RETURN COALESCE(NEW, OLD); END IF;

    -- Tombstone + purge job in one advisory-locked block.
    PERFORM public.pg_advisory_xact_lock(hashtext(
      (SELECT document_key FROM public.documents WHERE id = v_doc_id)
    )::bigint);

    -- Cancel queued ingest jobs.
    UPDATE public.pdf_ingestion_jobs
    SET    status     = 'cancelled',
           lock_token = NULL,
           updated_at = now()
    WHERE  document_id = v_doc_id
      AND  job_kind    = 'ingest'
      AND  status      IN ('queued');

    -- Remember current gen before bump.
    SELECT searchable_generation INTO v_new_gen
    FROM   public.documents WHERE id = v_doc_id;

    UPDATE public.documents
    SET    is_active           = false,
           deleted_at          = now(),
           content_generation  = content_generation + 1,
           searchable_generation = NULL,
           ingest_status       = 'failed',
           updated_at          = now()
    WHERE  id = v_doc_id;

    -- Insert purge job for the generation that had chunks (the previous one).
    IF v_new_gen IS NOT NULL THEN
      INSERT INTO public.pdf_ingestion_jobs
        (document_id, job_kind, content_generation, status, next_attempt_at)
      VALUES
        (v_doc_id, 'purge', v_new_gen, 'queued', now())
      ON CONFLICT (document_id, content_generation, job_kind)
      WHERE job_kind IN ('ingest', 'purge')
      DO NOTHING;
    END IF;

    RETURN COALESCE(NEW, OLD);
  END IF;

  -- ── INSERT / UPDATE path ──────────────────────────────────────────────────────
  v_etag      := NEW.metadata->>'eTag';
  v_size      := (NEW.metadata->>'size')::bigint;
  v_mime      := NEW.metadata->>'mimetype';
  v_user_meta := COALESCE(NEW.user_metadata, '{}'::jsonb);

  -- Classification from user_metadata (best-effort defaults).
  v_title     := COALESCE(NULLIF(trim(v_user_meta->>'title'), ''),       replace(v_name, '.pdf', ''));
  v_category  := COALESCE(NULLIF(trim(v_user_meta->>'category'), ''),    'uncategorized');
  v_ev_class  := CASE
                   WHEN v_user_meta->>'evidence_class' IN (
                     'published','under-review','in-progress',
                     'interest','proposed','unspecified')
                   THEN v_user_meta->>'evidence_class'
                   ELSE 'unspecified'
                 END;

  v_doc_key := 'pdf-object/' || v_name;

  -- ── Upsert document row ───────────────────────────────────────────────────────
  INSERT INTO public.documents (
    document_key, title, filename, source_kind,
    category, evidence_class, storage_bucket, storage_path_key,
    storage_etag, storage_version_id,
    is_active, content_generation, ingest_status,
    created_at, updated_at
  ) VALUES (
    v_doc_key, v_title, v_name, 'pdf',
    v_category, v_ev_class, v_bucket, v_name,
    v_etag, NEW.version,
    true, 1, 'pending',
    now(), now()
  )
  ON CONFLICT (storage_bucket, storage_path_key)
  WHERE storage_path_key IS NOT NULL
  DO UPDATE
    SET storage_version_id = NEW.version,
        is_active          = true,
        deleted_at         = NULL,
        updated_at         = now()
  RETURNING id, storage_etag,
            (SELECT size FROM public.pdf_ingestion_jobs LIMIT 0)::bigint  -- placeholder
  INTO v_doc_id, v_stored_etag, v_stored_size;

  -- Re-read document for further comparisons.
  SELECT d.id, d.storage_etag, d.storage_path_key, d.document_key
  INTO   v_doc_id, v_stored_etag, v_name, v_doc_key
  FROM   public.documents d
  WHERE  d.storage_bucket   = v_bucket
    AND  d.storage_path_key = v_name
    AND  d.source_kind      = 'pdf';

  IF v_doc_id IS NULL THEN RETURN NEW; END IF;

  -- ── Determine what changed ────────────────────────────────────────────────────
  v_etag_changed := (v_etag IS NOT NULL AND v_etag IS DISTINCT FROM v_stored_etag);
  v_fp_changed   := (
    v_etag IS NULL
    AND TG_OP = 'UPDATE'
    AND (
      v_size IS DISTINCT FROM (OLD.metadata->>'size')::bigint
      OR v_mime IS DISTINCT FROM OLD.metadata->>'mimetype'
    )
  );

  -- ── First INSERT with no eTag → verify job ────────────────────────────────────
  IF TG_OP = 'INSERT' AND v_etag IS NULL THEN
    -- open_pdf_verification for first upload without eTag
    PERFORM public.open_pdf_verification(v_doc_id);
    -- Reload doc id (generation was bumped internally to 1 by default, verify opens gen 1)
  ELSIF TG_OP = 'INSERT' AND v_etag IS NOT NULL THEN
    -- Normal first upload with eTag: gen 1 embed job.
    UPDATE public.documents
    SET    storage_etag = v_etag
    WHERE  id = v_doc_id;

    INSERT INTO public.pdf_ingestion_jobs
      (document_id, job_kind, job_purpose, content_generation, status, next_attempt_at)
    VALUES
      (v_doc_id, 'ingest', 'embed', 1, 'queued', now())
    ON CONFLICT (document_id, content_generation, job_kind)
    WHERE job_kind IN ('ingest', 'purge')
    DO NOTHING;

  ELSIF TG_OP = 'UPDATE' AND v_etag_changed THEN
    -- New eTag: increment generation, embed job.
    PERFORM public.pg_advisory_xact_lock(hashtext(v_doc_key)::bigint);

    UPDATE public.documents
    SET    content_generation  = content_generation + 1,
           searchable_generation = NULL,
           ingest_status       = 'pending',
           storage_etag        = v_etag,
           updated_at          = now()
    WHERE  id = v_doc_id;

    -- Cancel previous queued ingest job.
    UPDATE public.pdf_ingestion_jobs
    SET    status     = 'cancelled',
           lock_token = NULL,
           updated_at = now()
    WHERE  document_id = v_doc_id
      AND  job_kind    = 'ingest'
      AND  status      = 'queued';

    INSERT INTO public.pdf_ingestion_jobs
      (document_id, job_kind, job_purpose,
       content_generation, status, next_attempt_at)
    SELECT d.id, 'ingest', 'embed', d.content_generation, 'queued', now()
    FROM   public.documents d
    WHERE  d.id = v_doc_id
    ON CONFLICT (document_id, content_generation, job_kind)
    WHERE job_kind IN ('ingest', 'purge')
    DO NOTHING;

  ELSIF TG_OP = 'UPDATE' AND v_fp_changed THEN
    -- No eTag but fingerprint changed → verification generation.
    PERFORM public.open_pdf_verification(v_doc_id);

  ELSIF TG_OP = 'UPDATE' THEN
    -- Check classification changes only.
    IF (v_title     IS DISTINCT FROM (SELECT title          FROM public.documents WHERE id = v_doc_id))
    OR (v_category  IS DISTINCT FROM (SELECT category       FROM public.documents WHERE id = v_doc_id))
    OR (v_ev_class  IS DISTINCT FROM (SELECT evidence_class FROM public.documents WHERE id = v_doc_id))
    THEN
      PERFORM public.record_pdf_metadata(v_doc_id, v_title, v_category, v_ev_class, NULL);
    END IF;
  END IF;

  -- ── Best-effort HTTP wake ─────────────────────────────────────────────────────
  BEGIN
    SELECT decrypted_secret INTO v_worker_url
    FROM   vault.decrypted_secrets WHERE name = 'pdf_ingest_worker_url';
    SELECT decrypted_secret INTO v_bearer
    FROM   vault.decrypted_secrets WHERE name = 'pdf_ingest_webhook_secret';

    IF v_worker_url IS NOT NULL AND v_bearer IS NOT NULL THEN
      PERFORM extensions.net.http_post(
        url     := v_worker_url,
        headers := jsonb_build_object(
                     'Content-Type',  'application/json',
                     'Authorization', 'Bearer ' || v_bearer
                   ),
        body    := '{"trigger":"storage"}'::jsonb,
        timeout_milliseconds := 2000
      );
    END IF;
  EXCEPTION WHEN OTHERS THEN
    -- pg_net not installed or vault not configured: ignore.
    NULL;
  END;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION rag_private.on_storage_object_change()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION rag_private.on_storage_object_change()
  TO postgres, supabase_storage_admin;

-- ── 22. Install trigger on storage.objects ────────────────────────────────────

DROP TRIGGER IF EXISTS rag_pdf_storage_trigger ON storage.objects;

CREATE TRIGGER rag_pdf_storage_trigger
  AFTER INSERT OR UPDATE OR DELETE
  ON storage.objects
  FOR EACH ROW
  EXECUTE FUNCTION rag_private.on_storage_object_change();

-- ── 23. Schedule reconcile ────────────────────────────────────────────────────

SELECT cron.schedule(
  'rag-pdf-reconcile',
  '* * * * *',
  $cron$
    SELECT public.reconcile_pdf_ingestion();
  $cron$
);
