# Operations and troubleshooting

Local commands and production commands write to different places. A local ingest uses whatever `SUPABASE_URL` is in `.env.local`. If that URL is the production project, the command edits production. Read the URL host before you run ingest, prune, or `rag:pdf`. This guide does not include a reset of production data.

## Run the site locally

```bash
npm install
npm run dev
```

The site is at `http://localhost:8000`. Chat calls `POST /api/chat` on that origin.

Requirements from the code: Node with `process.loadEnvFile` (the README asks for Node 20.12 or newer). `.env.local` must contain non-empty `GEMINI_API_KEY`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, and `RATE_LIMIT_SECRET`. Copy from `.env.example`. Do not commit `.env.local`.

If the Sonnet triplet is complete, local answers come from Azure and embeddings still come from Gemini. Set all three Sonnet variables empty to force Gemini generation locally. Do not set only one of the three. `getRagConfig` throws, and chat returns 503.

`npm run dev` does not ingest. An empty chunk table still returns answers: directory questions work, and RAG questions call the model with no passages.

## Tests and build

```bash
npm test
npm run build
npm run preview
```

`npm test` does not need the network. `npm run build` is `astro build` only. The Vercel build command is `npm run vercel-build`, which builds and, on production, ingests.

## Ingest Markdown

```bash
npm run rag:sync-knowledge
npm run rag:check-knowledge
npm run rag:ingest:dry
npm run rag:ingest
```

Prune only after you have read which keys would disappear:

```bash
npm run rag:ingest -- --prune
```

The script refuses to prune if any file failed, and it refuses to run at all if `knowledge-base/` has no Markdown files.

## Ingest a PDF

Create the private bucket `portfolio-documents` in Supabase first. The migrations do not create it. Apply migrations through 008. Put `PDF_INGEST_WEBHOOK_SECRET` in the environment and the same value in vault, plus `pdf_ingest_worker_url`, if the cron job should wake the worker.

```bash
npm run rag:pdf -- dry-run path/to/file.pdf
npm run rag:pdf -- upload path/to/file.pdf --title "Title" --category publication
```

Then trigger the worker or wait for cron. `process` runs embedding in the terminal instead.

## Verify ingestion

There is no admin page. Checks that stay in the repo:

- `rag:ingest` prints `unchanged`, a chunk count, or a failure per file.
- `rag:check-knowledge` exits 1 on front-matter drift for the records it knows.
- Ask a directory question. It must answer without the database containing chunks. If it 503s with "not configured", the failure is config, not retrieval.
- Ask a question that uses a distinctive phrase from one Markdown file. If the answer says the fact is not in the portfolio, retrieval found nothing or grounding dropped the sentence. The eval script prints the document keys it retrieved:

```bash
npm run rag:eval
```

That spends Gemini quota. Do not point it at a project you are not prepared to bill or to exhaust.

## Troubleshooting

| Symptom | What to check | What it usually means |
|---|---|---|
| 503 "Service is not configured" | Server log for `Missing required environment variable` | A required key is empty in the process that served the request. Local file and Vercel are different |
| 503 "The assistant could not start" | Log around Supabase client or Gemini client construction | URL or key rejected, or `createGeminiClient` threw |
| Directory question works, research question 503s with "Unable to search the knowledge base" | `match_knowledge_chunks` error in the log | Migration 004/006 not applied, or the secret key cannot execute the function |
| Research question answers with a general sentence and no sources | Retrieval abstained or grounding set `withholdSources` | Chunks missing, threshold 0.30 filtered them, or the passage did not lexically support the sentence |
| A true fact is refused | Grounding overlap | The passage wording and the model sentence share too few content words. This is a known limit, not a retrieval outage |
| Wrong email or an extra phone number | `applyAuthoritativeContact` | Should rewrite known hosts and strip undisclosed phones. If the question did not match contact intent, a passage can still contain the public email |
| Sources missing for a paper | `public-resources.ts` and citation policy | Under-review papers are omitted on purpose. Personal questions hide the list. PDF hrefs are null |
| A source link 404s | The URL in `src/data`, not the model | The model cannot invent the href that the widget shows |
| HTTP 429 and the allowance panel | `resets_at` | Application bucket, not Google. Directory and LLM budgets are separate. Local global cap is 500. The code default is 100 |
| HTTP 503 "usage limitations" | Provider body was classified as quota | Google or Azure 429. The application slot was still consumed. Retrying spends another slot if under the cap |
| Embedding errors in ingest | `TokenLimitError` or 429 in the script output | Re-split failed or the embedding quota is exhausted. Unchanged files are not re-embedded |
| Research question returns 503 and the log says `backend_unavailable` | Supabase `consume_dual_rate_limit` error, logged as `RPC error` | The rate-limit database could not admit an LLM request, so the assistant failed closed and did not call Gemini. Directory questions can still succeed. Fix the function |
| Directory question succeeds while the log says `rpc_error_fail_open` | Same RPC error on a directory policy | The contact, age, city, or exclusive-privacy answer was served anyway. The directory counters were not incremented |
| PDF extract failure | `rag:pdf` or worker log `stage=extract` | Permanent for corrupt files and for the unpdf contract error. Scanned pages fail the 100-character check. OCR will not run |
| PDF never searchable | Job status, `searchable_generation`, storage object still present | Retrieval requires a completed ingest, matching generation, and a live object. Worker 401 means the bearer does not match. Worker 503 means `PDF_INGEST_WEBHOOK_SECRET` is empty in that environment |
| Vercel function logs | The JSON line from `logRequest` | Look up `request_id` from the browser response. The line has durations and `modelProvider`. It does not have the question |
| Local chat shows Sonnet in the log | `modelProvider: sonnet` | Expected when the local triplet is set and `VERCEL` is not `1` |
| Every local user hits the cap together | `x-vercel-forwarded-for` absent | All local keys are `untrusted`. Expected |

## Safe deployment checklist

1. Confirm the Vercel environment has the required secrets and the rate-limit numbers you intend. Do not assume it matches `.env.example` or the local file. The local global cap is 500. The example says 100.
2. Confirm Sonnet variables are unset on Vercel, or accept that they are ignored because `VERCEL=1`.
3. Confirm migrations 001–009 are applied before relying on directory limits and `Retry-After`. Confirm 006–008 before uploading PDFs.
4. `vercel.json` sets `buildCommand` to `npm run vercel-build`. A production deploy will embed changed Markdown and prune missing keys. Preview deploys will not.
5. Read the ingest log before considering the deploy healthy. A non-zero ingest fails the deployment after the Astro build.
6. Do not run `--prune` against production from a laptop whose `knowledge-base/` is incomplete.
7. Do not upload confidential PDFs. The bucket should stay private, and a future change that starts calling `getSignedUrl` would expose objects. The chat path does not do that today.
8. After deploy, ask one directory question and one documented project question. Directory success does not prove ingest. Project success does not prove the directory catalog.

## Local versus production

| | Local `astro dev` | Vercel production |
|---|---|---|
| Env file | `.env.local` loaded by `getRagConfig` | Platform env. **Not verified** from here |
| Answer model | Sonnet if the triplet is set | Gemini, Sonnet cleared |
| Embeddings | Gemini | Gemini |
| Visitor key | `untrusted` | `x-vercel-forwarded-for` when it is a single IP literal |
| Global LLM cap in the inspected local file | 500 / 86400 | Not verified |
| Markdown ingest | Only when you run the script | Production build, with prune |
| PDF worker | Awaited, then HTTP 202 | HTTP 202 and `waitUntil` |
| Chat max wait | 45 seconds in application code | Same, inside a 300-second platform limit |
