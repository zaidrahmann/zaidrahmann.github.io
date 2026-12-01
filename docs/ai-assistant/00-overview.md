# Portfolio assistant — overview and architecture

This document describes the assistant that is implemented in this repository. It is the index for the rest of `docs/ai-assistant/`. Behaviour below is taken from the current source. Where a value depends on deployment settings that are not in the repository, it is marked **Not verified**.

## Reading order

| Document | What it answers |
|---|---|
| [00-overview.md](00-overview.md) | What the system is, and how the pieces fit |
| [01-request-lifecycle.md](01-request-lifecycle.md) | What happens after a visitor sends a message |
| [02-intent-classification.md](02-intent-classification.md) | Which questions never reach the model |
| [03-rag-pipeline.md](03-rag-pipeline.md) | Embeddings, retrieval, and indexed sources |
| [04-prompts-and-generation.md](04-prompts-and-generation.md) | Prompts, Gemini, and the local Sonnet path |
| [05-grounding-and-citations.md](05-grounding-and-citations.md) | How answers are checked and which links are shown |
| [06-rate-limiting-and-quotas.md](06-rate-limiting-and-quotas.md) | Application limits and provider quotas |
| [07-security-and-privacy.md](07-security-and-privacy.md) | Secrets, injection, privacy, and rendering |
| [08-ingestion-and-knowledge-base.md](08-ingestion-and-knowledge-base.md) | Markdown and PDF ingestion |
| [09-configuration-reference.md](09-configuration-reference.md) | Environment variables |
| [10-database-and-supabase.md](10-database-and-supabase.md) | Tables, functions, and migrations |
| [11-testing-and-evaluation.md](11-testing-and-evaluation.md) | What the tests prove |
| [12-operations-and-troubleshooting.md](12-operations-and-troubleshooting.md) | How to run and debug the assistant |
| [13-glossary.md](13-glossary.md) | Terms as this codebase uses them |
| [architecture.md](architecture.md) | Diagrams only |
| [behaviour-matrix.md](behaviour-matrix.md) | One table of paths and settings |
| [14-findings.md](14-findings.md) | Gaps found during this audit |

Older notes in [`docs/RAG_SYSTEM_GUIDE.md`](../RAG_SYSTEM_GUIDE.md) and [`docs/PDF_STORAGE_INGESTION.md`](../PDF_STORAGE_INGESTION.md) are not the source of truth for this set. Where they disagree with the code, the code wins. Known disagreements are recorded in [14-findings.md](14-findings.md).

## 1. What the assistant is designed to do

The assistant answers questions about Zaid Rehman's public academic portfolio: background, research, publications, projects, experience, skills, and the public contact channels already published on the site.

It is not a general-purpose chatbot that stores a conversation. The browser sends one question string. The server does not load earlier turns. The system prompt tells the model that earlier turns are not evidence (`SYSTEM_PROMPT` rule 28 in [`src/lib/rag/prompts.ts`](../../src/lib/rag/prompts.ts)).

Two different answering mechanisms exist:

1. **Deterministic answers.** Contact lookups, current age, date of birth, the public city, exclusive private-life and financial refusals, incomplete questions, and a few unspecified personal attributes (height, eye colour, and similar) are written in TypeScript from `src/data`. They do not embed the question and do not call a generation model.
2. **Retrieval-augmented generation.** Every other admitted question is embedded, searched in Supabase, and sent to a generation model together with the retrieved passages. The model's JSON is then rewritten by a deterministic grounding pass before the browser sees it.

An empty retrieval does not skip generation. [`generate()`](../../src/lib/rag/generation.ts) is still called so the model can write a short general explanation. Grounding then decides what of that text may be shown.

## 2. Intended audience

The widget copy addresses site visitors ("Ask about Zaid"). The implementation is a public, unauthenticated HTTP endpoint. There is no signed-in user, no per-account history, and no admin chat UI.

## 3. Scope and limitations

The assistant will:

- Quote public contact values from [`src/data/public-contact.ts`](../../src/data/public-contact.ts) when the question is classified as a directory lookup.
- Calculate completed age in `Asia/Dhaka` from `site.dateOfBirth` in [`src/data/site.ts`](../../src/data/site.ts).
- Refuse exclusive questions about relationships, family, lifestyle, sensitive personal topics, and Zaid's finances, using fixed sentences in [`src/lib/rag/private-life.ts`](../../src/lib/rag/private-life.ts).
- Answer portfolio questions from retrieved Markdown and PDF chunks, then drop sentences that the grounding pass cannot tie to those chunks.
- Allow a short general explanation of a topic the portfolio does not document, without listing those neighbouring chunks as sources.

The assistant will not:

- Remember the conversation. Each POST body is `{ question }` only ([`ChatWidget.astro`](../../src/components/chatbot/ChatWidget.astro)).
- Schedule meetings, forward messages, or accept invitations. Those sentences are hard-coded refusals.
- Disclose a phone number, home address, WhatsApp or Telegram account, transcript, or referee contact. Those channels are withheld in the contact catalog.
- Run OCR. A PDF with fewer than 100 extracted characters fails ingestion.
- Use an approximate vector index. Search is an exact cosine scan. See [10-database-and-supabase.md](10-database-and-supabase.md).
- Provide a mathematical guarantee that an answer is true. Grounding is lexical. See [05-grounding-and-citations.md](05-grounding-and-citations.md).

A market question that does not refer to Zaid, such as an average salary in a country, is **not** caught by the financial-privacy classifier. That classifier requires `he`, `him`, `his`, or `zaid` in the text (`ABOUT_HIM` in `private-life.ts`). The question continues into retrieval and generation.

## 4. Why this is a portfolio assistant

The system prompt opens with a fixed role: answer visitors about Zaid's academic background, research, publications, projects, professional experience, and technical interests. Deterministic handlers exist specifically so email, age, city, and private-life answers cannot be taken from a retrieved passage or invented by the model. Citation links are not model-generated URLs. They are resolved from [`src/data/public-resources.ts`](../../src/data/public-resources.ts).

A general technical question is still allowed, on purpose, by system-prompt rule 21: one or two sentences on the basic idea, then a suggestion to read external documentation. Claims that Zaid used a technique are a separate rule (rule 22): a shared keyword is not evidence.

## 5. Technology stack

Verified from [`package.json`](../../package.json), [`astro.config.mjs`](../../astro.config.mjs), and the modules under `src/lib/rag/`.

| Layer | Implementation |
|---|---|
| Site | Astro 7, static pages, Tailwind CSS 4 |
| On-demand routes | `@astrojs/vercel` adapter, `output` stays static, `prerender = false` on `/api/chat` and `/api/rag/ingest-worker` |
| Chat UI | [`src/components/chatbot/ChatWidget.astro`](../../src/components/chatbot/ChatWidget.astro), [`render.ts`](../../src/components/chatbot/render.ts) |
| Orchestration | [`src/pages/api/chat.ts`](../../src/pages/api/chat.ts) → [`handleChatRequest()`](../../src/lib/rag/chat-request.ts) |
| Embeddings | `@google/genai`, model id from `GEMINI_EMBEDDING_MODEL` |
| Generation | Gemini via `@google/genai`, or local Azure Anthropic Sonnet via `fetch` in [`sonnet.ts`](../../src/lib/rag/sonnet.ts) |
| Database | Supabase Postgres, `pgvector` extension, service-role client |
| PDF text | `unpdf` 2.2.3 (`extractText`, `mergePages: false`) |
| Tests | Node.js built-in test runner (`node:test`), `tsx` |

There is no separate application server, no Redis, and no conversation table.

## 6. External services

| Service | Responsibility | Called from |
|---|---|---|
| Google Gemini API | `countTokens` and `embedContent` for every retrieval; `generateContent` for answers when Sonnet is not selected | [`embeddings.ts`](../../src/lib/rag/embeddings.ts), [`generation.ts`](../../src/lib/rag/generation.ts) |
| Azure AI Foundry Anthropic Messages | Answer text only, and only when all three Sonnet variables for a slot are set **and** `VERCEL` is not `1` | [`sonnet.ts`](../../src/lib/rag/sonnet.ts) |
| Supabase Postgres | Documents, chunks, rate-limit buckets, PDF jobs, staging, RPCs | [`src/lib/supabase/client.ts`](../../src/lib/supabase/client.ts) |
| Supabase Storage | Private PDF objects in bucket `portfolio-documents` | [`pdf.ts`](../../src/lib/rag/pdf.ts), storage trigger in migration 006 |
| Vercel | Hosts the site, the chat function, and the PDF worker. Sets `x-vercel-forwarded-for`. Production builds also run Markdown ingest | [`vercel.json`](../../vercel.json), [`scripts/vercel-build.ts`](../../scripts/vercel-build.ts) |
| Cloudflare Turnstile | **Read and unused.** Keys are optional fields on `RagConfig`. No route checks a token. | [`config.ts`](../../src/lib/rag/config.ts) |

Google's project RPM, TPM, and RPD are **Not verified** from this repository. See [06-rate-limiting-and-quotas.md](06-rate-limiting-and-quotas.md).

## 7. Frontend, backend, database, model, ingestion

```mermaid
flowchart LR
  visitor[Visitor browser]
  widget[ChatWidget.astro]
  api[POST /api/chat]
  det[Deterministic handlers]
  rag[retrieve and generate]
  sb[(Supabase)]
  gem[Gemini embeddings]
  model[Gemini or local Sonnet]
  ingest[Ingest scripts and PDF worker]

  visitor --> widget --> api
  api --> det
  api --> rag
  rag --> gem
  rag --> sb
  rag --> model
  ingest --> gem
  ingest --> sb
```

- **Frontend.** The widget renders suggestions, posts JSON, and mounts the answer with `createElement` / `textContent`. It does not import the Supabase client or the RAG runtime.
- **Backend.** Astro API routes. Chat work is synchronous inside one request, bounded by a 45-second `AbortController` (`CHAT_DEADLINE_MS` in `chat-request.ts`). The platform `maxDuration` is 300 seconds (`astro.config.mjs`) because the PDF worker needs it. Chat aborts itself earlier.
- **Database.** Service-role only. Row Level Security is enabled and `anon` / `authenticated` are revoked. The browser never receives the secret key.
- **Model provider.** Embeddings always use Gemini. Generation uses Gemini on every Vercel runtime (`VERCEL=1` clears Sonnet endpoints). Local `astro dev` uses Sonnet when the local Sonnet variables are set.
- **Ingestion.** Markdown ingest is a manual script, and also a production Vercel build step. PDF ingest is asynchronous: Storage trigger and `pg_cron` call `/api/rag/ingest-worker`, which returns HTTP 202 and processes jobs after the response on Vercel (`waitUntil`).

## 8. Synchronous and asynchronous work

| Work | Mode |
|---|---|
| Widget `POST /api/chat` | Synchronous request/response |
| Widget `GET /api/chat` allowance read | Synchronous, does not increment counters |
| Validation, classification, deterministic answers | Synchronous, in process |
| Query embedding, `match_knowledge_chunks`, generation, grounding | Synchronous inside the chat request |
| Markdown `rag:ingest` during `vercel-build` | Synchronous in the build; the deploy fails if ingest exits non-zero |
| PDF worker | HTTP 202, then up to 3 jobs in the background on Vercel |
| `pg_cron` job `rag-pdf-reconcile` | Every minute, inside Postgres (`* * * * *` in migration 006) |
| Embedding retries | Inside the chat or ingest process: up to 3 attempts, delay `2^attempt * 1500ms` plus up to 500ms jitter |

## 9. Persistent and transient data

**Persistent**

- `documents`, `knowledge_chunks`, `embedding_spaces`
- `rate_limit_buckets` (hashed visitor keys and `__global__`, plus `dir:d:` / `dir:b:` keys)
- `pdf_ingestion_jobs`, `pdf_chunk_staging`
- Storage objects under `portfolio-documents`
- Source Markdown in `knowledge-base/` and structured records in `src/data/`

**Transient**

- The visitor question, retrieved chunk text, model JSON, and the final answer. None of these are written by `handleChatRequest`.
- Logs: request id, durations, chunk count, policy, and error category. The logger is written not to include the question, API keys, or raw IP ([`logging.ts`](../../src/lib/rag/logging.ts)). Provider error messages passed to `logError` can still contain upstream text. See [07-security-and-privacy.md](07-security-and-privacy.md).
- PDF temp files in the OS temp directory during a job, deleted by the worker after use.
- In-memory Supabase client singleton for the life of the serverless instance.

Chat transcripts are not stored. **Not verified:** whether Vercel or Google retain the request in their own logs. That is outside this repository.

## 10. Deployment versus runtime

**Build (`npm run vercel-build`)**

1. `astro build` prerenders the portfolio. `/api/chat` and the worker are left as serverless functions.
2. If `VERCEL_ENV === 'production'`, the script runs `npm run rag:ingest -- --prune`. Preview and local builds skip ingest ([`deploy-ingest.ts`](../../src/lib/rag/deploy-ingest.ts)).
3. Credentials are read at script runtime from the environment. They are not baked into client bundles. `getRagConfig()` is not called at module load.

**Runtime**

- A visitor message hits `POST`. Config is loaded per request, including `.env.local` once on a machine where that file exists (`loadLocalEnvFile` in `config.ts`). On Vercel the file is absent.
- PDF uploads do not ride along with the site deploy. They enter through Storage and the worker.

Production Vercel environment values, including whether migration 009 is applied and whether the Storage bucket exists, are **Not verified** from the repository.

## High-level request path

Components in this diagram exist in the current code. Turnstile is omitted because nothing calls it.

```mermaid
flowchart TD
  visitor[Visitor]
  widget[ChatWidget]
  api[POST /api/chat]
  validate[validateChatRequest]
  policy[classifyChatRateLimitPolicy]
  limit[consumePolicyRateLimit]
  direct[composeVisitorChat deterministic]
  embed[embedWithRetry RETRIEVAL_QUERY]
  search[match_knowledge_chunks]
  prompt[buildUserPrompt]
  gen[generate Gemini or Sonnet]
  ground[groundVisitorAnswer]
  cite[selectVisibleSources and resolveVisitorResources]
  render[mountChatAnswer]

  visitor --> widget --> api --> validate --> policy --> limit
  limit -->|directory policy| direct --> render
  limit -->|llm policy| embed --> search --> prompt --> gen --> ground --> cite --> render
```

The directory branch does not construct a Gemini client. That is explicit in `runChat` when `policy === 'directory'`.

## Status of this overview

| Claim | Status |
|---|---|
| Two policies, directory and LLM, selected by `shouldBypassRetrieval` | Verified implementation |
| Embeddings always Gemini; generation Gemini or local Sonnet | Verified implementation |
| Unit tests covering those branches | Tested behaviour: `npm test` in this audit, 439 pass, 0 fail |
| Live Supabase contents, Vercel env, Google quota | Not verified |
