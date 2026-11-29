-- ─────────────────────────────────────────────────────────────────────────────
-- Migration 004: Vector similarity search
--
-- match_knowledge_chunks() is the single retrieval entry point.
-- It returns chunks sorted by cosine similarity (highest first).
-- Only active chunks in the current embedding space are considered.
--
-- The function signature is the retrieval contract between the SQL layer and
-- the TypeScript retrieval module. Adding full-text search later means adding
-- a second function; the retrieval.ts interface does not change.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION match_knowledge_chunks(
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
  SELECT
    kc.id,
    kc.document_key,
    kc.title,
    kc.category,
    kc.source_kind,
    kc.heading,
    kc.page_start,
    kc.page_end,
    kc.content,
    kc.metadata,
    (1.0 - (kc.embedding <=> query_embedding))::float AS similarity,
    kc.chunk_index,
    kc.content_hash
  FROM knowledge_chunks kc
  JOIN documents d ON kc.document_id = d.id
  WHERE
    kc.is_active             = true
    AND kc.embedding_model   = query_model
    AND kc.embedding_dimensions = 768
    AND d.active_content_hash IS NOT NULL
    AND (filter_categories IS NULL OR kc.category = ANY(filter_categories))
    AND (1.0 - (kc.embedding <=> query_embedding)) >= min_similarity
  ORDER BY kc.embedding <=> query_embedding ASC
  LIMIT match_count;
$$;

REVOKE ALL ON FUNCTION match_knowledge_chunks(
  vector(768), integer, text[], float, text
) FROM public, anon, authenticated;

GRANT EXECUTE ON FUNCTION match_knowledge_chunks(
  vector(768), integer, text[], float, text
) TO service_role;
