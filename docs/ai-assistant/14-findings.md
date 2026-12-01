# Findings and recommended improvements

These items were found while reading the implementation. Items 3, 5, and 11 below were fixed in the security remediation. The rest of this list was not.

## Behaviour that is easy to misread

1. **Empty retrieval still calls the model.** `generate` is documented in its own file header as running on an empty result. A missing ingest looks like a fluent general answer, not like an error.

2. **Global allowance disagrees across sources.** Code default and `.env.example` say 100 requests per 86400 seconds. The local `.env.local` sets 500. Production is unknown. Operators can exhaust or over-protect Gemini depending on which number they trust.

3. **Rate-limit RPC failures used to fail open for every policy.** Fixed for LLM traffic: a throw now returns `backend_unavailable` and HTTP 503, with no Gemini call. Directory requests still fail open, including when migration 009 is absent. LLM requests still fall back to `consume_rate_limit` when the dual function is missing, and that fallback may omit `Retry-After`. If the fallback also throws, the LLM request fails closed.

4. **Off Vercel, every visitor is one key.** Without `x-vercel-forwarded-for`, the hash input is the string `untrusted`. A comma-separated header also collapses to that key.

5. **`category` was an unvalidated SQL filter.** Fixed. The body value is kept only for `profile`, `education`, `skills`, `research`, `project`, `publication`, and `experience`. Anything else is dropped. The widget still does not send it.

6. **Model source ids can be restored.** If grounding returns an empty `sourceIds` without `withholdSources` or `insufficient`, `composeVisitorChat` uses the model's original ids.

7. **Two URL maps.** `TRUSTED_HREFS` fills `SourceReference.href`. The HTTP payload ignores that field and uses `public-resources.ts`. `getSignedUrl` is unused. Older documentation that says the trusted map is the visitor href is out of date.

8. **Contact rewriting is intent-gated.** `applyAuthoritativeContact` returns early when `analyzeContact` did not match. The public email is also in `knowledge-base/profile.md`, so a non-contact question can still surface it from retrieval.

9. **Financial privacy requires a reference to Zaid.** "What is the average AI engineer salary in Bangladesh?" is an ordinary RAG question.

10. **Grounding is lexical.** Shared keywords do not prove a method, which is intentional, and a correct paraphrase can be deleted. A single overlapping content word can attach a chunk as a source. This is not a factual guarantee.

11. **Prompt delimiter breakout.** Fixed structurally. Passages are a JSON array, so there is no `<retrieved_knowledge>` wrapper to close. `JSON.stringify` does not escape angle brackets, and persuasive text inside `content` can still influence the model. The system prompt and grounding remain the semantic controls.

12. **Generation logs can contain model text.** JSON parse failures include the first 200 characters of the raw completion in `Error.message`, and `logError` writes it.

13. **Turnstile is configuration-only.** Both keys are optional on `RagConfig` and have no caller.

14. **`SUPABASE_DB_URL` is unused.** It is present in the local env file and has no reader in `src/` or `scripts/`.

15. **`rag:reembed` does not re-embed.** It prints a warning and exits 0. The header comment describes an `activate_new_space` RPC that is not in the migrations.

16. **Migration 005 says "sliding-window".** The SQL and the TypeScript implement a fixed window. Migration 009 describes the real rule. The two consume functions must stay in lock-step by convention. Tests execute the TypeScript copy, not the SQL.

17. **No ANN index.** Exact cosine scan is an explicit comment in migration 002. It is fine for a small corpus and will get slower if PDF volume grows. No index is created later.

18. **PDF bucket and vault are outside the migrations.** The trigger assumes `portfolio-documents`. Cron wake-up assumes two vault secrets. Neither is created by SQL in this repo. Re-applying migration 006 may schedule a second cron job. Confirm `cron.job` before re-running it.

19. **OCR is a failure message, not a feature.** Short extractions fail the job.

20. **No request-body byte limit and no CSRF token.** Question length is capped at 1000 characters. A large JSON body can still be parsed. There is no session cookie, so this is quota abuse rather than account takeover.

21. **Policy text is copied.** The system prompt, the user-prompt tail, and the grounding module each state the evidence rules. They can drift. The visitor sees the TypeScript result.

22. **Gemini sampling parameters are unset.** Temperature and thinking budget are not sent. Sonnet uses temperature 0. Comparing local and production answers is not a comparison of the same decoder settings.

23. **`skills.md` and `research-interests.md` are outside sync.** Ingest will index them. `rag:sync-knowledge` will not refresh them.

24. **Service-role client is a process singleton.** `getSupabaseClient` caches the first client. A config change inside one process does not rebuild it. Serverless instances usually do not see that. A long-lived `astro dev` process would.

## Recommended improvements

Not implemented. Ordered by how directly they affect visitors or cost.

1. ~~Make the rate-limit RPC fail closed, or serve directory answers from memory and refuse RAG when the counter cannot be updated.~~ Done for LLM traffic. Directory answers still fail open.
2. Pick one global cap and set it in the Vercel environment on purpose. Record the chosen number next to the code default so the three-way split is visible.
3. Hash a stable local identifier only for development, or document that local traffic shares one bucket, and reject `x-forwarded-for` spoofing the same way production already does.
4. ~~Allow-list `category` to the categories ingest actually writes.~~ Done. Unknown values are dropped.
5. Do not fall back to the model's `source_ids` after grounding has cleared them.
6. Delete or stop writing `TRUSTED_HREFS` if `public-resources.ts` is the only visitor map, so the next reader does not wire the unused field back up.
7. ~~Escape or strip the retrieved-knowledge closing tag inside chunk text.~~ Done by removing the wrapper and serializing passages as JSON. Chunk text is not stripped.
8. Stop putting raw model text in `logError`. Log a category and a length.
9. Remove the Turnstile fields or actually verify a token.
10. Remove `SUPABASE_DB_URL` from local env if it is leftover, or document the tool that needs it.
11. Either implement `rag:reembed` or make the script exit non-zero so a migration is not mistaken for a success.
12. Add one test that loads `consume_dual_rate_limit` against a disposable database when integration tests are enabled. The in-memory store can drift from the SQL.
13. Add an HNSW index only after measuring a corpus that is no longer "a few hundred chunks". The migration comment already states that condition.
14. Create the storage bucket and vault secrets in a documented, repeatable step that does not live only in a SQL comment.
15. If scanned PDFs should be searchable, add an OCR stage. Until then, keep the permanent failure.
16. Collapse duplicated prompt rules into the system prompt and keep TypeScript as the enforcement layer, so a prompt edit cannot silently weaken a check that the code no longer repeats.

## Not verified

- Vercel environment variable values.
- Whether migrations 001–009 are all applied on the linked Supabase project.
- Whether `portfolio-documents` exists and is private.
- Whether the cron job is scheduled once.
- Google AI Studio RPM, TPM, and RPD for this API key.
- Provider log retention for prompts and embeddings.
- Browser behaviour of the chat panel after this documentation change. No UI code was modified, and the audit did not drive a browser.
