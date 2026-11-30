# PDF storage ingestion

This document describes how PDF files move from the Supabase Storage bucket into the chatbot’s searchable chunk table, and how delete and failure recovery work. It reflects the storage-triggered pipeline added in migrations `006` and `007`, the worker at `POST /api/rag/ingest-worker`, and the extraction fix for `unpdf` 2.2.3.

Markdown knowledge-base ingest is unchanged. This document is only about PDFs.

---

## What “handled” means

| Event | Immediate effect | When the chatbot changes |
|---|---|---|
| PDF uploaded to `portfolio-documents` | Trigger upserts a `documents` row and queues an ingest job | After the worker extracts, embeds, and publishes that generation |
| PDF replaced (new eTag, same path) | Trigger bumps `content_generation`, queues a new ingest job | After the new generation publishes; old chunks stay until purge |
| PDF deleted from Storage | Trigger tombstones the document; search stops matching it | Immediately for retrieval; chunk rows are deleted by a purge job shortly after |
| Permanent ingest failure | Job stays `failed` / `permanent` | Chatbot keeps previous published generation if one exists; otherwise nothing from that PDF |
| Vercel deploy | Ships worker and site code only | Does **not** apply SQL migrations |

Deploying the website does not run `supabase/migrations/*.sql`. Migrations must be applied explicitly to the database.

---

## Pieces involved

```mermaid
flowchart TD
  Upload["Upload / delete in portfolio-documents"]
  Trigger["rag_pdf_storage_trigger\non storage.objects"]
  Docs["documents row\ncontent_generation / searchable_generation"]
  Jobs["pdf_ingestion_jobs"]
  Wake["pg_net wake + pg_cron reconcile"]
  Worker["POST /api/rag/ingest-worker"]
  Extract["extractPdfPages\npdf-extract.ts"]
  Stage["pdf_chunk_staging"]
  Publish["Atomic publish of chunks"]
  Search["match_knowledge_chunks"]

  Upload --> Trigger
  Trigger --> Docs
  Trigger --> Jobs
  Trigger --> Wake
  Wake --> Worker
  Jobs --> Worker
  Worker --> Extract
  Extract --> Stage
  Stage --> Publish
  Publish --> Docs
  Docs --> Search
  Publish --> Search
```

| Piece | Role |
|---|---|
| Bucket `portfolio-documents` | Private Storage for original PDF bytes |
| Trigger `rag_pdf_storage_trigger` | After INSERT / UPDATE / DELETE on `storage.objects` |
| Function `rag_private.on_storage_object_change` | Creates or updates the document, queues jobs, wakes the worker |
| Table `pdf_ingestion_jobs` | Queue for `ingest`, `metadata`, and `purge` work |
| Table `pdf_chunk_staging` | Temporary chunk rows before publish |
| Function `reconcile_pdf_ingestion` | Cron every minute: expire leases, requeue retryable failures, insert missing jobs, wake worker |
| Route `POST /api/rag/ingest-worker` | Claims up to a few jobs and runs them |
| Library `src/lib/rag/pdf-jobs.ts` | Download, extract, embed, publish, purge |
| Library `src/lib/rag/pdf-extract.ts` | `unpdf` extraction and typed page normalization |
| Vault secrets | `pdf_ingest_worker_url`, `pdf_ingest_webhook_secret` |
| Env `PDF_INGEST_WEBHOOK_SECRET` | Same bearer secret on Vercel; constant-time compare in the worker |

Document key for a storage object named `CAM-PoEm.pdf`:

```text
pdf-object/CAM-PoEm.pdf
```

---

## Generations

Each PDF document has two generation numbers:

| Column | Meaning |
|---|---|
| `content_generation` | Current intended content version after the latest upload, replace, or delete bump |
| `searchable_generation` | The generation whose chunks are live in search, or `null` if nothing is published |

A PDF is searchable only when all of these hold:

- `documents.is_active = true`
- `documents.deleted_at IS NULL`
- `documents.ingest_status = 'completed'`
- `searchable_generation IS NOT NULL`
- `content_generation = searchable_generation`
- `knowledge_chunks.generation = searchable_generation`
- The Storage object still exists (not archived, not a delete marker)

Ingest and purge jobs are unique per `(document_id, content_generation, job_kind)`. A failed permanent ingest job for generation *N* blocks a second ingest job for that same generation until the row is requeued or a new generation is opened.

---

## Upload path

1. You upload a `.pdf` into bucket `portfolio-documents` (dashboard, API, or CLI that writes Storage).
2. The trigger accepts only names that look like safe PDF keys. Ordinary spaces are allowed in file and folder names. Names with `..`, a backslash, a leading `/`, a non-PDF extension, characters outside the allowlist, or a length above 1024 are ignored and produce no document and no job.
3. The trigger upserts `documents` with:
   - `document_key = 'pdf-object/' || object_name`
   - `source_kind = 'pdf'`
   - `is_active = true`
   - `deleted_at = null`
   - `ingest_status = 'pending'` on a first-content path
4. With an eTag present on first insert, it queues `job_kind = 'ingest'`, `job_purpose = 'embed'`, generation `1`.
5. On UPDATE with a new eTag, it increments `content_generation`, clears `searchable_generation`, sets `ingest_status = 'pending'`, and queues a new ingest job for the new generation.
6. Best-effort `pg_net.http_post` wakes `https://…/api/rag/ingest-worker` with the Vault bearer secret. If the wake fails, reconcile still runs every minute.

### Worker ingest steps

1. Claim one queued job (`claim_pdf_job`).
2. Download the Storage object to a temp file.
3. Extract pages with `extractPdfPages` (`unpdf` 2.2.3, `mergePages: false`).
4. Reject empty / too-short text, page-count limits, and character-count limits as permanent PDF failures.
5. Pack pages with the existing `packPdfPages` settings (same chunk size and overlap as before).
6. Embed with Gemini (`embedWithRetry`).
7. Stage chunks, then publish atomically for that document id and generation.
8. On success: `searchable_generation = content_generation`, `ingest_status = 'completed'`, job `succeeded`.

Partial chunks are not published. A failure before publish leaves `searchable_generation` unchanged.

---

## Text extraction (`unpdf` 2.2.3)

Installed package: `unpdf@2.2.3`.

```ts
extractText(data, { mergePages: false })
// → { totalPages: number; text: string[] }
```

Each array element is one page’s text. The array itself has no `.trim()`.

`normalizeExtractedPages` in `src/lib/rag/pdf-extract.ts` is the only bridge into chunking:

- Requires an object with `text: string[]` and matching `totalPages`.
- Page number is `index + 1` before filtering.
- `null` / `undefined` page values are skipped.
- Empty trimmed strings are skipped.
- Non-string page values throw `PdfExtractorContractError` with the type name only (never page contents).
- Corrupt or unreadable PDFs throw `PdfReadError`.

The failure `Extraction failed: text.trim is not a function` happened when older code treated `result.text` as a single string, wrapped the whole `string[]` as one “page”, and called `.trim()` on the array.

---

## Failure classification

`classifyIngestError` in `pdf-extract.ts` decides permanent vs retryable. `last_error` is shaped as:

```text
stage=<stage> class=<ErrorName>: <message>
```

| Kind | Permanent? | Notes |
|---|---|---|
| `PdfReadError` (corrupt / unreadable PDF) | Yes | Property of the file or extractor crash on that file |
| `PdfExtractorContractError`, `TypeError` | Yes | Message states it is a programming error, not a PDF property; permanent so jobs do not loop forever |
| Gemini 429 / `RESOURCE_EXHAUSTED`, 503 / `UNAVAILABLE` | No | Retryable with backoff |
| Network (`ECONNRESET`, `ETIMEDOUT`, `fetch failed`, …) | No | Retryable |
| Other unknown errors | No | Retryable until `max_attempts` (default 5) |
| Explicit short-text / page-limit / char-limit checks | Yes | Handled in the worker before classify |

Reconcile promotes retryable failures whose backoff has elapsed. It does **not** reopen permanent failures.

---

## Delete path

1. Delete the object from `portfolio-documents`.
2. Trigger sets:
   - `is_active = false`
   - `deleted_at = now()`
   - `searchable_generation = null`
   - `ingest_status = 'failed'`
   - `content_generation = content_generation + 1`
3. Queued ingest jobs for that document are cancelled.
4. If a previous `searchable_generation` existed, a `purge` job is queued for that generation.
5. Retrieval stops matching the PDF immediately (inactive document + missing Storage object + cleared searchable generation).
6. Worker runs `execute_pdf_purge`, which deletes `knowledge_chunks` and staging rows for that generation only.
7. The `documents` row remains as an inactive history record. It is not hard-deleted by the trigger.

Example from `CAM-PoEm.pdf`:

| After successful ingest | After Storage delete + purge |
|---|---|
| gen content=2, searchable=2, 122 chunks | inactive, deleted_at set, content=3, searchable=null, 0 chunks |
| ingest job generation 2 `succeeded` | purge job generation 2 `succeeded` |
| object present in bucket | no PDF left in the bucket |

---

## Requeue after a permanent failure

Migration `007` adds `public.requeue_pdf_failed_job(p_document_key text)`.

It updates the **existing** failed ingest job for the document’s current `content_generation` back to `queued`. It does not:

- create a second ingest job for that generation
- reopen a `succeeded` job
- change `content_generation`
- delete Storage or document rows

It refuses already-published generations (`searchable_generation = content_generation`) and non-permanent failures.

CLI:

```powershell
npm run rag:pdf -- requeue pdf-object/CAM-PoEm.pdf
```

Use requeue only when the worker code that would fix the failure is already deployed. Requeueing against a broken worker repeats the same permanent failure.

If the document was deleted and re-uploaded under the same path, the trigger opens a **new** generation and a new ingest job. That is a new lifecycle, not a requeue of the old generation.

---

## CLI commands that still matter

| Command | What it does |
|---|---|
| `npm run rag:pdf -- list` | Lists PDF document rows and generation / status |
| `npm run rag:pdf -- dry-run <file.pdf>` | Local extract only; no Supabase writes |
| `npm run rag:pdf -- requeue <document-key>` | Calls `requeue_pdf_failed_job` (needs migration 007) |
| `npm run rag:pdf -- process / reprocess <document-key>` | Local download + embed against the configured Supabase; bypasses the worker |
| `npm run rag:pdf -- metadata …` | Classification / metadata updates |
| `npm run rag:pdf -- delete <document-key>` | CLI delete path (Storage + document handling in the script) |

For normal portfolio use, dashboard upload into `portfolio-documents` is enough. Prefer the worker over local `process` unless you are debugging.

---

## Operations checklist

### First-time setup (already done for this project when working)

1. Apply migration `006` (trigger, jobs, reconcile, retrieval predicate).
2. Create private bucket `portfolio-documents` if missing.
3. Set Vercel env `PDF_INGEST_WEBHOOK_SECRET`.
4. Store Vault secrets `pdf_ingest_worker_url` and `pdf_ingest_webhook_secret` to match the live worker URL and secret.
5. Confirm cron `rag-pdf-reconcile` runs every minute.
6. Deploy a build that includes the ingest worker route.

### Applying a later SQL change

1. Apply the SQL file to the database yourself (SQL editor or a scripted `pg` client).
2. Deploy application code separately if the worker must change.
3. Only then run operational commands such as `requeue`.

This project’s hosted database does not maintain a `supabase_migrations.schema_migrations` history table for these files. Applying a `.sql` file means executing its statements, not relying on Vercel.

### Safe recovery when extraction code was wrong

1. Deploy the fixed worker (normalization in `pdf-extract.ts`).
2. Ensure migration `007` is applied.
3. If the failed generation was never published (`searchable_generation` null), requeue that generation.
4. Watch `list` / job status until `ingest_status = completed` and `searchable_generation = content_generation`.

Do not bump `content_generation` only to dodge a code bug when the current unpublished generation is still valid.

---

## Worked example: `CAM-PoEm.pdf`

| Step | What happened |
|---|---|
| First upload | Document `pdf-object/CAM-PoEm.pdf`, generation 1, ingest job claimed |
| First ingest | Permanent failure: `text.trim is not a function` (array treated as string) |
| Fix | `pdf-extract.ts` normalizes `text: string[]`; worker classifies extract errors; migration `007` adds requeue |
| Migration 007 | Applied to the database; job left failed until a later recovery or new upload |
| Delete + re-upload | Same storage path; document reactivated; new ingest job on generation 2 |
| Generation 2 success | 122 embedded chunks, pages 1–19, `searchable_generation = 2`, job succeeded |
| Delete from Storage | Tombstone, generation bumped to 3, purge job for generation 2 succeeded, 0 chunks left |

The old generation 1 failed job row can remain for history. It does not affect search once a later generation published or the document is inactive.

---

## Search and citations

- PDF chunks enter the same `knowledge_chunks` table as Markdown.
- `match_knowledge_chunks` uses a PDF-specific predicate (generation + live Storage object). Markdown predicates stay as they were.
- PDF citations are title + page label. `href` stays null; signed Storage URLs are not used by the chat UI.

---

## Risks and constraints worth remembering

- Ordinary spaces in file and folder names are kept in `storage_path_key` and in the `pdf-object/` document key. `..`, backslashes, and a leading `/` are still rejected.
- Very long or unusual filenames can fail Storage’s own key validation before the trigger runs.
- `page_count` on the document row may stay null after a worker ingest; page ranges live on the chunks.
- Worker success does not clear historical `last_error` text on the job row.
- Local `process` / `reprocess` talk to whatever Supabase credentials are in `.env.local`. Do not use them as a casual production recovery path without intending a live Gemini + database write.
- Integration tests that hit a real database must not point at production; they are gated and refuse production URLs.

---

## Source map

| Concern | Primary files |
|---|---|
| Trigger and reconcile | `supabase/migrations/006_pdf_storage_ingestion.sql` |
| Spaces in PDF object names | `supabase/migrations/008_allow_spaces_in_pdf_storage_names.sql` |
| Object-name predicate | `src/lib/rag/pdf-object-name.ts` |
| Requeue RPC | `supabase/migrations/007_requeue_pdf_failed_job.sql` |
| Worker HTTP entry | `src/pages/api/rag/ingest-worker.ts` |
| Job processing | `src/lib/rag/pdf-jobs.ts` |
| Extraction / normalize / classify | `src/lib/rag/pdf-extract.ts` |
| Page packing / chunk size | `src/lib/rag/chunking.ts` |
| CLI | `scripts/ingest-pdf.ts` |
| Extraction regression tests | `tests/rag/pdf-extract.test.ts` |
| Lifecycle unit tests | `tests/rag/pdf-ingestion.test.ts` |
| PDF object-name tests | `tests/rag/pdf-object-name.test.ts` |
