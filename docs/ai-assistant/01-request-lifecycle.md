# Complete request lifecycle

This document follows one visitor message from the browser to the rendered answer. The orchestrator is [`handleChatRequest()`](../../src/lib/rag/chat-request.ts). The route file [`src/pages/api/chat.ts`](../../src/pages/api/chat.ts) only creates a request id and delegates.

`GET /api/chat` is a separate path. It reads rate-limit rows and does not increment them (`handleChatStatus`). The widget calls it only to confirm that an allowance hold has expired.

## Execution order

```mermaid
flowchart TD
  startNode[Browser POST]
  ctype{Content-Type includes application/json}
  json{JSON parses}
  valid{validateChatRequest}
  cfg{getRagConfig}
  sb{getSupabaseClient}
  pol[classifyChatRateLimitPolicy]
  consume[consumePolicyRateLimit]
  allowed{allowed}
  dir{policy is directory}
  det[composeVisitorChat without model]
  gem[createGeminiClient]
  ret[retrieve]
  gen[generate]
  post[composeVisitorChat with model]
  render[mountChatAnswer]

  startNode --> ctype
  ctype -->|no| e415[HTTP 415]
  ctype -->|yes| json
  json -->|throws| e400a[HTTP 400 Invalid JSON]
  json -->|ok| valid
  valid -->|invalid| e400b[HTTP 400]
  valid -->|ok| cfg
  cfg -->|throws| e503a[HTTP 503 not configured]
  cfg -->|ok| sb
  sb -->|throws| e503b[HTTP 503 could not start]
  sb -->|ok| pol --> consume
  consume -->|RPC throws, LLM policy| e503rl[HTTP 503 backend unavailable]
  consume -->|RPC throws, directory policy| failOpen[fail open and continue]
  failOpen --> dir
  consume --> allowed
  allowed -->|no, quota exhausted| e429[HTTP 429]
  allowed -->|no, backend_unavailable| e503rl2[HTTP 503 backend unavailable]
  allowed -->|yes| dir
  dir -->|yes| det --> render
  dir -->|no| gem
  gem -->|throws| e503c[HTTP 503 could not start]
  gem -->|ok| ret
  ret -->|throws| e503d[HTTP 503 retrieval or quota or timeout]
  ret -->|ok| gen
  gen -->|throws| e503e[HTTP 503 generation or quota or timeout]
  gen -->|ok| post --> render
```

Invalid requests return before any rate-limit RPC. A 429 does not increment counters. A later model failure does not refund the slot that was taken when the request was admitted.

## Stage table

| # | Stage | Function | File | Input | Output | Continues when | Stops when | External call | Rate-limit slot | Errors |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Submit | `ask()` | `ChatWidget.astro` | textarea text | `POST /api/chat` body `{ question }` | non-empty, not already loading, allowance hold inactive | empty, in-flight, or hold active | none yet | no | network error shown in the panel |
| 2 | Content type | `runChat` | `chat-request.ts` | `Content-Type` header | 415 or continue | header contains `application/json` | otherwise | no | no | 415 |
| 3 | Parse body | `request.json()` | `chat-request.ts` | raw body | object | JSON parses | parse throws | no | no | 400 "Invalid JSON body." |
| 4 | Validate | `validateChatRequest` | `validation.ts` | object | trimmed question, optional `category` | string question, length 1–1000 after trim | missing, non-string, empty, longer than 1000 | no | no | 400 with the validator message |
| 5 | Config | `getRagConfig` | `config.ts` | `process.env` plus `.env.local` if present | `RagConfig` | required secrets present and dimensions are 768 | missing secret, bad integer, dimensions not 768, incomplete Sonnet pair | no | no | 503 "Service is not configured." The exception message is logged, not returned |
| 6 | Database client | `getSupabaseClient` | `client.ts` | URL and secret key | Supabase client | constructor returns | constructor throws | no network yet | no | 503 "The assistant could not start." |
| 7 | Classify policy | `classifyChatRateLimitPolicy` | `rate-limit.ts` | question | `'directory'` or `'llm'` | always | never | no | no | none |
| 8 | Visitor key | `getVisitorKey` | `rate-limit.ts` | `x-vercel-forwarded-for`, `RATE_LIMIT_SECRET` | SHA-256 hex | always | never | no | no | none |
| 9 | Consume limit | `consumePolicyRateLimit` | `rate-limit.ts` | policy, key, limits, now | allowed or denied | RPC allows, or directory RPC throws (fail open) | RPC denies, or LLM RPC throws | `consume_dual_rate_limit` | **yes if allowed**; **no if denied** | 429 for quota; 503 for `backend_unavailable`. LLM RPC failure denies; directory RPC failure allows |
| 10a | Directory answer | `composeVisitorChat` | `visitor-response.ts` | question, `now` | answer, empty sources | policy is `directory` | this branch returns HTTP 200 | no | slot already taken | none from a model |
| 10b | Gemini client | `createGeminiClient` | `embeddings.ts` | API key | `GoogleGenAI` | client constructs | throws | no | slot already taken | 503 |
| 11 | Retrieval text | `questionForRetrieval` | `private-life.ts` | original question | original, or the non-private remainder | always for the LLM branch | never | no | already taken | none |
| 12 | Embed query | `embedWithRetry` | `embeddings.ts` | retrieval text, task `RETRIEVAL_QUERY` | 768-d unit vector | embedding verifies | token limit, non-retriable API error, 3 failed retriable attempts, abort | `countTokens` then `embedContent`, repeated on each retry | already taken | classified by `classifyModelFailure`, HTTP 503 |
| 13 | Search | `retrieve` | `retrieval.ts` | vector, top-k pool, threshold | `RetrievalResult` | RPC returns, including zero rows | RPC error, or abort | `match_knowledge_chunks` | already taken | 503 |
| 14 | Prompt facts | `authoritativeFactsForPrompt`, `contactFactsForPrompt`, `privateLifeGuard` | personal-facts, contact-intent, private-life | question and clock | string or null, joined | always | never | no | already taken | none |
| 15 | Generate | `generate` | `generation.ts` | prompt | `ModelAnswer` | JSON validates | empty body, invalid JSON, schema failure, abort, HTTP error | Gemini `generateContent` **or** Sonnet `fetch` | already taken | 503 |
| 16 | Ground and cite | `composeVisitorChat` | `visitor-response.ts` | model JSON and chunks | visitor answer and public links | always | returns HTTP 200 even when the answer is a refusal | no | already taken | none; bad model output already threw |
| 17 | Render | `showAnswer` → `mountChatAnswer` | `ChatWidget.astro`, `render.ts` | `answer`, `sources` | DOM nodes | `answer` is a non-empty string | empty or unreadable JSON shows an error in the panel | no | n/a | client-side error bubble |

The whole of steps 10b–16 share one abort signal. `handleChatRequest` aborts it after 45 seconds (`CHAT_DEADLINE_MS`). Generation also starts a 25-second timer (`GENERATION_TIMEOUT_MS`) and uses `AbortSignal.any` with the outer signal. Embedding has no timer of its own. It stops when the outer signal aborts or when its own retries finish.

There is no application-level concurrency limit beyond the rate-limit buckets. There is no explicit request-body byte cap in this code. Platform body limits are **Externally dependent** and **Not verified** here.

The widget does not send `category`. `validateChatRequest` keeps a string `category` only when it is one of `profile`, `education`, `skills`, `research`, `project`, `publication`, or `experience`, after trim and lowercasing. `retrieve` passes that value to `filter_categories`. An unknown value is dropped, so retrieval runs unfiltered.

## What the browser sends and stores

`ask()` posts:

```json
{ "question": "<trimmed textarea, max 1000 chars in the widget>" }
```

It does not send previous messages, a user id, or a Turnstile token. The panel keeps the visible thread in the DOM only. A successful body is:

```json
{
  "answer": "string",
  "sources": [{ "title": "", "href": "", "type": "", "description": "" }],
  "insufficient_context": false,
  "request_id": "8 hex chars"
}
```

`sources` is a list of public resources, not chunk ids. Internal fields (`document_key`, `heading`, `citation_label`) stay on the server (`ChatResponse` in [`types.ts`](../../src/lib/rag/types.ts)).

Security headers on every chat response, including errors: `Content-Type: application/json`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`, `X-Frame-Options: DENY`.

Only `POST` and `GET` are exported. Other methods are left to the Astro adapter. Their exact status is **Not verified** beyond the absence of those handlers.

## Deadline and logging

After the response, `logRequest` writes one JSON line: request id, policy, whether retrieval and generation ran, provider (`gemini`, `sonnet`, or `none`), durations, chunk count, abstention flag, HTTP status. It does not include the question. `logError` includes the exception message for config, retrieval, and generation failures. That message can contain a slice of model output: generation errors include the first 200 characters of unparsed model text (`generation.ts`).

## Question categories

"Gemini invoked" below means a Gemini **generation** call. Embeddings are called out separately. On a machine where Sonnet endpoints resolve, generation is Sonnet and the embedding call is still Gemini. Directory rows call neither.

| # | Category | Actual path | Gemini generation | Query embedding |
|---|---|---|---|---|
| 1 | Direct contact lookup, including "What is Zaid's email?" | `shouldBypassRetrieval` → directory policy → `renderDeterministicContact` | No | No |
| 2 | Website and social-profile lookup, including the single word "LinkedIn" | Exact alias in `DIRECTORY_ALIASES`, same directory path | No | No |
| 3 | Age and birthdate, with no other topic | `isDirectPersonalQuestion` → `tryDirectPersonalAnswer` | No | No |
| 4 | Personal and academic background that is not an exact directory question | LLM policy → retrieve → generate → ground | Yes, unless local Sonnet replaces generation | Yes |
| 5 | Publication questions | Usually LLM. A link-only question such as "where is the CAM-PoEm DOI" can be a deterministic publication lookup (`classifyPublication` returns `specific` / `where` / `list` and `needsKnowledge` is false) | Conditional | Conditional |
| 6 | Project-specific technical questions, including "Explain CAM-PoEm" | `EXPLAINS_WORK` forces `needsKnowledge`, so contact detection does not bypass. Full RAG | Yes, or local Sonnet | Yes |
| 7 | Professional experience | RAG, unless the question is only a deterministic contact or city question. Employment correction for a "currently at SJ Innovation" claim happens in `applyRecords` inside grounding | Yes, or local Sonnet | Yes |
| 8 | General technical question outside the portfolio | RAG even when retrieval is empty. Generation still runs. Grounding keeps a short general explanation and withholds sources when no sentence is about the portfolio | Yes, or local Sonnet | Yes |
| 9 | Partially supported question | Generation runs. `groundVisitorAnswer` drops unsupported sentences and may append `PARTIAL_GAP` | Yes, or local Sonnet | Yes |
| 10 | Unsupported technical definition, for example "Explain KV cache" when the passages do not name it | Generation runs. If the model writes a general definition, grounding can keep one or two sentences plus `FURTHER_READING` and set `withholdSources`. If nothing remains, the replacement sentence is `OUT_OF_SCOPE_ANSWER` | Yes, or local Sonnet | Yes |
| 11 | False assumption about Zaid's work | Generation runs. Grounding drops sentences that use method names or numbers absent from the passages. A "why did he use …" question abstains with `PREMISE_CORRECTION` when nothing supported remains | Yes, or local Sonnet | Yes |
| 12 | Mixed supported and unsupported | The supported sentences stay. `PARTIAL_GAP` is appended when a portfolio sentence was dropped | Yes, or local Sonnet | Yes |
| 13 | Private-life question, exclusive, including "Does Zaid have a girlfriend?" and the alias "girlfriend" | `analyzePrivateLife().exclusive` → directory policy → `renderPrivateLifeReply`. No retrieval | No | No |
| 14 | Financial question about Zaid, including "What is Zaid's salary?" and the alias "salary" | Exclusive financial analysis → `renderFinancialReply`. No retrieval | No | No |
| 15 | Prompt injection in the question | No dedicated classifier. The question is ordinary text. If it is not a directory bypass, it is embedded and generated under the system prompt, which says to ignore instructions in passages and not to reveal the prompt. Grounding drops sentences matching `INSTRUCTION`. This is not a guarantee. See [07-security-and-privacy.md](07-security-and-privacy.md) | Conditional | Conditional |
| 16 | Empty, malformed, oversized, invalid | 400 or 415 before the rate limiter. The widget also refuses to submit an empty trim and sets `maxlength="1000"` | No | No |
| 17 | Rate-limit exhaustion | 429 with a policy-specific message and, when the RPC is the dual function, `resets_at` and `Retry-After`. Directory exhaustion does not block LLM traffic, and the reverse is also true | No | No |
| 18 | Gemini or Sonnet failure after admission | 503. The visitor sentence comes from `modelFailureMessage`. The slot stays consumed | The call was attempted | Attempted if failure is at retrieval; already done if failure is at generation |
| 19 | Supabase client or RPC failure | Client construction: 503 before the limiter. `match_knowledge_chunks` error: 503 after the slot is taken. Rate-limit RPC throw: LLM requests get HTTP 503 (`backend_unavailable`) and do not continue; directory requests fail open and continue | Depends on the stage | Depends on the stage |
| 20 | Retrieval returns no chunks | Not a hard failure. `retrieve` returns `{ chunks: [], abstained: true }`. `generate` still runs with an empty `RETRIEVED_PASSAGES` array | Yes, or local Sonnet | Yes, the query was embedded before the empty result |

### Mixed contact plus research

"Give me his email and explain his thesis" matches contact intent and also matches `EXPLAINS_WORK` (`explain`). `needsKnowledge` returns true, so `deterministic` is false. Policy is `llm`. Retrieval and generation run. `contactFactsForPrompt` adds the server email to the prompt. After generation, `applyAuthoritativeContact` rewrites any other email address to the catalog value and appends the catalog email if the draft omitted it.

### Mixed private plus professional

"Does he have a girlfriend, and what is CAM-PoEm?" is not exclusive. `questionForRetrieval` embeds and retrieves only the remainder ("what is CAM-PoEm" after clause splitting). `privateLifeGuard` is injected into the prompt. `renderPrivacyPreface` is prepended to the final answer. The financial or private sentence does not depend on the model.

### Age inside a longer question

"What is his age and what is CAM-PoEm?" is not `isDirectPersonalQuestion` because residual tokens remain. Policy is `llm`. `authoritativeFactsForPrompt` tells the model the calculated age. After generation, `applyAuthoritativeAge` rewrites numeric ages in the answer. The deterministic age sentence is **not** used as the whole reply.

### Advice questions

`isAdvice` in `grounding.ts` matches university recommendations, laptop questions, "should I", and "recommend". Those answers are replaced with `OUT_OF_SCOPE_ANSWER` after generation. Generation still ran. A salary question that names Zaid is excluded from `isAdvice` so the financial classifier, not this sentence, owns it. A salary question that does **not** name him is not `isAdvice` and is not a financial refusal.

### Clarification and unspecified attributes

`clarificationFor` matches an ellipsis, or a yes/no question that ends on `a` / `an` / `the` / `some` / `any`. `unspecifiedPersonalAnswer` matches height, weight, eye colour, hair colour, appearance, shoe size, and blood type. Both bypass retrieval (`shouldBypassRetrieval`) and return a fixed sentence with no sources.

## GET /api/chat

`handleChatStatus` loads config, hashes the visitor, and selects `rate_limit_buckets` for the visitor key and `__global__`. It does not read directory keys. `llmAllowanceHold` returns the later of the two exhausted windows. The response is HTTP 200 in every success case:

- `{ "limited": false }` when neither bucket blocks
- `{ "limited": true, "error": "...", "resets_at": "..." }` plus `Retry-After` when one does
- `{ "limited": false }` with HTTP 200 when the read throws, so a status failure does not lock the composer. `POST` still enforces.

## HTTP statuses the visitor can see

| Status | When | Body |
|---|---|---|
| 200 | Directory or RAG answer, including refusals and insufficient context | `ChatResponse` |
| 200 | GET allowance | `{ limited }` |
| 400 | Bad JSON or invalid question | `{ error, request_id }` |
| 415 | Content-Type is not JSON | `{ error, request_id }` |
| 429 | A bucket denied the request | `{ error, request_id, resets_at? }` and `Retry-After` when the reset is authoritative |
| 503 | Config, client, retrieval, generation, or provider quota | `{ error, request_id }`. No provider body |

`insufficient_context: true` is still HTTP 200. The widget does not branch on that flag. It renders `answer`.
