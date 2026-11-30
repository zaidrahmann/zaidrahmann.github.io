/**
 * Visitor-facing citation visibility.
 *
 * Retrieval still selects the passages, and the model still returns the ids
 * it used. buildSourceReferences() then keeps only those ids that match a
 * retrieved chunk. This module decides whether that list is shown. It does
 * not drop chunks from the prompt and it cannot add a citation.
 *
 * The decision is a policy with three layers, in order:
 * 1. No real citations, or an explicit request for sources.
 * 2. A closed set of portfolio intents: straightforward personal facts and
 *    direct contact or profile lookups hide the list; publications, metrics,
 *    methods, and implementation questions show it. Documentary intent wins
 *    when a question mixes both. A contact question that also needs research
 *    keeps documentary passages.
 * 3. Anything outside that set uses the model's show_sources flag. If the
 *    model omitted the flag, a publication, project, research, experience,
 *    or non-profile PDF chunk is shown, and a profile, education, or skills
 *    chunk is not.
 */

import { contactQuestionNeedsResearchCitations, isDeterministicContactQuestion } from './contact-intent.ts';
import type { SourceReference } from './types.ts';

const PROFILE_CATEGORIES = new Set(['profile', 'education', 'skills']);

const PERSONAL_PROFILE_PATTERNS: RegExp[] = [
  /\b(birth\s?dates?|birthdates?|birthdays?|date of birth|when was (?:he|zaid) born|where was (?:he|zaid) born|birth\s?place|place of birth|hometown)\b/i,
  /\bhow old\b/i,
  /\b(?:what(?:'s| is)|whats)\b[^?\n]{0,40}\bage\b/i,
  /\b(?:his|zaid(?:'s)?)\s+age\b/i,
  /\b(?:where did (?:he|zaid) (?:study|go to (?:school|college|university))|what university|which (?:university|college|school)|alma mater)\b/i,
  /\b(what degree|which degree|bachelor|b\.?\s?sc|undergraduate degree|cgpa|gpa|grade point)\b/i,
  /\b(when did (?:he|zaid) graduate|where did (?:he|zaid) graduate|when (?:he|zaid) graduated|graduation)\b/i,
  /\b(where does (?:he|zaid) (?:currently )?work|current (?:job|role|position|employer)|who does (?:he|zaid) work for|where is (?:he|zaid) (?:currently )?(?:working|employed))\b/i,
  /\bresearch interests?\b/i,
  /\b(programming languages?|what languages does|which languages|technical skills|what skills)\b/i,
  /\b(?:what|which|list)(?: [a-z]+){0,6} projects\b/i,
  /\bprojects (?:has|did) (?:he|zaid)\b/i,
];

const DOCUMENTARY_QUESTION_PATTERNS: RegExp[] = [
  /\b(publications?|papers?|journals?|conference|doi|manuscripts?|preprints?|theses|thesis|dissertation)\b/i,
  /\b(dice|iou|\bf1\b|auc|precision|recall|ablation|gflops?|benchmarks?)\b/i,
  /\b(methodolog(?:y|ies)|architectures?|implementations?|experiments?|evaluations?)\b/i,
  /\b(results?|metrics?|scores?)\b/i,
  /\b(?:how (?:does|did|is|was)|explain|describe)\b[\s\S]{0,120}\b(?:model|system|framework|pipeline|network|algorithm|method|architecture|project)\b/i,
  /\b(?:model|system|framework|pipeline|algorithm|architecture)\b[\s\S]{0,80}\b(?:implement(?:ed|ation)?|designed|trained)\b/i,
];

const ANSWER_EVIDENCE_PATTERNS: RegExp[] = [
  /\b(dice|iou|\bf1\b|auc|precision|recall|ablation|gflops?)\b/i,
  /\b\d+(?:\.\d+)?\s*%/,
  /\bdoi\.org\b/i,
  /\b10\.\d{4,}\//,
];

export function explicitlyRequestsSources(question: string): boolean {
  return (
    /\b(sources|references|citations|bibliography)\b/i.test(question) ||
    /\b(cite|citing|citation)\b/i.test(question) ||
    /\b(?:the|your|a) sources?\b/i.test(question) ||
    /\bwhere (?:did|do) you (?:get|find)\b/i.test(question) ||
    /\bwhich (?:document|paper|file|source)s?\b/i.test(question) ||
    /\baccording to which\b/i.test(question)
  );
}

export function isStraightforwardPersonalQuestion(question: string): boolean {
  return PERSONAL_PROFILE_PATTERNS.some((pattern) => pattern.test(question));
}

export function questionNeedsDocumentaryCitation(question: string): boolean {
  return DOCUMENTARY_QUESTION_PATTERNS.some((pattern) => pattern.test(question));
}

export function answerNeedsDocumentaryCitation(answer: string): boolean {
  return ANSWER_EVIDENCE_PATTERNS.some((pattern) => pattern.test(answer));
}

function isDocumentaryChunk(source: Pick<SourceReference, 'category' | 'source_kind'>): boolean {
  const category = source.category.trim().toLowerCase();
  if (PROFILE_CATEGORIES.has(category)) return false;
  if (source.source_kind === 'pdf') return true;
  return category.length > 0 && !PROFILE_CATEGORIES.has(category);
}

export function shouldShowSources(input: {
  question: string;
  answer: string;
  modelShowSources: boolean | null;
  cited: Array<Pick<SourceReference, 'category' | 'source_kind'>>;
}): boolean {
  if (input.cited.length === 0) return false;
  if (explicitlyRequestsSources(input.question)) return true;
  if (
    questionNeedsDocumentaryCitation(input.question) ||
    answerNeedsDocumentaryCitation(input.answer) ||
    (contactQuestionNeedsResearchCitations(input.question) && input.cited.some(isDocumentaryChunk))
  ) {
    return true;
  }
  if (isStraightforwardPersonalQuestion(input.question) || isDeterministicContactQuestion(input.question)) {
    return false;
  }
  if (input.modelShowSources === false) return false;
  if (input.modelShowSources === true) return true;
  return input.cited.some(isDocumentaryChunk);
}

/**
 * Sources the visitor actually sees.
 * An explicit request keeps every real citation. Otherwise a profile,
 * education, or skills passage is left off when a documentary passage
 * is also cited, so a mixed answer does not list the biography page
 * next to the paper.
 */
export function selectVisibleSources<T extends Pick<SourceReference, 'category' | 'source_kind'>>(
  input: {
    question: string;
    answer: string;
    modelShowSources: boolean | null;
    cited: T[];
  },
): T[] {
  if (!shouldShowSources(input)) return [];
  if (explicitlyRequestsSources(input.question)) return input.cited;
  const documentary = input.cited.filter((source) => isDocumentaryChunk(source));
  return documentary.length > 0 ? documentary : input.cited;
}
