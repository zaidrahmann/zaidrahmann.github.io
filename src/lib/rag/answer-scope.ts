/**
 * Advice and recommendation questions stay outside the assistant.
 * A general technical explanation is allowed. Claims about Zaid are not.
 * The visitor also must not see narration of retrieval.
 */

export const OUT_OF_SCOPE_ANSWER =
  "I can explain a general technical topic or answer from Zaid's portfolio. I don't have a recommendation on that.";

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
