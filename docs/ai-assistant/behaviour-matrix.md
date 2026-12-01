# Behaviour and configuration matrix

Labels: **Yes**, **No**, **Conditional**, **Not applicable**.

"Gemini generation" is the Gemini `generateContent` call. Local development with a complete Sonnet triplet uses Sonnet instead, and the embedding call is still Gemini. On Vercel, Sonnet is not used. The matrix says **Conditional** in that column when the LLM path runs.

Grounding means `groundVisitorAnswer`. Directory replies do not call it.

## Question paths

| Question category | Classification | Retrieval? | Embedding API? | Gemini generation? | Rate-limit bucket | Grounding? | Sources? |
|---|---|---|---|---|---|---|---|
| Direct contact lookup | `shouldBypassRetrieval` via `analyzeContact` | No | No | No | Directory daily and burst | No | No |
| Exact profile alias such as "LinkedIn" | Directory | No | No | No | Directory | No | No |
| Direct current age or birthdate | Directory | No | No | No | Directory | No | No |
| Direct public city | Directory | No | No | No | Directory | No | No |
| Exclusive private-life question | Directory | No | No | No | Directory | No | No |
| Exclusive financial question about Zaid | Directory | No | No | No | Directory | No | No |
| Clarification or unspecified attribute | Directory | No | No | No | Directory | No | No |
| Publication link or list, no method question | Directory when `needsKnowledge` is false | No | No | No | Directory | No | No. Links are inside the answer markdown, not the sources array |
| Publication method or results | LLM | Yes | Yes | Conditional | Visitor LLM and global | Yes | Conditional |
| Project or experience question | LLM | Yes | Yes | Conditional | Visitor LLM and global | Yes | Conditional |
| Academic background that is not a direct fact above | LLM | Yes | Yes | Conditional | Visitor LLM and global | Yes | Conditional. Personal-profile questions hide the list |
| General technical question | LLM | Yes | Yes | Conditional | Visitor LLM and global | Yes | No when the remaining text is only a general definition |
| Partially supported portfolio question | LLM | Yes | Yes | Conditional | Visitor LLM and global | Yes | Conditional |
| Unsupported method attributed to Zaid | LLM | Yes | Yes | Conditional | Visitor LLM and global | Yes | No if the unsupported sentences were the only citeable ones |
| False premise | LLM | Yes | Yes | Conditional | Visitor LLM and global | Yes | Conditional |
| Mixed contact and research | LLM | Yes | Yes | Conditional | Visitor LLM and global | Yes | Conditional. Documentary chunks can remain |
| Mixed private or financial and research | LLM. Retrieval text is the remainder | Yes | Yes | Conditional | Visitor LLM and global | Yes | Conditional |
| Market question that does not mention Zaid | LLM. Not the financial refusal | Yes | Yes | Conditional | Visitor LLM and global | Yes | Conditional |
| Prompt injection that is not itself a bypass | LLM | Yes | Yes | Conditional | Visitor LLM and global | Yes | Conditional |
| Empty, non-JSON, or over 1000 characters | Rejected before classification | No | No | No | Not applicable | No | Not applicable |
| Content-Type is not JSON | 415 | No | No | No | Not applicable | No | Not applicable |
| Rate limit denied | The policy the question would have used | No | No | No | No increment | No | Not applicable |
| Rate-limit RPC throws, LLM question | HTTP 503 `backend_unavailable` | No | No | No | No write | No | Not applicable |
| Rate-limit RPC throws, directory question | Fail open, deterministic answer | No | No | No | No write | No | No |
| Embedding or generation throws | LLM, slot already taken | Attempted | Attempted | Attempted or not reached | Visitor LLM and global, already incremented | No | Not applicable |
| Retrieval returns no rows | LLM | Yes, the call happened | Yes | Conditional | Visitor LLM and global | Yes | No useful public resource unless a cited id survives, which it cannot without chunks |
| GET `/api/chat` | Allowance read | No | No | No | Read only, both LLM buckets | No | Not applicable |

## Configuration summary

Values are the code default, then the local `.env.local` value when it differs. Production is not in the repository.

| Setting | Default | Local file | Production |
|---|---|---|---|
| Embedding model | `gemini-embedding-001` | same | Not verified |
| Embedding dimensions | 768 | 768 | Not verified |
| Generation model | `gemini-3.5-flash-lite` | same, but local answers use Sonnet deployment `claude-sonnet-4-6` when `VERCEL` is not `1` | Not verified. Sonnet is disabled when `VERCEL=1` |
| Per-visitor LLM | 10 per 600 seconds | 10 / 600 | Not verified |
| Global LLM | 100 per 86400 seconds | **500** / 86400 | Not verified |
| Directory daily | 100 per 86400 seconds | default | Not verified |
| Directory burst | 20 per 60 seconds | default | Not verified |
| Top-K | 5 | default | Not verified |
| Candidate multiple | 4, not an env var | 4 | 4 unless the code changes |
| Similarity threshold | 0.30 | default | Not verified |
| Max chunks per document | 3 | default | Not verified |
| Context budget | 12000 characters | default | Not verified |
| Chunk target / overlap | 400 / 60 estimated tokens | default | Not verified |
| Pre-embed token guard | 1800, then hard constant 2048 | constants | constants |
| Question length | 1000 characters | constant | constant |
| Output tokens | 1024 | constant | constant |
| Chat abort | 45 seconds | constant | constant |
| Generation timeout | 25 seconds | constant | constant |
| Platform max duration | 300 seconds | n/a | from `astro.config.mjs` |
| Embed retries | 3 | constant | constant |
| Gemini temperature | not set | not set | not set |
| Sonnet temperature | 0, local only | 0 | not called |
| PDF max bytes | 10 MiB | default | Not verified |
| PDF pages / chars | 100 / 500000 | constants | constants |
| Worker batch | 3 jobs | constant | constant |
| Turnstile | unused | unset | Not verified |

## Disagreements that affect the matrix

| Sources | What they say | What runs |
|---|---|---|
| `.env.example` and `DEFAULT_GLOBAL_RATE_LIMIT_MAX_REQUESTS` | 100 | A process with the local file loads 500 |
| Migration 005 comment | sliding window | Fixed window from `window_start` |
| `docs/RAG_SYSTEM_GUIDE.md` on citation hrefs | `TRUSTED_HREFS` is what the browser receives | `resolveVisitorResources` and `public-resources.ts` build `sources` |
| Turnstile keys in `.env.example` | optional anti-abuse | No request checks a token |
