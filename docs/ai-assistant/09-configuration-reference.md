# Environment variables and configuration

`getRagConfig()` in [`src/lib/rag/config.ts`](../../src/lib/rag/config.ts) is the reader for chat and for ingest scripts. It runs when called, not at import. [`scripts/_loadEnv.ts`](../../scripts/_loadEnv.ts) loads `.env.local` for scripts. The Astro dev server does not copy `.env.local` into `process.env` for dynamic lookups, so `loadLocalEnvFile` loads it once on the first `getRagConfig()` call.

Precedence, from the code:

1. `process.env` at call time, which on Vercel is the platform environment.
2. On a machine where `.env.local` exists, that file is loaded into `process.env` if the keys are not already set. `process.loadEnvFile` does not override existing variables. **Not verified** against a case where both are set; Node's documented behaviour is that existing keys win.
3. If the variable is missing or empty, `intEnv` / `floatEnv` / `optionalEnv` use the code default. `requireEnv` throws.
4. `.env.example` is not read.

Empty string is treated as missing (`if (!val)`).

Production Vercel values are **Not verified**. The local file was inspected for non-secret values only. Secrets are described as configured or not, never copied.

`SUPABASE_DB_URL` is in the local file and is not read by application code.

## Variable reference

| Variable | Purpose | Required? | Default | Used by | Server or client | Notes |
|---|---|---|---|---|---|---|
| `GEMINI_API_KEY` | Gemini client | Required for any RAG or ingest | none | `createGeminiClient` | Server | Local file has a non-empty value. Not printed |
| `GEMINI_EMBEDDING_MODEL` | Embedding model id | Optional | `gemini-embedding-001` | embed calls and SQL `query_model` | Server | Local value `gemini-embedding-001`. Changing it requires a full re-embed. No silent fallback |
| `GEMINI_GENERATION_MODEL` | Gemini answer model | Optional | `gemini-3.5-flash-lite` | `generate` when Sonnet is off | Server | Local value `gemini-3.5-flash-lite`. Ignored for the answer when Sonnet endpoints resolve |
| `GEMINI_EMBEDDING_DIMENSIONS` | Vector size | Optional but must be 768 if set | 768 | config check | Server | Any other integer throws. Column type stays `vector(768)` |
| `LLM_API_ENDPOINT_SONNET` | Azure Anthropic URL | Optional triplet | empty | `sonnet.ts` | Server | Must be `https://` and end with `/anthropic/v1/messages`. Ignored when `VERCEL=1`. Local triplet is set |
| `LLM_API_KEY_SONNET` | Azure key | Optional triplet | empty | `sonnet.ts` | Server | Local key is set. Not printed |
| `LLM_DEPLOYMENT_NAME_SONNET` | Deployment id sent as `model` | Optional triplet | empty | `sonnet.ts` | Server | Local value `claude-sonnet-4-6` |
| `LLM_API_ENDPOINT_SONNET_1` | Fallback URL | Optional second triplet | empty | `sonnet.ts` | Server | Local triplet is set |
| `LLM_API_KEY_SONNET_1` | Fallback key | Optional second triplet | empty | `sonnet.ts` | Server | Local key is set. Not printed |
| `LLM_DEPLOYMENT_NAME_SONNET_1` | Fallback deployment | Optional second triplet | empty | `sonnet.ts` | Server | Local value `claude-sonnet-4-6` |
| `SUPABASE_URL` | Project URL | Required | none | Supabase client | Server | Local value is set. Not printed |
| `SUPABASE_SECRET_KEY` | Service role key | Required | none | Supabase client | Server | Must start with `sb_secret_` or `eyJ`. Local value is set. Not printed |
| `SUPABASE_DB_URL` | None in this repo | Unused | | nowhere | | Present locally. **Read but unused** |
| `RATE_LIMIT_SECRET` | IP hash salt | Required for chat | none | `getVisitorKey` | Server | Local value is set. Not printed |
| `RATE_LIMIT_MAX_REQUESTS` | Per-visitor LLM cap | Optional | 10 | LLM primary bucket | Server | Local `10`. Example `10` |
| `RATE_LIMIT_WINDOW_SECONDS` | Per-visitor window | Optional | 600 | LLM primary bucket | Server | Local `600` |
| `GLOBAL_RATE_LIMIT_MAX_REQUESTS` | Shared LLM cap | Optional | 100 | LLM secondary bucket | Server | Example `100`. Local **`500`**. Production **Not verified** |
| `GLOBAL_RATE_LIMIT_WINDOW_SECONDS` | Shared window | Optional | 86400 | LLM secondary bucket | Server | Local `86400`. Fixed window, not midnight |
| `DIRECTORY_RATE_LIMIT_MAX_REQUESTS` | Directory daily cap | Optional | 100 | `dir:d:` bucket | Server | Example `100`. Local unset, so 100 |
| `DIRECTORY_RATE_LIMIT_WINDOW_SECONDS` | Directory daily window | Optional | 86400 | `dir:d:` bucket | Server | Local unset |
| `DIRECTORY_BURST_MAX_REQUESTS` | Directory burst cap | Optional | 20 | `dir:b:` bucket | Server | Local unset |
| `DIRECTORY_BURST_WINDOW_SECONDS` | Directory burst window | Optional | 60 | `dir:b:` bucket | Server | Local unset |
| `CHUNK_TARGET_TOKENS` | Chunk packing target | Optional | 400 | ingest | Server | Local unset |
| `CHUNK_OVERLAP_TOKENS` | Overlap size | Optional | 60 | ingest | Server | Local unset. Applied as characters times 3 |
| `RAG_TOP_K` | Chunks in the prompt | Optional | 5 | `retrieve` | Server | Local unset |
| `RAG_SIMILARITY_THRESHOLD` | Minimum cosine similarity | Optional | 0.30 | SQL and a second filter | Server | Local unset. Comment says uncalibrated |
| `RAG_MAX_CHUNKS_PER_DOCUMENT` | Diversity cap | Optional | 3 | `retrieve` | Server | Local unset |
| `RAG_CONTEXT_BUDGET_CHARS` | Max chunk characters | Optional | 12000 | `retrieve` | Server | Local unset |
| `PDF_MAX_BYTES` | Upload size cap | Optional | 10485760 | PDF validation | Server | Local unset |
| `PDF_INGEST_WEBHOOK_SECRET` | Worker bearer | Required for the worker to accept work | none | `ingest-worker.ts` | Server | Not read by `getRagConfig`. Local value is set. Not printed. Also expected in Supabase vault as `pdf_ingest_webhook_secret` |
| `TURNSTILE_SITE_KEY` | Unused | Optional | unset | config object only | Server | **Documented in `.env.example`, not implemented** |
| `TURNSTILE_SECRET_KEY` | Unused | Optional | unset | config object only | Server | Same |
| `VERCEL` | Disables Sonnet | Set by the platform | unset locally | `sonnet.ts` | Server | Value `1` clears Sonnet endpoints |
| `VERCEL_ENV` | Gates production ingest | Set by the platform | unset locally | `isProductionDeploy` | Build | Only `production` ingests |
| `RAG_INTEGRATION_TESTS` | Enables PDF lifecycle tests | Optional | unset | `pdf-lifecycle.integration.test.ts` | Test | Must be `1`, and the URL must not look like production |

## Not environment variables

These are constants. Changing them means editing code.

| Constant | Value | File |
|---|---|---|
| `candidateMultiple` | 4 | `config.ts` |
| `chunkCountTokensMax` | 1800 | `config.ts` |
| `chunkHardTokenLimit` | 2048 | `config.ts` |
| `CHAT_DEADLINE_MS` | 45000 | `chat-request.ts` |
| `GENERATION_TIMEOUT_MS` | 25000 | `generation.ts` |
| `MAX_OUTPUT_TOKENS` | 1024 | `generation.ts` |
| `MAX_QUESTION_LENGTH` | 1000 | `validation.ts` |
| `MAX_JOBS_PER_INVOCATION` | 3 | `ingest-worker.ts` |
| `PDF_MAX_PAGES` | 100 | `pdf-jobs.ts` |
| `PDF_MAX_CHARS` | 500000 | `pdf-jobs.ts` |
| `MIN_EXTRACTED_CHARS` | 100 | `pdf.ts` |
| Vercel `maxDuration` | 300 | `astro.config.mjs` |
| Embedding retry count | 3 | `retrieve` passes 3; `embedWithRetry` default is also 3 |

## Obsolete, duplicated, or easy to confuse

| Item | Situation |
|---|---|
| `GLOBAL_RATE_LIMIT_MAX_REQUESTS` | Default 100, example 100, local 500. The running process uses whichever is in its environment |
| `consume_rate_limit` versus `consume_dual_rate_limit` | 009 keeps the old function as a wrapper. The client prefers the dual function and falls back only for the LLM policy |
| Migration 005 comment "sliding-window" | The implementation is a fixed window. 009's comment matches the code |
| `TRUSTED_HREFS` versus `public-resources.ts` | Two URL maps. The HTTP response uses `public-resources.ts` |
| Turnstile variables | Example and config only |
| `SUPABASE_DB_URL` | Local only, unread |
| `rag:reembed` | Script exits before doing work. Not a configured mode |
| Sonnet versus `GEMINI_GENERATION_MODEL` | Both can be set. Sonnet wins off Vercel. Gemini wins on Vercel. Embeddings always use the Gemini embedding model |

## What this file cannot tell you

The Vercel project environment, the Supabase vault, the Storage bucket's public flag, and the Google AI Studio quota are not in the repository. Treat them as **Not verified** until someone with access reads them in those consoles.
