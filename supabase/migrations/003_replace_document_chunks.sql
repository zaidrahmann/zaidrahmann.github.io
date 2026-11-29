-- ─────────────────────────────────────────────────────────────────────────────
-- Migration 003: Atomic document chunk replacement
--
-- replace_document_chunks() is the ONLY way ingestion writes to knowledge_chunks.
-- It runs entirely inside one PostgreSQL transaction:
--
--   1. Check the active embedding space.
--   2. Advisory-lock on the document_key to prevent concurrent ingestion.
--   3. Upsert the document row (creates it on first run).
--   4. Verify the expected content hash to detect concurrent changes.
--   5. Validate every incoming chunk.
--   6. Delete all currently active chunks for this document.
--   7. Insert the new chunks.
--   8. Mark the document completed with the new hash.
--
-- If ANY step raises, the whole transaction rolls back.
-- The previous active chunks and active_content_hash are preserved.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION replace_document_chunks(
  p_document_key         text,
  p_expected_hash        text,     -- NULL for a brand-new document
  p_new_hash             text,
  p_embedding_model      text,
  p_embedding_dimensions integer,
  p_title                text,
  p_category             text,
  p_source_kind          text,
  p_evidence_class       text,
  p_description          text      DEFAULT NULL,
  p_chunks               jsonb     DEFAULT '[]'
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
BEGIN

  -- ── 1. Verify active embedding space ───────────────────────────────────────
  SELECT model, dimensions
  INTO   v_space_model, v_space_dim
  FROM   embedding_spaces
  LIMIT  1;

  IF v_space_model IS NULL THEN
    RAISE EXCEPTION
      'No active embedding space. Apply SQL migration 002 first.';
  END IF;

  IF v_space_model <> p_embedding_model THEN
    RAISE EXCEPTION
      'Embedding model mismatch. Active: %, provided: %',
      v_space_model, p_embedding_model;
  END IF;

  IF v_space_dim <> p_embedding_dimensions THEN
    RAISE EXCEPTION
      'Embedding dimensions mismatch. Active: %, provided: %',
      v_space_dim, p_embedding_dimensions;
  END IF;

  -- ── 2. Advisory lock (serialises concurrent ingestion for this key) ────────
  -- hashtext() returns int4; cast to bigint for pg_advisory_xact_lock(bigint).
  -- Hash collisions between different keys cause harmless extra serialisation.
  -- pg_advisory_xact_lock is reentrant within the same session.
  PERFORM pg_advisory_xact_lock(hashtext(p_document_key)::bigint);

  -- ── 3. Upsert document row ─────────────────────────────────────────────────
  -- The INSERT acquires a row lock. If the row already exists, ON CONFLICT
  -- DO UPDATE also acquires a row lock and returns the CURRENT values.
  INSERT INTO documents (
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

  -- ── 4. Verify content hash ─────────────────────────────────────────────────
  -- NULL expected_hash = brand-new document, any current state is acceptable.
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

  -- ── 6. Delete old active chunks ────────────────────────────────────────────
  DELETE FROM knowledge_chunks
  WHERE document_id = v_document_id
    AND is_active   = true;

  -- ── 7. Insert new chunks ───────────────────────────────────────────────────
  FOR v_chunk IN SELECT value FROM jsonb_array_elements(p_chunks)
  LOOP
    -- Validate content
    IF COALESCE(trim(v_chunk->>'content'), '') = '' THEN
      RAISE EXCEPTION 'Chunk index % has empty content in document %.',
        v_idx, p_document_key;
    END IF;

    -- Validate embedding presence and dimension
    IF v_chunk->'embedding' IS NULL THEN
      RAISE EXCEPTION 'Chunk index % has no embedding in document %.',
        v_idx, p_document_key;
    END IF;

    IF jsonb_array_length(v_chunk->'embedding') <> p_embedding_dimensions THEN
      RAISE EXCEPTION
        'Chunk index % has wrong embedding length: % (expected %) in document %.',
        v_idx,
        jsonb_array_length(v_chunk->'embedding'),
        p_embedding_dimensions,
        p_document_key;
    END IF;

    -- v_chunk->>'embedding' gives the JSON array text: '[0.1,0.2,...]'
    -- pgvector casts this text directly to vector(768).
    v_embedding_text := v_chunk->>'embedding';

    INSERT INTO knowledge_chunks (
      id, document_id, document_key, chunk_index, content,
      embedding, category, source_kind, title, heading,
      page_start, page_end, metadata, content_hash,
      embedding_model, embedding_dimensions, is_active,
      created_at, updated_at
    ) VALUES (
      gen_random_uuid(),
      v_document_id,
      p_document_key,
      (v_chunk->>'chunk_index')::integer,
      v_chunk->>'content',
      v_embedding_text::vector(768),
      p_category,
      p_source_kind,
      p_title,
      v_chunk->>'heading',
      (v_chunk->>'page_start')::integer,
      (v_chunk->>'page_end')::integer,
      COALESCE(v_chunk->'metadata', '{}'::jsonb),
      v_chunk->>'content_hash',
      p_embedding_model,
      p_embedding_dimensions,
      true,
      now(),
      now()
    );

    v_idx := v_idx + 1;
  END LOOP;

  -- ── 8. Mark document completed ─────────────────────────────────────────────
  UPDATE documents
  SET active_content_hash  = p_new_hash,
      embedding_model      = p_embedding_model,
      embedding_dimensions = p_embedding_dimensions,
      ingest_status        = 'completed',
      ingest_error         = NULL,
      updated_at           = now()
  WHERE id = v_document_id;

END;
$$;

REVOKE ALL ON FUNCTION replace_document_chunks(
  text, text, text, text, integer, text, text, text, text, text, jsonb
) FROM public, anon, authenticated;

GRANT EXECUTE ON FUNCTION replace_document_chunks(
  text, text, text, text, integer, text, text, text, text, text, jsonb
) TO service_role;


-- ── mark_document_failed() ─────────────────────────────────────────────────────
-- Called when embedding or extraction fails so the error is recorded without
-- touching any active chunks.

CREATE OR REPLACE FUNCTION mark_document_failed(
  p_document_key text,
  p_error        text
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE documents
  SET ingest_status = 'failed',
      ingest_error  = p_error,
      updated_at    = now()
  WHERE document_key = p_document_key;
$$;

REVOKE ALL ON FUNCTION mark_document_failed(text, text)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION mark_document_failed(text, text) TO service_role;
