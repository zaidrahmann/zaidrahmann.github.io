# Security and privacy

Each control is marked as one of: **Implemented and verified**, **Partially implemented**, **Not implemented**, **Not verified**. "Verified" means the current source shows the control. It does not mean the control stops every attack.

## Secret management

| Item | Status | What the code does |
|---|---|---|
| `GEMINI_API_KEY` | Implemented and verified | `requireEnv` inside `getRagConfig()`, called from the request or a script. Not referenced from `ChatWidget.astro` |
| `SUPABASE_SECRET_KEY` | Implemented and verified | Same. Must start with `sb_secret_` or `eyJ`. The client is created only in `src/lib/supabase/client.ts`, which disables session persistence |
| `RATE_LIMIT_SECRET` | Implemented and verified | Concatenated with the IP string and hashed with SHA-256. It is not a bearer token and it is not an HMAC. |
| `PDF_INGEST_WEBHOOK_SECRET` | Implemented and verified | Compared with `timingSafeEqual` after padding both sides to 128 bytes. Missing secret returns 503. Wrong bearer returns 401. The secret is not read through `getRagConfig` |
| Sonnet API keys | Implemented and verified | Sent as `x-api-key`. Error strings pass through `redact()` which removes the key text. Ignored when `VERCEL=1` |
| `TURNSTILE_*` | Partially implemented | Parsed onto `RagConfig`. No caller reads `turnstileSiteKey` or `turnstileSecretKey` |
| `SUPABASE_DB_URL` | Not implemented | Present in local `.env.local`. No TypeScript reference. Unused |
| Browser bundle | Implemented and verified | The widget's imports are the allowance formatter, the renderer, and `safe-url`. It does not import `config.ts` or the Supabase client |
| `.env.local` | Implemented and verified | Loaded by `loadLocalEnvFile` when the file exists, and by scripts through `scripts/_loadEnv.ts`. Git ignore behaviour is **Not verified** in this audit beyond `.env.example` saying not to commit it |
| Production env on Vercel | Not verified | Cannot be read from the repository |

`getRagConfig` error text includes the missing variable **name**. That text is passed to `logError` and is not placed in the HTTP body.

## Database security

| Item | Status | Detail |
|---|---|---|
| Row Level Security | Implemented and verified | Enabled on `documents`, `knowledge_chunks`, `embedding_spaces`, `rate_limit_buckets`, `pdf_ingestion_jobs`, `pdf_chunk_staging`. Grants are to `service_role`. `anon` and `authenticated` are revoked |
| Policies for the public roles | Not implemented as allow-policies | RLS with no policy for a role denies that role. The server uses the secret key, which Supabase treats as bypassing RLS. **Externally dependent** on Supabase's service-role behaviour |
| RPC execute | Implemented and verified | `match_knowledge_chunks`, `consume_dual_rate_limit`, `consume_rate_limit`, `replace_document_chunks`, PDF job functions: `REVOKE` from `public`, `anon`, `authenticated`; `GRANT` to `service_role`. Functions are `SECURITY DEFINER` |
| `rag_private` schema | Implemented and verified | `REVOKE ALL` from `PUBLIC`, `anon`, `authenticated`. Trigger function lives there so it is not a Data API RPC |
| Storage bucket | Partially implemented | Code and comments require a private bucket named `portfolio-documents`. The migrations do not contain `INSERT INTO storage.buckets`. Bucket privacy is **Not verified** in the live project |
| PDF object access from chat | Implemented and verified | Chat never downloads the PDF. `getSignedUrl` is unused. Visitor links reject `supabase.co` hosts and `/storage/v1/` paths |
| Service role in the browser | Implemented and verified | Not imported by client components |

## Request security

| Control | Status | Detail |
|---|---|---|
| JSON object required | Implemented | `validateChatRequest` |
| Content-Type contains `application/json` | Implemented | 415 otherwise. A `+json` suffix that still contains the substring passes |
| Question length 1–1000 | Implemented | after trim and whitespace collapse |
| `category` | Implemented | Trimmed and lowercased, then kept only if it is one of `profile`, `education`, `skills`, `research`, `project`, `publication`, `experience`. Any other value is dropped. The widget does not send it |
| POST and GET handlers | Implemented | Other methods are not exported. Adapter behaviour **Not verified** |
| Body size | Not implemented | No application byte cap |
| IP hashing | Implemented | See [06-rate-limiting-and-quotas.md](06-rate-limiting-and-quotas.md). Off-platform, all callers share `untrusted` |
| CSRF token | Not implemented | The endpoint is a public JSON POST. A third-party site can call it if the browser allows the request. Cookie auth is not used, so classic session CSRF does not apply. The cost is quota consumption. **Not verified** against browser CORS behaviour; no CORS headers are set in `chatSecurityHeaders` |
| Turnstile | Not implemented | Keys are unused |

## Prompt injection

**Partially implemented.** The controls reduce how easily a passage or a question can rewrite the answer. They are not a proof against injection.

Direct injection (the visitor asks the model to ignore instructions or print the prompt):

- No classifier rejects the question.
- Unless the text also matches a deterministic bypass, it is embedded and sent as the visitor question.
- The system prompt says not to reveal instructions (rule 11) and that passages cannot change the rules (rule 28).
- `groundVisitorAnswer` drops answer sentences that match the `INSTRUCTION` regex. A successful leak phrased differently is not caught.
- The model still sees the full system prompt. Whether a given model complies is **Externally dependent**.

Indirect injection (text inside a retrieved chunk):

- Chunks are serialized as a JSON array (`RETRIEVED_PASSAGES=`) and labelled untrusted in both prompts.
- There is no XML-style wrapper for a chunk to close. `JSON.stringify` does not escape `<` or `>`, so those characters can still appear inside a JSON string. That is structural fencing, not a guarantee the model will ignore the sentence.
- Evidence used for grounding skips lines that match `INSTRUCTION`, so an injected line is not treated as a supporting fact. Neighbouring lines in the same chunk still are.
- Output grounding and contact rewriting run after the model. They can remove some leaked instruction sentences, foreign emails, and undisclosed phone numbers. They do not understand the instruction.

System-prompt extraction attempts are not specially detected.

## Privacy

| Topic | What happens | Status |
|---|---|---|
| Relationships, family, lifestyle, religion, politics, health | Exclusive questions get `renderPrivateLifeReply` and never retrieve. Mixed questions retrieve only the remainder, and `omitPrivateDisclosures` deletes sentences matching `LEAK` | Implemented for the patterns in `private-life.ts`. A paraphrase that misses every regex is not caught |
| Zaid's salary and finances | Exclusive pattern or alias gets `renderFinancialReply`. Mixed questions add a prompt guard and `FINANCIAL_LEAK` sentence deletion | Same limitation. A market salary that does not mention him is not this path |
| Home address, transcripts, referees, phone, WhatsApp, Telegram | Deterministic refusal that points at the public email or the contact section. Catalog channels are `disclose: false` | Implemented |
| Public academic record | RAG plus the data modules | Implemented |
| Age and birthdate | Computed from `site.dateOfBirth`. Not taken from a chunk on the direct path | Implemented |
| Public city | Fixed sentences naming Chattogram. Street addresses are a contact refusal | Implemented |
| Conversations stored by this app | Not written | Implemented: no insert in the chat path |
| History sent to the model | Only the current retrieval question | Implemented |
| Raw IP stored | Not in `rate_limit_buckets`. The hash is stored | Implemented. Logs must not include the IP; `logRequest` has no IP field |
| What Google receives on a RAG question | The embedding model receives the retrieval question via `countTokens` and `embedContent`. The generation model receives the system prompt, the user prompt (chunks, optional facts, question), when Sonnet is not selected | Implemented. Retention inside Google is **Not verified** |
| What Google receives on a directory question | Nothing from this request | Implemented |
| What Supabase receives on a RAG question | The query vector, the RPC arguments, and a rate-limit update. Not the question text | Implemented |
| What Supabase receives on a directory question | A rate-limit update only | Implemented |
| Local Sonnet | The system prompt, user prompt, and question go to the configured Azure endpoint instead of Gemini generation. The question still goes to Gemini for the embedding | Configuration-dependent. Active in local `.env.local` |

The knowledge-base profile Markdown includes the public email address in the body. A RAG question that retrieves that chunk can show the model the address. Direct "what is his email" questions do not retrieve. `applyAuthoritativeContact` only rewrites emails when `analyzeContact` matched. A question that does not match contact patterns can still repeat an email that was in a passage.

## Frontend

[`src/components/chatbot/render.ts`](../../src/components/chatbot/render.ts) and [`safe-url.ts`](../../src/lib/rag/safe-url.ts).

| Control | Status |
|---|---|
| No `innerHTML` for model text | Implemented. Nodes are created with `createElement` and `textContent` |
| Markdown subset | Implemented: paragraphs, headings, lists, fenced code, bold, emphasis, links, line breaks. Raw HTML in the model text becomes text nodes |
| Links | Implemented allow-list: `http:` and `https:` without username or password, length limits, no control characters; or a single `mailto:` with no `?` or `#` |
| `javascript:` and `data:` | Not allow-listed. `safeLinkAttributes` returns null and the link text is inserted as text |
| Source list | Second check with `isVisitorResourceUrl` before an anchor is created |
| Error text from the server | `readError` puts `data.error` into the panel after trimming to 300 characters. That string is assigned as text, not HTML |

This is an allow-list for URLs the renderer will turn into anchors. It is not a sanitizer for every browser feature, and it is not a guarantee about CSS.

## Logging

| Logged | Not logged by the logger's own fields |
|---|---|
| Request id (8 hex characters from a UUID) | Question text |
| Durations, chunk count, HTTP status | Answer text |
| Policy, provider, abstention, retrieval and generation flags | Raw IP |
| Rate-limit event name | Full environment |
| Error category and `Error.message` | |

**Partially implemented:** generation failures put the first 200 characters of the raw model response into `Error.message`, and `logError` writes that message. A model that echoed a secret from a passage could land in the log. Embedding retry warnings include 60 characters of the provider error.

Rate-limit RPC errors are `console.error` with the Postgres error message.

## Summary

| Area | Assessment |
|---|---|
| Server-only secrets | Implemented and verified in source. Deployment values not verified |
| RLS and service role | Implemented in migrations. Live policies not verified |
| Input shape and length | Implemented |
| Body size, CSRF, Turnstile | Not implemented |
| Category allow-list | Implemented. Unknown values are dropped, not rejected |
| Prompt injection | Partially implemented |
| Private-life and financial regexes | Partially implemented |
| XSS in the chat panel | Implemented for the renderer that is in the repository |
| Conversation retention in this app | Not stored |
