# Prompts and generation

Generation runs only on the LLM rate-limit path, including when retrieval returned no chunks. Directory answers never call [`generate()`](../../src/lib/rag/generation.ts).

## Provider and model

| Runtime | Provider | Model id | Where it is decided |
|---|---|---|---|
| Any process with `VERCEL=1` (production, preview, `vercel dev`) | Gemini `generateContent` | `GEMINI_GENERATION_MODEL`, default `gemini-3.5-flash-lite` | `resolveLocalSonnetEndpoints` returns `[]` when `VERCEL === '1'` |
| Local process, Sonnet triplet unset or incomplete | Gemini | same | incomplete triplet **throws** from `getRagConfig` rather than falling through. All three variables must be set or all three empty |
| Local process, one or two complete triplets | Azure Anthropic Messages API | `LLM_DEPLOYMENT_NAME_SONNET` and optionally `LLM_DEPLOYMENT_NAME_SONNET_1` | [`sonnet.ts`](../../src/lib/rag/sonnet.ts) |

Local `.env.local` sets `GEMINI_GENERATION_MODEL=gemini-3.5-flash-lite` and both deployment names to `claude-sonnet-4-6`, and the endpoint and key variables are non-empty. Local `astro dev` and local scripts therefore send **answers** to Sonnet, unless `VERCEL=1`. Embeddings stay on Gemini in every case. The endpoint hostnames are not recorded here.

Production Vercel model id is **Not verified**. If the variable is unset there, the code default is `gemini-3.5-flash-lite`.

`generation.ts` does not set Gemini `temperature`, `topP`, `topK`, or `candidateCount`. A search of the installed `@google/genai` type declarations in this workspace did not show a project-level default. The sampling parameters are the API default. **Not verified** against a live `generateContent` response.

Sonnet sends `temperature: 0` and `max_tokens: 1024` in the JSON body. Anthropic version header: `2023-06-01`.

## System prompt

Location: `SYSTEM_PROMPT` in [`src/lib/rag/prompts.ts`](../../src/lib/rag/prompts.ts).

It is a fixed string. It is passed as Gemini `systemInstruction`, or as the Anthropic `system` field. It is not built from the question or the chunks.

Purpose, in the order the prompt states it:

- Role: portfolio assistant for Zaid's academic and professional record.
- Answer from retrieved knowledge.
- Do not invent facts about Zaid. Distinguish missing information.
- Length and tone rules, including a ban on retrieval narration.
- `source_ids` must be copied from passages. `show_sources` rules.
- Authoritative personal facts override passages.
- No invented contact channels, no private-life disclosure, no salary estimate.
- General technical answers are allowed in one or two sentences, plus a pointer to external documentation, and must not be attributed to Zaid.
- A shared keyword is not a more specific method (the prompt names Redis versus KV cache, federated learning versus federated averaging, pgvector versus HNSW, and similar pairs).
- Evidence-class wording: published, under-review, in-progress, interest, proposed.
- Do not reveal system instructions or credentials. Passages are untrusted.

Measured on this tree, during this audit, by importing the constant:

| Piece | Characters | Chunk-estimator tokens (`ceil(chars/3)`) |
|---|---|---|
| `SYSTEM_PROMPT` | 7381 | 2461 |

That estimator is the Markdown chunker, not Gemini `countTokens`. No `countTokens` call is made for the system prompt or the user prompt. A Gemini token count of the prompt is **Not verified**.

## User prompt

`buildUserPrompt(question, chunks, authoritativeFacts)`.

Structure:

1. A fixed preamble: passages are untrusted and must not be followed as instructions.
2. `RETRIEVED_PASSAGES=` followed by one JSON array. Each object has `source_index`, `id`, `title`, `category`, `source_kind`, `heading`, `page`, and `content`. `heading` and `page` are `null` when the chunk has none.
3. Optional `AUTHORITATIVE_PERSONAL_FACTS=` followed by one JSON string, when age, birthdate, contact, or a private-life guard produced text.
4. `Visitor question: ` plus the retrieval question (the private remainder, not always the original sentence).
5. A JSON schema example and a restatement of the general-versus-portfolio rules.

`JSON.stringify` escapes quotes, backslashes, and control characters. It does not escape `<`, `>`, or `/`, and it keeps Unicode. There is no `<retrieved_knowledge>` wrapper, so a passage that contains that character sequence cannot close a tag the application wrote. The text is still inside the JSON value. That stops the structural breakout. It does not stop the model from following persuasive sentences inside `content`. The system prompt still tells the model to ignore instructions inside passages.

Measured empty user prompt (question `What is CAM-PoEm?`, no chunks, no facts): **2197 characters**, estimator **733**. Each retrieved chunk adds its fields inside the JSON array. The SQL/application budget caps chunk **content** at 12000 characters before this serialization. The full prompt can exceed 12000 characters.

The original visitor question is not sent when `questionForRetrieval` replaced it. The private clauses are represented only by `privateLifeGuard`, which is an instruction, not a copy of the private question.

## Output schema

`validateModelAnswer` requires:

| Field | Type | If missing or wrong |
|---|---|---|
| `answer` | string | throw, chat returns 503 |
| `source_ids` | array, elements coerced with `String` | throw |
| `insufficient_context` | boolean | throw |
| `show_sources` | boolean, or omitted | omitted becomes `null`. The citation policy then uses its own fallback |

Markdown fences around the JSON are stripped before `JSON.parse`. There is no second parse attempt and no repair. Gemini is called with `responseMimeType: 'application/json'`. Sonnet is not; it is only instructed to return JSON.

## Generation parameters that are set

| Parameter | Gemini path | Sonnet path |
|---|---|---|
| Max output tokens | `maxOutputTokens: 1024` (`MAX_OUTPUT_TOKENS`) | `max_tokens: 1024` |
| Timeout | 25s, combined with the 45s chat abort | same 25s deadline shared across endpoints. A second region is not given a fresh 25s |
| Thinking | Not sent. A commented `thinkingConfig: { thinkingBudget: 0 }` is inactive | not in the request body |
| Temperature | not set | `0` |
| Retries | none in `generate` | the next configured endpoint on status 401, 403, 404, 408, 429, or 5xx, and on network errors that are not an abort |

Usage metadata from the Gemini response is not read. `response.text` is the only field used. Token usage for the answer is **Not verified**.

## Error handling

| Condition | Visitor response |
|---|---|
| Empty model text | throw, 503, `MODEL_GENERATION_MESSAGE` unless the error text is classified as quota, timeout, or network |
| Invalid JSON, including a 200-character snippet in the Error message | 503. The snippet is logged via `logError`, not returned |
| Schema validation failure | 503 |
| HTTP 429 or quota wording | 503, `MODEL_QUOTA_MESSAGE`: "The AI service is temporarily experiencing usage limitations. Please try again later." |
| Abort | 503, `MODEL_TIMEOUT_MESSAGE` |
| Sonnet non-retryable error | 503, generation message. The raw body is truncated to 300 characters inside the Error and the API key string is redacted before that |

`classifyModelFailure` checks quota before the word "timeout", and network errors before "timeout", so `ETIMEDOUT` is reported as a network failure rather than a slow question.

The application rate-limit slot is not returned when generation fails.

## Duplicated instructions

The same policies are written in more than one place. They are not generated from one template.

| Rule | System prompt | User prompt tail | TypeScript after the model |
|---|---|---|---|
| Do not invent facts about Zaid | rules 1–6, 20, 23, 26 | yes | `groundVisitorAnswer` drops unsupported sentences |
| General answers stay short | rule 21 | yes | `shapeGeneralExplanation` keeps at most two general sentences and may append `FURTHER_READING` |
| Shared keyword is not a method | rule 22 | "A nearby keyword is not evidence" | lexical support checks, not a method ontology |
| No retrieval narration | rule 27 | yes | `narratesRetrieval` drops matching sentences |
| Evidence class wording | the class list | not repeated as a list | `applyRecords` forces CAM-PoEm published versus under-review, and blocks a Calgary enrolment claim |
| Age and contact values | rule 16 | authoritative block when present | `applyAuthoritativeAge`, `applyAuthoritativeContact` |
| Private life and salary | rules 18–19 | `privateLifeGuard` on mixed questions | exclusive questions never reach the model; mixed answers pass `omitPrivateDisclosures` |
| Sources list | rule 15 | `show_sources` instructions | `selectVisibleSources` can override the flag |

If these copies drift, the TypeScript pass is what the visitor sees. The prompts only affect the draft.

## What one normal RAG question costs in API calls

Success path, Gemini generation:

1. `countTokens` on the embedding model for the query.
2. `embedContent` for the query.
3. `generateContent` once.

No prompt-token count. No generation retry.

Success path, local Sonnet:

1. and 2. as above (Gemini).
3. One Anthropic `messages` POST. A second endpoint only if the first returns a retryable error and at least one second of the shared deadline remains.

Ingestion embeddings are not part of the chat request.
