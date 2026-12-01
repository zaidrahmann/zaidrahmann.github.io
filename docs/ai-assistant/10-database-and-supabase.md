# Database schema and Supabase

The schema is the sequence of files in [`supabase/migrations/`](../../supabase/migrations/). This repository does not run them automatically. They are applied by hand in the Supabase SQL editor, or by whatever workflow an operator uses. Whether the linked project has all nine files applied is **Not verified**.

Do not edit a migration that has already been applied. Add a new file.

## Extensions and roles

| Object | Migration | Purpose |
|---|---|---|
| `vector` | 001 | pgvector |
| `pg_net`, `pg_cron` | 006 | Wake the PDF worker and run the minute reconcile |
| schema `rag_private` | 006 | Trigger function, not exposed as a Data API |

The chat server uses the secret key. `probeConnection` calls `rag_db_role()` and requires the result `service_role`.

## Tables

### `embedding_spaces`

Migration 002. Records a model name and dimensions. RLS on. `SELECT` granted to `service_role`. The chat path does not query it. Ingest writes the model name onto each chunk instead.

### `documents`

Migration 002, columns added in 006.

| Column | Purpose |
|---|---|
| `id` | UUID primary key |
| `document_key` | Markdown relative path, or the PDF storage key |
| `title`, `category`, `description` | Metadata. Category is the retrieval filter |
| `filename`, `storage_path` | Original PDF location fields from 002. 006 adds `storage_bucket`, `storage_path_key`, `storage_etag`, `storage_version_id` |
| `source_kind` | `markdown` or `pdf` |
| `evidence_class` | Check constraint, including `unspecified` after 006 |
| `active_content_hash` | SHA-256 of the ingested bytes. Null until a replace commits |
| `ingest_status` | `pending`, `processing`, `completed`, `failed` |
| `ingest_error` | Last failure text |
| `file_size`, `page_count` | PDF |
| `embedding_model`, `embedding_dimensions` | Space that produced the active chunks |
| `is_active`, `deleted_at` | PDF liveness. Retrieval requires `is_active` and `deleted_at` null for PDFs |
| `content_generation`, `searchable_generation` | PDF generation gate |
| `metadata_revision`, `chunks_metadata_revision` | Metadata job gate |
| `verification_basis_hash`, `verification_basis_generation` | Skip re-embed when bytes did not change |
| `created_at`, `updated_at` | Timestamps |

Indexes: `source_kind`, `category`, unique `(storage_bucket, storage_path_key)` where the path is not null.

Delete cascades to `knowledge_chunks`. PDF jobs use `ON DELETE RESTRICT` on `document_id`, so a document with jobs cannot be deleted until jobs are gone. The purge path is the trigger, not a raw delete of a PDF document that still has jobs.

### `knowledge_chunks`

| Column | Purpose |
|---|---|
| `id` | UUID cited as `source_ids` |
| `document_id` | Foreign key, cascade delete |
| `document_key`, `title`, `category`, `source_kind` | Denormalized for retrieval without a join |
| `chunk_index` | Order inside the document. Unique with `(document_id, embedding_model, chunk_index)` |
| `content` | Text sent to the model |
| `embedding` | `vector(768)`, not null |
| `heading`, `page_start`, `page_end` | Citation labels |
| `metadata` | JSON. Markdown ingest sends `{}` |
| `content_hash` | SHA-256 of chunk text |
| `embedding_model`, `embedding_dimensions` | Must match the query model and 768 |
| `is_active` | Retrieval requires true |
| `generation` | Added in 006. PDF predicate requires it to equal `searchable_generation`. Markdown rows may leave it null; the Markdown predicate does not read it |
| timestamps | |

B-tree indexes on document id, document key, category, `is_active`, and `(document_id, generation)`. **No HNSW or IVFFlat index.** Search is an exact cosine scan. Migration 002 says this is intentional for a small corpus.

### `rate_limit_buckets`

| Column | Purpose |
|---|---|
| `key` | Primary key. Visitor hash, `__global__`, `dir:d:<hash>`, or `dir:b:<hash>` |
| `window_start` | Start of the fixed window |
| `count` | Admitted requests in that window |
| `updated_at` | Used by `cleanup_rate_limits` |

No foreign key to a user table. There is no user table.

### `pdf_ingestion_jobs`

Migration 006. Identity primary key. `job_kind` is `ingest`, `metadata`, or `purge`. `job_purpose` is `embed` or `verify` for ingest. Status: `queued`, `running`, `succeeded`, `failed`, `cancelled`. `failure_class` is `retryable` or `permanent`. `attempts`, `max_attempts` default 5, `lock_token`, `locked_until`, `next_attempt_at`, `last_error`, metadata revision columns.

Unique indexes: one ingest or purge per `(document_id, content_generation, job_kind)`; one metadata job per document. Poll index on `(status, next_attempt_at)`.

### `pdf_chunk_staging`

Migration 006. One row per chunk while a job is embedding. `embedding vector(768)` nullable until the embed returns. Cascade delete with the document. The chat path does not read this table.

## Functions the application calls

| Function | Migration | Called from | Arguments that matter |
|---|---|---|---|
| `rag_db_role()` | 002 | `probeConnection` | none. Returns `current_user` |
| `replace_document_chunks` | 003, replaced in 006 | Markdown ingest and PDF worker | document key, expected hash, new hash, model, dimensions, title, category, evidence class, chunk JSON |
| `mark_document_failed` | 003, signature extended in 006 | ingest on failure | document key and error text |
| `match_knowledge_chunks` | 004, replaced in 006 | `retrieve` | vector(768), count, categories, min similarity, model name |
| `consume_rate_limit` | 005, body replaced in 009 | fallback if the dual function is missing | visitor key, visitor max and window, global max and window |
| `cleanup_rate_limits` | 005 | not called by the app | max age hours, default 48 |
| `consume_dual_rate_limit` | 009 | every admitted chat | two keys and four limit numbers |
| `claim_pdf_job` | 006 | worker | none |
| `renew_pdf_job_lease` | 006 | worker while embedding | job id, lock token |
| `checkpoint_pdf_staging` | 006 | worker | chunk fields and vector |
| `fail_pdf_job`, `yield_pdf_job` | 006 | worker | job id, token, error, permanent flag, backoff |
| `record_pdf_metadata`, `open_pdf_verification`, `resolve_pdf_verification`, `apply_pdf_metadata`, `execute_pdf_purge` | 006 | worker and CLI | document and job ids |
| `reconcile_pdf_ingestion` | 006 | cron | none |
| `requeue_pdf_failed_job` | 007 | CLI | document key |
| `rag_private.pdf_storage_name_allowed` | 008 | trigger | object name |
| `rag_private.on_storage_object_change` | 006, replaced in 008 | storage trigger | trigger row |

`match_knowledge_chunks` similarity is `1 - cosine_distance`. Markdown and PDF predicates are `UNION ALL`'d. Details are in [03-rag-pipeline.md](03-rag-pipeline.md).

`consume_dual_rate_limit` locks the two keys in lexicographic order, resets a window when `now - window_start` is greater than the window, and increments only when both counts are under their maxima. A denial returns `retry_after_seconds`.

## Storage

Bucket name expected by the trigger and by `pdf.ts`: `portfolio-documents`.

The trigger runs `AFTER INSERT OR UPDATE OR DELETE` on `storage.objects` and returns unless `bucket_id` is `portfolio-documents`.

No `CREATE POLICY` on `storage.objects` appears in these migrations. Access to the bucket is whatever was configured in the Supabase dashboard. **Not verified.**

Chat refuses to emit a visitor URL whose host is `supabase.co` or `supabase.in`.

## Migration order

| File | What it adds | Depends on |
|---|---|---|
| 001 | `vector` extension | none |
| 002 | `embedding_spaces`, `documents`, `knowledge_chunks`, `rate_limit_buckets`, `rag_db_role` | 001 |
| 003 | `replace_document_chunks`, `mark_document_failed` | 002 |
| 004 | `match_knowledge_chunks` | 002 |
| 005 | `consume_rate_limit`, `cleanup_rate_limits` | 002 |
| 006 | PDF columns, jobs, staging, worker RPCs, retrieval rewrite, storage trigger, cron | 001–005, and the `portfolio-documents` bucket if the trigger is to do useful work. Also `pg_net` and `pg_cron` |
| 007 | `requeue_pdf_failed_job` | 006 |
| 008 | Spaces in PDF object names; replaces the trigger function | 006 |
| 009 | `consume_dual_rate_limit`; rewrites `consume_rate_limit` to delegate | 002 and 005 |

Chat rate limiting prefers 009. If 009 is not applied, LLM traffic can fall back to 005 and lose `Retry-After`. Directory traffic fail-opens if 009 is missing. If that LLM fallback also throws, the request fails closed with HTTP 503. PDF ingest requires 006, and name handling with spaces requires 008.

Apply in filename order. Do not re-run a destructive edit of 001–009 against a database that already has data. 006's `CREATE OR REPLACE` of `match_knowledge_chunks` is safe to apply once; applying a modified copy later is how production drift starts. Add `010_...sql` instead.

`006` schedules `cron.schedule('rag-pdf-reconcile', '* * * * *', ...)`. Running that file twice can create a duplicate cron job. **Not verified** whether `cron.schedule` replaces by name in the installed pg_cron version. Check `cron.job` before re-applying.

## What chat reads and writes

| Request | Reads | Writes |
|---|---|---|
| Directory POST | `rate_limit_buckets` via the consume RPC | those two directory rows, if allowed |
| RAG POST | consume RPC, then `match_knowledge_chunks` | the visitor row and `__global__`, if allowed |
| GET allowance | `rate_limit_buckets` select | nothing |
| PDF worker | jobs, documents, storage, staging | jobs, staging, documents, chunks |
