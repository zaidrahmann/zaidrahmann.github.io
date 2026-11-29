-- ─────────────────────────────────────────────────────────────────────────────
-- Migration 001: Enable pgvector extension
--
-- Apply in Supabase: SQL Editor → paste and run.
-- The vector extension must be enabled before creating vector columns.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE EXTENSION IF NOT EXISTS vector;
