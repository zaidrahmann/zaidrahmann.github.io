/**
 * Shared TypeScript types for the RAG system.
 * No runtime dependencies — safe to import from anywhere.
 */

// ── Evidence class ────────────────────────────────────────────────────────────

export type EvidenceClass =
  | 'published'    // peer-reviewed, accepted or published
  | 'under-review' // submitted, not yet accepted; no DOI
  | 'in-progress'  // ongoing project; no completed results
  | 'interest'     // research themes Zaid is studying
  | 'proposed'     // stated future directions only
  | 'unspecified'; // PDF uploaded without explicit classification

export type SourceKind = 'markdown' | 'pdf';

export type IngestStatus = 'pending' | 'processing' | 'completed' | 'failed';

export type JobKind    = 'ingest' | 'metadata' | 'purge';
export type JobPurpose = 'embed' | 'verify';
export type JobStatus  = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

// ── Document record ────────────────────────────────────────────────────────────

export interface DocumentRecord {
  id: string;
  document_key: string;
  title: string;
  filename: string;
  storage_path: string | null;
  source_kind: SourceKind;
  category: string;
  description: string | null;
  evidence_class: EvidenceClass;
  active_content_hash: string | null;
  ingest_status: IngestStatus;
  ingest_error: string | null;
  file_size: number | null;
  page_count: number | null;
  embedding_model: string | null;
  embedding_dimensions: number | null;
  created_at: string;
  updated_at: string;
  // PDF-specific columns (null for Markdown)
  is_active?: boolean;
  content_generation?: number;
  metadata_revision?: number;
  searchable_generation?: number | null;
  chunks_metadata_revision?: number | null;
  deleted_at?: string | null;
  storage_bucket?: string | null;
  storage_path_key?: string | null;
  storage_etag?: string | null;
  storage_version_id?: string | null;
}

export interface PdfIngestionJob {
  id: number;
  document_id: string;
  job_kind: JobKind;
  job_purpose: JobPurpose | null;
  content_generation: number | null;
  status: JobStatus;
  failure_class: 'retryable' | 'permanent' | null;
  attempts: number;
  max_attempts: number;
  lock_token: string | null;
  locked_until: string | null;
  next_attempt_at: string;
  last_error: string | null;
  target_metadata_revision: number | null;
  applied_metadata_revision: number | null;
  created_at: string;
  updated_at: string;
}

// ── Chunk types ────────────────────────────────────────────────────────────────

/** Metadata attached to every chunk from a document. */
export interface ChunkMeta {
  document_key: string;
  title: string;
  category: string;
  source_kind: SourceKind;
  evidence_class: EvidenceClass;
}

/** A chunk ready for embedding (no vector yet). */
export interface ChunkInput extends ChunkMeta {
  chunk_index: number;
  content: string;
  heading: string | null;
  page_start: number | null;
  page_end: number | null;
  metadata: Record<string, unknown>;
  content_hash: string;
}

/** A chunk with an embedding, ready to store in Supabase. */
export interface ChunkRecord extends ChunkInput {
  document_id: string;
  embedding: number[];
  embedding_model: string;
  embedding_dimensions: number;
  is_active: boolean;
}

// ── Retrieval ──────────────────────────────────────────────────────────────────

/** Row returned by match_knowledge_chunks SQL function. */
export interface RetrievedChunk {
  id: string;
  document_key: string;
  title: string;
  category: string;
  source_kind: SourceKind;
  heading: string | null;
  page_start: number | null;
  page_end: number | null;
  content: string;
  metadata: Record<string, unknown>;
  similarity: number;
  chunk_index: number;
}

/** Result from retrieve(). generate() consumes this, not raw DB rows. */
export interface RetrievalResult {
  chunks: RetrievedChunk[];
  abstained: boolean;
  reason: string | null;
}

// ── API ────────────────────────────────────────────────────────────────────────

/**
 * Internal grounding record. Built from retrieved chunks for the server.
 * document_key, heading, and citation_label are knowledge-base labels and
 * are not sent to the browser.
 */
export interface SourceReference {
  title: string;
  document_key: string;
  category: string;
  source_kind: SourceKind;
  heading: string | null;
  page_start: number | null;
  page_end: number | null;
  /** Trusted href from src/data or a server-signed Storage URL. Never model-generated. */
  href: string | null;
  citation_label: string; // e.g. "CAM-PoEm" or "CAM-PoEm Paper, page 4"
}

export interface ChatRequest {
  question: string;
  category?: string;
}

export type PublicResourceType =
  | 'publication'
  | 'doi'
  | 'thesis'
  | 'pdf'
  | 'github'
  | 'demo'
  | 'documentation'
  | 'dataset'
  | 'institutional_profile'
  | 'external_reference'
  | 'portfolio_page';

/**
 * A public resource the visitor can open. No internal paths or chunk titles.
 */
export interface VisitorResource {
  title: string;
  href: string;
  type: PublicResourceType;
  description: string;
}

export interface ChatResponse {
  answer: string;
  /** Public resources only. Internal grounding stays on the server. */
  sources: VisitorResource[];
  insufficient_context: boolean;
  request_id: string;
  /**
   * Set when the answer was chosen from the predefined registry.
   * The widget stores it so the next reply can avoid a repeat. It is not shown.
   */
  variant_id?: string;
}

// ── Model JSON output ──────────────────────────────────────────────────────────

/** The exact JSON the generation model must return. */
export interface ModelAnswer {
  answer: string;
  source_ids: string[];
  insufficient_context: boolean;
  /**
   * Whether the model thinks the visitor should see a Sources list.
   * Null when the model omitted the field. The server citation policy
   * can override this. It never adds a source the retrieval set does not contain.
   */
  show_sources: boolean | null;
}

// ── Error categories (for logging, never exposed to browser) ──────────────────

export type ErrorCategory =
  | 'validation'
  | 'rate_limit_visitor'
  | 'rate_limit_global'
  | 'rate_limit_directory'
  | 'embedding'
  | 'retrieval'
  | 'generation'
  | 'database'
  | 'timeout'
  | 'internal';
