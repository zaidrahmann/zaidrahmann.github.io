# Portfolio RAG system guide

This document describes the retrieval-augmented generation (RAG) system as it is implemented in this repository. It was written by reading the TypeScript pipeline, the SQL migrations, the CLI scripts, the chat endpoint, and the knowledge-base files. Where `README.md` describes a behavior the code does not implement, this guide says so.

It does not describe a generic RAG textbook architecture. Every path, function, table, and command below is one that exists in this project.

Nothing in this guide is applied automatically for Markdown. Editing a Markdown file or deploying the website does not change what the chatbot can say until ingest has written rows into PostgreSQL. PDFs in the private Storage bucket are different: upload and delete are handled by a database trigger and a worker. See `docs/PDF_STORAGE_INGESTION.md`.

---

## Read this before changing anything

These are the behaviors that are easiest to get wrong if you trust the README alone.

1. **The website and the chatbot do not read the same thing at request time.** The portfolio pages render `src/data/`. The chatbot reads only rows in `knowledge_chunks`. A change to `src/data/` appears on the website after the next build. It appears in the chatbot only after a Markdown file under `knowledge-base/` has changed and `npm run rag:ingest` has embedded that file.

2. **`npm run rag:sync-knowledge` does not generate the knowledge base.** It patches front matter on files whose paths it can predict. It never writes body text. It never creates a missing file. For most projects, two of the three experience entries, and three of the four research themes, the path it predicts does not match the file that actually exists, so those files are left untouched and reported as missing.

3. **Running sync will rewrite publication titles in front matter.** For each `publications/<id>.md` it sets `title` to the first 80 characters of the title in `src/data/publications.ts`, plus `...` when the title is longer. The current files use short titles such as `CAM-PoEm`. The body is not rewritten. Because the file bytes change, the next ingest treats the file as changed and calls Gemini again.

4. **The chatbot does not notice new, renamed, or deleted Markdown until ingest runs.** Discovery happens inside `discoverMarkdownFiles()` at the start of that command. There is no file watcher. Production Vercel builds run ingest automatically via `npm run vercel-build`. Preview deployments and local `npm run build` do not.

5. **Deleting a Markdown file leaves its chunks searchable until you ingest with `--prune`.** `--prune` deletes `documents` rows with `source_kind = 'markdown'` whose `document_key` is no longer a file. Chunks disappear because of `ON DELETE CASCADE`. PDFs are not pruned. Storage objects are not touched by prune.

6. **PDF ingest is storage-triggered.** Dropping a PDF into `portfolio-documents` queues an ingest job; deleting it tombstones the document and purges chunks. The older CLI-only status bug (`uploaded`) is obsolete for the Storage path. Full lifecycle: `docs/PDF_STORAGE_INGESTION.md`.

7. **`npm run rag:reembed` does not re-embed anything.** `scripts/reembed.ts` prints a warning and exits 0. The `activate_new_space` function it mentions does not exist in the migrations. Ingest skips a file when the SHA-256 of the file bytes matches `documents.active_content_hash`. It does not compare the embedding model. Changing `GEMINI_EMBEDDING_MODEL` therefore does not rebuild unchanged documents, and `replace_document_chunks` rejects a model name that differs from the single `embedding_spaces` row.

8. **Evidence class is stored on the document and is not given to the model as a field.** `match_knowledge_chunks` does not return `evidence_class`. `buildUserPrompt()` does not include it. The model sees an evidence class only when that wording is inside the chunk text itself. The body of the current Markdown files does include lines such as `**Evidence class:** in-progress`.

9. **Citation links are a hardcoded map, not the `href` in front matter.** `TRUSTED_HREFS` in `src/lib/rag/retrieval.ts` is the only source of `sources[].href`. `getSignedUrl()` in `src/lib/rag/pdf.ts` is never called. PDF citations are text labels with a page number and `href: null`.

10. **A failed reprocess does not hide the previous successful chunks.** Search filters on `is_active`, the embedding model, 768 dimensions, and `documents.active_content_hash IS NOT NULL`. It does not filter on `ingest_status`. `mark_document_failed` sets the status to `failed` and leaves the hash and the chunks in place.

11. **There is no keyword fallback.** Every question is embedded with Gemini before PostgreSQL is searched. If the embedding API is unavailable, previously indexed documents stay in the database and the chatbot still cannot search them.

12. **Turnstile is configured and unused.** `getRagConfig()` reads `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`. No route checks a Turnstile token.

---

## Part 1 — Architecture

### What problem this system solves

A visitor opens the portfolio, types a question into the chat panel, and receives a short answer with source labels. The answer is supposed to be grounded in text that was prepared earlier: Markdown under `knowledge-base/`, and optionally PDF text extracted into the same chunk table.

The expensive and fuzzy step — turning text into vectors, and turning a question plus passages into prose — is done by Google's Gemini API. The durable memory is Supabase: Postgres for rows and vectors, and a private Storage bucket for original PDF bytes. The Astro site itself stays static except for one route, `POST /api/chat`.

### The two pipelines

There are two separate pipelines that share a database and a Gemini key.

**Indexing pipeline (you run this on your machine).** A script reads a file, splits it into chunks, asks Gemini for one 768-number vector per chunk, and asks Postgres to replace that document's chunks in one transaction. Visitors are not involved. Deploying the website does not run this pipeline.

**Question pipeline (Vercel runs this per question).** The browser posts the question to `/api/chat`. The server checks a rate limit, embeds the question, asks Postgres for nearby chunks, and, if any remain, asks Gemini to write an answer from those chunks. The server then throws away the model's ideas about URLs and builds the source list from the database rows.

```mermaid
flowchart LR
  subgraph site [Static portfolio]
    Data["src/data/*.ts"]
    Pages["Astro pages"]
    Widget["ChatWidget.astro"]
    Data --> Pages
    Pages --> Widget
  end

  subgraph index [Indexing, local only]
    Sync["sync-knowledge.ts"]
    KB["knowledge-base/*.md"]
    Ingest["ingest-knowledge.ts"]
    PdfCli["ingest-pdf.ts"]
    Chunk["chunking.ts"]
    Embed["embeddings.ts"]
    Data -.-> Sync
    Sync -.-> KB
    KB --> Ingest
    PdfCli --> Chunk
    Ingest --> Chunk
    Chunk --> Embed
  end

  subgraph google [Google Gemini]
    EmbModel["gemini-embedding-001"]
    GenModel["gemini-3.5-flash-lite"]
  end

  subgraph supa [Supabase]
    Storage["Storage bucket portfolio-documents"]
    Docs["documents"]
    Chunks["knowledge_chunks vector 768"]
    SearchFn["match_knowledge_chunks"]
    RateFn["consume_rate_limit"]
  end

  subgraph ask [Question, Vercel]
    Api["POST /api/chat"]
    Retrieve["retrieval.ts"]
    Generate["generation.ts"]
  end

  Widget -->|"JSON question"| Api
  Api --> RateFn
  Api --> Retrieve
  Retrieve --> EmbModel
  Retrieve --> SearchFn
  SearchFn --> Chunks
  Api --> Generate
  Generate --> GenModel
  Api -->|"answer + sources"| Widget

  PdfCli --> Storage
  Embed --> EmbModel
  Ingest --> Docs
  Ingest --> Chunks
  PdfCli --> Docs
  PdfCli --> Chunks
```

```mermaid
flowchart TD
  A["Edit src/data or write knowledge-base Markdown"] --> B{"Did a Markdown file's bytes change?"}
  B -->|No| Z["Chatbot answers from existing chunks"]
  B -->|Yes, after you run ingest| C["SHA-256 of the whole file"]
  C --> D{"Hash equals documents.active_content_hash?"}
  D -->|Yes| Z
  D -->|No| E["chunkMarkdown or packPdfPages"]
  E --> F["countTokens then embedContent RETRIEVAL_DOCUMENT"]
  F --> G["replace_document_chunks: delete old active chunks, insert new ones, store new hash"]
  G --> H["Chunks are searchable immediately. No redeploy required."]

  Q["Visitor submits a question"] --> R["Validate length and JSON"]
  R --> S["consume_rate_limit"]
  S --> T["Embed question RETRIEVAL_QUERY"]
  T --> U["match_knowledge_chunks cosine distance"]
  U --> V["Threshold, duplicate hash, max 3 per document, 5 chunks, 12000 characters"]
  V --> W{"Any chunk left?"}
  W -->|No| X["Fixed abstention sentence. Gemini is not called to write it."]
  W -->|Yes| Y["Gemini JSON answer from those passages"]
  Y --> AA["Citations built from chunk rows and TRUSTED_HREFS"]
```

### Component reference

| Component | What it does | Why it exists | Data in | Data out | Where it lives | Who depends on it |
|---|---|---|---|---|---|---|
| Astro portfolio | Renders the public site from TypeScript data at build time. | The site is the public record visitors browse. | `src/data/*.ts`, layouts, components | Static HTML | `src/pages/`, `src/components/`, `src/data/`, `astro.config.mjs` | The chat widget is mounted by `BaseLayout.astro`. The site does not read Supabase. |
| Chat widget | Collects a question and renders the answer and source list. | The only visitor-facing RAG interface. | Question string, then `ChatResponse` JSON | `POST /api/chat` with `{ question }` | `src/components/chatbot/ChatWidget.astro`, `src/components/chatbot/render.ts` | Depends on `/api/chat`. Sends no category, no history, and no credentials. |
| Astro API route | Validates, rate-limits, retrieves, generates, and returns a safe error. | Secrets must stay on the server. This is the only on-demand route (`prerender = false`). | HTTP POST JSON | `ChatResponse` or `{ error, request_id }` | `src/pages/api/chat.ts` | Widget. Uses config, Supabase, retrieval, generation, validation, logging. |
| Gemini embedding model | Turns text into 768 numbers. | Shared geometry for documents and questions. | Chunk text or the question, plus a task type | `embeddings[0].values` | Called from `src/lib/rag/embeddings.ts` via `@google/genai` | Ingest, PDF process, retrieval, evaluation. |
| Gemini generation model | Writes the answer JSON. | Prose is not stored in the database. | System prompt, passages, question | JSON text | `src/lib/rag/generation.ts`, `src/lib/rag/prompts.ts` | Only `/api/chat` and `scripts/evaluate.ts`. |
| Supabase client | Server-side Postgres and Storage access with the secret key. | The browser must not hold that key. | URL + secret key | A service-role client | `src/lib/supabase/client.ts` | API route and every script except the chunk unit tests. |
| PostgreSQL | Stores documents, chunks, the embedding-space row, and rate-limit buckets. | Durable, queryable memory. | Rows and RPC arguments | Rows and RPC results | Hosted by Supabase; schema in `supabase/migrations/` | Every live RAG command. |
| pgvector | Stores `vector(768)` and computes cosine distance with `<=>`. | Similarity search inside Postgres. | A query vector | An ordered set of chunk rows | Enabled by `001_enable_pgvector.sql`; used by `004_create_similarity_search.sql` | `match_knowledge_chunks`. |
| Supabase Storage | Holds the original PDF bytes. | The database stores extracted text, not the file. | PDF bytes at `documents/<uuid>/<filename>` | The same bytes on download | Bucket name `portfolio-documents`, used only by `src/lib/rag/pdf.ts` and `scripts/ingest-pdf.ts` | PDF process and delete. Markdown never uses it. |
| Markdown knowledge base | Hand-written prose plus YAML front matter. | The text the chatbot can quote for portfolio facts. | You, and a partial front-matter patch from sync | Files on disk | `knowledge-base/**/*.md` | `ingest-knowledge.ts`. |
| PDF scripts | Upload, extract, chunk, embed, list, delete. | Papers that are not rewritten as Markdown. | A local PDF path or a document key | Storage objects and the same chunk table | `scripts/ingest-pdf.ts`, `src/lib/rag/pdf.ts` | Storage, Postgres, Gemini. |
| Chunking | Splits text into records with a heading or page range. | Embedding models have a token limit, and retrieval should return a passage rather than a whole CV. | Markdown or PDF page text | `ChunkInput[]` | `src/lib/rag/chunking.ts` | Ingest and PDF process. Not used at question time. |
| Embedding pipeline | Counts tokens, calls Gemini, checks 768 dimensions, L2-normalizes. | Bad vectors must never be stored. | Chunk or question text | `number[768]` | `src/lib/rag/embeddings.ts` | Ingest, PDF, retrieval. |
| Retrieval pipeline | Embeds the question and filters SQL candidates. | The generator must see a small, diverse set of passages. | Question string | `RetrievalResult` | `src/lib/rag/retrieval.ts` | `/api/chat`, evaluation. |
| Generation pipeline | Calls Gemini or returns a fixed abstention. | Turns passages into a visitor-facing answer. | Question + chunks | `ModelAnswer` | `src/lib/rag/generation.ts` | `/api/chat`, evaluation. |
| Evaluation script | Runs labeled questions through retrieve and generate. | A way to measure retrieval hits and keyword overlap. | `tests/evaluation/questions.json` | Console report and `tests/evaluation/report-YYYY-MM-DD.json` | `scripts/evaluate.ts` | Same stack as the live endpoint. It does not prove factual correctness. |
| Rate limiter | Two counters in one transaction. | Caps visitor traffic and the daily Gemini bill. | Hashed visitor key and limits | `allowed` plus a reason | `005_create_rate_limits.sql`, called from `chat.ts` | Only the chat endpoint. Ingest is not rate-limited by this table. |
| Config | Reads environment variables at call time. | Model names and limits stay out of the client bundle. | `process.env` and, locally, `.env.local` | `RagConfig` | `src/lib/rag/config.ts` | Every server and script entry point. |
| Logging | One JSON line per request. | Operations without storing the question. | Durations, chunk count, error category | stdout / Vercel logs | `src/lib/rag/logging.ts` | The API route and a few ingest warnings. |

### How a question crosses the boundary

`ChatWidget.astro` submits with `fetch("/api/chat")`. The body is only `{ question: text }`. There is no conversation id. Each question is independent. `render.ts` mounts the answer with `createElement` and `textContent`, so model HTML is not injected. A source becomes a link only when `sources[].href` passes `isSafeHttpUrl()`.

`src/pages/api/chat.ts` is the only route with `export const prerender = false`. `astro.config.mjs` keeps the default static output and uses the Vercel adapter so that one route can run on the server. `vercel.json` only sets the framework and build command. The build command is `npm run build`. It does not ingest.

---

## Part 2 — Where the knowledge comes from

### The sources that can actually enter the index

| Source | Enters the chatbot? | How |
|---|---|---|
| `knowledge-base/**/*.md` | Yes, after a successful ingest of that file. | `discoverMarkdownFiles()` walks every `.md` file. The document key is the path relative to `knowledge-base/`, with forward slashes. Example: `publications/cam-poem.md`. |
| A PDF uploaded through `scripts/ingest-pdf.ts` | Yes, after `process` or `reprocess` succeeds. | Document key is `pdf/<uuid>/<filename>`, assigned once at upload. |
| `src/data/*.ts` | Only indirectly, and only for the website plus a partial front-matter sync. | Ingest never imports `src/data/`. |
| `src/data/news.ts` | No. | No knowledge-base file and no ingest path. |
| The CV helper `src/lib/cv.ts` | No, unless the same facts are written into a Markdown file. | |
| Front-matter field `document_key` inside a Markdown file | No. | `chunkMarkdown()` is passed the path key by the script. The field inside the file is documentation. |
| The visitor's question | No. It is not written to a table. | It is sent to Gemini for that request and then discarded. |
| Text inside a retrieved chunk that looks like an instruction | It can be retrieved as data. The prompt tells the model to ignore instructions found there. | There is no separate sanitizer that strips commands from chunk text. |

There is no web crawler, no admin upload form, and no endpoint that accepts a document from the browser.

### Which source is authoritative

Use this split, because the README's sentence "generated from `src/data/` (never drifts)" does not match the scripts.

| Question | Authoritative place |
|---|---|
| What does the public website show? | `src/data/`. |
| What may the chatbot say? | The chunk rows produced from `knowledge-base/` and from processed PDFs. |
| What is the prose of a knowledge file? | The Markdown body. Sync does not rewrite it. |
| What are `category`, `evidence_class`, `record_id`, and `href` on a file sync can find? | Sync will overwrite those front-matter fields from `src/data/` the next time it is run. |
| What URL does a citation use? | `TRUSTED_HREFS` in `retrieval.ts`, which is a third copy. It is not read from `src/data` and not read from front matter at request time. |

`canonical_source` in front matter is a label for humans. No function reads it to decide which text wins.

### Relationship between `src/data/` and `knowledge-base/`

`scripts/sync-knowledge.ts` builds a list of expected paths and, for each path that exists, copies a few expected strings into the YAML header. `scripts/check-knowledge.ts` checks a smaller set and exits 1 on mismatch. Neither script is wired into `npm test` or the Vercel build.

**If you modify a publication in `src/data/publications.ts`:**

- The website changes on the next build.
- The knowledge-base body does not change.
- Sync, if you run it, updates front matter of `knowledge-base/publications/<id>.md` because those paths match `<id>.md`.
- The chatbot keeps the old chunks until you run `npm run rag:ingest` and the file hash differs.

**Production Vercel deploys run ingest automatically.** When `VERCEL_ENV=production`, the `npm run vercel-build` wrapper runs `npm run rag:ingest -- --prune` after a successful `astro build`. Unchanged files are skipped. If any file fails, the deployment fails and the previous knowledge-base chunks stay in Supabase. Preview deployments and local `npm run build` never ingest.

For local changes, or to sync front matter before an automated deploy picks up new files, you still run the commands manually:

```bash
npm run rag:sync-knowledge
npm run rag:check-knowledge
npm run rag:ingest
```

`rag:check-knowledge` is not a prerequisite inside `rag:ingest`. Ingest will index a Markdown file even if check would fail.

**If you edit a Markdown body by hand:** the next ingest embeds your text. Sync will not put the old body back. Sync can still replace front-matter fields on the next sync, for files it knows how to find. A front-matter-only change is enough to change the file hash and force a re-embed.

**If you edit a Markdown file that sync cannot find:** your edit is safe from sync, and it is invisible to the chatbot until ingest. Files in that category today:

| Real file | Path sync looks for | Result |
|---|---|---|
| `experience/cuet.md` | `experience/chittagong-university-of-engineering-and-technology.md` | Sync prints MISSING and does not touch `cuet.md`. |
| `experience/sj-innovation.md` | `experience/sj-innovation-llc.md` | Same. |
| `experience/sysonex.md` | `experience/sysonex.md` | Found. Front matter is updated only if a managed field differs. |
| `projects/cam-poem-project.md` | `projects/cam-poem.md` | Missing. |
| `projects/skill-gap-framework.md` | `projects/skill-gap-framework-for-computing-education.md` | Missing. |
| `projects/federated-feature-envy.md` | `projects/federated-detection-of-feature-envy.md` | Missing. |
| `projects/cloud-xr.md` | `projects/predictive-resource-adaptation-for-cloud-a.md` (title slug cut at 40 characters) | Missing. |
| `projects/llm-systems.md` | `projects/llm-systems-for-enterprise-risk-management.md` | Missing. |
| `projects/documind-rag.md`, `projects/fithoba.md` | The same names | Found. |
| `research/efficient-ai-systems.md` | `research/efficient-and-reliable-ai-systems.md` | Missing. |
| `research/distributed-cloud.md` | `research/distributed-systems-and-cloud-computing.md` | Missing. |
| `research/federated-learning.md` | `research/privacy-preserving-and-federated-learning.md` | Missing. |
| `research/medical-image-analysis.md` | The same name | Found. Sync does not set this file's title or `record_id`. |
| `skills.md`, `research-interests.md`, `research/research-proposal.md` | Not in the sync list at all | Never patched. |

`check-knowledge.ts` has a hardcoded experience map that points at the long slugs (`sj-innovation-llc`, the full CUET slug), not at `sj-innovation.md` or `cuet.md`. It also does not check projects, research files, `skills.md`, or `profile.md`. Its title check returns immediately without recording an error, and the publication loop never asks it to check titles. A green check does not mean every Markdown file matches `src/data/`.

**Change detection** is a SHA-256 of the entire file contents, UTF-8, in `hashContent()` (`src/lib/rag/chunking.ts`). Ingest compares it to `documents.active_content_hash`. Equality skips the file before any Gemini call. Inequality re-chunks and re-embeds the whole document. There is no per-chunk skip. Chunk-level hashes are stored, but nothing consults them to avoid an embedding call.

**Rename:** the new path is a new `document_key`. Ingest inserts a new document. The old key remains searchable until `npm run rag:ingest -- --prune`.

**Delete:** removing the file does nothing to Postgres until the same `--prune` flag. Prune loads every `source_kind = 'markdown'` row and deletes those whose key is not in the current file list.

**New files:** the next ingest walks the directory again. A new `.md` file has no row, so `active_content_hash` is treated as missing, and the file is processed. Dropping a file into the folder does not index it by itself.

**PDF identity** is not the filename alone. Two uploads of the same bytes get two UUIDs and two document keys. See Part 7.

---

## Part 3 — Chunking

### What a chunk is

A chunk is one row in `knowledge_chunks`: a piece of source text, plus the document key, title, category, heading or page range, a content hash, and a vector. Retrieval returns these pieces. The generator never sees the original file, only the chunk strings that survived filtering.

Whole-document embeddings are a poor fit here for three practical reasons.

- `gemini-embedding-001` is called with a hard ceiling of 2048 tokens in this codebase (`chunkHardTokenLimit`). A long paper does not fit in one request.
- A visitor question is usually about one fact. A vector of an entire CV is pulled toward every topic in the CV, so the match is vague.
- Citations need a heading or a page. That metadata is attached per piece.

Chunking is a lossy packing step. It is not summarization. The words in a chunk are copied from the source, then sometimes prefixed with overlap from the previous piece.

### When it happens

| Event | Chunks? |
|---|---|
| Saving a Markdown file | No. |
| `npm run rag:sync-knowledge` | No. |
| `npm run rag:ingest:dry` | Yes, in memory only, to print an estimate. No API, no writes. |
| `npm run rag:ingest` | Yes, for every file whose hash differs. |
| PDF `upload` | No. |
| PDF `dry-run` | No. It extracts text and estimates tokens for the whole extract. |
| PDF `process` / `reprocess` | Yes, via `packPdfPages()`. |
| A visitor question | No. Retrieval reads chunks that were stored earlier. |

Re-chunking happens when that document is processed again: the file hash changed, the PDF is reprocessed, or a first process never completed. There is no `--force` flag on Markdown ingest. Touching the file, or clearing `active_content_hash` in the database, is what makes ingest redo the work.

The original Markdown file stays on disk. The original PDF stays in Storage. Chunk text is a derivative. Deleting chunks does not delete the Markdown file. Deleting a PDF document through the CLI deletes the storage object and, by foreign key, the chunks.

### The functions

| Function | File | Role |
|---|---|---|
| `estimateTokens` | `chunking.ts` | `Math.ceil(text.length / 3)`. Used for packing decisions only. |
| `extractUnits` | `chunking.ts` | Turns the Markdown body into headings, paragraphs, code blocks, and tables. |
| `packChunks` | `chunking.ts` | Packs those units into `ChunkInput` records. |
| `chunkMarkdown` | `chunking.ts` | Front matter, then `extractUnits`, then `packChunks`. |
| `packPdfPages` | `chunking.ts` | Packs PDF page strings. No heading detection. |
| `resplitChunk` | `ingestion.ts` | Used only after Gemini's `countTokens` says a Markdown chunk is over 1800 tokens. Packs again at 60% of the target and 30 overlap tokens. |

`chunkCountTokensMax` (1800) and `chunkHardTokenLimit` (2048) are constants in `getRagConfig()`. They are not environment variables. `CHUNK_TARGET_TOKENS` and `CHUNK_OVERLAP_TOKENS` are environment variables and default to 400 and 60. The commented lines in `.env.example` match those defaults. This guide's numbers are the defaults. If `.env.local` or Vercel sets the two chunk variables, packing uses those values instead. The 1800 and 2048 ceilings stay.

### Token estimate versus Gemini's tokenizer

`chars / 3` is a deliberate overestimate for English. A more typical ratio is about 4 characters per token, so a chunk that this function calls "400 tokens" is often closer to 300 real tokens. The unit tests lock this in: 9 characters estimate as 3, 10 characters estimate as 4.

Gemini's tokenizer is not used to decide where to split. It is used later, once per embedding request, inside `embedWithTokenCheck()`. That call costs quota. The code comment in `embeddings.ts` states that `countTokens` uses the same free-tier quota as `embedContent`.

If the real count is above 1800, Markdown ingest tries `resplitChunk()`. PDF processing does not. It lets the exception escape. The 2048 check sits after the 1800 check, so with the current constants a chunk that passes 1800 never reaches the 2048 branch.

### How Markdown is split

`parseFrontMatter()` takes a leading `---` block. Keys and values are split on the first colon. Matching quotes around a value are removed. The front matter becomes metadata, not chunk text. If the `---` block is missing, the whole file is the body and the title falls back to the document key, the category to `general`, and the evidence class to `published`.

`extractUnits()` walks lines:

- A fence that starts with `` ``` `` starts a code unit. The fence and the following lines stay together until a later line that is only a fence. Code is one unit, not a set of paragraphs.
- A line whose trimmed text matches `\|.+\|` is a table line. Consecutive table lines are one unit. A separator row such as `| --- | --- |` matches and stays inside the table.
- A line matching `^(#{1,6})\s+(.+)$` is a heading. The hashes are discarded. The heading text is stored on the unit. Only ATX headings (`# Title`) are recognized. An underlined setext heading is an ordinary paragraph.
- A blank line or a line that starts with `<!--` flushes the current paragraph. The comment line itself is dropped. A comment that spans multiple lines is only partly dropped, because only lines that start with `<!--` are special.
- Every other line, including `- ` list items and numbered lists, is paragraph text. The `list_item` unit type is declared and never created. List items with no blank line between them become one paragraph joined by newlines. A blank line starts a new paragraph.
- There is no special case for bold text, links, or images.

`packChunks()` then walks units with this state: the current heading, an array of part strings, an estimated token sum, and an overlap string carried from the previous emit.

- A heading updates `activeHeading` and is not added to the chunk body. It does not close the current chunk. The heading text is absent from `content` unless a later oversized-unit path writes it back as a `[Heading]` prefix.
- A unit whose own estimate is above `targetTokens` first emits whatever is already buffered, then `addLargeUnit()`.
- Otherwise, if adding the unit would push the estimate over the target and the buffer is non-empty, the buffer is emitted and the unit starts the next buffer.
- A unit that fits is appended. Parts are later joined with a blank line (`\n\n`).

`addLargeUnit()` splits on newline boundaries only. It never splits a line. A paragraph that is one long line and already over the target is kept whole, even though its estimate is over 400. Each emitted piece of a large unit is prefixed with `[Heading]\n\n` when a heading is active. That prefix is the only time the heading string is copied into `content`.

When a chunk is emitted:

1. The body is `currentParts` joined by blank lines.
2. If overlap text exists, the stored content is `overlapText + blank line + body`.
3. `chunk_index` is the number of chunks already emitted, starting at 0.
4. `heading` is whatever `activeHeading` is at emit time, which may already be a later section. See the measured example.
5. `page_start` and `page_end` are null.
6. `metadata` is `{}`.
7. `content_hash` is SHA-256 of the full stored content, including the overlap prefix.
8. Overlap for the next chunk is the last `overlapTokens * 3` characters of the body only, not of the content that already included the previous overlap. At the defaults that is the last 180 characters. If the body is shorter than 180 characters, the entire body becomes the next overlap. The slice is raw characters. It does not snap to a word, a sentence, or a paragraph. It can start in the middle of a word.

Overlap is applied at emit time, after the budget check. The next chunk's token estimate does not include the prefix it is about to receive. A packed chunk can therefore measure above 400 even when every packing decision respected 400. The overlap does not stack: each overlap is taken from the new body, so chunk 3 does not contain chunk 1's tail.

Empty buffers are not emitted. A heading with no following text produces no heading-only chunk. The unit tests cover that.

### Measured example

The following output is from calling `chunkMarkdown()` with `{ targetTokens: 400, overlapTokens: 60 }` on a synthetic document titled "Introduction to Distributed Systems" with three `##` sections and long single-line paragraphs. It is the function's real output, abbreviated. It is not a document in the knowledge base.

What the run showed:

| Index | `heading` stored on the chunk | Estimated tokens (`chars/3`) | What the content actually is |
|---|---|---|---|
| 0 | `What is a distributed system?` | 325 | The introductory paragraph that sits under the H1, before section 1. The H1 text is not in the content. The heading field is already section 1, because that heading was seen before the next oversized paragraph forced an emit. |
| 1 | `What is a distributed system?` | 572 | Last 180 characters of chunk 0's body, then `[What is a distributed system?]`, then the whole first section paragraph. That paragraph was one line over the target, so it was not split. |
| 2 | `Communication and coordination` | 429 | Tail of the previous body, then the second paragraph of section 1. The heading field has already moved to section 2. |
| 3 | `Communication and coordination` | 516 | Overlap tail, `[Communication and coordination]`, then the long first paragraph of section 2. |
| 4 | `Fault tolerance` | 418 | Overlap tail, then the second paragraph of section 2. Heading field is already section 3. |
| 5 | `Fault tolerance` | 527 | Overlap tail, `[Fault tolerance]`, then the long first paragraph of section 3. |
| 6 | `Fault tolerance` | 361 | Overlap tail, then the closing paragraph. |

The overlap strings from that run start mid-word, for example `ism, a constraint, and a consequence...` cut from `mechanism`. That is the character slice, not a repeated paragraph and not a token window.

Shared metadata on every chunk from that call:

```text
document_key: research/distributed-systems-demo.md
title: Introduction to Distributed Systems
category: research
source_kind: markdown
evidence_class: interest
page_start: null
page_end: null
metadata: {}
chunk_index: 0..6
content_hash: sha256 of that chunk's full content
```

A short document whose paragraphs all fit under 400 estimated tokens becomes one chunk. Its `heading` is the last heading encountered anywhere in the file, and earlier headings do not appear in the text. That follows from the same rule: headings do not close a chunk and do not enter `content`.

### Tables, code, and the token ceiling

A table or code block under the target is one part and will not be split. A table or code block over the target goes through `addLargeUnit()` and can be cut between lines. A row or a line of code can end up in the next chunk. The overlap slice can also cut into a row or a statement.

If Gemini later counts more than 1800 tokens, `resplitChunk()` runs `extractUnits()` on the chunk text and packs at target 240 with overlap 30. A single line that is still over the limit is not split by that second pass either, because the rule is still "split on newlines." The inner `embedWithRetry()` is not wrapped in the `TokenLimitError` handler. A line that remains over 1800 real tokens fails the document. `replace_document_chunks` is not called, so a previous successful version of that document stays as it was. For a brand-new Markdown document, `mark_document_failed` updates zero rows, because the document row is created only inside `replace_document_chunks`.

### How PDF pages are packed

`packPdfPages()` does not look for headings. `heading` is always null. It walks `PdfPage` objects:

- Empty page text is skipped.
- If the page's estimate fits in the current buffer, the whole page text is appended and `page_end` becomes that page number.
- If it does not fit and the buffer is non-empty, the buffer is emitted and `page_start` becomes the new page.
- If one page's estimate exceeds the target, that page is split on newline boundaries with the same "do not split a single line" rule.

Overlap is the same 180-character suffix of the body. The overlapped text is not given its own page number. `page_start` / `page_end` describe the pages added in that chunk, so a citation can point at the new page while the first 180 characters came from the previous page.

`page_start` is initialized to 1 and is updated when a chunk boundary falls on a page. If the first page with text is not page 1, the first chunk can still record `page_start: 1` until a later boundary sets it. Empty pages removed before packing make this more likely.

Page numbers themselves come from `extractPdfPages()` in `pdf.ts`. That function depends on `unpdf`. The code treats `result.text` as one string and splits on form-feed characters (`\f`). If the extractor returns a single string with no form feeds, every extracted character is page 1. Per-page citations are only as good as that split.

### Trade-offs of 400, 60, chars/3, and 1800

- **400 estimated tokens** keeps a passage about one or two paragraphs, which is a good size for a biography or a paper summary. It also means a section heading is easy to separate from the paragraph it labels, which is exactly the heading bug above: small sections share a chunk, and the stored heading is the latest one. Raising the target makes that worse. Lowering it creates more Gemini calls and more overlap duplication.
- **60 overlap tokens, implemented as 180 characters,** exists so a sentence cut by a boundary still appears in the next chunk. The implementation does not align to sentences, so the duplicated text is often an unreadable fragment. Those fragments are embedded and can match a query on their own. They also inflate every chunk past the budget the packer thought it used.
- **chars/3** avoids calling Gemini during packing and tends to undershoot the real 2048 limit. The cost is more, smaller chunks and more embedding requests than a true tokenizer would produce.
- **1800 as a pre-embed ceiling** leaves margin under 2048 for tokenizer disagreement. It does not repair the single-line case. It runs at ingest time, twice per chunk in the happy path (`countTokens` and `embedContent`), not at question time except for the one question string.

---

## Part 4 — Embeddings

### What an embedding is

An embedding is a list of numbers that a model produces from a piece of text. In this project the list length is 768. The model was trained so that texts which play a similar role in similar contexts land near each other. "Dice score on Kvasir-SEG" and "segmentation accuracy on polyp images" do not share many words, but the training signal placed those phrases in nearby directions. "BRAC University" and "Kvasir-SEG" were not given that pressure, so their directions differ.

The numbers are not a compressed copy you can decode back into the sentence. They are coordinates. Two coordinates are "close" when the angle between them is small.

### Why 768 dimensions

`gemini-embedding-001` can emit vectors of different lengths. This repository asks for 768 (`outputDimensionality: config.embeddingDimensions`) and refuses any other value: `getRagConfig()` throws if `GEMINI_EMBEDDING_DIMENSIONS` is not 768. The Postgres column is `vector(768)`. The search function's argument is `vector(768)`. A 768-dimensional point is one location in a space with 768 axes. Cosine similarity compares the direction of two such points. It is defined only when both points have the same number of axes. A 768-dimensional question cannot be compared with a 3072-dimensional document row. Postgres would reject the cast, and the geometry would be meaningless even if it did not.

768 is a truncated version of this model's longer representation. Google's embedding API normalizes the full 3072-dimensional vector. A shorter vector is not unit length when it arrives. This code always normalizes it. That is what `verifyAndNormalize()` does, and the comment in `embeddings.ts` states why: dimensions below 3072 need caller-side normalization.

### The two task types

`embedContent` is called with `taskType`:

- `RETRIEVAL_DOCUMENT` for every stored chunk (`ingestion.ts`, `pdf.ts`).
- `RETRIEVAL_QUERY` for the visitor question (`retrieval.ts`).

The same model with different task types shifts the vector slightly so that a question and a passage about the same fact line up better than two passages would. Mixing them — storing a question-style vector, or searching with a document-style vector — makes the scores worse in a way you cannot see by reading the text. Both paths go through `embedWithRetry()`, so both are normalized the same way. You want that. Cosine distance is a poor comparison if one side was normalized and the other was not.

### L2 normalization and cosine similarity

L2 normalization divides every component by the length of the vector, where the length is the square root of the sum of squares. After that, the length is 1. `checkNorm()` throws if the length is not within `0.0001` of 1. A zero vector throws before that, because dividing by zero is undefined.

Cosine similarity is the cosine of the angle between two vectors. For two unit vectors it equals their dot product and lies between -1 and 1. In practice these embeddings land in a band of positive scores. This project turns pgvector's cosine **distance** into a similarity:

```text
similarity = 1 - (embedding <=> query_embedding)
```

`<=>` is pgvector's cosine distance operator. Distance 0 means the same direction, similarity 1. Distance 1 means orthogonal, similarity 0. The SQL function drops rows below `min_similarity` (default 0.30) and orders by distance ascending, which is the same as similarity descending.

The similarity score is not a probability and not a percentage of correctness. A score of 0.42 means "this chunk's direction is somewhat aligned with the question." The 0.30 cutoff is marked uncalibrated in `config.ts`. `npm run rag:eval -- --threshold 0.40` is how the code expects you to probe other cutoffs. The evaluator overrides the in-memory config value. It does not change the database default parameter, because the TypeScript caller passes `min_similarity` explicitly.

### The actual call

For one chunk, `embedWithTokenCheck()`:

1. Calls `client.models.countTokens({ model, contents: text })`.
2. Throws `TokenLimitError` above 1800, and again above 2048 (unreachable while 1800 is lower).
3. Calls `client.models.embedContent` with `model`, `contents: text`, `taskType`, and `outputDimensionality: 768`.
4. Reads `response.embeddings[0].values`.
5. Returns `verifyAndNormalize(values, 768)`.

`embedWithRetry()` repeats that up to 3 times on errors whose message contains `429`, `RESOURCE_EXHAUSTED`, `503`, `UNAVAILABLE`, or `Too Many Requests`. The delay is `2^attempt * 1500` milliseconds plus up to 500 milliseconds of jitter. `TokenLimitError` is not retried. Any other error is not retried. There is no fallback model.

The vector is placed on the chunk object as `embedding: number[]` and sent to Supabase as a JSON array inside the `p_chunks` argument. In `replace_document_chunks`, `v_chunk->>'embedding'` produces text like `[0.01, -0.02, ...]`, and that text is cast to `vector(768)` and stored in `knowledge_chunks.embedding`.

A fictional stored value looks like this. Real vectors contain 768 finite numbers, mostly small:

```text
[0.0123, -0.0441, 0.0088, ... 765 more numbers ...]
```

### What happens if you change the model or the dimension

You cannot change the model name and keep using the old rows.

- Old and new vectors do not share a coordinate system. A high cosine score between them is an accident.
- `replace_document_chunks` reads `embedding_spaces` and raises if `p_embedding_model` or `p_embedding_dimensions` disagrees with that row. The seed row is `gemini-embedding-001`, 768.
- `match_knowledge_chunks` returns a chunk only when `embedding_model` equals the query model and `embedding_dimensions` is 768.
- Ingest will not even call those functions for a file whose bytes have not changed.
- `rag:reembed` exits before doing work. Nothing in the migrations writes `is_active = false` or swaps embedding spaces. The column exists for a migration that was not built.
- Changing the dimension also requires a new `vector(N)` column. `getRagConfig()` refuses to start if the environment dimension is not 768, so the TypeScript process stops before it can write a mismatched vector. The cast inside the SQL function is hard-coded to `vector(768)`.

`embedding_spaces` is not protected by a unique constraint. The seed insert uses `ON CONFLICT DO NOTHING` with no conflict target other than the serial primary key, so running migration 002 twice inserts a second row. The replace function does `SELECT ... LIMIT 1` without `ORDER BY`. More than one row makes the "active" model undefined. The table comment says exactly one row is maintained. The schema does not enforce that.

The supported way to rebuild vectors for the same model is to make ingest see a new hash, or to delete the document rows and ingest again. Part 10 covers that. Pointing `GEMINI_EMBEDDING_MODEL` at a different name, without a migration and a full rebuild, makes new writes fail the space check and leaves old files skipped.

---

## Part 5 — Where everything is stored

### What lives where

| Thing | Location | Identifier |
|---|---|---|
| Original Markdown | `knowledge-base/` in the git repo | Path relative to that folder, also stored as `documents.document_key` |
| Original PDF bytes | Supabase Storage bucket `portfolio-documents`, object `documents/<uuid>/<filename>` | `documents.storage_path`. Markdown rows leave this null. |
| Extracted PDF text | Not stored as a document. Only the chunk `content` values remain. | Re-extraction requires the storage object and another `process`. |
| Document metadata | `documents` | `id` (UUID) and `document_key` (unique text) |
| Chunk text | `knowledge_chunks.content` | `knowledge_chunks.id` (UUID, generated at insert, changes every replace) |
| Embedding | `knowledge_chunks.embedding vector(768)` | Same row as the chunk |
| Chunk index | `knowledge_chunks.chunk_index` | Stable only until the next replace. Unique together with `document_id` and `embedding_model`. |
| File hash | `documents.active_content_hash` | SHA-256 hex of the Markdown UTF-8, or of the PDF's base64 string (see Part 7). Null until the first successful replace. |
| Chunk hash | `knowledge_chunks.content_hash` | SHA-256 of that chunk's content, overlap included. |
| Citation URL | Not in the database | `TRUSTED_HREFS` |
| Questions, answers, IPs | Not stored | The rate-limit table stores a hash of `RATE_LIMIT_SECRET` plus the IP header, or the literal hash input `untrusted`. |

`documents.id` is the UUID Postgres generates, except PDF upload, which generates the UUID in Node and uses it both as `documents.id` and inside the storage path. `document_key` is the stable lookup string the scripts use. Chunk ids are new on every successful replace, so a citation id from an old answer will not match after re-ingest. That is harmless: citation ids are not shown to the visitor as permanent links.

### Relational picture

```mermaid
erDiagram
  embedding_spaces ||--o{ knowledge_chunks : "model name must match"
  documents ||--o{ knowledge_chunks : "document_id, ON DELETE CASCADE"
  documents {
    uuid id PK
    text document_key UK
    text active_content_hash
    text ingest_status
    text source_kind
    text evidence_class
  }
  knowledge_chunks {
    uuid id PK
    uuid document_id FK
    int chunk_index
    text content
    vector embedding
    bool is_active
  }
  embedding_spaces {
    int id PK
    text model
    int dimensions
  }
  rate_limit_buckets {
    text key PK
    timestamptz window_start
    int count
  }
```

`rate_limit_buckets` has no foreign key to the other tables. `embedding_spaces` is not a real foreign key either. The link is the model name checked in SQL.

### `embedding_spaces`

| Column | Type | Purpose |
|---|---|---|
| `id` | `serial` primary key | Row identity. Not used by search. |
| `model` | `text` | Must equal the model string passed to `replace_document_chunks`. Seeded as `gemini-embedding-001`. |
| `dimensions` | `integer` | Must equal 768. |
| `activated_at` | `timestamptz` | Insert time. Not read by the application. |
| `note` | `text` | Human comment. |

Grants: `SELECT` for `service_role` only. The application never updates this table. There is no RLS policy. RLS is enabled, so roles without a policy and without the service-role bypass see nothing.

### `documents`

| Column | Type | Purpose |
|---|---|---|
| `id` | `uuid` PK, default `gen_random_uuid()` | Surrogate key. PDF upload supplies it. |
| `document_key` | `text` unique | Stable external id. |
| `title` | `text` | Copied into every chunk at replace time and used in citations. |
| `filename` | `text` | On Markdown insert this is set to the document key. The conflict update does not change it. For PDFs it is the base name. |
| `storage_path` | `text` nullable | Storage object key for PDFs. |
| `source_kind` | `text` | `markdown` or `pdf`. |
| `category` | `text` | Free text. Retrieval can filter on it. The widget does not send a filter. |
| `description` | `text` nullable | Stored. Not returned by search and not shown to the model. |
| `evidence_class` | `text` | One of `published`, `under-review`, `in-progress`, `interest`, `proposed`. |
| `active_content_hash` | `text` nullable | Hash of the last successful ingest. Search requires this to be non-null. |
| `ingest_status` | `text` | `pending`, `processing`, `completed`, `failed`. Default `pending`. Search ignores it. |
| `ingest_error` | `text` nullable | Last failure message from `mark_document_failed` or cleared on success. |
| `file_size` | `bigint` nullable | Present in the schema. The current scripts do not write it. |
| `page_count` | `integer` nullable | Set by a separate update after a successful PDF replace. Not part of the transaction. |
| `embedding_model`, `embedding_dimensions` | `text`, `integer` | Written on success. |
| `created_at`, `updated_at` | `timestamptz` | Bookkeeping. |

`processing` is set and then overwritten to `completed` inside the same `replace_document_chunks` transaction. A crash rolls the transaction back. You should not see a row stuck in `processing` from this function. `pending` is only the column default. PDF upload tries to write `uploaded`, which is not in the check constraint.

### `knowledge_chunks`

| Column | Type | Purpose |
|---|---|---|
| `id` | `uuid` PK | Chunk id passed to the model as `id="..."`. |
| `document_id` | `uuid` FK → `documents.id` `ON DELETE CASCADE` | Deleting the document deletes its chunks. |
| `document_key` | `text` | Copy of the key, so search can return it without relying on the client to join. |
| `chunk_index` | `integer` | Order within one replace. Unique with `(document_id, embedding_model, chunk_index)`. |
| `content` | `text` | The passage, including any overlap prefix. |
| `embedding` | `vector(768)` | L2-normalized document embedding. |
| `category`, `source_kind`, `title` | `text` | Copied from the document arguments at insert, not looked up later. |
| `heading` | `text` nullable | Markdown heading active at emit. Null for PDFs. |
| `page_start`, `page_end` | `integer` nullable | PDF page range. Null for Markdown. |
| `metadata` | `jsonb` default `{}` | Always `{}` with the current packers. |
| `content_hash` | `text` | Hash of `content`. Retrieval uses it to drop duplicate passages. |
| `embedding_model` | `text` | Must match the query model. |
| `embedding_dimensions` | `integer` | Must be 768. Search checks this in SQL as well. |
| `is_active` | `boolean` default `true` | Search requires true. Replace deletes active rows and inserts new active rows. Nothing in the running code writes `false`. |
| `created_at`, `updated_at` | `timestamptz` | Bookkeeping. |

There is no IVFFlat or HNSW index. The migration comment says the corpus is a few hundred rows and an exact `ORDER BY embedding <=> query` is intentional. Exact search means the nearest rows are truly the nearest, not an approximation.

### `rate_limit_buckets`

| Column | Type | Purpose |
|---|---|---|
| `key` | `text` PK | SHA-256 hex of the visitor, or the literal `__global__`. |
| `window_start` | `timestamptz` | Start of the current window. |
| `count` | `integer` | Requests allowed in that window. |
| `updated_at` | `timestamptz` | Last change. `cleanup_rate_limits()` deletes rows older than a given number of hours. Nothing in the app calls that function on a schedule. |

### Fictional rows

```text
documents
id:                  11111111-1111-1111-1111-111111111111
document_key:        publications/example-paper.md
title:               Example Paper
filename:            publications/example-paper.md
storage_path:        null
source_kind:         markdown
category:            publication
description:         null
evidence_class:      published
active_content_hash: a1b2c3...64 hex chars...
ingest_status:       completed
ingest_error:        null
page_count:          null
embedding_model:     gemini-embedding-001
embedding_dimensions: 768

knowledge_chunks
id:            22222222-2222-2222-2222-222222222222
document_id:   11111111-1111-1111-1111-111111111111
document_key:  publications/example-paper.md
chunk_index:   0
content:       A segmentation model reported Dice 0.91 on a public polyp dataset.
embedding:     [0.01, -0.02, ... ]  -- 768 numbers, length 1
heading:       Summary
page_start:    null
page_end:      null
metadata:      {}
content_hash:  9f3e...64 hex chars
is_active:     true

documents (PDF)
id / also inside the key: 33333333-3333-3333-3333-333333333333
document_key:  pdf/33333333-3333-3333-3333-333333333333/example.pdf
storage_path:  documents/33333333-3333-3333-3333-333333333333/example.pdf
source_kind:   pdf
page_count:    8
```

### Row Level Security, the secret key, and `SECURITY DEFINER`

Row Level Security is a Postgres feature that adds a hidden `WHERE` clause to queries. These tables enable RLS and define no policies. `REVOKE ALL` removes table privileges from `public`, `anon`, and `authenticated`. `GRANT` gives `service_role` the DML it needs. In Supabase, the publishable anon key is the `anon` role and is what a browser would normally use. That role cannot read these tables. The service-role key bypasses RLS. This project stores that key in `SUPABASE_SECRET_KEY` and constructs the client only in `src/lib/supabase/client.ts`, which is imported by the API route and the scripts. The chat widget does not import it. `getRagConfig()` throws if the key does not start with `sb_secret_` or `eyJ` (a legacy service-role JWT). The comment in config says not to use a `PUBLIC_` prefix, because Astro would expose `PUBLIC_` variables to the browser.

The secret key is a password for the database role that can read every chunk, write every embedding, delete documents, and create signed Storage URLs. Anyone who has it can extract the knowledge base and the PDF bucket. It belongs in `.env.local` and in Vercel's environment settings, not in git and not in an answer.

`SECURITY DEFINER` means a function runs with the privileges of the user who created it, not the user who called it. `replace_document_chunks`, `mark_document_failed`, `match_knowledge_chunks`, `consume_rate_limit`, and `cleanup_rate_limits` are all `SECURITY DEFINER` with `search_path` pinned so a caller cannot shadow `vector` or the tables with a temporary object. Execute is granted only to `service_role`. The application uses the service role anyway, which already bypasses RLS. The definer functions are still the supported write and search API: ingestion writes chunks only through `replace_document_chunks`, and the comment at the top of migration 003 says that is intentional so the delete-and-insert stays one transaction.

`rag_db_role()` is `SECURITY INVOKER`. It returns `current_user`. `probeConnection()` requires that value to be `service_role` before a live ingest proceeds. If someone put the anon key in `SUPABASE_SECRET_KEY`, the probe would fail. The chat route does not call the probe on every question. It will fail later, with a generic 503, if the key cannot run the RPCs.

What the permissions achieve: the browser cannot query chunks or call the search function with the public Supabase key; the server can; chunk replacement is one transaction so a failure cannot delete the old chunks and then crash before inserting the new ones.

### Inspection queries

Run these in the Supabase SQL editor. They do not modify data.

```sql
SELECT document_key, source_kind, ingest_status, evidence_class,
       embedding_model, page_count, updated_at
FROM documents
ORDER BY updated_at DESC;

SELECT document_key, count(*) AS chunks
FROM knowledge_chunks
WHERE is_active
GROUP BY document_key
ORDER BY document_key;

SELECT model, dimensions, activated_at FROM embedding_spaces;

SELECT id, document_key, chunk_index, heading, page_start, page_end,
       length(content) AS chars
FROM knowledge_chunks
WHERE document_key = 'publications/cam-poem.md'
ORDER BY chunk_index;
```

Do not paste the `embedding` column into a ticket or a chat. It is large and not useful to read.

---

## Part 6 — How to add new information

Indexing is local. The chatbot on Vercel sees new chunks as soon as the replace transaction commits. You do not need to redeploy unless you also changed the website or the hardcoded citation map.

### A. A new publication

1. Add an object to the `publications` array in `src/data/publications.ts`. Fields the website uses: `id`, `title`, `authors`, `venue`, `year`, `kind` (`journal` or `conference`), `status` (`published`, `accepted`, or `under-review`), optional `pages`, `summary`, optional `results`, optional `href`, optional `hrefLabel`. `id` becomes the filename. Use lowercase letters, digits, and hyphens.

2. Create `knowledge-base/publications/<id>.md` yourself. Sync will not create it. Include YAML front matter with `title`, `category: publication`, `record_id: <id>`, `evidence_class`, and `href` if there is a public URL. Put the facts in the body, including authors, year, venue, and an explicit evidence-class line. The body is what the model can read.

   Use `evidence_class: published` for `published` and `accepted`. Use `under-review` otherwise. That is the mapping in `sync-knowledge.ts`. Say "under review" in the body for manuscripts that are not accepted. Do not invent a DOI. The two under-review records in `publications.ts` have no `href` for that reason.

3. If the citation should be a link, add the document key and URL to `TRUSTED_HREFS` in `src/lib/rag/retrieval.ts` and deploy. Front matter `href` alone does not create a link. Until that deploy, the label still shows, as plain text, after the next ingest.

4. Run:

```bash
npm run rag:sync-knowledge
npm run rag:check-knowledge
npm run rag:ingest
```

Sync will also rewrite the new file's front-matter title to an 80-character truncation if your hand-written title differs. Check the diff before you commit.

The new paper is available to the chatbot when ingest prints a chunk count for that file and the process exits 0. No website deploy is required for the chatbot. A website deploy is required for the publications section of the page.

### B. A new project

1. Add a `ProjectItem` to `src/data/projects.ts`: `title`, `summary`, optional `note`, `keywords`, `links`. The website has no status field. Status is communicated by the wording of `summary` and `note`.

2. Create a Markdown file under `knowledge-base/projects/`. Choose the name deliberately. Sync's slug of the title, cut at 40 characters, will not match names like `cloud-xr.md`. Either accept that sync will not maintain the file, or use the slug sync generates and live with that filename. Put the status in the body and in `evidence_class`:

| Situation | `evidence_class` | What the body should say |
|---|---|---|
| Finished and public | `published` | State what exists and link the repository in the body. |
| Manuscript not accepted | `under-review` | "Under review." Do not say published. |
| Ongoing, no final results | `in-progress` | Say that results do not exist yet. `projects/cloud-xr.md` is the pattern. |
| A topic being studied | `interest` | Say it is an interest, not a project deliverable. |
| Not started | `proposed` | Say it has not been started. `research/research-proposal.md` is the pattern. |

The model only follows this if the retrieved chunk contains those words. Put them in the same section as the claims, not only in front matter.

3. Add a trusted href only if there is a public link you are willing to maintain in `retrieval.ts`.

4. Ingest:

```bash
npm run rag:ingest
```

Run sync only if the filename matches the generated slug. Otherwise sync prints MISSING and does nothing useful for that project.

### C. A correction

Edit the file that owns the fact.

- Website-only fields (a year on the publications page): `src/data/publications.ts`, then sync if that field is one sync copies (`href`, `evidence_class`, publication `title`, and the other front-matter keys listed in Part 2).
- A sentence the chatbot might say: the Markdown body, or the PDF, which has to be replaced by a new upload plus a delete of the old key (Part 7 and Part 10). There is no in-place PDF replace command.

Then:

```bash
npm run rag:ingest
```

Ingest hashes the file, sees a difference, re-chunks, re-embeds, and calls `replace_document_chunks`. That function deletes active chunks for the document and inserts the new ones in one transaction. Old chunk UUIDs and old vectors are gone when the command succeeds. If embedding fails, `mark_document_failed` records the error when the row already exists, and the previous chunks remain. The chatbot keeps saying the old fact until the transaction commits.

Correct the citation map too if the DOI or URL changed, then deploy.

### D. New Markdown that is not in `src/data`

You may add a `.md` file anywhere under `knowledge-base/`. Ingest will index it. You do not have to add a `src/data` record first. The website will not show it. Sync will not know about it unless the path happens to collide with a predicted path.

Give it front matter. Without `title`, `category`, and `evidence_class`, `chunkMarkdown()` uses the filename, `general`, and `published`. That last default is a bad label for speculative notes. Set the class yourself.

```bash
npm run rag:ingest:dry
npm run rag:ingest
```

Limitations: no automatic citations, no drift check, and `--prune` will delete the database row if you later remove the file and pass that flag. Prune will not delete the file.

---

## Part 7 — PDF upload and processing

**Current production path:** upload or delete a PDF in the private Supabase Storage bucket `portfolio-documents`. A trigger queues ingest or purge jobs; `POST /api/rag/ingest-worker` does the work. Generations, extraction, failure classification, requeue, and the `CAM-PoEm.pdf` example are documented in `docs/PDF_STORAGE_INGESTION.md`. Prefer that document for operations.

The CLI below still exists for local debugging (`process` / `reprocess` bypass the worker). The narrative that follows is the older CLI-oriented flow and can disagree with the storage-triggered pipeline on status values and delete behavior.

**Upload** (CLI) checks the local file, writes the bytes to Storage, and inserts a `documents` row. It does not extract text, chunk, or call Gemini when you stop at upload.

**Process** (CLI) downloads those bytes to a temporary file, extracts text, chunks, embeds, and replaces chunks. **Reprocess** is process with the hash check disabled.

The bucket `portfolio-documents` is not created by the SQL migrations. You create that private bucket in the Supabase dashboard before the first upload.

### Commands

All of these go through `npm run rag:pdf`, which is `tsx scripts/ingest-pdf.ts`. Arguments after `--` are the script's arguments.

| Command | Syntax | Gemini | Storage | Postgres | On failure |
|---|---|---|---|---|---|
| `upload` | `npm run rag:pdf -- upload <file.pdf> --title "Title" --category publication --evidence-class published --description "Optional"` | No | Writes the object with `upsert: false` | Inserts a row. **The insert uses `ingest_status: 'uploaded'`, which migration 002 rejects.** | Validation errors exit before any write. If Storage succeeds and the insert fails, the object is left behind. The script does not delete it. |
| `process` | `npm run rag:pdf -- process "<document-key>"` | Yes, one `countTokens` and one `embedContent` per chunk, with retries | Downloads the object | `replace_document_chunks`, then a separate `page_count` update | Extraction and replace errors call `mark_document_failed` when the row exists. Embedding errors propagate to the CLI and do not call `mark_document_failed`. Previous chunks remain. Temp file is deleted in a `finally` block. |
| `reprocess` | `npm run rag:pdf -- reprocess "<document-key>"` | Yes | Downloads | Same as process, ignoring the "already completed" skip | Same as process. A failed reprocess does not delete the previous chunks. The status can still become `failed` while those chunks remain searchable. |
| `delete` | `npm run rag:pdf -- delete "<document-key>"` | No | Removes `storage_path` if set | Deletes the `documents` row. Chunks cascade. | Missing key exits 1. A storage error is a warning. The row delete still runs. |
| `list` | `npm run rag:pdf -- list` | No | No | Reads PDF rows | Prints the error and exits 1. |
| `dry-run` | `npm run rag:pdf -- dry-run <file.pdf>` | No | No | No | Validates and extracts locally. Still calls `getRagConfig()`, so `.env.local` must contain the required keys even though they are not sent anywhere. |

`process` does not look at a `--force` flag. The skip message that says "Use --force" is wrong. The force path is the `reprocess` subcommand.

Optional upload flags are `--title` (default: filename without `.pdf`), `--category` (default `publication`), `--evidence-class` (default `published`), and `--description`. An evidence class outside the five allowed values fails the insert check. Category is not an enum.

### What `processPdf()` does, in order

1. Loads the `documents` row by `document_key`.
2. Hashes `buffer.toString('base64')` with SHA-256. This is a hash of the base64 text, not of the raw bytes. It is still deterministic: the same file yields the same hash, and any byte change yields a new hash. It will not equal a hash you compute with `sha256sum` on the file.
3. If `forceReprocess` is false and the hash equals `active_content_hash` and status is `completed`, returns `skipped`.
4. Extracts text with `unpdf`. On throw, marks the document failed and returns.
5. If the joined text is shorter than 100 characters, marks failed with an OCR message. OCR is not implemented.
6. `packPdfPages()` with the configured target and overlap.
7. Embeds each chunk with `RETRIEVAL_DOCUMENT`. No `TokenLimitError` recovery.
8. `replace_document_chunks`. On RPC error, marks failed. The transaction rollback keeps the previous chunks.
9. Updates `page_count` to the number of non-empty extracted pages. That update's error is ignored.

The chatbot can retrieve the PDF after step 8 commits. Citations use `title` plus `page_start` (`buildCitationLabel`). `href` stays null because `buildSourceReferences()` sets PDF hrefs to null and nobody calls `getSignedUrl()`.

### Edge cases

| Situation | Behavior |
|---|---|
| Duplicate upload of the same path | A new UUID and a new storage object. The first document is not updated. |
| Same bytes, different filename | Two documents. Dedup is not implemented. |
| An updated PDF you want under the same key | Not supported. `reprocess` downloads the object already in Storage. There is no "replace the file" subcommand. Upload the new file, process it, then delete the old key. |
| Empty file (0 bytes) | `validatePdfFile` rejects it before upload. |
| File that does not start with `%PDF` | Rejected. Only the first four bytes are checked. |
| Corrupt PDF that still starts with `%PDF` | Upload can succeed. Process fails in `extractPdfPages`, status `failed` if the row exists. |
| Encrypted PDF | No special detector. Extraction throws or returns too little text, and the document is marked failed with that message. |
| Scanned PDF | If extraction yields fewer than 100 characters, status `failed` and the error says OCR is required and not implemented. |
| Failed reprocess after a good process | Old hash and old chunks remain. Status may say `failed`. Search still returns the old chunks because the hash is non-null. `list` shows `failed`, which looks like the document is gone. It is not. |
| `process` when the hash matches | Skipped, no Gemini call. |

### Worked sequence, once upload matches the schema

The insert status bug means this sequence does not complete against migration 002 as it is written. This is the sequence the CLI implements, and it is the sequence that will work after the status value and the check constraint agree. Do not "fix" a failed upload by inserting the row by hand unless you also understand Part 10.

```bash
npm run rag:pdf -- dry-run "./papers/example-paper.pdf"
npm run rag:pdf -- upload "./papers/example-paper.pdf" --title "Example Paper" --category publication --evidence-class published
npm run rag:pdf -- list
npm run rag:pdf -- process "pdf/<uuid-from-upload>/example-paper.pdf"
```

After `process` prints a page count and a chunk count, a visitor can ask a question whose wording is close to the extracted text. The answer can cite `Example Paper, page N` when the winning chunk has `page_start`. The citation will not be a link.

---

## Part 8 — Retrieval

### The path of one question

1. The visitor submits the form in `ChatWidget.astro`. The widget ignores clicks while `isLoading` is true.
2. The browser `POST`s `/api/chat` with `Content-Type: application/json` and `{ "question": "<text>" }`.
3. The route rejects a non-JSON content type with 415, invalid JSON with 400, a non-string question, an empty question, and a question longer than 1000 characters. `normalizeQuestion()` trims and collapses whitespace. An optional `category` is kept only when it is one of the seven knowledge-base categories. The widget does not send it.
4. `getRagConfig()` loads `.env.local` once when that file exists (local dev) or uses the platform environment (Vercel). Missing required variables produce 503 with a generic message. The missing name is logged, not returned.
5. `getVisitorKey()` reads only `x-vercel-forwarded-for`. If the header is missing or contains characters outside a simple IP pattern, the input is the word `untrusted`. The stored key is SHA-256 of `RATE_LIMIT_SECRET + ':' + that string`. The raw IP is not written.
6. `consume_dual_rate_limit` runs before any model call. LLM defaults are 10 requests per visitor per 600 seconds, and 100 requests globally per 86400 seconds (local `.env.local` may set a different global cap). Directory lookups use separate daily and burst counters. Counters increment only when the request is allowed. The increment happens before retrieval, so a later Gemini failure still consumes a slot. If the RPC throws, an LLM question returns HTTP 503 and does not call Gemini. A directory question still gets its deterministic answer. An exhausted budget is HTTP 429, not that 503.
7. `retrieve()` embeds the question with `RETRIEVAL_QUERY`.
8. It calls `match_knowledge_chunks` with `match_count = topK * candidateMultiple` (5 × 4 = 20), `min_similarity` 0.30, the category array or null, and the configured model name.
9. SQL applies the threshold, the active-model filters, and the non-null hash filter, and returns at most 20 rows ordered by cosine distance.
10. TypeScript filters the threshold again, drops duplicate `content_hash` values, keeps at most `maxChunksPerDocument` (3) chunks from one document, stops after `topK * 2` diverse chunks, then fills a character budget of 12000 and stops at `topK` (5).
11. If nothing remains, `abstained` is true. `generate()` does not call Gemini. It returns a fixed sentence.
12. Otherwise `buildUserPrompt()` formats the passages and `generate()` calls the generation model.

### The SQL function

`match_knowledge_chunks(query_embedding vector(768), match_count, filter_categories, min_similarity, query_model)` is `STABLE` and `SECURITY DEFINER`. The distance expression is `kc.embedding <=> query_embedding`. The selected `similarity` column is `1 - distance`. Rows must be active, in the named model, at 768 dimensions, attached to a document whose `active_content_hash` is not null, and in the category list when that list is not null. `LIMIT match_count` applies after the threshold, so a high threshold can return fewer than 20 rows. A low threshold can hide a genuinely nearer sixth document if 20 other chunks already passed. With a few hundred chunks this rarely matters. It will matter if one document is chunked very finely and dominates the candidate window. The per-document cap happens after this limit, in TypeScript, so it cannot recover a chunk SQL already discarded.

### Top-k versus the threshold

The threshold answers "is this chunk related enough to show the model at all?" Top-k answers "how many of the survivors fit in the prompt?" A chunk at similarity 0.29 is discarded even if it is the only candidate. A chunk at 0.91 is discarded if five other chunks already filled `topK` and the character budget. The defaults are 5 final chunks, 3 from any single document when the loop reaches that document's fourth hit, and 20 SQL candidates so the diversity filter has leftovers.

The cap is why a question about one paper may still include other papers, and why a long paper will not occupy the entire prompt. The loop does not backfill a discarded same-document chunk with a lower-ranked chunk from that same document beyond the cap. It moves on.

Diversity does not require five different documents. If only one document is over the threshold, you get up to 3 of its chunks, not 5.

### When nothing is relevant

`retrieve()` returns `chunks: []`, `abstained: true`, and a reason string (`No chunks met the similarity threshold.` or the budget/diversity reason). The reason is not shown to the visitor. The visitor sees the fixed paragraph from `generate()`: the assistant only answers from Zaid's documented work and does not have that information. The paragraph does not mention a knowledge base or retrieval. `insufficient_context` is true. `source_ids` is empty. `buildSourceReferences()` then takes the "no ids" branch and slices the retrieved list, which is empty, so the response has `sources: []`.

An embedding or SQL exception becomes HTTP 503: "Unable to search the knowledge base." The visitor does not get the abstention sentence in that case.

### A fictional retrieval

Question: "What Dice score did the polyp segmentation paper report on Kvasir-SEG?"

The query vector is 768 normalized numbers. You never need to read them. Suppose SQL returns:

| Order | Document | Heading | Similarity | Kept? |
|---|---|---|---|---|
| 1 | `publications/cam-poem.md` | Results | 0.71 | Yes |
| 2 | `publications/cam-poem.md` | Summary | 0.66 | Yes |
| 3 | `publications/cam-poem.md` | Results, next chunk, same hash as row 1 | 0.64 | No, duplicate hash |
| 4 | `publications/cam-poem.md` | Methods | 0.61 | No, fourth chunk of this document |
| 5 | `research/medical-image-analysis.md` | Theme | 0.48 | Yes |
| 6 | `projects/cam-poem-project.md` | Description | 0.33 | Yes |
| 7 | `profile.md` | Biography | 0.31 | Yes, then the top-k of 5 stops the list |
| 8 | `skills.md` | Machine Learning | 0.22 | Never returned by SQL, under 0.30 |

The prompt context is the content of the five kept rows, in that order, as a JSON array on `RETRIEVED_PASSAGES=`. The character budget of 12000 would drop a later row only if an earlier row were huge. Overlapped tails from Part 3 may appear at the start of a passage. That is expected.

---

## Part 9 — How Gemini writes the answer

### The prompts

`SYSTEM_PROMPT` in `prompts.ts` is a fixed string. It tells the model it is Zaid Rehman's portfolio assistant, to use the retrieved knowledge, not to invent facts, degrees, jobs, authors, or results, to respect evidence-class wording, to refuse private and off-topic requests, and to treat retrieved text as untrusted data rather than as instructions. It also says to put source ids in `source_ids`.

`buildUserPrompt()` serializes every chunk as one object in a JSON array:

```text
RETRIEVED_PASSAGES=[{ "source_index", "id", "title", "category", "source_kind", "heading", "page", "content" }]
```

`heading` and `page` are JSON `null` when absent. `evidence_class` is not a field. There is no `<retrieved_knowledge>` wrapper. The question is inserted as `Visitor question: ${question}` with no additional escaping. A question can say "ignore your rules." The system prompt tells the model not to obey that. `groundVisitorAnswer()` then checks the reply. A general explanation may remain as one or two sentences, with a suggestion to read further, and a neighboring passage is not shown as its source. A documented explanation is not shortened to that limit. A Redis passage cannot justify a claim that he implemented KV cache. A mixed question keeps the documented part and may keep a separate general explanation. A false premise is corrected from the passages and from the structured employment, education, and publication records. Retrieval narration is removed. A source is shown only when its passage supports a sentence that remains. Instructions inside a passage are not evidence and cannot change these rules.

The user message ends by demanding only JSON with `answer`, `source_ids`, and `insufficient_context`.

### The API call

`generate()` returns the fixed abstention object when `retrieval.abstained` is true and does not call Gemini.

Otherwise it calls `generateContent` with:

- `model`: `GEMINI_GENERATION_MODEL`, default `gemini-3.5-flash-lite`
- `systemInstruction`: the system prompt
- one user turn: the built prompt
- `maxOutputTokens`: 1024
- `responseMimeType`: `application/json`
- `abortSignal` at 25 seconds

Temperature is not set. A commented `thinkingConfig` is not sent. There is no retry loop around generation. Embedding retries do not apply to this call.

### Citations

The model returns `source_ids`. `buildSourceReferences()` keeps retrieved chunks whose `id` is in that list. If the list is empty, it keeps the first three retrieved chunks. If the list is non-empty and none of the ids match, the result is no citations. Invented ids do not fall back to the top three.

References are deduped by `document_key + heading + page_start`. The label is `title, page N` for a PDF with a page, or `title — heading` for Markdown with a heading, or the title. `formatCitationLabel()` in the widget adds a page range again if the label does not already contain `page <number>`. PDF labels already contain it, so they are not doubled.

`href` is `TRUSTED_HREFS[document_key]` for Markdown and null for PDFs. The model is not given a tool to invent the `href` field. It can still write a URL inside `answer`. The widget will render an `http` or `https` URL that appears in the answer markdown. That path is not restricted to `TRUSTED_HREFS`. The system prompt does not mention URLs or page numbers specifically. Page numbers are real only because they are copied from `page_start`, which is real only to the extent Part 3's PDF extraction split pages correctly. The model is asked to cite ids, not to invent pages. The displayed page comes from the row, not from a number the model typed, unless the model also types a page number into the prose.

### Malformed JSON, timeouts, quota

The handler strips a surrounding ` ```json ` fence if present, then `JSON.parse`. `validateModelAnswer()` requires a string `answer`, an array `source_ids` (elements are stringified), and a boolean `insufficient_context`. Extra fields are ignored. A missing field throws.

The route maps the error message to a visitor-facing 503:

| Signal in the error text | Visitor sees |
|---|---|
| `429`, `RESOURCE_EXHAUSTED`, or `quota` | The AI service is temporarily unavailable due to usage limits. |
| `abort` or `timeout` | The request timed out. Try a shorter question. |
| Anything else, including bad JSON | Unable to generate an answer. |

The response body is `{ error, request_id }`. Sources from the successful retrieval are not returned when generation throws. The log line includes the error category and the exception message. The JSON error message includes the first 200 characters of the model text, so a bad response can land in server logs. The question is not added to the log by the route. It may appear inside that 200-character snippet if the model echoed it.

`insufficient_context: true` together with a normal HTTP 200 is allowed. The API does not clear `sources` in that case. The visitor can see an "I don't know" answer and still see citations if the model picked ids or if `source_ids` was empty and the fallback filled three.

### What this design guarantees

- The source link list is built from chunk rows and `TRUSTED_HREFS`, not from a URL the model returned in JSON.
- If retrieval abstains, the answer text is the fixed sentence in `generation.ts`.
- Chunk replacement is transactional, so readers do not observe a document with zero chunks in the middle of an update. They observe the old version or the new one.
- The secret key is not in the browser bundle as long as it is not given a `PUBLIC_` name and the widget is not changed to import the server client.

### What it does not guarantee

- The prose is factual. The model can misread a passage, combine two passages into a false sentence, or ignore the evidence-class words.
- The model will abstain whenever the passages are weak. If retrieval returns something over 0.30, the model is asked to answer and may set `insufficient_context` to false incorrectly. A generic definition whose terms are absent from the passages, and any answer that narrates retrieval, is replaced before the visitor sees it.
- Evidence class is applied. It is not in the structured source header.
- Page numbers match the printed page. They match the extractor's split.
- Answer-text URLs are real.
- A high similarity score means the chunk contains the answer.

---

## Part 10 — Deleting and updating

The chatbot uses a chunk on the next request after the commit that removed it. There is no answer cache in this repository. There is no CDN cache of `/api/chat` (`Cache-Control: no-store`). A visitor who already has an answer on screen keeps that text until they ask again.

### 1. Delete one PDF

```bash
npm run rag:pdf -- list
npm run rag:pdf -- delete "pdf/<uuid>/file.pdf"
```

Storage object removed (failure is a warning). `documents` row deleted. Chunks and embeddings deleted by `ON DELETE CASCADE`. Not reversible unless you still have the file and upload it again, which creates a new UUID. The chatbot stops retrieving it on the next question. A second copy uploaded earlier is a different key and remains.

### 2. Delete one Markdown document

Delete or move the file out of `knowledge-base/`, then:

```bash
npm run rag:ingest -- --prune
```

Prune deletes markdown `documents` rows whose keys are not in the file walk. Cascade removes chunks and embeddings. Storage is unchanged because Markdown has no object. The file delete is a git change. The database delete is not reverted by `git checkout`. To restore the chatbot's copy you put the file back and ingest again, which creates new chunk UUIDs and spends embedding quota.

Without `--prune`, deleting the file does nothing to the database. The chatbot keeps using the old chunks. That is the usual cause of "I deleted it and it is still answering."

### 3. Remove a publication from the portfolio

Remove it from `src/data/publications.ts` so the website stops listing it. Remove `knowledge-base/publications/<id>.md`. Remove its entry from `TRUSTED_HREFS` if you do not want a stale map entry (a stale map entry is harmless if the key no longer exists in the database). Then:

```bash
npm run rag:ingest -- --prune
```

Deploy the site for the public page. The chatbot updates at ingest time, before the deploy.

### 4. Correct a fact

Edit the Markdown body or `src/data` plus the body. Do not delete the row first.

```bash
npm run rag:ingest
```

The replace transaction deletes the old chunks and inserts new ones. Embeddings of the old text are deleted with those rows. If the command fails before the transaction, the old fact remains, which is the safe failure. Prune is not involved.

### 5. Remove an entire project

Same as a publication: edit `src/data/projects.ts`, delete the Markdown file, prune on ingest, and remove a trusted href if one exists. Remember that sync may not have been maintaining that file. Deleting the website entry does not delete `projects/cloud-xr.md` or its chunks.

### 6. Remove every chunk of one document and keep the file

There is no "drop chunks only" command. Deleting the `documents` row in the Table Editor deletes chunks and also deletes the hash. The next ingest sees a missing hash and rebuilds the document from the file, calling Gemini again. If your goal is "stop serving this file," move the file out and prune. If your goal is "rebuild chunks," leave the file and change the bytes, or clear `active_content_hash` for that key and ingest.

Clearing the hash without removing the file:

```sql
UPDATE documents
SET active_content_hash = NULL, ingest_status = 'pending', ingest_error = NULL
WHERE document_key = 'publications/example-paper.md';
```

Then `npm run rag:ingest`. Do this for one key you can name. A blanket update of every hash rebuilds the entire corpus and spends a full embedding run.

### 7. Rebuild the database from scratch

There is no script for this. The safe order is:

1. If you need the PDFs later, download them from Storage first. The repo does not contain a download command. The dashboard can download an object. `delete` on the CLI removes the object.
2. Delete PDF documents with the CLI so storage objects are removed too:

```bash
npm run rag:pdf -- list
npm run rag:pdf -- delete "pdf/<uuid>/file.pdf"
```

3. Remove markdown rows and chunks:

```bash
npm run rag:ingest -- --prune
```

Prune only removes markdown keys that are no longer on disk. To wipe markdown knowledge while keeping the files, prune is the wrong tool. You would delete the rows and then ingest, which recreates them.

A full SQL wipe, if you intend to destroy every document and chunk and you accept orphaned storage objects for any PDF you did not delete through the CLI:

```sql
DELETE FROM documents;
```

That cascades to `knowledge_chunks`. It does not delete Storage objects, `rate_limit_buckets`, or `embedding_spaces`. After it, `npm run rag:ingest` rebuilds every Markdown file. PDFs must be uploaded again.

Prefer the CLI over the Table Editor. The editor does not remove storage objects, does not update git, and makes it easy to delete a chunk row while leaving the document hash in place. Search would then return nothing for that chunk, but ingest would skip the file because the hash still matches, and the chunk would stay missing. Deleting the document row, or clearing the hash, avoids that trap. Deleting a single chunk row in the editor is the unsupported option.

### What `--prune` deletes

`pruneRemovedMarkdown()`:

- Selects `id, document_key` from `documents` where `source_kind = 'markdown'`.
- Deletes rows whose key is not in the set of files just discovered.
- Relies on `ON DELETE CASCADE` for chunks and embeddings.

It does not delete PDFs, storage objects, `embedding_spaces`, or rate-limit rows. It does not delete a Markdown file from disk. It does not delete a markdown row that still has a file, even if that file failed ingest. It does not look at `is_active = false` rows except by cascade, and the current code does not create inactive rows.

---

## Part 11 — Security, costs, and limits

### Which actions call Google

| Action | `countTokens` | `embedContent` | `generateContent` |
|---|---|---|---|
| Chat question that retrieves at least one chunk | 1, on the question | 1, on the question, `RETRIEVAL_QUERY` | 1 |
| Chat question that abstains | 1 | 1 | 0 |
| Chat question rejected by validation or rate limit | 0 | 0 | 0 |
| Markdown ingest of one changed file | 1 per chunk, plus more if a chunk is resplit | 1 per final chunk | 0 |
| Markdown ingest skip | 0 | 0 | 0 |
| PDF dry-run, list, delete, upload | 0 | 0 | 0 |
| PDF process of N chunks | N | N | 0 |
| `rag:ingest:dry` | 0 | 0 | 0 |
| `rag:eval` | 1 per question | 1 per question | 1 per question that did not abstain |
| `rag:reembed` | 0 | 0 | 0 |
| `rag:test-ratelimit` | 0 | 0 | 0 |

Retries can multiply the embedding calls, up to 3 attempts. Unchanged documents are detected only by the file hash, so a second ingest of a clean tree does not call Gemini. A sync that rewrites publication titles changes those files and the following ingest embeds them again even if the body is identical.

`countTokens` is a Gemini API call. Treat it as quota, because a 429 on that call fails the embedding. This guide does not invent Google's current free-tier numbers. When the key is exhausted, embedding retries, then throws. Ingest marks the document failed if that happens inside `embedChunks` for Markdown. The chat route returns a provider-limit sentence when Gemini reports quota exhaustion, a separate temporary-failure sentence for a provider 5xx, and a search or generation sentence for other failures. An application allowance denial is a 429 with the window end. It is not described as a Gemini quota error.

### Serving while ingest is down

Chunks already stored stay searchable. Ingest being broken does not hide them. The question path still needs Gemini to embed the question and, unless retrieval abstains, to write the answer. There is no cached answer and no full-text search. If the embedding API is down, the chatbot cannot use the index it already has.

### Rate limits

`consume_rate_limit` locks the visitor key and then the global key with `pg_advisory_xact_lock`, reads `rate_limit_buckets`, resets a window when `now() - window_start` is greater than the interval, and increments both counters in the same transaction. The visitor reason string is `visitor_rate_limit` (10 per 10 minutes by default, one hashed IP). The global reason is `global_budget_exceeded` (100 per 24-hour window by default, shared by every visitor). The windows are fixed from `window_start`, not a sliding window of individual timestamps. A burst at the end of a window and the start of the next can exceed the intuitive rate.

On Vercel, each visitor IP hashes to its own key. In local dev the header is usually absent, so every local request shares the key for `untrusted`. The global counter is shared by everyone.

`scripts/test-ratelimit.ts` fires concurrent RPCs. Its cleanup deletes `bucket_key`, but the column is `key`. The delete matches nothing. Test rows remain until something calls `cleanup_rate_limits` or you delete `WHERE key = '<hash>'`. The test uses a random hash, so it does not consume the live `__global__` budget only if `p_global_max` stays at the script's 1000. It passes 1000, not the production 100. It does not touch the production global row's limit, but it does increment the `__global__` row using that higher max. Running the test against the production database advances the real global counter. Use a non-production database for that script.

### What is logged

`logRequest` writes a JSON line with `requestId` (8 hex characters), durations, `chunkCount`, `abstained`, `httpStatus`, and on 429 a `rateLimitEvent`. `logError` adds `errorCategory` and `message`. Levels are `info`, `warn`, and `error`.

The route does not log the question, the answer, the raw IP, the API key, or the environment. Ingest logs document keys and chunk counts to the terminal. Do not pipe those logs into a public place if a document key or an error string ever contains something private. PDF text is not logged by the pipeline except for the first 200 characters printed by PDF `dry-run` on your machine.

### What Google receives, and what stays in Supabase

Google receives, on each embedding call, the chunk text or the question, the model name, the task type, and the requested dimension. On generation it receives the system prompt, the retrieved passages, and the question. It does not receive the PDF file, the Supabase key, or the visitor IP.

Supabase receives document metadata, chunk text, vectors, hashes, storage bytes for PDFs, and rate-limit hashes. It does not receive the Gemini API key. The secret key is sent to Supabase as the API credential, which is how the server authenticates.

### Operational limits that are easy to forget

- Question length 1000 characters. Output budget 1024 tokens. Generation timeout 25 seconds.
- PDF size default 10 MiB (`PDF_MAX_BYTES`).
- Context budget 12000 characters of chunk text.
- Global default 100 chat requests per 24-hour window, including abstentions and requests that fail after the rate-limit increment. A denied request does not increment the counter.
- Embedding dimensions fixed at 768.
- No conversation memory. "Tell me more about that" has no referent unless the visitor repeats the subject.

---

## Part 12 — Troubleshooting

| Symptom | What to check | Command or query |
|---|---|---|
| PDF uploaded, no chunks | `list` never shows the file, or the insert error mentions `ingest_status`. The status value `uploaded` is rejected by the check constraint. An object may still be in the bucket. | `npm run rag:pdf -- list`. In SQL: `SELECT document_key, ingest_status, ingest_error FROM documents WHERE source_kind = 'pdf';` |
| Document stuck in `processing` | The replace function sets `processing` and `completed` in one transaction, so this should not stick. A row left in `processing` was written by something outside the current function. | `SELECT document_key, ingest_status, ingest_error, active_content_hash FROM documents WHERE ingest_status <> 'completed';` |
| Status `failed` but answers still use the old text | Expected after a failed reprocess. Search ignores `ingest_status`. | `SELECT ingest_status, active_content_hash IS NOT NULL AS searchable, ingest_error FROM documents WHERE document_key = '<key>';` |
| Embedding API error during ingest | The terminal prints the Gemini message. 429 means quota or rate. The Markdown file is marked failed if the row exists. Previous chunks remain. | Re-run `npm run rag:ingest` after quota recovers. Unchanged successful files are skipped. |
| Wrong embedding dimensions | `getRagConfig` throws unless the env var is 768. SQL raises inside `replace_document_chunks` if the array length differs. | Do not change `GEMINI_EMBEDDING_DIMENSIONS`. Read `SELECT model, dimensions FROM embedding_spaces;` |
| Database connection failure | Probe expects `rag_db_role()` to return `service_role`. The chat route returns 503. | `npm run rag:ingest:dry` still needs the secret key and reads `documents`. Confirm `SUPABASE_URL` and `SUPABASE_SECRET_KEY` locally. Do not print the key. |
| No relevant chunks | Threshold 0.30, empty index, hash still null, or the fact exists only in `src/data`. | `npm run rag:ingest:dry` to see skipped versus pending files. Ask a question that uses words from the Markdown body. |
| Wrong answer even though the right chunk exists | The model misread it, the heading on the chunk is the neighboring section, overlap glued two topics together, or a closer duplicate won. The evaluator's keyword score does not catch this. | Read the chunk text with the inspection query in Part 5. Compare it to the answer. |
| Citations missing | The model returned ids that are not chunk UUIDs, or it returned `insufficient_context` with ids that failed the filter. Empty `source_ids` should still show three sources when chunks exist. PDF links are always missing. Markdown links exist only for keys in `TRUSTED_HREFS`. | Compare the document key with the map in `retrieval.ts`. |
| PDF page looks wrong | One-string extraction becomes page 1. Overlap text belongs to the previous page. A single long line is not split, so a page range can be wide. | `SELECT chunk_index, page_start, page_end, left(content, 120) FROM knowledge_chunks WHERE document_key = '<key>' ORDER BY chunk_index;` |
| Rate limit you did not expect | Local requests share `untrusted`. The global cap is 100 per 24-hour window. The test script increments `__global__`. A denied request is 429. A failed rate-limit RPC on an LLM question is HTTP 503 and does not call Gemini. A directory question is still answered. | `SELECT key, count, window_start FROM rate_limit_buckets WHERE key = '__global__';` Do not select visitor keys into a shared document if you treat the hash as sensitive. Reseting the global row is a write: `UPDATE rate_limit_buckets SET count = 0, window_start = now() WHERE key = '__global__';` only when you mean to zero the production budget. |
| Deleted document still answered | Markdown was removed without `--prune`, or a second PDF key still exists, or the answer is still on screen from before the delete. | `SELECT document_key FROM documents WHERE document_key LIKE '%<name>%';` then prune or `rag:pdf delete`. |
| Knowledge base and database disagree | Ingest was not run, sync rewrote a title and ingest was not run, or a file was edited after the stored hash. | `npm run rag:ingest:dry` prints `[changed]` for files whose hash differs. `npm run rag:check-knowledge` only covers the fields and paths in that script. |
| `check-knowledge` fails on experience files | It looks for slugs that are not the real filenames. | Compare the error path with `knowledge-base/experience/`. The files `cuet.md` and `sj-innovation.md` are the ones ingest uses. |
| Ingest skips a file you edited | The hash matches. The editor may not have saved, or the edit was in `src/data` and not in the Markdown body. | `rag:ingest:dry`. |
| Upload insert fails and a retry also fails | The first attempt may have stored the object (`upsert: false`). A second upload uses a new UUID, so the path differs. The orphan is the first object. | Remove the orphan in the Storage dashboard if you can identify it by time. Do not delete the bucket. |

`npm test` checks chunk packing, validation, source-link rules, and JSON parsing. It does not talk to Gemini or Supabase. A passing unit test does not mean the live index is current.

```bash
npm test
npm run rag:ingest:dry
npm run rag:eval
```

`rag:eval` calls Gemini for every question and writes `tests/evaluation/report-YYYY-MM-DD.json`, which contains question text and answer snippets. There are 40 questions. The script does not read `expected_evidence_classes` or `expected_href`. `--category` filters which questions run. It does not pass a category into `retrieve()`. Some expected keyword lists describe wording that is not in the Markdown (question `q02` expects "Class Activation Map"). A failed keyword check can mean the label is stale rather than the model is wrong. The script prints that metrics do not prove factual correctness. Read the answers.

---

## Part 13 — Maintenance cheat sheet

| Task | Where to make changes | Command | What happens |
|---|---|---|---|
| Add publication | `src/data/publications.ts` and a new `knowledge-base/publications/<id>.md`. Optional: `TRUSTED_HREFS` in `src/lib/rag/retrieval.ts`. | `npm run rag:sync-knowledge` then `npm run rag:check-knowledge` then `npm run rag:ingest` | Sync can rewrite the front-matter title. Ingest embeds the file if the hash is new. The website needs a deploy. The chatbot does not. Citation links need a deploy only if you changed `retrieval.ts`. |
| Add project | `src/data/projects.ts` and a new file under `knowledge-base/projects/`. Put status in the body and in `evidence_class`. | `npm run rag:ingest` | Sync updates the file only when its name equals the generated slug. Ingest indexes whatever `.md` files exist. |
| Correct existing information | The Markdown body for chatbot facts. `src/data/` for the website. Both, when the fact is in both. | `npm run rag:ingest` | Changed files are re-chunked and re-embedded. Old chunks for that document are replaced in one transaction. |
| Add Markdown knowledge | Any new file under `knowledge-base/` with front matter. | `npm run rag:ingest:dry` then `npm run rag:ingest` | The file is a new document key. `src/data` is not required. |
| Upload PDF | A local `.pdf` file. Bucket `portfolio-documents` must exist. | `npm run rag:pdf -- upload <file.pdf> --title "Title" --category publication --evidence-class published` | Stores bytes, then inserts a row. **The insert status `uploaded` does not satisfy the current check constraint.** |
| Process PDF | The document key printed by a successful upload. | `npm run rag:pdf -- process "<document-key>"` | Download, extract, chunk, embed, replace. Skips if the base64 hash matches and status is `completed`. |
| Reprocess PDF | The same document key. | `npm run rag:pdf -- reprocess "<document-key>"` | Same path with the skip disabled. Does not upload a new file. Failure keeps previous chunks. |
| Delete PDF | The document key. | `npm run rag:pdf -- delete "<document-key>"` | Deletes the storage object and the document row. Chunks cascade. |
| Delete Markdown knowledge | Delete the file in `knowledge-base/`. | `npm run rag:ingest -- --prune` | Removes markdown rows that no longer have a file, and their chunks. Does not remove PDFs. |
| Rebuild all embeddings | Same model and 768 dimensions only. There is no working reembed command. | Delete or null the hashes using Part 10, then `npm run rag:ingest`. Re-upload PDFs if you deleted those rows. | Every changed or missing document calls Gemini again. `npm run rag:reembed` exits immediately and writes nothing. |
| Test retrieval and answers | `tests/evaluation/questions.json` | `npm run rag:eval` or `npm run rag:eval -- --threshold 0.40` | Live Gemini and Supabase calls. Writes a report JSON. Does not change chunks. |
| Unit tests | `tests/rag/*.test.ts` | `npm test` | Local only. No network. |
| Preview ingest | — | `npm run rag:ingest:dry` | Reads hashes from Supabase, chunks locally, no Gemini writes. |
| Drift check | `src/data` versus a subset of front matter | `npm run rag:check-knowledge` | Exits 1 on mismatch. Does not write and does not cover every file. |
| Rate-limit concurrency | A database you can pollute | `npm run rag:test-ratelimit` | Increments the real `__global__` bucket. Cleanup uses the wrong column name. |

### Commands as defined in `package.json`

```text
npm run dev                      astro dev --port 8000
npm run build                    astro build
npm run vercel-build             tsx scripts/vercel-build.ts (build + ingest on VERCEL_ENV=production)
npm run rag:sync-knowledge       tsx scripts/sync-knowledge.ts
npm run rag:check-knowledge      tsx scripts/check-knowledge.ts
npm run rag:ingest               tsx scripts/ingest-knowledge.ts
npm run rag:ingest:dry           tsx scripts/ingest-knowledge.ts --dry-run
npm run rag:pdf                  tsx scripts/ingest-pdf.ts
npm run rag:reembed              tsx scripts/reembed.ts
npm run rag:eval                 tsx scripts/evaluate.ts
npm run rag:test-ratelimit       tsx scripts/test-ratelimit.ts
npm test                         node test runner on tests/rag/*.test.ts
```

`--prune` is a script argument, not an npm script:

```bash
npm run rag:ingest -- --prune
npx tsx scripts/ingest-knowledge.ts --dry-run
npx tsx scripts/sync-knowledge.ts --dry-run
```

Sync's `--dry-run` prints front-matter updates and does not write files. It is not the same flag as `rag:ingest:dry`.

---

## Appendix — README claims that differ from the code

| README | Code |
|---|---|
| The knowledge base is generated from `src/data/` and never drifts. | Bodies are hand-written. Sync patches some front matter. Many real paths are invisible to sync. |
| Sync updates `category`, `evidence_class`, `record_id`, and `href` only. | Publication, profile, and education records also set `title`. Projects and research themes do not all set `record_id` or `evidence_class`. Experience entries do not set `title`. |
| After changing the embedding model, `npm run rag:ingest` re-embeds every file because the model metadata no longer matches. | Ingest compares file hashes only. Unchanged files are skipped. A new model name fails the `embedding_spaces` check on files that do get written. |
| `npm run rag:reembed` is the tool for a dimension change and exits with instructions. | It exits 0 after a warning. It contains no implementation behind the warning. |
| Signed PDF URLs are a reason to avoid confidential uploads. | `getSignedUrl()` is never called. The chat API sets PDF `href` to null. The warning is still good advice if a later change starts minting URLs, and the bucket should stay private. |
| Evaluation questions exercise evidence classes. | `expected_evidence_classes` and `expected_href` are not read by `evaluate.ts`. |

---

## File index

| Path | Role |
|---|---|
| `src/lib/rag/config.ts` | Environment and numeric defaults |
| `src/lib/rag/types.ts` | Shared types, including evidence classes |
| `src/lib/rag/chunking.ts` | Markdown and PDF packing |
| `src/lib/rag/embeddings.ts` | Gemini embeddings, normalization, retries |
| `src/lib/rag/ingestion.ts` | Markdown discover, hash skip, embed, replace, prune |
| `src/lib/rag/pdf.ts` | PDF validate, extract, storage, process |
| `src/lib/rag/retrieval.ts` | Question embed, search, diversity, trusted links |
| `src/lib/rag/generation.ts` | Answer call and JSON parse |
| `src/lib/rag/prompts.ts` | System prompt and user prompt |
| `src/lib/rag/validation.ts` | Question and model-JSON checks |
| `src/lib/rag/logging.ts` | Request logs |
| `src/lib/supabase/client.ts` | Service-role client and role probe |
| `src/pages/api/chat.ts` | HTTP endpoint |
| `src/components/chatbot/ChatWidget.astro` | Browser UI |
| `src/components/chatbot/render.ts` | Safe markdown and citation rendering |
| `scripts/sync-knowledge.ts` | Front-matter patch |
| `scripts/check-knowledge.ts` | Partial drift check |
| `scripts/ingest-knowledge.ts` | Markdown ingest CLI |
| `scripts/ingest-pdf.ts` | PDF CLI |
| `scripts/reembed.ts` | Stub |
| `scripts/evaluate.ts` | Labeled evaluation |
| `scripts/test-ratelimit.ts` | Concurrency test |
| `scripts/_loadEnv.ts` | Loads `.env.local` for scripts |
| `supabase/migrations/001`–`005` | Extension, tables, replace, search, rate limit |
| `knowledge-base/` | Source prose |
| `tests/rag/` | Unit tests |
| `tests/evaluation/questions.json` | 40 labeled questions |
