-- Allow ordinary spaces in portfolio-documents PDF object names.
--
-- Migration 006 is already applied on the live database: there is no
-- supabase_migrations.schema_migrations table, and rag_private.on_storage_object_change
-- still contains the space alternative. Editing 006 would not change that function.
-- Migration 007 is also applied (public.requeue_pdf_failed_job exists).
--
-- This replaces the name predicate and the trigger function only.
-- It does not insert, update, or delete documents, jobs, or storage objects,
-- and it does not recreate the trigger or the reconcile schedule.

CREATE OR REPLACE FUNCTION rag_private.pdf_storage_name_allowed(p_name text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog
AS $$
BEGIN
  IF p_name IS NULL THEN
    RETURN false;
  END IF;

  RETURN length(p_name) <= 1024
     AND p_name !~ E'\\.\\.|\\\\'
     AND left(p_name, 1) <> '/'
     AND lower(p_name) LIKE '%.pdf'
     AND lower(p_name) ~ '^[a-z0-9._ ()\-/]+\.pdf$';
END;
$$;

REVOKE ALL ON FUNCTION rag_private.pdf_storage_name_allowed(text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION rag_private.pdf_storage_name_allowed(text)
  TO postgres, supabase_storage_admin;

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
  -- Spaces in file and folder names are allowed. The helper keeps every other restriction.
  IF NOT rag_private.pdf_storage_name_allowed(v_name) THEN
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
    PERFORM pg_catalog.pg_advisory_xact_lock(hashtext(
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
  RETURNING id, storage_etag
  INTO v_doc_id, v_stored_etag;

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
    PERFORM pg_catalog.pg_advisory_xact_lock(hashtext(v_doc_key)::bigint);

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
      PERFORM net.http_post(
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
