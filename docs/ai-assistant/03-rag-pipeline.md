# RAG pipeline and knowledge retrieval

Retrieval runs only after `classifyChatRateLimitPolicy` returns `'llm'`. Directory answers never call `retrieve`. This document covers the path that does.

Entry point: [`retrieve()`](../../src/lib/rag/retrieval.ts).

## Knowledge sources

| Source | Indexed in `knowledge_chunks`? | Also used without retrieval |
|---|---|---|
| `knowledge-base/**/*.md` | Yes, after `rag:ingest` | The files are not read during a chat request |
| `src/data/site.ts`, `education.ts`, `experience.ts`, `publications.ts`, `projects.ts`, `research.ts` | No. `rag:sync-knowledge` copies selected fields into Markdown front matter. Chat reads these modules directly for age, contact, city, employment correction, CGPA, and publication status | Yes |
| `src/data/public-contact.ts` | No | Directory answers and prompt injection of contact facts |
| `src/data/public-resources.ts` | No | Visitor-facing source links after retrieval |
| `src/data/news.ts` | No sync record and no knowledge-base file | Not retrieved |
| PDF objects in Storage bucket `portfolio-documents` | Yes, after the worker or `rag:pdf` embeds them | Not read as files during chat. Search uses chunk rows only |
| Visitor chat history | No | Not sent |

Markdown files present in the repository at the time of this audit:

- `profile.md`, `education.md`, `skills.md`, `research-interests.md`
- `experience/`: `sysonex.md`, `sj-innovation.md`, `cuet.md`
- `projects/`: `cam-poem-project.md`, `documind-rag.md`, `fithoba.md`, `llm-systems.md`, `cloud-xr.md`, `federated-feature-envy.md`, `skill-gap-framework.md`
- `publications/`: `cam-poem.md`, `spark-nids.md`, `burn-depth.md`, `feature-envy.md`, `credittransact.md`, `cse-questions.md`, `bdroadrisk.md`, `skill-assessment.md`, `spark-xgboost.md`
- `research/`: `research-proposal.md`, `federated-learning.md`, `distributed-cloud.md`, `efficient-ai-systems.md`, `medical-image-analysis.md`

Whether those files' chunks exist in the connected database is **Not verified**. Ingest is not part of `astro dev`.

`skills.md` and `research-interests.md` are discovered by ingest because they are `.md` files. `sync-knowledge.ts` does not list a `skills.md` record. Their front matter is hand-maintained.

## Ingestion, short form

Full operational steps are in [08-ingestion-and-knowledge-base.md](08-ingestion-and-knowledge-base.md).

For one Markdown file, [`processMarkdownFile()`](../../src/lib/rag/ingestion.ts):

1. Reads the file. `document_key` is the path relative to `knowledge-base/` with forward slashes (`toDocumentKey`).
2. SHA-256 of the **entire file** including front matter (`hashContent`). If it equals `documents.active_content_hash`, the file is skipped. No embedding call.
3. Parses front matter. Chunks the body with `chunkMarkdown`.
4. Embeds each chunk with task type `RETRIEVAL_DOCUMENT`. `countTokens` runs first. Above 1800 tokens the chunk is re-split at 60% of the target and embedded again. A second token-limit failure propagates.
5. Calls `replace_document_chunks` in one transaction: advisory lock, hash check, delete old active chunks, insert new chunks, set `active_content_hash`.
6. On embed or replace failure, calls `mark_document_failed` and continues with the next file. Previous chunks remain if the replace did not commit.

Prune (`--prune`) deletes `documents` rows with `source_kind = 'markdown'` whose key is not in the file list. It runs only when every discovered file succeeded or was unchanged (`shouldPrune`). Chunk rows go with the document via `ON DELETE CASCADE`.

## Chunking

[`src/lib/rag/chunking.ts`](../../src/lib/rag/chunking.ts).

| Setting | Code default | Environment override |
|---|---|---|
| Target size | 400 estimated tokens | `CHUNK_TARGET_TOKENS` |
| Overlap | 60 estimated tokens | `CHUNK_OVERLAP_TOKENS` |
| Estimate | `ceil(characters / 3)` | none |
| Real limit before embed | 1800 tokens (`chunkCountTokensMax`, not an env var) | none |
| Hard limit constant | 2048 (`chunkHardTokenLimit`, not an env var) | none |

The estimate is not Gemini's tokenizer. `countTokens` on the embedding model is the check that can reject a chunk.

Markdown packing:

- Split the body into headings, paragraphs, fenced code, and tables. Code fences and tables stay intact.
- Headings update `activeHeading` and are not emitted alone.
- When the next unit would exceed the target, the current chunk is emitted.
- Overlap is the last `overlapTokens * 3` characters of the previous body, prepended to the next chunk. It is a character tail, not a token-aligned span.
- A unit larger than the target is split on line boundaries.

PDF packing (`packPdfPages`) keeps page numbers on `page_start` / `page_end` and uses the same target and overlap.

Each chunk stores `content_hash` = SHA-256 of the chunk text that will be embedded, which includes the overlap prefix.

Local `.env.local` does not set the chunk variables, so local ingest uses 400 and 60. Production overrides are **Not verified**.

## Embeddings

[`src/lib/rag/embeddings.ts`](../../src/lib/rag/embeddings.ts).

| Item | Value |
|---|---|
| Provider | Google Gemini, `@google/genai` `GoogleGenAI` |
| Model | `process.env.GEMINI_EMBEDDING_MODEL`, default `gemini-embedding-001`. Local `.env.local` sets `gemini-embedding-001` |
| Dimensions | `GEMINI_EMBEDDING_DIMENSIONS`, required to be 768. `getRagConfig` throws otherwise. Local file sets `768` |
| Query task type | `RETRIEVAL_QUERY` |
| Document task type | `RETRIEVAL_DOCUMENT` |
| Preprocessing | The question string is embedded as passed. Retrieval uses `questionForRetrieval`, which may be a private-life remainder. There is no lowercasing or stop-word removal |
| Output check | Length must be 768. The vector is L2-normalized in process. Norm must be within `1e-4` of 1. The code comment states that `gemini-embedding-001` below 3072 dimensions needs this caller-side normalization |
| Similarity | Not computed in TypeScript. SQL uses cosine distance. See below |
| Token count | `countTokens` on the embedding model before every `embedContent`, including each retry |
| Retries | 3 attempts. Retries on message text containing `429`, `RESOURCE_EXHAUSTED`, `503`, `UNAVAILABLE`, or `Too Many Requests`. Delay `2^attempt * 1500 + random(0..500)` ms. `TokenLimitError` is not retried |
| Fallback model | None |

`embedWithRetry` is used for both queries and documents. A chat query therefore spends one `countTokens` and one `embedContent` on the success path, and both again on each retry.

## Retrieval

```mermaid
flowchart TD
  q[Retrieval question text]
  emb[embedWithRetry RETRIEVAL_QUERY]
  rpc[match_knowledge_chunks]
  thr[Drop below similarity threshold]
  dup[Drop duplicate content hash]
  div[Max chunks per document]
  bud[Character budget and top K]
  out[RetrievalResult]

  q --> emb --> rpc --> thr --> dup --> div --> bud --> out
```

### SQL function

Current definition: `public.match_knowledge_chunks` in [`supabase/migrations/006_pdf_storage_ingestion.sql`](../../supabase/migrations/006_pdf_storage_ingestion.sql). It replaces the body from migration 004. Migration 004 is still required because it created the function; 006 replaces it.

Arguments from `retrieve()`:

| Argument | Value |
|---|---|
| `query_embedding` | `vector(768)` |
| `match_count` | `topK * candidateMultiple` = `5 * 4` = 20 unless `RAG_TOP_K` changes. `candidateMultiple` is the constant 4, not an env var |
| `filter_categories` | the request `category` as a one-element array, or null |
| `min_similarity` | `RAG_SIMILARITY_THRESHOLD`, default `0.30` |
| `query_model` | `config.embeddingModel` |

Similarity is `1 - (embedding <=> query_embedding)`. `<=>` is pgvector cosine distance. The function orders by similarity descending in the migration 006 body (`ORDER BY similarity DESC`). There is no HNSW or IVFFlat index. Migration 002 states that the scan is exact and that an approximate index should be added only if the corpus grows.

Markdown rows must be active, match the model name, be 768-dimensional, and belong to a document with `active_content_hash` set.

PDF rows must also have `documents.is_active`, `deleted_at` null, `ingest_status = 'completed'`, a searchable generation equal to the chunk generation, and a live `storage.objects` row in the document's bucket. A deleted or unverified PDF cannot be retrieved even if chunk rows remain.

### Application filters

After the RPC, `retrieve` does the following in order:

1. Drops candidates below `similarityThreshold` again.
2. Drops duplicate content. The SQL row includes `content_hash`. The TypeScript type `RetrievedChunk` does not declare it, so the code reads it with a cast. If it is missing, the first 64 characters of `content` are used as the key.
3. Keeps at most `maxChunksPerDocument` (default 3) chunks from one `document_key`, walking the similarity order. Stops this loop after `topK * 2` kept chunks.
4. Fills a character budget `contextBudgetChars` (default 12000) and stops at `topK` (default 5).

If every candidate is filtered out, the result is `{ chunks: [], abstained: true, reason }` and generation still runs.

### What is sent to the model

`buildUserPrompt` sends the **filtered** chunk list, not the candidate pool of 20. The list is one JSON array on a `RETRIEVED_PASSAGES=` line. Each object is:

```text
{ "source_index", "id", "title", "category", "source_kind", "heading", "page", "content" }
```

`heading` and `page` are JSON `null` when the chunk has none. The chunk's similarity score is not included. Evidence class is a column on the document and is stored in chunk metadata at ingest, but `buildUserPrompt` does not add `evidence_class` as its own field. The system prompt still tells the model what evidence classes mean. Whether a chunk body contains the class depends on the source Markdown.

### Defaults in force locally

`getRagConfig` defaults, and the local `.env.local` does not override them:

| Key | Value |
|---|---|
| `RAG_TOP_K` | 5 |
| `candidateMultiple` | 4 |
| `RAG_SIMILARITY_THRESHOLD` | 0.30 |
| `RAG_MAX_CHUNKS_PER_DOCUMENT` | 3 |
| `RAG_CONTEXT_BUDGET_CHARS` | 12000 |

The config comment says 0.30 is uncalibrated and points at `npm run rag:eval`. That script calls the live embedding and generation APIs. It is not part of `npm test`.

## Passage selection is not a second ranker

There is no cross-encoder, no maximal marginal relevance, and no full-text search. Diversity is the per-document cap. Ranking is cosine similarity from Postgres, then the filters above.

`buildSourceReferences` is not retrieval. It runs after grounding and only chooses which of the already retrieved chunks are citation candidates.
