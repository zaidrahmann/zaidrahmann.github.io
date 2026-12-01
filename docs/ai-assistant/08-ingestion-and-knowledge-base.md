# Knowledge base and document ingestion

Two pipelines write `knowledge_chunks`. They do not share a job queue. Markdown is a script. PDF is Storage plus a worker.

```mermaid
flowchart TD
  data[src/data TypeScript]
  sync[rag:sync-knowledge]
  md[knowledge-base Markdown]
  ingest[rag:ingest]
  chunks[(knowledge_chunks)]

  pdfFile[Local PDF]
  storage[Storage portfolio-documents]
  trigger[on_storage_object_change]
  jobs[(pdf_ingestion_jobs)]
  worker[POST /api/rag/ingest-worker]
  staging[(pdf_chunk_staging)]

  data --> sync --> md --> ingest --> chunks
  pdfFile --> storage --> trigger --> jobs --> worker --> staging --> chunks
```

## Markdown

### Where files live

`knowledge-base/` at the repository root. `discoverMarkdownFiles` walks every `.md` file. The document key is the relative path, for example `projects/documind-rag.md`.

Front matter is YAML-like, parsed by a line split on the first colon. It is not a full YAML parser. Nested values and multi-line values are not supported.

Typical fields: `document_key`, `title`, `category`, `canonical_source`, `record_id`, `evidence_class`, `href`.

`evidence_class` is stored on the document by `replace_document_chunks`. Allowed values in the database check (migration 006): `published`, `under-review`, `in-progress`, `interest`, `proposed`, `unspecified`. If front matter omits it, ingest sends `published`.

### `rag:sync-knowledge`

[`scripts/sync-knowledge.ts`](../../scripts/sync-knowledge.ts).

Updates front matter in existing files from `src/data`. It does not create missing files (it warns `[MISSING]` and skips). It does not change the body. It does not call Gemini or Supabase.

It knows about `profile.md`, `education.md`, each publication id, each experience organisation slug, each project title slug, and each research-theme slug. It does not update `skills.md` or `research-interests.md`.

`--dry-run` prints updates and does not write.

### `rag:check-knowledge`

[`scripts/check-knowledge.ts`](../../scripts/check-knowledge.ts). Exits 1 when checked front-matter fields drift. It does not check every file the sync script knows about. It checks publications, education, and experience fields. Body text is not compared.

### `rag:ingest`

[`scripts/ingest-knowledge.ts`](../../scripts/ingest-knowledge.ts) calls `processMarkdownFile` for each file.

| Flag | Behaviour |
|---|---|
| `--dry-run` (`npm run rag:ingest:dry`) | Reads the database hashes, prints which files would change, no embeddings and no writes |
| `--prune` | After a clean run, deletes Markdown document rows whose keys are gone |
| neither | Embed changed files only |

Unchanged means the SHA-256 of the full file equals `active_content_hash`. A front-matter edit is a change. A body edit is a change.

Vercel production builds run ingest with prune ([`scripts/vercel-build.ts`](../../scripts/vercel-build.ts)) after `astro build`, only when `VERCEL_ENV=production`. Preview deployments skip ingest. A failed file fails the deploy and skips prune. An empty `knowledge-base/` fails the script before any delete, so a bad checkout cannot wipe the table.

`npm run dev` does not ingest.

### Adding a Markdown file

1. Add `knowledge-base/<category>/<name>.md` with front matter (`title`, `category`, `evidence_class`) and a body.
2. If the topic should appear as a visitor link, add a mapping in `src/data` and in `public-resources.ts`. Ingest does not read `href` from front matter when building chat links.
3. If the file should stay aligned with `src/data`, add a record to `sync-knowledge.ts` and `check-knowledge.ts`. Otherwise sync will not know about it, which is acceptable for a hand-written note such as `skills.md`.
4. Run `npm run rag:ingest` locally, or rely on the next production deploy.
5. Do not expect `astro dev` to pick up the new file until ingest has written chunks.

### Removing a Markdown file

Delete the file from `knowledge-base/` and run ingest **with** `--prune` after a successful run. Without `--prune`, the old chunks stay searchable. Production deploys prune. A local ingest without the flag does not.

Prune deletes the `documents` row. Chunks cascade. It does not delete PDFs. It only selects `source_kind = 'markdown'`.

### Re-embedding

`npm run rag:reembed` prints a warning and exits 0. The migration path it describes (`activate_new_space`) is not implemented. To change vectors, change the file (or clear `active_content_hash` in a deliberate database operation) and run `rag:ingest`. Changing dimensions is rejected by `getRagConfig` and would require a new migration. Do not edit an applied migration to do that.

## PDF

### What is stored where

| Thing | Location |
|---|---|
| Original bytes | Supabase Storage bucket `portfolio-documents`, key `documents/<uuid>/<filename>` |
| Document row | `documents`, `source_kind = 'pdf'`, storage columns from migration 006 |
| Job | `pdf_ingestion_jobs` |
| In-progress chunk | `pdf_chunk_staging` until replace commits |
| Searchable text | `knowledge_chunks` with `source_kind = 'pdf'` and a `generation` |
| Local source file | Not kept by the pipeline after upload. The CLI reads a path you pass |

The bucket is not created by the SQL files. `scripts/ingest-pdf.ts` says to create a private bucket before use. Whether that bucket exists in the linked project is **Not verified**.

### Extraction

[`extractPdfPages()`](../../src/lib/rag/pdf-extract.ts) uses `unpdf` `extractText` with `mergePages: false`. It expects `{ totalPages, text: string[] }`. Empty pages are skipped. Non-string pages throw `PdfExtractorContractError`, which is classified as permanent.

OCR is not implemented. Below 100 characters of extracted text, the job fails with a message that says OCR would be required.

Limits in the worker: 100 pages, 500000 characters, and `PDF_MAX_BYTES` (default 10 MiB) at upload validation.

### How a job is created

Uploading an object into `portfolio-documents` fires `rag_private.on_storage_object_change` (migration 006, updated by 008 to allow spaces in names). The trigger inserts or updates `documents` and queues `pdf_ingestion_jobs`. It does not embed. Names that fail `pdf_storage_name_allowed` are ignored. The check rejects `..`, backslashes, a leading slash, and characters outside the allow-list. Spaces are allowed after migration 008.

`pg_cron` runs `reconcile_pdf_ingestion()` every minute (`rag-pdf-reconcile`). Reconcile expires stale leases, requeues retryable failures, and calls the worker through `pg_net` when vault secrets `pdf_ingest_worker_url` and `pdf_ingest_webhook_secret` exist. If `pg_net` or the vault secrets are missing, the migration comment says the wake is ignored. Whether those secrets are stored in the live vault is **Not verified**.

The worker ([`src/pages/api/rag/ingest-worker.ts`](../../src/pages/api/rag/ingest-worker.ts)):

- POST only. GET returns 405.
- Bearer token required.
- Claims up to 3 jobs via `claim_pdf_job`.
- On Vercel, returns 202 and continues with `waitUntil`. Locally, waits for the batch, then returns 202.
- Stops early when the platform deadline is within 35 seconds, or when a job yields (`YIELD_DEADLINE_SLACK` 30 seconds).

### Job kinds

[`processPdfJob()`](../../src/lib/rag/pdf-jobs.ts).

| Kind | Work |
|---|---|
| `ingest` / `embed` | Download, extract, checkpoint each chunk into staging, embed, `replace_document_chunks` for that generation |
| `ingest` / `verify` | SHA-256 the bytes, `resolve_pdf_verification`. Same bytes can skip a re-embed |
| `metadata` | `apply_pdf_metadata` copies title, category, and evidence class onto chunks |
| `purge` | `execute_pdf_purge` removes chunks for that generation |

`max_attempts` defaults to 5. `fail_pdf_job` marks a failure permanent or retryable. Transient Gemini and network errors are retryable (`classifyIngestError`). Corrupt or unreadable PDFs are permanent. Backoff passed by the worker is 60 seconds, 30 seconds, or 0 for permanent failures.

A failed reprocess does not delete a previous successful generation. The retrieval predicate requires `content_generation = searchable_generation` and a live storage object.

Evidence class for a PDF that does not carry one is `unspecified` in the worker.

`requeue_pdf_failed_job` (migration 007) puts the current generation's permanent failure back to `queued`. It does not bump the generation. The CLI is `npm run rag:pdf -- requeue <document-key>`.

### CLI

`npm run rag:pdf` ([`scripts/ingest-pdf.ts`](../../scripts/ingest-pdf.ts)):

| Command | Effect |
|---|---|
| `upload <file> --title ... --category ...` | Validates and uploads. The trigger queues the job. Embedding happens in the worker, not in this command |
| `process` / `reprocess <document-key>` | Runs extraction and embedding in the CLI process, bypassing the worker |
| `metadata` | Updates fields and queues a metadata job |
| `delete` | Removes the storage object. The trigger tombstones the document and queues a purge |
| `list` | Lists document rows |
| `dry-run <file>` | Validates only |
| `requeue` | Calls `requeue_pdf_failed_job` |

### Adding a PDF safely

1. Confirm the bucket exists and is private, and that migrations 001 through 008 are applied. Migration 009 is for chat rate limits, not PDF.
2. Confirm vault secrets for the worker if you want the cron wake-up. You can also POST to `/api/rag/ingest-worker` with the bearer token.
3. Prefer `upload` so the trigger owns the document row and generation number.
4. Do not point the worker at a production bucket from a laptop unless you intend to write production chunks.
5. After the job succeeds, ask a question that should retrieve the document. PDF citations will not appear as links unless you also register a public HTTPS resource. Today the chat path does not mint signed URLs.

### Removing a PDF

Delete the storage object (CLI `delete` or the Storage UI). The trigger queues a purge. Deleting only the chunk rows by hand can leave a document that no longer matches the retrieval predicate, or the reverse. Prefer the trigger.

Do not prune PDFs with `rag:ingest --prune`. That flag only deletes Markdown keys.

## Identity, hash, generation

| Concept | Markdown | PDF |
|---|---|---|
| Identity | path relative to `knowledge-base/` | storage path key |
| Change detection | SHA-256 of the whole Markdown file | SHA-256 of the PDF bytes, compared in the verify job |
| Replacement | `replace_document_chunks` under an advisory lock | same RPC, scoped by content generation |
| Searchable version | `active_content_hash` not null | `searchable_generation = content_generation` and the object still exists |

Chunk content hashes are SHA-256 of the embedded text. They are used for skip-unchanged at document level (file hash, not chunk hash) and for retrieval deduplication of identical chunk text.
