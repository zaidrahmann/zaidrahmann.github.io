# Architecture diagrams

These diagrams match the modules named in the other documents in this folder. They omit Turnstile, a conversation store, and an approximate vector index, because the code does not use them.

## 1. System

```mermaid
flowchart LR
  visitor[Visitor]
  widget[ChatWidget.astro]
  chatApi[api/chat.ts]
  orch[handleChatRequest]
  det[Deterministic composers]
  retrieve[retrieve]
  gen[generate]
  ground[groundVisitorAnswer]
  gemini[Gemini API]
  sonnet[Azure Sonnet local only]
  db[(Supabase Postgres)]
  storage[Supabase Storage]
  worker[ingest-worker]
  mdScript[rag:ingest]
  kb[knowledge-base Markdown]

  visitor --> widget --> chatApi --> orch
  orch --> det
  orch --> retrieve
  orch --> gen
  gen --> ground
  retrieve --> gemini
  retrieve --> db
  gen --> gemini
  gen --> sonnet
  mdScript --> kb
  mdScript --> gemini
  mdScript --> db
  storage --> worker
  worker --> gemini
  worker --> db
```

## 2. Visitor request

```mermaid
flowchart TD
  post[POST question JSON]
  val[validateChatRequest]
  pol[shouldBypassRetrieval]
  lim[consumePolicyRateLimit]
  deny[HTTP 429]
  direct[composeVisitorChat no model]
  emb[embed query]
  sql[match_knowledge_chunks]
  model[generate JSON]
  edit[ground age contact city citations]
  ok[HTTP 200]

  post --> val
  val -->|invalid| bad[HTTP 400 or 415]
  val -->|valid| pol --> lim
  lim -->|denied| deny
  lim -->|directory| direct --> ok
  lim -->|llm| emb --> sql --> model --> edit --> ok
```

## 3. Deterministic bypasses

```mermaid
flowchart TD
  q[Question]
  c[clarificationFor]
  u[unspecifiedPersonalAnswer]
  p[exclusive private or financial]
  a[direct age or birthdate]
  city[direct public city]
  contact[deterministic contact]
  llm[LLM retrieval and generation]

  q --> c
  c -->|match| stop1[Directory reply]
  c -->|no| u
  u -->|match| stop1
  u -->|no| p
  p -->|match| stop1
  p -->|no| a
  a -->|match| stop1
  a -->|no| city
  city -->|match| stop1
  city -->|no| contact
  contact -->|match| stop1
  contact -->|no| llm
```

## 4. Markdown ingestion

```mermaid
flowchart TD
  files[discoverMarkdownFiles]
  hash[SHA-256 of file]
  same{hash matches active_content_hash}
  skip[Skip]
  chunk[chunkMarkdown]
  embed[embedWithRetry RETRIEVAL_DOCUMENT]
  rpc[replace_document_chunks]
  fail[mark_document_failed]
  prune{prune flag and zero failures}

  files --> hash --> same
  same -->|yes| skip
  same -->|no| chunk --> embed
  embed -->|error| fail
  embed -->|ok| rpc
  rpc -->|error| fail
  rpc -->|ok| prune
  prune -->|yes| del[Delete missing markdown documents]
```

## 5. Retrieval and generation

```mermaid
flowchart TD
  text[questionForRetrieval]
  count[countTokens]
  embed[embedContent query]
  pool[Top K times 4 candidates]
  filt[threshold dedupe diversity budget]
  facts[Server facts block]
  prompt[buildUserPrompt]
  which{sonnet endpoints configured and not Vercel}
  g[Gemini generateContent]
  s[Sonnet messages]
  json[validateModelAnswer]

  text --> count --> embed --> pool --> filt --> facts --> prompt --> which
  which -->|no| g --> json
  which -->|yes| s --> json
```

An empty candidate list still reaches `prompt`.

## 6. Grounding and citations

```mermaid
flowchart TD
  ans[Model answer]
  drop[Drop narration injection and unsupported claims]
  shape[Shorten general sentences]
  records[applyRecords for a few portfolio facts]
  age[Authoritative age]
  mail[Authoritative contact]
  loc[Public city]
  ids[buildSourceReferences]
  vis[selectVisibleSources]
  res[resolveVisitorResources]
  dom[mountChatAnswer]

  ans --> drop --> shape --> records --> age --> mail --> loc --> ids --> vis --> res --> dom
```

## 7. Rate-limit decision

```mermaid
flowchart TD
  q[Valid question]
  bypass{shouldBypassRetrieval}
  dir[Directory daily and burst keys]
  llm[Visitor key and global key]
  rpc[consume_dual_rate_limit]
  no[HTTP 429 no increment]
  closed[LLM RPC throw HTTP 503]
  open[Directory RPC throw fail open]
  go[Continue to answer]

  q --> bypass
  bypass -->|yes| dir --> rpc
  bypass -->|no| llm --> rpc
  rpc -->|denied| no
  rpc -->|allowed| go
  rpc -->|error and llm| closed
  rpc -->|error and directory| open --> go
```

## 8. PDF ingestion

```mermaid
flowchart TD
  up[Upload to portfolio-documents]
  trg[storage trigger]
  job[pdf_ingestion_jobs queued]
  cron[pg_cron every minute]
  http[POST ingest-worker bearer]
  claim[claim_pdf_job]
  kind{job kind}
  extract[extract text with unpdf]
  stage[checkpoint_pdf_staging]
  rep[replace_document_chunks]
  meta[apply_pdf_metadata]
  purge[execute_pdf_purge]

  up --> trg --> job
  cron --> http
  job --> http --> claim --> kind
  kind -->|ingest| extract --> stage --> rep
  kind -->|metadata| meta
  kind -->|purge| purge
```

The worker returns HTTP 202 before the batch finishes on Vercel.

## 9. Deployment and configuration

```mermaid
flowchart TD
  example[.env.example]
  localFile[.env.local]
  vercelEnv[Vercel environment not in repo]
  codeDef[Code defaults in getRagConfig]
  proc[process.env at call time]
  chat[Chat and ingest]
  build[vercel-build]
  prod{VERCEL_ENV is production}

  example -.->|not read| proc
  localFile --> proc
  vercelEnv --> proc
  codeDef --> proc
  proc --> chat
  build --> prod
  prod -->|yes| ingest[rag:ingest with prune]
  prod -->|no| skip[Skip ingest]
  proc --> ingest
```

`VERCEL=1` additionally forces Gemini generation even if Sonnet variables are present.
