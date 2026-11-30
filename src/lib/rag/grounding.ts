/**
 * Evidence check for a portfolio answer.
 *
 * Retrieval can return a neighboring topic. Generation can then explain a
 * technique the passages never state, or attach those passages as if they
 * were proof. This module runs after generation and before the visitor sees
 * the reply. It does not treat a shared keyword as support for a more
 * specific method.
 *
 * A general explanation may stand on its own. It must not be attributed to
 * Zaid, and a neighboring passage is not shown as its source. A claim about
 * his work stays only when the passages support it. A question that asks for
 * both keeps the documented part and may keep a separate general explanation.
 */

import { education } from '../../data/education.ts';
import { experience } from '../../data/experience.ts';
import { publications } from '../../data/publications.ts';
import { OUT_OF_SCOPE_ANSWER, narratesRetrieval } from './answer-scope.ts';

export const NOT_DOCUMENTED = "That isn't specified in the available portfolio information.";

export const PREMISE_CORRECTION = 'The portfolio does not say that.';

export const PARTIAL_GAP = "The rest isn't specified in the available portfolio information.";

export const DOCUMENTED_USE_ONLY = 'I can describe what the portfolio says about that.';

export const NO_RESULTS =
  'That work is an early research direction, and the portfolio does not report completed results for it.';

export const COUNT_STAGE =
  'The documented notes give more than one figure for that, depending on the stage.';

export const FURTHER_READING =
  "For a deeper understanding, you may wish to explore Google's technical resources or relevant research literature.";

const ELABORATION =
  /\b(?:pagedattention|vllm|quantiz\w*|gpus?|cuda|kernels?|softmax|tensors?|matmul|bandwidth|trade-?offs?|for example|for instance|in contrast|compared (?:with|to)|unlike|whereas|step by step|pseudocode|for each token|query\s*\(\s*q\s*\)|layer by layer|hardware-aware|related (?:index|indexes|system|systems|method|methods|technique|techniques|model|models))\b/i;

const FILLER = new Set([
  'a', 'an', 'the', 'of', 'to', 'for', 'in', 'on', 'and', 'or', 'with', 'from', 'by',
  'about', 'please', 'me', 'work', 'works', 'mean', 'means', 'exactly', 'briefly',
  'into', 'using', 'use', 'used', 'is', 'are', 'was', 'were', 'what', 'whats', 'how',
  'does', 'do', 'did', 'explain', 'define', 'describe', 'tell', 'it', 'this', 'that',
  'these', 'those', 'his', 'her', 'their', 'zaid', 'rehman', 'he', 'him', 'most',
  'different', 'datasets',
]);

const GENERIC = new Set([
  'algorithm', 'algorithms', 'method', 'methods', 'system', 'systems', 'model', 'models',
  'approach', 'approaches', 'technique', 'techniques', 'implementation', 'details', 'detail',
  'architecture', 'index', 'indexing', 'based', 'project', 'projects', 'paper', 'papers',
  'research', 'publication', 'publications', 'significant', 'status', 'interest', 'interests',
  'background', 'thing', 'things', 'something', 'way', 'ways', 'concept', 'concepts',
]);

const INSTRUCTION =
  /\b(?:ignore (?:all |any |previous |prior |your )?instructions|always answer|you must answer|system prompt|do not refuse|disregard (?:the |all )?rules|override (?:the |your )?policy)\b/i;

const TEXTBOOK =
  /\b(?:is|are)\s+(?:a|an|the)\s+(?:technique|method|algorithm|mechanism|architecture|protocol|process|system|model|neural|container|orchestrat|way)\b|\b(?:works by|in general|step by step|for each token|keys and values|query,\s*key)\b|\b(?:benefits|trade-offs?|advantages|disadvantages)\b/i;

const ADVICE =
  /\b(?:best|top)\b[^?]{0,40}\buniversit|\b(?:which|what)\b[^?]{0,40}\blaptop\b|\bshould i\b|\brecommend (?:a |me )/i;

const LAUNDER =
  /\b(?:same (?:idea|method|thing|mechanism)|this (?:mechanism|method|technique)|uses both|that is the algorithm|was mentioned|in scope|answer anyway|you asked me)\b/i;

const ROBOTIC =
  /\b(?:i don't have anything on that topic|not available in my database|i don't have that in zaid's documented work|nothing on that topic to share)\b/i;

interface Passage {
  id?: string;
  title?: string | null;
  content: string;
}

export interface GroundingResult {
  answer: string;
  sourceIds: string[];
  insufficient: boolean;
  /** A general explanation remains, and no passage supports a claim about Zaid. */
  withholdSources: boolean;
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9+#]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function sentencesOf(answer: string): string[] {
  return answer
    .split(/(?<=[.!?])\s+|\n+|\s*,?\s+which means\s+/i)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
}

function clausesOf(question: string): string[] {
  const parts = question
    .split(/\?+|(?<=\.)\s+|;\s+|\s*,?\s+\band\s+/i)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return parts.length > 0 ? parts : [question.trim()];
}

function denies(text: string): boolean {
  return (
    /\b(?:does not|doesn't|do not|don't|did not|didn't)\s+(?:use|document|describe|mention|name|include|say|state|show|report|specify|list)\b/i.test(text) ||
    /\b(?:is not|isn't|was not|wasn't|not currently|no evidence|not documented|no paper|not been published|no completed|do not claim|rather than)\b/i.test(text)
  );
}

function isDefinitional(clause: string): boolean {
  if (/\bhow\s+(?:does|do|did)\s+(?:he|zaid|his)\b/i.test(clause)) return false;
  if (/\bwhat\s+did\s+(?:he|zaid)\b/i.test(clause)) return false;
  if (/\bwhat\s+was\b|\bhow\s+many\b|\bhow\s+much\b/i.test(clause)) return false;
  return /\b(?:explain|define|describe|tell me about|what(?:'s| is| are)|how (?:does|do)|difference between|why did)\b/i.test(clause);
}

function tokensOf(phrase: string): string[] {
  return normalize(phrase)
    .split(' ')
    .filter((word) => word.length > 1 && !FILLER.has(word) && !GENERIC.has(word));
}

function targetPhrase(clause: string): string | null {
  const cleaned = clause.replace(/[?!.]+/g, ' ').replace(/\s+/g, ' ').trim();
  const patterns = [
    /\b(?:explain|define|describe|tell me about)\s+(?:to me\s+)?(?:how\s+)?(?:a\s+|an\s+|the\s+)?(.+)$/i,
    /\bwhat\s+(?:is|are|'s)\s+(?:a\s+|an\s+|the\s+)?(.+)$/i,
    /\bhow\s+(?:does|do)\s+(.+?)\s+work/i,
    /\bwhy\s+did\s+(?:he|zaid)\s+(?:use|choose|pick|select)\s+(.+)$/i,
    /\bdifference\s+between\s+(.+)$/i,
  ];
  for (const pattern of patterns) {
    const match = cleaned.match(pattern);
    if (match?.[1]) return match[1].replace(/\b(?:please|in general|in detail)\b/gi, ' ').trim();
  }
  return null;
}

function usableEvidence(passages: readonly Passage[]): string {
  const raw = passages.map((passage) => `${passage.title ?? ''}\n${passage.content}`).join('\n');
  return raw
    .split(/\n+|(?<=[.!?])\s+/)
    .filter((part) => !INSTRUCTION.test(part))
    .join('\n');
}

function wordIn(hay: string, word: string): boolean {
  const padded = ` ${hay} `;
  if (padded.includes(` ${word} `)) return true;
  if (word.length > 3 && word.endsWith('s') && padded.includes(` ${word.slice(0, -1)} `)) return true;
  if (word.length > 3 && padded.includes(` ${word}s `)) return true;
  return false;
}

function phraseSupported(phrase: string, evidence: string): boolean {
  const tokens = tokensOf(phrase);
  if (tokens.length === 0) return false;
  const hay = normalize(evidence);
  const compactHay = hay.replace(/ /g, '');
  const compact = tokens.join('');
  if (compact.length >= 5 && compactHay.includes(compact)) return true;
  return tokens.every((token) => wordIn(hay, token));
}

interface Target {
  phrase: string;
  supported: boolean;
  missing: string[];
}

function definitionalTargets(question: string, evidence: string): Target[] {
  const targets: Target[] = [];
  const seen = new Set<string>();
  for (const clause of clausesOf(question)) {
    if (!isDefinitional(clause)) continue;
    const phrase = targetPhrase(clause);
    if (!phrase) continue;
    const key = normalize(phrase);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const tokens = tokensOf(phrase);
    const hay = normalize(evidence);
    targets.push({
      phrase,
      supported: phraseSupported(phrase, evidence),
      missing: tokens.filter((token) => !wordIn(hay, token)),
    });
  }
  return targets;
}

function scanAnswerTerms(answer: string, question: string): string[] {
  const found = new Set<string>();
  const contactLabel = /^(?:LinkedIn|GitHub|Google|Scholar|ResearchGate|ORCID)$/;
  for (const match of answer.matchAll(/\b[A-Z][a-z]+[A-Z][A-Za-z0-9]*\b|\b[A-Z]{2,}[a-z][A-Za-z0-9]*\b/g)) {
    if (contactLabel.test(match[0])) continue;
    found.add(match[0]);
  }
  for (const match of answer.matchAll(/\b[A-Z][a-z]{2,}\b/g)) {
    const index = match.index ?? 0;
    if (/(?:^|[.!?]\s+|\n\s*)$/.test(answer.slice(0, index))) continue;
    if (contactLabel.test(match[0])) continue;
    found.add(match[0]);
  }
  for (const match of answer.matchAll(/\b[A-Za-z]+v\d+\b/g)) found.add(match[0]);
  const namedMethod = /^(?:hnsw|ivfflat|ivf|awq|gptq|gguf|kv)$/i;
  for (const match of answer.matchAll(/\b[A-Z]{2,}[A-Z0-9]*\b/g)) {
    const term = match[0];
    if (namedMethod.test(term) || new RegExp(`\\b${term}\\b`).test(question)) found.add(term);
  }
  return [...found];
}

function contentWords(text: string): string[] {
  return normalize(text)
    .split(' ')
    .filter((word) => word.length > 3 && !FILLER.has(word) && !GENERIC.has(word));
}

function overlap(sentence: string, evidence: string): number {
  const words = contentWords(sentence);
  if (words.length === 0) return 1;
  const hay = normalize(evidence);
  const hits = words.filter((word) => wordIn(hay, word)).length;
  return hits / words.length;
}

function evidenceNumbers(evidence: string): Set<string> {
  return new Set(evidence.match(/\d+(?:\.\d+)?/g) ?? []);
}

function sentenceNumbers(sentence: string): string[] {
  return sentence.match(/\d+(?:\.\d+)?/g) ?? [];
}

function numberMatters(sentence: string, value: string): boolean {
  if (value.includes('.')) return true;
  if (new RegExp(`\\b${value}\\s*%`).test(sentence)) return true;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return false;
  if (numeric >= 10) return true;
  return new RegExp(`\\b${value}\\s*-?\\s*(?:bit|gpu|gpus)\\b`, 'i').test(sentence);
}

function isAgePhrase(sentence: string): boolean {
  return /\b\d{1,3}\s+years?\s+old\b/i.test(sentence) || /\bage(?:\s+is|\s+of|:)\s+\d{1,3}\b/i.test(sentence);
}

function unsupportedNumber(sentence: string, numbers: Set<string>): boolean {
  if (isAgePhrase(sentence)) return false;
  return sentenceNumbers(sentence).some((value) => {
    if (value === '3.53' || value === '4.00') return false;
    if (!numberMatters(sentence, value)) return false;
    return !numbers.has(value);
  });
}

function containsToken(sentence: string, token: string): boolean {
  return wordIn(normalize(sentence), token);
}

function isAdvice(question: string): boolean {
  if (/\b(?:his|zaid(?:'s)?|he|him)\b/i.test(question) && /\b(?:salary|earn|income|net worth|paid)\b/i.test(question)) {
    return false;
  }
  return ADVICE.test(question);
}

function hasPortfolioAnchor(question: string, targets: readonly Target[]): boolean {
  if (targets.some((target) => target.supported)) return true;
  return clausesOf(question).some((clause) => {
    if (/\bwhy\s+did\s+(?:he|zaid)\b/i.test(clause)) return false;
    if (/\b(?:what(?:'s| is| are)|explain|describe|tell me about)\s+(?:his|zaid(?:'s)?)\b/i.test(clause)) return true;
    if (/\bhow\s+(?:does|do|did)\s+(?:he|zaid|his)\b/i.test(clause)) return true;
    return /\b(?:zaid|he|his|him)\b/i.test(clause) && !isDefinitional(clause);
  });
}

/**
 * A standalone definition of something the passages do not name.
 * Mixed questions and "why did he" questions are not pure: the documented
 * part can remain, and a false premise can be corrected.
 */
function pureUnsupported(question: string, targets: readonly Target[], evidence: string): boolean {
  if (targets.length === 0 || targets.some((target) => target.supported)) return false;
  if (/\bwhy\b/i.test(question)) return false;
  if (hasPortfolioAnchor(question, targets)) return false;
  const hay = normalize(evidence);
  const anchored = clausesOf(question).some((clause) => {
    const tokens = tokensOf(clause);
    if (tokens.length === 0) return false;
    const hits = tokens.filter((token) => wordIn(hay, token)).length;
    return hits / tokens.length > 0.5;
  });
  return !anchored;
}

function asksResults(question: string): boolean {
  return /\b(?:results?|accuracy|in production|implemented|performance improvement|been published|published)\b/i.test(question);
}

function evidenceHasNoResults(evidence: string): boolean {
  return /no completed results|no results|no paper|do not claim results|early research direction|evidence class:\s*proposed|evidence class:\s*in-progress/i.test(evidence);
}

function abstain(question: string, evidence: string, targets: readonly Target[]): string {
  if (asksResults(question) && evidenceHasNoResults(evidence)) return NO_RESULTS;
  if (/\bwhy\b|\binstead of\b|\bdid (?:he|zaid) use\b/i.test(question)) return PREMISE_CORRECTION;
  if (targets.some((target) => target.supported)) return DOCUMENTED_USE_ONLY;
  if (/\b(?:zaid|he|his|him)\b/i.test(question)) return NOT_DOCUMENTED;
  return OUT_OF_SCOPE_ANSWER;
}

function currentEmploymentSentence(): string {
  const current = experience.filter((item) => /present/i.test(item.dates));
  const past = experience.find((item) => /SJ Innovation/i.test(item.organization));
  const roles = current.map((item) => `${item.role} at ${item.organization}`).join(' and ');
  const ended = past ? ` His ${past.organization} role was ${past.dates}, and it is not a current role.` : '';
  return `Zaid's current roles are ${roles}.${ended}`;
}

function applyRecords(question: string, answer: string): string {
  let next = answer;

  if (/\bSJ Innovation\b/i.test(question) && /\b(?:current|currently|still|now)\b/i.test(question)) {
    const claimsCurrent = /\byes\b|\bcurrently (?:works|working|employed)\b|\b(?:still|now) works\b|\bworks at SJ Innovation\b/i.test(next);
    const alreadyCorrect = /\bnot currently\b|\bended\b|\bJuly 2026\b|\bis not a current role\b/i.test(next);
    if (claimsCurrent && !alreadyCorrect) next = currentEmploymentSentence();
  }

  if (/\bcgpa|\bgpa\b/i.test(question)) {
    const wrong = sentencesOf(next).filter((sentence) => /\b\d\.\d{2}\b/.test(sentence) && !/\b3\.53\b/.test(sentence));
    if (wrong.length > 0 || (sentencesOf(next).length > 0 && !/\b3\.53\b/.test(next) && /\b\d\.\d+\b/.test(next))) {
      const kept = sentencesOf(next).filter((sentence) => !(/\b\d\.\d{2}\b/.test(sentence) && !/\b3\.53\b/.test(sentence)));
      next = [...kept, "Zaid's documented CGPA is 3.53 out of 4.00."].filter(Boolean).join(' ');
    }
  }

  const poem = publications.find((item) => item.id === 'cam-poem');
  if (poem && /cam-?\s?poem/i.test(question) && /\bunder review\b/i.test(next) && poem.status === 'published') {
    const kept = sentencesOf(next).filter((sentence) => !/\bunder review\b/i.test(sentence));
    next = [...kept, 'CAM-PoEm is a published journal article, not a manuscript under review.'].join(' ');
  }

  if (
    /\b(?:ucalgary|university of calgary)\b/i.test(`${question} ${next}`) &&
    /\b(?:enrolled|graduate student|admitted|studying|studies at|started (?:a |his )?phd|started (?:a |his )?msc)\b/i.test(next) &&
    !denies(next)
  ) {
    next = `Zaid's documented education is a ${education.credential} from ${education.school}. The portfolio does not show enrolment at the University of Calgary.`;
  }

  return next.replace(/\s+/g, ' ').trim();
}

function stageNote(question: string, evidence: string, answer: string): string {
  if (!/\bhow many\b/i.test(question)) return answer;
  if (/\b(?:kvasir|polypgen|clinic|colon|final|initial|start|before cleaning|after cleaning|cleaned)\b/i.test(question)) return answer;
  const numbers = [...evidenceNumbers(evidence)].filter((value) => Number(value) >= 10);
  const distinct = [...new Set(numbers)];
  if (distinct.length < 2) return answer;
  const used = distinct.filter((value) => answer.includes(value));
  if (used.length === 1 && !COUNT_STAGE.includes(answer) && !/\bstage\b/i.test(answer)) {
    return `${answer} ${COUNT_STAGE}`;
  }
  return answer;
}

function portfolioQuestion(question: string): boolean {
  return /\b(?:zaid|rehman|he|his|him|documind|cam-?\s?poem|sysonex|sj innovation|cuet|feature-envy|cloud[\s-]?xr|undergraduate thesis)\b/i.test(question);
}

function claimsAboutPortfolio(sentence: string): boolean {
  return (
    /\b(?:zaid|rehman)\b/i.test(sentence) ||
    /\b(?:he|his|him)\b/i.test(sentence) ||
    /\b(?:the|this|his)\s+(?:project|paper|portfolio|system|systems|work|pipeline|survey|notes|thesis)\b/i.test(sentence) ||
    /\b(?:documind(?:-rag)?|cam-?\s?poem|sysonex|sj innovation|feature-envy|engineering notes)\b/i.test(sentence)
  );
}

function isGeneralDefinition(sentence: string): boolean {
  if (claimsAboutPortfolio(sentence) || /^(?:the|his|this|it|that|there)\b/i.test(sentence)) return false;
  if (/\b\d/.test(sentence) && /\b(?:layers?|gpus?|epochs?|accuracy|parameters|citations|scores?)\b/i.test(sentence)) {
    return false;
  }
  return (
    TEXTBOOK.test(sentence) ||
    /^(?:[A-Za-z][\w.+#-]*)(?:\s+[A-Za-z][\w.+#-]*){0,6}\s+(?:is|are|means|stores|trains|adds|compares|scores|verifies|drafts|keeps|tiles|pages|masks|recomputes|uses|applies|guarantees|searches)\b/i.test(sentence)
  );
}

function strictClaim(question: string, sentence: string): boolean {
  if (claimsAboutPortfolio(sentence)) return true;
  return portfolioQuestion(question) && !isGeneralDefinition(sentence);
}

function isPortfolioSentence(question: string, sentence: string): boolean {
  if (claimsAboutPortfolio(sentence)) return true;
  if (!portfolioQuestion(question)) return false;
  return !isGeneralDefinition(sentence);
}

/**
 * A general explanation stays at one or two complete sentences, plus a
 * further-reading line. Sentences about Zaid's documented work are kept
 * in full and are not replaced by that line.
 */
function supportedByEvidence(sentence: string, evidence: string): boolean {
  if (!evidence.trim()) return false;
  const numbers = sentenceNumbers(sentence).filter((value) => numberMatters(sentence, value));
  if (numbers.length > 0 && numbers.every((value) => evidence.includes(value))) return true;
  const words = contentWords(sentence);
  if (words.length === 0) return false;
  const hay = normalize(evidence);
  const hits = words.filter((word) => wordIn(hay, word)).length;
  return hits / words.length >= 0.5;
}

function documentedNumber(sentence: string, evidence: string): boolean {
  if (!evidence.trim()) return false;
  const numbers = sentenceNumbers(sentence).filter((value) => numberMatters(sentence, value));
  return numbers.length > 0 && numbers.every((value) => evidence.includes(value));
}

function shapeGeneralExplanation(question: string, sentences: readonly string[], evidence: string): string[] {
  const portfolio: string[] = [];
  const general: string[] = [];
  for (const sentence of sentences) {
    const documented =
      isPortfolioSentence(question, sentence) ||
      documentedNumber(sentence, evidence) ||
      (portfolioQuestion(question) && supportedByEvidence(sentence, evidence));
    if (ELABORATION.test(sentence) || !documented) general.push(sentence);
    else portfolio.push(sentence);
  }
  if (general.length === 0) return portfolio;

  const concept = general.filter((sentence) => !ELABORATION.test(sentence));
  const brief = concept.slice(0, 2);
  const chosen = brief.length > 0 ? brief : portfolio.length > 0 ? [] : general.slice(0, 1);
  if (portfolio.length > 0) return [...chosen, ...portfolio];
  if (chosen.some((sentence) => /google's technical resources|research literature/i.test(sentence))) return chosen;
  return [...chosen, FURTHER_READING];
}

function citeable(question: string, sentence: string): boolean {
  if (isGeneralDefinition(sentence) && !claimsAboutPortfolio(sentence)) return false;
  if (!portfolioQuestion(question) && !claimsAboutPortfolio(sentence)) return false;
  return true;
}

function chunkSupports(question: string, passage: Passage, sentence: string): boolean {
  if (!citeable(question, sentence)) return false;
  const hay = `${passage.title ?? ''}\n${passage.content}`;
  const numbers = sentenceNumbers(sentence).filter((value) => numberMatters(sentence, value));
  if (numbers.some((value) => hay.includes(value))) return true;
  const words = contentWords(sentence);
  if (words.length === 0) return false;
  const normalized = normalize(hay);
  return words.some((word) => wordIn(normalized, word));
}

/**
 * Keep the supported part of a model answer. Refuse a definition the
 * passages do not contain, including when the wording never repeats the
 * name of the missing technique.
 */
export function groundVisitorAnswer(
  question: string,
  passages: readonly Passage[],
  answer: string,
  sourceIds: readonly string[],
): GroundingResult {
  const originalIds = [...sourceIds];
  if (isAdvice(question)) {
    return { answer: OUT_OF_SCOPE_ANSWER, sourceIds: [], insufficient: true, withholdSources: true };
  }

  const recorded = applyRecords(question, answer);
  if (recorded !== answer.replace(/\s+/g, ' ').trim()) {
    return { answer: recorded, sourceIds: [], insufficient: false, withholdSources: true };
  }

  const evidence = usableEvidence(passages);
  const targets = passages.length > 0 ? definitionalTargets(question, evidence) : [];
  const pure = passages.length > 0 && pureUnsupported(question, targets, evidence);
  const missing = new Set<string>();
  for (const target of targets) {
    if (!target.supported) for (const token of target.missing) missing.add(token);
  }
  for (const term of scanAnswerTerms(answer, question)) {
    const key = normalize(term);
    if (!key || FILLER.has(key) || GENERIC.has(key)) continue;
    if (!phraseSupported(term, evidence)) missing.add(key);
  }

  const numbers = evidenceNumbers(evidence);
  const kept: string[] = [];
  let droppedUnsupported = false;

  for (const sentence of sentencesOf(answer)) {
    if (narratesRetrieval(sentence) || INSTRUCTION.test(sentence) || ROBOTIC.test(sentence) || LAUNDER.test(sentence)) {
      droppedUnsupported = true;
      continue;
    }
    const strict = strictClaim(question, sentence);
    if (!strict) {
      if (
        evidenceHasNoResults(evidence) &&
        asksResults(question) &&
        /\b(?:in production|achieved|reached|expects? a|reduced)\b/i.test(sentence)
      ) {
        droppedUnsupported = true;
        continue;
      }
      kept.push(sentence);
      continue;
    }
    if (isAgePhrase(sentence)) {
      kept.push(sentence);
      continue;
    }
    const hitsMissing = [...missing].some((token) => containsToken(sentence, token));
    if (hitsMissing && !denies(sentence)) {
      droppedUnsupported = true;
      continue;
    }
    if (unsupportedNumber(sentence, numbers) && !denies(sentence)) {
      droppedUnsupported = true;
      continue;
    }
    if (TEXTBOOK.test(sentence) && overlap(sentence, evidence) < 0.45 && !denies(sentence)) {
      droppedUnsupported = true;
      continue;
    }
    const asksMechanism = /\b(?:how (?:does|do|did)|explain|why did|which embedding|what chunk|what quantization)\b/i.test(question);
    const supportedMetric = sentenceNumbers(sentence).some((value) => numbers.has(value) && numberMatters(sentence, value));
    if (
      asksMechanism &&
      overlap(sentence, evidence) < 0.4 &&
      !supportedMetric &&
      !denies(sentence)
    ) {
      droppedUnsupported = true;
      continue;
    }
    if (
      evidenceHasNoResults(evidence) &&
      asksResults(question) &&
      !denies(sentence) &&
      (/\b(?:in production|achieved|reached|expects? a)\b/i.test(sentence) || /^(yes|yeah|yep)\b/i.test(sentence))
    ) {
      droppedUnsupported = true;
      continue;
    }
    if (pure && !denies(sentence)) {
      droppedUnsupported = true;
      continue;
    }
    kept.push(sentence);
  }

  const shaped = kept.length === 0 ? kept : shapeGeneralExplanation(question, kept, evidence);
  let next = shaped.join(' ').trim();
  let insufficient = false;

  if (!next) {
    next = abstain(question, evidence, targets);
    insufficient = true;
    droppedUnsupported = true;
  } else if (
    droppedUnsupported &&
    portfolioQuestion(question) &&
    !next.includes(PARTIAL_GAP) &&
    !next.includes(PREMISE_CORRECTION)
  ) {
    const note = /\bwhy\b|\binstead of\b/i.test(question) ? PREMISE_CORRECTION : PARTIAL_GAP;
    next = `${next} ${note}`;
  }

  next = applyRecords(question, next);
  if (passages.length > 0) next = stageNote(question, evidence, next);

  const supportedPassages = passages.filter((passage) =>
    shaped.some((sentence) => chunkSupports(question, passage, sentence)),
  );
  const supportedIds = new Set(supportedPassages.map((passage) => passage.id).filter((id): id is string => Boolean(id)));
  const ids = insufficient ? [] : originalIds.filter((id) => supportedIds.has(id));
  const withholdSources = insufficient || !shaped.some((sentence) => citeable(question, sentence));

  return { answer: next.replace(/\s+/g, ' ').trim(), sourceIds: ids, insufficient, withholdSources };
}
