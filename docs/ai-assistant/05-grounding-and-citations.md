# Grounding, verification, and citations

After the model returns JSON, [`composeVisitorChat()`](../../src/lib/rag/visitor-response.ts) edits the text before the browser sees it. Directory answers skip this chapter. They never call [`groundVisitorAnswer()`](../../src/lib/rag/grounding.ts).

Grounding is a set of string checks. It can remove a sentence, replace the whole answer, or keep a short general explanation. It does not prove that a remaining sentence is true, and it does not prove that a removed sentence was false.

## Where it sits

```mermaid
flowchart TD
  draft[Model answer string]
  strip[Drop a trailing Sources list]
  priv[omitPrivateDisclosures if mixed privacy]
  ground[groundVisitorAnswer]
  age[applyAuthoritativeAge or removeUngroundedAge]
  contact[applyAuthoritativeContact]
  city[ensurePublicCity]
  preface[Prepend privacy preface if needed]
  ids[buildSourceReferences from grounded ids]
  show[selectVisibleSources]
  links[resolveVisitorResources]

  draft --> strip --> priv --> ground --> age --> contact --> city --> preface --> ids --> show --> links
```

`withoutTrailingSourceList` removes a trailing block that starts with `Sources:` or `References:`. The visitor list is rebuilt from data, not from that block.

## What `groundVisitorAnswer` does

Signature: `(question, passages, answer, sourceIds) → { answer, sourceIds, insufficient, withholdSources }`.

Passages are the retrieved chunks. Instruction-shaped lines inside passages are removed from the evidence text before support is judged (`INSTRUCTION` regex: "ignore instructions", "system prompt", "override policy", and similar). The rest of the passage remains evidence. A passage that is mostly an instruction can therefore lose the only line that would have supported a claim.

### Sentence scan

The answer is split on `.` `!` `?`, newlines, and the phrase "which means". Each sentence is kept or dropped.

A sentence is dropped when:

- It narrates retrieval (`narratesRetrieval` in [`answer-scope.ts`](../../src/lib/rag/answer-scope.ts)): "retrieved passages", "knowledge base", `source_ids`, "I was given", and similar.
- It matches the instruction regex or the laundering regex (`same idea`, `you asked me`, `in scope`).
- It matches robotic refusal phrasing ("not available in my database", and similar).
- It is a **strict claim** and it contains a definitional token or a scanned method name that is not supported by the evidence, unless the sentence itself is a denial ("does not", "is not").
- It is a strict claim and it states a number that is not in the evidence, with exceptions: age phrases, the literals `3.53` and `4.00`, and small integers that fail `numberMatters`.
- It is a strict claim, looks like a textbook definition (`TEXTBOOK`), and fewer than 45% of its content words appear in the evidence.
- The question asks for a mechanism and overlap with the evidence is below 0.4 and the sentence has no supported metric.
- The evidence text says there are no completed results and the sentence claims production use or a numeric achievement.
- The question is a pure unsupported definition and the sentence is a strict claim.

Non-strict sentences are kept. A sentence is strict when it names Zaid or his project, or the question is a portfolio question and the sentence is not classified as a general definition.

### Method names and shared keywords

`scanAnswerTerms` collects CamelCase tokens, mid-sentence capitalised words, tokens like `v2`, and the acronyms `hnsw`, `ivfflat`, `ivf`, `awq`, `gptq`, `gguf`, and `kv` when they appear in the answer. A term is unsupported when `phraseSupported` fails against the evidence.

`phraseSupported` requires every content token of the phrase to appear as a whole word, or the concatenated phrase (length at least 5) to appear with spaces removed. It does not treat a hypernym as support.

Consequences, as implemented:

| Draft claim | Why it fails if the passage only has the neighbour |
|---|---|
| KV cache, when the passage says Redis or caching | The tokens `kv` and `cache` are not both in the evidence. System prompt rule 22 states the same rule; the checker enforces the token test, not the examples list |
| HNSW tutorial, when the passage says pgvector | `hnsw` is a named method. It is unsupported unless the letters appear |
| Federated averaging, when the passage says federated learning | `averaging` is missing, so the phrase is unsupported |
| A completed result for a proposed or in-progress note | If the evidence contains "no completed results", "early research direction", or "evidence class: proposed", result sentences are dropped and `NO_RESULTS` may replace an empty answer |
| An under-review paper described as the status of CAM-PoEm | Separate from the token scan. `applyRecords` checks `publications` for id `cam-poem`. If `status === 'published'` and the answer says "under review", that sentence is replaced with a fixed published-article sentence |

`applyRecords` also:

- Replaces a "yes, currently at SJ Innovation" answer with the current roles from `experience.ts` plus the recorded end of the SJ Innovation role, when the question asks if that role is current.
- Forces CGPA `3.53` out of `4.00` when the question mentions CGPA or GPA and the answer uses a different two-decimal figure.
- Replaces an enrolment claim about the University of Calgary with the documented BRAC credential.

Those checks are specific. They do not generalise to every paper status or every employer.

### Mixed and partial answers

`shapeGeneralExplanation` separates portfolio sentences from general ones. General sentences that match `ELABORATION` (PagedAttention, CUDA, softmax, trade-offs, "for example", and similar) are treated as general even if they were kept. At most two non-elaboration general sentences remain. If any portfolio sentence remains, the general pair is kept in front of them and `FURTHER_READING` is not forced. If the answer is only general, `FURTHER_READING` is appended unless the text already points at Google's technical resources or research literature.

If a portfolio sentence was dropped and the question looks like a portfolio question, the result gains either `PREMISE_CORRECTION` ("The portfolio does not say that.") for "why" / "instead of" questions, or `PARTIAL_GAP` ("The rest isn't specified in the available portfolio information.").

If nothing remains, `abstain` picks one of:

| Condition | Replacement |
|---|---|
| Results asked, evidence says none | `NO_RESULTS` |
| "why" or "instead of" | `PREMISE_CORRECTION` |
| Some definitional target was supported | `DOCUMENTED_USE_ONLY` |
| Question refers to Zaid | `NOT_DOCUMENTED` |
| Otherwise | `OUT_OF_SCOPE_ANSWER` |

`insufficient` is true only on that empty-answer replacement, and for advice questions (`isAdvice`), which are replaced immediately with `OUT_OF_SCOPE_ANSWER` and empty source ids.

### Advice versus general explanations

`isAdvice` matches "best/top … universit", laptop questions, "should I", and "recommend". It does not match a technical definition. "Explain KV cache" is not advice. Generation output can survive as a short definition.

### Counts that disagree

`stageNote` looks at numbers ≥ 10 in the evidence. If the question is "how many" and the answer uses only one of several such numbers, it appends `COUNT_STAGE`. Questions that already name a stage (Kvasir, clinic, final, cleaned, and similar) are left alone.

## Source ids after grounding

Kept sentences are matched back to chunks by `chunkSupports`: a cited chunk must share a significant number or at least one content word with a citeable sentence. General-definition sentences are not citeable. The returned `sourceIds` are the model's ids filtered to those chunks. If grounding abstains, ids are cleared and `withholdSources` is true.

`composeVisitorChat` then does:

```text
citedIds = withhold or insufficient ? ['__ungrounded__'] : grounded ids, or the model ids if grounded ids are empty
```

`__ungrounded__` matches no chunk, so `buildSourceReferences` returns no references. An empty grounded id list falls back to the model ids, which can reattach a source the overlap check had removed. That fallback is in `visitor-response.ts` and is easy to miss.

## Citation visibility

[`selectVisibleSources()`](../../src/lib/rag/citation-policy.ts) decides whether those references are shown. It cannot add a chunk that was not cited.

Order:

1. No cited references → hide.
2. The question explicitly asks for sources, citations, or "where did you get that" → show all cited references.
3. Documentary question or documentary answer (metrics, DOI, methodology, "how does the model") → show. A mixed contact-plus-research question shows documentary chunks.
4. Straightforward personal question or deterministic contact question → hide.
5. Otherwise use the model's `show_sources`. `true` shows, `false` hides.
6. If the model omitted the flag, show when any cited chunk is not in `profile`, `education`, or `skills`. PDF chunks count as documentary.

When sources are shown and the question did not explicitly request them, profile, education, and skills chunks are omitted if any documentary chunk is also cited.

`buildSourceReferences` ([`retrieval.ts`](../../src/lib/rag/retrieval.ts)):

- Keeps chunks whose id is in the id list. If the id list is empty, it keeps the first three retrieved chunks. The `__ungrounded__` list is non-empty and matches nothing, so the fallback to three chunks does not run in the withhold path.
- Deduplicates on `document_key + heading + page_start`.
- Sets `href` from the hardcoded `TRUSTED_HREFS` map for Markdown. PDF `href` is always `null`.
- Builds `citation_label` from title, heading, or "title, page N".

The HTTP `sources` array does **not** use `SourceReference.href` or `citation_label`. [`resolveVisitorResources()`](../../src/lib/rag/visitor-resources.ts) looks up `document_key` in [`src/data/public-resources.ts`](../../src/data/public-resources.ts). A resource is emitted only when `verified`, `visibility === 'public'`, and `isVisitorResourceUrl` accepts the URL (HTTPS, no credentials, not a Supabase host, not a Storage path, not a `.md` URL).

Under-review papers are skipped in `public-resources.ts` (`paper.status === 'under-review'`). They can still be retrieved and discussed. They do not get a DOI link in the source list.

`getSignedUrl()` in `pdf.ts` is never called from the chat path. PDF chunks do not become visitor links unless some public resource was registered for that document key. None of the PDF keys are in `public-resources.ts`, which only maps known Markdown keys.

If the visitor explicitly asked for sources and the resolved list is empty, the answer gains the sentence `NO_PUBLIC_RESOURCE` ("No public resource is currently available for this.").

The widget's `createSourcesElement` checks the URL again and drops anything that fails `isVisitorResourceUrl`. The heading it renders is "Related resources", not "Sources".

## Contact and age edits after grounding

These run even when grounding kept the model's sentences:

- Current-age questions replace "N years old" and "age is N" with the server age, and strip "as of" dates unless the visitor asked for a specific day.
- If the birthdate is missing, numeric ages are replaced with a cannot-calculate phrase.
- Emails that are not the catalog address are replaced with it, or removed if none is disclosed.
- Profile URLs on LinkedIn, GitHub, Scholar, ORCID, and ResearchGate hosts are rewritten to the catalog URL or removed.
- Unknown `doi.org` URLs are removed when the question was a publication-link request.
- Phone-shaped numbers are removed when the phone channel is not disclosed.
- Missing catalog links that the question asked for are appended.

## Limitations

- Overlap is lexical. A paraphrase with different words can be dropped (false refusal) or, if it was classified as a general definition, kept without a citation.
- A single shared content word is enough for `chunkSupports` to treat a chunk as a source for a strict sentence that was already kept.
- The model's source ids are restored when grounding returns an empty id list but did not set `withholdSources`.
- `TRUSTED_HREFS` can disagree with `public-resources.ts`. Only the latter reaches the browser.
- Evidence class is not a structured field in the prompt. Status corrections exist for CAM-PoEm, CGPA, SJ Innovation, and Calgary, not for every record.
- Nothing here checks the live paper, the DOI landing page, or the PDF bytes at answer time.

Tests in `tests/rag/grounding-regression.test.ts`, `citation-visibility.test.ts`, `answer-scope.test.ts`, and `public-resources.test.ts` lock specific sentences. They pass fixture passages and fixture model text. They do not call Gemini.
