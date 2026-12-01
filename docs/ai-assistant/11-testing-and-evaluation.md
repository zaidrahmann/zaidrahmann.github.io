# Testing and evaluation

The test runner is Node's built-in `node:test`, loaded with `tsx`. Command, from [`package.json`](../../package.json):

```bash
npm test
```

which runs:

```bash
node --experimental-vm-modules --import tsx/esm --test tests/rag/*.test.ts tests/theme/*.test.ts
```

During this documentation audit that command finished with **439 passed, 0 failed, 0 skipped**. The PDF lifecycle file does not use `it.skip`. When `RAG_INTEGRATION_TESTS` is unset it registers one passing test that records the gate. That run therefore did not talk to Supabase or Gemini.

Theme tests under `tests/theme/` are about the colour scheme, not the assistant. They are in the same command.

## What kind of test each file is

| File | Kind | What it actually does |
|---|---|---|
| `tests/rag/validation.test.ts` | Unit | Question length, normalisation, model JSON schema |
| `tests/rag/contact-intent.test.ts` | Unit | Aliases, directory replies, mixed questions stay on the research path, foreign emails stripped |
| `tests/rag/age.test.ts` | Unit | Calendar age in Asia/Dhaka, direct answers, no sources |
| `tests/rag/private-life.test.ts` | Unit | Exclusive and mixed private questions, retrieval text is the remainder |
| `tests/rag/financial-privacy.test.ts` | Unit | Salary and asset refusals, no model |
| `tests/rag/chat-pipeline.test.ts` | Unit with fakes | `handleChatRequest` with injected retrieve, generate, and an in-memory rate limiter. Asserts directory calls do not invoke the fakes, LLM calls do, 429 does not call them, provider errors become 503 after the slot is taken |
| `tests/rag/rate-limit.test.ts` | Unit | Policy classification, hash ignores `x-forwarded-for`, independent buckets, reset math, in-memory concurrency, Supabase fallback when the dual RPC is missing |
| `tests/rag/model-failure.test.ts` | Unit | Quota versus timeout versus network classification |
| `tests/rag/allowance.test.ts` | Unit | Countdown formatting. No server |
| `tests/rag/grounding-regression.test.ts` | Unit | Fixture passages and fixture answers. Shared-keyword cases, partial answers, false premises |
| `tests/rag/answer-scope.test.ts` | Unit | Retrieval narration and out-of-scope advice wording |
| `tests/rag/reply-style.test.ts` | Unit | Clarification, unspecified attributes, short general answers versus long portfolio answers |
| `tests/rag/citation-visibility.test.ts` | Unit | When the source list is shown or hidden |
| `tests/rag/public-resources.test.ts` | Unit | HTTPS allow-list, under-review papers have no public link |
| `tests/rag/source-filter.test.ts` | Unit | `buildSourceReferences` id filtering and dedupe |
| `tests/rag/answer-json.test.ts` | Unit | Fence stripping and schema validation through the generator's parser helpers where exercised |
| `tests/rag/markdown.test.ts` | Unit | `parseMarkdown` and safe links, including schemes that must stay text |
| `tests/rag/chat-panel.test.ts` | Unit | Keyboard pin geometry. No browser |
| `tests/rag/chunking.test.ts` | Unit | Front matter, token estimate, overlap, hashes |
| `tests/rag/deploy-ingest.test.ts` | Unit | `VERCEL_ENV` and prune rules |
| `tests/rag/pdf-object-name.test.ts` | Unit | Storage name allow-list, including spaces |
| `tests/rag/pdf-extract.test.ts` | Unit, plus one test that imports installed `unpdf` | Page-array contract. Does not upload |
| `tests/rag/pdf-ingestion.test.ts` | Unit | SQL text and worker helpers: lease, requeue wording, bearer compare, lock-order comments. Reads migration source. Does not execute SQL |
| `tests/rag/pdf-lifecycle.integration.test.ts` | Integration, gated | Real Supabase only when `RAG_INTEGRATION_TESTS=1` and the URL is not a production host. Not executed as integration in the audit run |
| `tests/evaluation/questions.json` | Fixture for `npm run rag:eval` | Not run by `npm test` |
| `scripts/evaluate.ts` | Live eval | Calls Gemini embeddings and generation and Supabase. A score is not factual correctness. The script says so |
| `scripts/test-ratelimit.ts` | Manual script | Not part of `npm test` |

No test in `npm test` sends a question to Gemini or Sonnet. No test opens a browser. There is no Playwright or Cypress file in the repository.

`chat-pipeline.test.ts` proves the orchestration order against fakes: a directory question does not call the injected `retrieveFn` or `generateFn`; an ordinary question does; a 429 returns before those fakes; a thrown retrieval error becomes 503. It does not prove that the live SQL function matches `consumeDualBuckets`. The TypeScript function and the SQL are separate copies. Tests run the TypeScript copy via `MemoryRateLimitStore`.

## Representative questions

These rows are the behaviour the unit tests and the classifiers implement. They are not live model outputs.

| Question | Classification | Retrieval | Generation | Sources | Test file |
|---|---|---|---|---|---|
| What is Zaid's email? | directory | no | no | none | `contact-intent.test.ts` |
| LinkedIn | directory | no | no | none | `contact-intent.test.ts` |
| What is Zaid's age? | directory | no | no | none | `age.test.ts` |
| What is Zaid's salary? | directory, financial | no | no | none | `financial-privacy.test.ts` |
| Does Zaid have a girlfriend? | directory, private | no | no | none | `private-life.test.ts` |
| Explain CAM-PoEm | llm | yes, when the pipeline runs | yes | policy-dependent | contact tests assert it is not deterministic; grounding tests use fixtures |
| Explain KV cache | llm | yes | yes | withheld when the answer is only a general definition | `grounding-regression.test.ts` |
| Give me his email and explain his thesis | llm | yes | yes | research citations can remain | `contact-intent.test.ts` |
| Empty question | 400, no limiter | no | no | n/a | `validation.test.ts`, pipeline tests |

## What the suite does not prove

- The production database contains the Markdown chunks.
- The similarity threshold 0.30 returns the right passages for a real embedding.
- Gemini or Sonnet obeys the system prompt.
- Google quota, Vercel logs, or Supabase RLS as actually configured.
- The PDF cron job is scheduled in the live database.
- The widget in a real browser. `chat-panel.test.ts` tests pure functions only. This audit did not click through the UI.

`npm run rag:eval` is the live retrieval and generation check. It writes a report under `tests/evaluation/`. It spends API quota. It is not a CI gate in `package.json`'s `test` script.

## How to add a test

Use `node:test` and `node:assert/strict`, matching the existing files. Do not call Gemini from a unit test.

| Change | Add an assertion in |
|---|---|
| A new alias or a question that should bypass | `contact-intent.test.ts` or `private-life.test.ts`, and a `chat-pipeline.test.ts` case that the fake model was not called |
| A privacy sentence | `private-life.test.ts` or `financial-privacy.test.ts`, including a mixed question whose remainder is what retrieval would see |
| Prompt wording | The prompt is a string. A test can import `SYSTEM_PROMPT` or `buildUserPrompt`. Grounding tests should change if the TypeScript pass, not only the prompt, is supposed to enforce the rule |
| Retrieval filters | A unit test around `retrieve` needs a fake Supabase RPC. Do not point it at production |
| Grounding | `grounding-regression.test.ts` with a short passage fixture and the model sentence that must be dropped or kept |
| Rate limits | `rate-limit.test.ts` using `MemoryRateLimitStore`. If the SQL changes, update the SQL and the TypeScript `consumeDualBuckets` together. The test does not apply the migration |
| Migrations | `pdf-ingestion.test.ts` reads SQL text for a few invariants. A new chat migration is not applied by tests. Say so in the test name |

Run `npm test` before treating the new case as locked. Running it does not ingest documents and does not deploy.
