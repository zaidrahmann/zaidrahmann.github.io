-- ─────────────────────────────────────────────────────────────────────────────
-- Migration 002: Core tables and the active embedding space
--
-- Tables:
--   embedding_spaces  — one row: active model and dimension
--   documents         — one row per source file (Markdown or PDF)
--   knowledge_chunks  — one row per text chunk with its embedding
--
-- Apply after 001_enable_pgvector.sql.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── Embedding space registry ───────────────────────────────────────────────────
-- Exactly one row is maintained here.
-- Ingestion checks this row before writing. If the environment model/dimensions
-- do not match, ingestion refuses to proceed — preventing mixed embedding spaces.

CREATE TABLE IF NOT EXISTS embedding_spaces (
  id              serial         PRIMARY KEY,
  model           text           NOT NULL,
  dimensions      integer        NOT NULL,
  activated_at    timestamptz    NOT NULL DEFAULT now(),
  note            text
);

-- Seed the initial active space.
-- gemini-embedding-001 at 768 dimensions is the only supported configuration.
-- Changing this requires a new SQL migration and a full re-embed.
INSERT INTO embedding_spaces (model, dimensions, note)
VALUES (
  'gemini-embedding-001',
  768,
  'Initial space. gemini-embedding-001 at 768d. L2-normalized by the application.'
)
ON CONFLICT DO NOTHING;

-- Row Level Security: no public access.
ALTER TABLE embedding_spaces ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON embedding_spaces FROM public, anon, authenticated;
GRANT SELECT ON embedding_spaces TO service_role;


-- ── Documents ──────────────────────────────────────────────────────────────────
-- One row per source file. The document_key is the stable identifier:
--   Markdown: repo-relative path e.g. publications/cam-poem.md
--   PDF:      pdf/<uuid>/<filename>  (assigned once at upload)
--
-- active_content_hash: SHA-256 of the file content at the last successful ingest.
--   NULL = never ingested.
-- ingest_status: last pipeline state (search never reads this column).
-- embedding_model/dimensions: recorded after each successful replace.

CREATE TABLE IF NOT EXISTS documents (
  id                   uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  document_key         text          NOT NULL UNIQUE,
  title                text          NOT NULL,
  filename             text          NOT NULL,
  storage_path         text,
  source_kind          text          NOT NULL CHECK (source_kind IN ('markdown', 'pdf')),
  category             text          NOT NULL,
  description          text,
  evidence_class       text          NOT NULL
                         CHECK (evidence_class IN (
                           'published', 'under-review', 'in-progress', 'interest', 'proposed'
                         )),
  active_content_hash  text,
  ingest_status        text          NOT NULL DEFAULT 'pending'
                         CHECK (ingest_status IN ('pending', 'processing', 'completed', 'failed')),
  ingest_error         text,
  file_size            bigint,
  page_count           integer,
  embedding_model      text,
  embedding_dimensions integer,
  created_at           timestamptz   NOT NULL DEFAULT now(),
  updated_at           timestamptz   NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS documents_source_kind_idx ON documents (source_kind);
CREATE INDEX IF NOT EXISTS documents_category_idx    ON documents (category);

ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON documents FROM public, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON documents TO service_role;


-- ── Knowledge chunks ───────────────────────────────────────────────────────────
-- One row per text chunk. The embedding column is vector(768) which matches
-- the active embedding_space. This cannot be changed without a migration.
--
-- is_active:
--   true  = visible to search (replace_document_chunks sets this after swap)
--   false = staged for model migration (rag:reembed writes these)
--
-- document_key is denormalized here for retrieval without a join.
-- heading/page_start/page_end carry provenance for citations.

CREATE TABLE IF NOT EXISTS knowledge_chunks (
  id                   uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id          uuid          NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  document_key         text          NOT NULL,
  chunk_index          integer       NOT NULL,
  content              text          NOT NULL,
  embedding            vector(768)   NOT NULL,
  category             text          NOT NULL,
  source_kind          text          NOT NULL CHECK (source_kind IN ('markdown', 'pdf')),
  title                text          NOT NULL,
  heading              text,
  page_start           integer,
  page_end             integer,
  metadata             jsonb         NOT NULL DEFAULT '{}',
  content_hash         text          NOT NULL,
  embedding_model      text          NOT NULL,
  embedding_dimensions integer       NOT NULL,
  is_active            boolean       NOT NULL DEFAULT true,
  created_at           timestamptz   NOT NULL DEFAULT now(),
  updated_at           timestamptz   NOT NULL DEFAULT now(),

  UNIQUE (document_id, embedding_model, chunk_index)
);

CREATE INDEX IF NOT EXISTS knowledge_chunks_document_id_idx  ON knowledge_chunks (document_id);
CREATE INDEX IF NOT EXISTS knowledge_chunks_document_key_idx ON knowledge_chunks (document_key);
CREATE INDEX IF NOT EXISTS knowledge_chunks_category_idx     ON knowledge_chunks (category);
CREATE INDEX IF NOT EXISTS knowledge_chunks_is_active_idx    ON knowledge_chunks (is_active);

-- No IVFFlat or HNSW index. The corpus is small (a few hundred chunks at most).
-- Exact scan via ORDER BY embedding <=> query is correct and fast enough.
-- Add an approximate index only if the corpus grows to many thousands of rows.

ALTER TABLE knowledge_chunks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON knowledge_chunks FROM public, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON knowledge_chunks TO service_role;


-- ── Rate limit buckets ─────────────────────────────────────────────────────────
-- Used by the consume_rate_limit function (migration 005).
-- Created here so foreign-key ordering does not matter.

CREATE TABLE IF NOT EXISTS rate_limit_buckets (
  key          text        PRIMARY KEY,
  window_start timestamptz NOT NULL,
  count        integer     NOT NULL DEFAULT 0,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE rate_limit_buckets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON rate_limit_buckets FROM public, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON rate_limit_buckets TO service_role;


-- ── Utility function: role probe ───────────────────────────────────────────────
-- Called by probeConnection() in src/lib/supabase/client.ts to verify that
-- the secret key runs requests as the service_role database role.

CREATE OR REPLACE FUNCTION rag_db_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT current_user;
$$;

REVOKE ALL ON FUNCTION rag_db_role() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION rag_db_role() TO service_role;
