# Rate limiting, quotas, and resource management

Chat admission is implemented in [`src/lib/rag/rate-limit.ts`](../../src/lib/rag/rate-limit.ts) and SQL function `consume_dual_rate_limit` (migration [`009_dual_rate_limit.sql`](../../supabase/migrations/009_dual_rate_limit.sql)). Google's own quotas are separate and are not read by this code.

## Visitor identity

`getVisitorKey(request, RATE_LIMIT_SECRET)`:

1. Reads only `x-vercel-forwarded-for`. `x-forwarded-for`, `x-real-ip`, and similar headers are ignored.
2. Trims the value. If it does not match `^[\d.:a-fA-F]+$`, the key material is the literal `untrusted`. A comma-separated list fails the pattern and becomes `untrusted`.
3. Returns SHA-256 hex of `secret + ':' + ip`. The raw IP is not stored.

Outside Vercel, the header is absent, so every local visitor shares the key `sha256(secret + ':untrusted')`. One local loop can exhaust the per-visitor LLM bucket for every other local caller. **Verified** from the function. Production header format is **Externally dependent**: this code assumes the header is a single IP literal.

The secret value is not recorded in this document.

## Application limits

Windows are fixed, not sliding. The window starts at `window_start` and lasts `window_seconds`. It does not reset at midnight. Migration 005's comment says "sliding-window". The function body, migration 009, and `consumeDualBuckets` implement a fixed window. The comment in 005 is wrong.

Counters increment only when the request is allowed. A 429 does not write. The slot is taken **before** retrieval and generation. A later 503 still consumed the slot.

If the RPC throws, the behaviour depends on the policy:

| Policy | On backend error | HTTP status | Gemini called? |
|---|---|---|---|
| `llm` | `allowed: false`, `reason: 'backend_unavailable'`, `failOpen: false` | 503 | no |
| `directory` | `allowed: true`, `failOpen: true` | 200 | no |

LLM traffic **fails closed**: a database outage does not let unbounded model calls through. The visitor sees `LLM_BACKEND_UNAVAILABLE_MESSAGE`. The log field `rateLimitEvent` is `'backend_unavailable'`.

Directory traffic **fails open**: contact, age, city, and exclusive-privacy answers still work during a database outage, because no model is called on the directory path.

### LLM, per visitor

| Item | Value |
|---|---|
| Configuration | `RATE_LIMIT_MAX_REQUESTS`, `RATE_LIMIT_WINDOW_SECONDS` |
| Code default | 10 requests, 600 seconds |
| `.env.example` | 10 and 600 |
| Local `.env.local` | 10 and 600 |
| Production | **Not verified** |
| Scope | one hashed visitor key |
| Storage | row in `rate_limit_buckets`, primary key = the hash |
| Persistent | yes, until the window expires and a later request resets the row, or `cleanup_rate_limits` deletes rows whose `updated_at` is older than 48 hours by default. Nothing in the app schedules that cleanup |
| Atomic | yes, inside `consume_dual_rate_limit`, under `pg_advisory_xact_lock` on both keys |
| HTTP status | 429 |
| Visitor message | `LLM_ALLOWANCE_MESSAGE`: "The portfolio assistant has reached its current usage allowance. Thank you for your interest! Please check back when the allowance resets." |
| Reset | `resets_at` and `Retry-After` when `resetAuthoritative !== false` |

### LLM, global

| Item | Value |
|---|---|
| Configuration | `GLOBAL_RATE_LIMIT_MAX_REQUESTS`, `GLOBAL_RATE_LIMIT_WINDOW_SECONDS` |
| Code default | 100 requests, 86400 seconds |
| `.env.example` | 100 and 86400 |
| Local `.env.local` | **500** and 86400 |
| Production | **Not verified**. The example and the default are 100. Local development uses 500 because `getRagConfig` reads the environment at call time |
| Scope | one shared row, key `__global__` (`LLM_GLOBAL_BUCKET_KEY`) |
| Same storage, atomicity, and quota message as the per-visitor cap | A backend throw on this policy fails closed (HTTP 503), not open. The visitor cannot tell which of the two buckets fired. `mapPolicyReason` still records `visitor_rate_limit` or `global_budget_exceeded` in the result, but the quota sentences are the same constant |

The global window is not a calendar day. It starts when the current `__global__` row's `window_start` was written.

### Directory daily

| Item | Value |
|---|---|
| Configuration | `DIRECTORY_RATE_LIMIT_MAX_REQUESTS`, `DIRECTORY_RATE_LIMIT_WINDOW_SECONDS` |
| Code default | 100 requests, 86400 seconds |
| `.env.example` | 100 and 86400 |
| Local `.env.local` | unset, so the default applies |
| Production | **Not verified** |
| Key | `dir:d:` + visitor hash |
| Message | `DIRECTORY_LIMIT_MESSAGE`: "You're making contact-directory requests a little too frequently. Please wait a moment before trying again." |
| Does not share rows with the LLM buckets | verified by separate keys |

### Directory burst

| Item | Value |
|---|---|
| Configuration | `DIRECTORY_BURST_MAX_REQUESTS`, `DIRECTORY_BURST_WINDOW_SECONDS` |
| Code default | 20 requests, 60 seconds |
| `.env.example` | 20 and 60 |
| Local | unset, so the default applies |
| Production | **Not verified** |
| Key | `dir:b:` + visitor hash |
| Same visitor message as the directory daily cap | reason code `directory_burst` versus `directory_daily` |

Checked second. A request needs both directory buckets to have room. The daily bucket is primary, the burst bucket is secondary. If the daily cap is hit, the burst counter is not incremented.

### Legacy RPC

If `consume_dual_rate_limit` is missing, and the secondary key is `__global__`, the client calls `consume_rate_limit` from migration 005 (or the 009 wrapper). That fallback sets `retryAfterSeconds: 0` and `resetAuthoritative: false`, so a 429 may omit `Retry-After` and `resets_at`. Directory traffic does not use this fallback. A missing dual function on a directory request throws and **fails open**.

Whether production has migration 009 applied is **Not verified**.

### Rejected requests and failures

| Event | Increments a counter? |
|---|---|
| 400 or 415 | No. The limiter has not run |
| 429 | No |
| Admitted directory answer | Directory daily and burst, once each |
| Admitted RAG answer, including a refusal the model or grounding produced | Visitor LLM and global, once each |
| Admitted request that then gets a Gemini or Supabase 503 | Yes. The slot was taken before the call |
| Rate-limit RPC throws (LLM policy) | No write. HTTP 503, nothing generated |
| Rate-limit RPC throws (directory policy) | No write. Request continues, answer served |
| GET `/api/chat` | No |

## Which bucket a question uses

| Question | Policy | Buckets | Embedding | Generation | Grounding |
|---|---|---|---|---|---|
| Contact lookup, age, city, exclusive privacy, clarification, unspecified attribute | directory | directory daily + burst | no | no | no |
| Ordinary RAG, including general technical and unsupported definitions | llm | visitor + global | yes | yes | yes |
| Mixed contact and research, mixed privacy and research | llm | visitor + global | yes | yes | yes |
| Invalid body | none | none | no | no | no |
| Over limit | the policy it would have used | no increment | no | no | no |
| Gemini or Sonnet failure after admit | llm | already incremented | yes if retrieval started | attempted | no |

## Gemini and Google quotas

An application allowance is a row in Postgres. It is not a Gemini quota.

### Calls on one successful RAG question

| Call | Model | Count on the success path |
|---|---|---|
| `countTokens` | embedding model | 1, and again on every embed retry |
| `embedContent` | embedding model | 1, task `RETRIEVAL_QUERY` |
| `generateContent` | generation model | 1, unless Sonnet is selected, in which case this call is absent |
| Sonnet `messages` | local deployment | 0 on Vercel; 1 locally when configured, plus a second endpoint only after a retryable failure |
| Generation retry against Gemini | | not implemented |

Ingest and PDF jobs add further `countTokens` and `embedContent` calls with task `RETRIEVAL_DOCUMENT`. Those are not visitor chat requests and do not use `rate_limit_buckets`.

### Provider quota

This repository does not record the Google Cloud or AI Studio quota for the project: no RPM, TPM, or RPD numbers are configured in code. Free-tier and paid-tier differences are **Not verified**. Inspect them in Google AI Studio for the key that the deployment uses. Do not copy figures from a blog into this system.

When the provider returns HTTP 429 or an error whose message contains `RESOURCE_EXHAUSTED`, `quota`, or `Too Many Requests`:

- Embedding retries up to three times with backoff, then throws.
- Generation does not retry.
- `classifyModelFailure` maps that to `quota`.
- The visitor receives HTTP 503 and `MODEL_QUOTA_MESSAGE`, not the application's 429 allowance sentence.
- The application slot stays consumed.
- The widget shows that 503 as an in-message error. The allowance countdown runs only for application 429 responses that include `resets_at`.

Sonnet 429 is retryable on the other local endpoint, then surfaces as the same quota sentence if the error text still matches.

## Other resource controls

| Control | Value | Where |
|---|---|---|
| Question length | 1–1000 characters after trim; widget `maxlength="1000"` | `validation.ts`, `ChatWidget.astro` |
| Output tokens | 1024 | `generation.ts`, `sonnet.ts` |
| Retrieved chunks | top 5 after filters | `RAG_TOP_K` |
| Candidate pool | 20 | `topK * 4` |
| Chunk target | 400 estimated tokens, 60 overlap | chunk config |
| Embedding dimensions | 768 | config and `vector(768)` |
| Chat deadline | 45 seconds | `CHAT_DEADLINE_MS` |
| Generation timeout | 25 seconds | `GENERATION_TIMEOUT_MS` |
| Platform max duration | 300 seconds | `astro.config.mjs` `vercel({ maxDuration: 300 })` |
| Embed retries | 3, exponential backoff from 1.5s | `embedWithRetry` |
| PDF worker jobs per invocation | 3 | `MAX_JOBS_PER_INVOCATION` |
| PDF size | 10 MiB default | `PDF_MAX_BYTES` |
| PDF pages | 100 | `PDF_MAX_PAGES` in `pdf-jobs.ts` |
| PDF characters | 500000 | `PDF_MAX_CHARS` |
| Minimum extracted PDF text | 100 characters, otherwise fail, OCR not implemented | `pdf.ts` and `pdf-jobs.ts` |
| Request-body byte limit | none in application code | platform limit **Not verified** |
| Turnstile | unused | no effect on quota |

There is no queue and no per-instance concurrency cap for `/api/chat`. Two admitted requests can call Gemini at the same time. The dual-bucket lock serialises only the counter update.

## Trade-offs

| Change | Effect |
|---|---|
| Raise `RATE_LIMIT_MAX_REQUESTS` | One visitor can spend more of the global budget and more Gemini calls |
| Raise `GLOBAL_RATE_LIMIT_MAX_REQUESTS` | Raises the shared ceiling. Local is already 500 versus the example's 100. Production must be checked before assuming either number |
| Lower `RAG_TOP_K` or the context budget | Shorter prompts, higher chance of missing a passage, less generation input |
| Raise `RAG_SIMILARITY_THRESHOLD` | Fewer weak chunks. Empty retrieval still calls the model |
| Raise `CHUNK_TARGET_TOKENS` | Fewer, larger chunks. Must stay under the 1800-token pre-embed guard or ingest re-splits |
| Raise `MAX_OUTPUT_TOKENS` | Longer answers, higher generation cost. Grounding may still delete sentences |
| Shorten `CHAT_DEADLINE_MS` | More timeouts, slots still consumed |

Changing a number in `.env.example` does nothing until the process environment changes. Changing the code default does nothing when the environment variable is set.
