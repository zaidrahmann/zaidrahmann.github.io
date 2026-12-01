# Glossary

Terms below mean what this repository does, not the general industry definition.

**RAG.** The LLM branch of `POST /api/chat`: embed the question, call `match_knowledge_chunks`, build a prompt from the chunks that remain, generate JSON, then run grounding. Directory answers are not RAG.

**Embedding.** A 768-number vector from Gemini `embedContent`, L2-normalized in `verifyAndNormalize`. Queries use task type `RETRIEVAL_QUERY`. Documents use `RETRIEVAL_DOCUMENT`.

**Vector.** The Postgres type `vector(768)` on `knowledge_chunks.embedding` and on staging rows.

**pgvector.** The `vector` extension enabled in migration 001. This project uses the cosine distance operator `<=>`. It does not create an HNSW or IVFFlat index.

**Cosine similarity.** `1 - (chunk.embedding <=> query_embedding)` inside `match_knowledge_chunks`. Higher is closer. The default cutoff is 0.30.

**Chunk.** One row in `knowledge_chunks`: a piece of Markdown or PDF text plus its vector, title, category, and hash.

**Chunk overlap.** The last `CHUNK_OVERLAP_TOKENS * 3` characters of the previous chunk body, prepended to the next chunk. Default 60 estimated tokens, so about 180 characters. The estimate `ceil(chars / 3)` is not the Gemini tokenizer.

**Top-K.** `RAG_TOP_K`, default 5. That many chunks, at most, are placed in the prompt after diversity and the character budget. The SQL fetch is top-K times 4.

**Retrieval threshold.** `RAG_SIMILARITY_THRESHOLD`, default 0.30, applied in SQL and again in `retrieve`.

**Context window.** Not configured as a model context length. The application caps retrieved chunk characters at `RAG_CONTEXT_BUDGET_CHARS` (12000) and generation at 1024 output tokens. The system prompt is about 7381 characters. A Gemini token count of the full prompt is not measured.

**System prompt.** The constant `SYSTEM_PROMPT` in `src/lib/rag/prompts.ts`, sent as Gemini `systemInstruction` or Anthropic `system`.

**User prompt.** The string from `buildUserPrompt`, containing the passages, optional server facts, the question, and the JSON shape.

**Prompt injection.** A visitor question or a retrieved passage that tries to override those instructions. The code delimits passages, tells the model to ignore instructions inside them, and drops some instruction-shaped answer sentences. It does not detect every attempt.

**Grounding.** `groundVisitorAnswer`, the lexical pass that deletes or replaces model sentences before the visitor sees them.

**Claim verification.** That same pass, plus the narrower `applyRecords` checks for CGPA, CAM-PoEm's published status, current employment, and a Calgary enrolment claim. It is not a proof.

**Citation.** A public HTTPS resource from `src/data/public-resources.ts` whose document key was among the chunks `selectVisibleSources` kept. The widget renders the list as "Related resources". Internal chunk titles are not sent.

**Intent classification.** The ordered regex and exact-alias checks in `shouldBypassRetrieval`. There is no classifier model.

**Deterministic response.** An answer returned from TypeScript on the directory rate-limit path. No embedding and no generation.

**Rate limiting.** `consume_dual_rate_limit` on `rate_limit_buckets`. Two independent policies: directory, and LLM. Fixed windows. A denial does not increment. If the RPC throws, an LLM request fails closed with HTTP 503. A directory request fails open.

**RPM, TPM, RPD.** Requests, tokens, and requests per day on Google's side. This repository does not store those numbers. They are not the Postgres counters.

**Atomic database operation.** One transaction that locks both bucket keys, then either denies without writing or increments both. `replace_document_chunks` is a separate atomic replace of a document's chunks.

**Row Level Security.** Enabled on the assistant tables, with grants to `service_role` and revokes from `anon` and `authenticated`. The server uses the secret key.

**Server-side secret.** A variable read in `getRagConfig` or in the PDF worker. The chat widget does not import those modules.

**Ingestion job.** A row in `pdf_ingestion_jobs`. Markdown ingest does not use this table. It loops in a script.

**Staging.** `pdf_chunk_staging`, where PDF chunk embeddings are checkpointed before `replace_document_chunks` commits them.

**Fingerprint.** The SHA-256 hex stored as `active_content_hash` (whole file or PDF bytes) or `content_hash` (one chunk). The verify job also stores `verification_basis_hash`.

**Idempotency.** Markdown ingest skips a file whose full-file hash already matches. PDF verify can skip a re-embed when the byte hash matches. A chat POST is not idempotent: each admitted request increments a counter and calls the model again. There is no idempotency key.
