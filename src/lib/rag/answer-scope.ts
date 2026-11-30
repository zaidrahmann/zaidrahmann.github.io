/**
 * Keeps portfolio answers inside Zaid's documented work.
 *
 * A general definition such as "explain KV cache" must not be taught from
 * the model's own knowledge, even when a retrieved passage mentions a
 * related word such as Redis or caching. The visitor also must not see
 * narration of retrieval, passages, or what the documents failed to contain.
 */

export const OUT_OF_SCOPE_ANSWER =
  "I only answer from Zaid's documented academic and professional work, and I don't have that information there. Ask about a project, publication, or research interest if you'd like something from his portfolio.";

const RETRIEVAL_NARRATION = [
  /\bretrieved knowledge\b/i,
  /\bretrieved (?:passages?|documents?|chunks?|context|material|sources?)\b/i,
  /\b(?:my|this) knowledge base\b/i,
  /\b(?:i don't|i do not|not enough information|no information).{0,80}knowledge base\b/i,
  /\bknowledge base (?:does not|doesn't|do not|don't|cannot|can't|to answer)\b/i,
  /\bsource_ids\b/i,
  /\binsufficient_context\b/i,
  /\bgeneral (?:[\w/+.-]+\s+){0,4}concept\b/i,
  /\bdoes not specifically document\b/i,
  /\bnot documented in (?:his|zaid)\b/i,
  /\b(?:passages|documents|sources) (?:do not|don't|does not|doesn't) (?:contain|mention|document|include|describe|cover)\b/i,
  /\bi was (?:given|provided)\b/i,
];

export function narratesRetrieval(answer: string): boolean {
  return RETRIEVAL_NARRATION.some((pattern) => pattern.test(answer));
}
