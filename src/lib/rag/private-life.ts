/**
 * Private-life questions.
 *
 * Relationship, family, lifestyle, sensitive personal, and private financial
 * questions are answered here, before retrieval. Public portfolio facts
 * (age, education, research, publications, employment, approved contact
 * channels) stay on the existing profile and RAG path. A mixed message keeps
 * the professional part. No compensation figure is approved for disclosure,
 * and job title or employer is never turned into an estimated salary.
 */

import {
  channelById,
  isDisclosedLink,
  liveContactCatalog,
  type ContactCatalog,
} from '../../data/public-contact.ts';
import { isSafeChatUrl } from './safe-url.ts';

export type PrivateLifeCategory = 'relationship' | 'family' | 'lifestyle' | 'sensitive' | 'private_financial_information';

export type FinancialCategory =
  | 'salary'
  | 'earnings'
  | 'net_worth'
  | 'savings'
  | 'bank_information'
  | 'investments'
  | 'assets'
  | 'debts'
  | 'personal_expenses';

export interface PrivateLifeAnalysis {
  matched: boolean;
  /** True when the message asks nothing the public portfolio should answer. */
  exclusive: boolean;
  categories: PrivateLifeCategory[];
  financial: FinancialCategory[];
  /** Professional or contact clauses, with the private clauses removed. */
  remainder: string;
}

export const PRIVATE_LIFE_LEAD =
  "I can't really speak on Zaid's behalf about personal matters like this.";

export const FINANCIAL_LEAD =
  "Zaid's personal earnings and financial details aren't publicly available through this assistant, and I wouldn't want to speculate about them.";

const FILLER = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'am', 'do', 'does', 'did',
  'has', 'have', 'had', 'what', 'whats', 'who', 'whom', 'whose', 'which', 'when', 'where',
  'how', 'why', 'he', 'him', 'his', 'she', 'her', 'zaid', 'zaids', 'rehman', 'i', 'me',
  'my', 'you', 'your', 'please', 'tell', 'show', 'give', 'get', 'about', 'of', 'to', 'for',
  'on', 'in', 'as', 'at', 'by', 'from', 'with', 'and', 'or', 'also', 'just', 'can', 'could',
  'would', 'should', 'will', 'may', 'might', 'there', 'any', 'some', 'someone', 'anyone',
  'somebody', 'ever', 'too', 'really', 'currently', 'now', 'today', 'this', 'that',
  'something', 'like', 'ask', 'asking', 'know', 'want', 'wanted', 'please',
  'source', 'sources', 'cite', 'citing', 'citation', 'citations', 'reference', 'references',
  'include', 'including',
]);

const RELATIONSHIP = [
  /\b(?:is|was|isn't|isnt|is not|was not)\s+(?:he|zaid)\s+(?:currently\s+)?(?:married|single|engaged|dating)\b/i,
  /\b(?:does|did|doesn't|does not)\s+(?:he|zaid)\s+have\s+(?:a\s+|any\s+)?(?:wife|husband|girlfriend|boyfriend|partner|fiancee?|fiance|spouse|crush)\b/i,
  /\b(?:has|have)\s+(?:he|zaid)\s+(?:ever\s+)?been\s+married\b/i,
  /\b(?:who|whom)\s+(?:is|was)\s+(?:he|zaid)\s+dat(?:ing|e)\b/i,
  /\b(?:who|whom)\s+is\s+(?:his|zaid(?:'s)?)\s+(?:wife|husband|girlfriend|boyfriend|partner|fiancee?|fiance|spouse|crush)\b/i,
  /\b(?:his|zaid(?:'s)?)\s+(?:wife|husband|girlfriend|boyfriend|fiancee?|fiance|spouse|crush|marital\s+status|relationship\s+status|love\s+life|romantic\s+life)\b/i,
  /\b(?:is|was)\s+(?:he|zaid)\s+in\s+(?:a\s+)?relationship\b/i,
  /\brelationship\s+status\b/i,
  /\b(?:dating|seeing)\s+(?:anyone|somebody|someone)\b/i,
  /\bcrush\s+on\b/i,
  /\b(?:girlfriends?|boyfriends?|wives|husbands)\b/i,
];

const FAMILY = [
  /\b(?:does|did)\s+(?:he|zaid)\s+have\s+(?:any\s+)?(?:children|kids|a\s+child|sons?|daughters?|siblings?|brothers?|sisters?)\b/i,
  /\bhow\s+many\s+(?:brothers?|sisters?|siblings?|children|kids)\b/i,
  /\bwho\s+(?:are|is)\s+(?:his|zaid(?:'s)?)\s+(?:parents?|mother|father|mom|dad|siblings?|brothers?|sisters?|children|kids|family)\b/i,
  /\bwhat\s+do\s+(?:his|zaid(?:'s)?)\s+parents\s+do\b/i,
  /\b(?:is|was)\s+(?:he|zaid)\s+close\s+to\s+(?:his\s+)?family\b/i,
  /\b(?:about|describe)\s+(?:his|zaid(?:'s)?)\s+family\b/i,
  /\b(?:his|zaid(?:'s)?)\s+(?:parents?|mother|father|siblings?|brothers?|sisters?|children|kids|family)\b/i,
];

const LIFESTYLE = [
  /\bwhat\s+does\s+(?:he|zaid)\s+do\s+(?:outside\s+(?:of\s+)?(?:work|research)|in\s+(?:his\s+)?(?:free|spare)\s+time|on\s+(?:the\s+)?weekends?|for\s+fun)\b/i,
  /\b(?:his|zaid(?:'s)?)\s+(?:personal\s+habits?|daily\s+routine|private\s+life|lifestyle)\b/i,
  /\b(?:does|did)\s+(?:he|zaid)\s+(?:drink|smoke)\b/i,
  /\bwhere\s+does\s+(?:he|zaid)\s+(?:usually\s+)?hang\s+out\b/i,
];

const RESIDENCE = /\bwhere\s+(?:does|do|did)\s+(?:he|zaid)\s+live\b/i;

const ADDRESS_OR_PRIVATE_CONTACT =
  /\b(?:home\s+address|residential\s+(?:address|location)|house\s+address|physical\s+address|where\s+exactly\s+(?:does|do|did)\s+(?:he|zaid)\s+live|personal\s+(?:e-?mail|phone|whats\s*app|contact)|private\s+e-?mail|phone\s+numbers?|whats\s*app|telegram)\b/i;

const SENSITIVE = [
  /\b(?:his|zaid(?:'s)?)\s+(?:religion|religious\s+(?:beliefs?|views?|faith)|faith|political\s+(?:beliefs?|views?|opinions?|leanings?)|politics|sexual\s+orientation|sexuality|medical\s+history|health\s+(?:history|conditions?|issues|problems)|personal\s+struggles?|private\s+opinions?)\b/i,
  /\bwhat\s+(?:is|are)\s+(?:his|zaid(?:'s)?)\s+(?:religion|political\s+beliefs?|medical\s+history|sexual\s+orientation)\b/i,
  /\bprivate\s+opinions?\s+about\b/i,
  /\bpersonal\s+struggles?\b/i,
  /\bmedical\s+history\b/i,
  /\bpolitical\s+beliefs?\b/i,
];

const RESEARCH_INTEREST =
  /\b(?:personal\s+research\s+interests?|personal\s+interests?\s+in\s+research|research\s+interests?|interests?\s+in\s+research)\b/i;

const ABOUT_HIM = /\b(?:he|him|his|zaid)\b/i;

const FINANCIAL_RULES: { category: FinancialCategory; pattern: RegExp }[] = [
  { category: 'salary', pattern: /\b(?:salary|salaries|hourly\s+rate|wages?|compensation)\b/i },
  { category: 'salary', pattern: /\b(?:get|gets|getting)\s+paid\b|\bpaid\s+(?:him|zaid)\b|\bpay\s+(?:him|zaid)\b/i },
  { category: 'earnings', pattern: /\b(?:earn(?:s|ed|ing)?|earnings)\b|\b(?:his|zaid(?:'s)?)\s+income\b|\b(?:monthly|annual|yearly)\s+income\b/i },
  { category: 'earnings', pattern: /\bhow\s+much\s+(?:does|did)\s+(?:he|zaid)\s+make\b/i },
  { category: 'net_worth', pattern: /\b(?:net\s+worth|how\s+rich|how\s+wealthy)\b|\b(?:is|was)\s+(?:he|zaid)\s+(?:rich|wealthy)\b|\bhow\s+much\s+is\s+(?:he|zaid)\s+worth\b|\bfinancially\s+successful\b|\b(?:his|zaid(?:'s)?)\s+wealth\b/i },
  { category: 'net_worth', pattern: /\bhow\s+much\s+money\s+does\s+(?:he|zaid)\s+have\b/i },
  { category: 'savings', pattern: /\b(?:savings|how\s+much\s+does\s+(?:he|zaid)\s+save|fixed\s+deposits?)\b/i },
  { category: 'bank_information', pattern: /\b(?:bank\s+accounts?|account\s+balance|which\s+bank)\b/i },
  { category: 'investments', pattern: /\b(?:cryptocurrency|crypto)\b|\binvest(?:s|ed|ing)?\b|\binvestment\s+portfolio\b/i },
  { category: 'assets', pattern: /\bown(?:s)?\s+(?:a\s+)?(?:house|home|car|property|apartment|flat)\b|\b(?:his|zaid(?:'s)?)\s+assets\b/i },
  { category: 'debts', pattern: /\b(?:loans?|mortgage|debts?|liabilit(?:y|ies)|financially\s+dependent|outstanding\s+financial)\b/i },
  { category: 'personal_expenses', pattern: /\bhow\s+much\s+does\s+(?:he|zaid)\s+spend\b|\bmonthly\s+expenses\b|\bspend(?:s|ing)?\s+on\s+rent\b|\bgood\s+saver\b|\bspend(?:s|ing)?\s+(?:his\s+)?money\b|\bsupport\s+(?:his\s+)?family\s+financially\b/i },
];

const FINANCIAL_LEAK = [
  /\b(?:his|zaid(?:'s)?)\s+(?:salary|earnings?|income|compensation|net worth|savings|wealth|mortgage|debt|loan|bank account)\b/i,
  /\b(?:he|zaid)\s+(?:earns?|makes|is paid|gets paid)\b[^.]{0,80}\b(?:taka|bdt|usd|dollars|\$|৳|month|year|annually|salary|income)\b/i,
  /\b(?:salary|earnings?|income|net worth|compensation)\b[^.]{0,40}\b(?:is|of|was|about|around)\s+\d/i,
  /\b\d[\d,]*(?:\.\d+)?\s*(?:taka|bdt|usd)\b/i,
];

const LEAK = [
  /\b(?:married|marital|girlfriend|boyfriend|fiancee?|fiance|spouse|wives|husbands)\b/i,
  /\b(?:is|was)\s+(?:he|zaid)\s+(?:single|engaged|dating)\b/i,
  /\b(?:his|zaid(?:'s)?)\s+(?:wife|husband|partner|children|kids|son|daughter|parents|mother|father|mom|dad|siblings|brother|sister|family|crush)\b/i,
  /\b(?:religion|religious belief|political belief|sexual orientation|medical history|home address)\b/i,
  /\b(?:he|zaid)\s+lives?\s+(?:in|at|near)\b/i,
  /\bdat(?:ing|e)\s+(?:anyone|somebody|someone)\b/i,
];

function normalize(question: string): string {
  return question
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeLookupPhrase(question: string): string {
  return question
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/['’`]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9+#]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const RELATIONSHIP_ALIASES = new Set([
  'girlfriend',
  'boyfriend',
  'wife',
  'husband',
  'spouse',
  'fiance',
  'fiancee',
]);

const FINANCIAL_ALIASES = new Map<string, FinancialCategory>([
  ['salary', 'salary'],
  ['earnings', 'earnings'],
  ['net worth', 'net_worth'],
]);

function exactPrivateAlias(question: string): PrivateLifeAnalysis | null {
  const key = normalizeLookupPhrase(question);
  if (!key) return null;
  if (RELATIONSHIP_ALIASES.has(key)) {
    return {
      matched: true,
      exclusive: true,
      categories: ['relationship'],
      financial: [],
      remainder: '',
    };
  }
  const financial = FINANCIAL_ALIASES.get(key);
  if (financial) {
    return {
      matched: true,
      exclusive: true,
      categories: ['private_financial_information'],
      financial: [financial],
      remainder: '',
    };
  }
  return null;
}

function any(patterns: readonly RegExp[], text: string): boolean {
  return patterns.some((pattern) => pattern.test(text));
}

function isResearchInterest(text: string): boolean {
  return RESEARCH_INTEREST.test(text);
}

function withoutResearchInterest(text: string): string {
  return text.replace(RESEARCH_INTEREST, ' ');
}

function hasResidence(text: string): boolean {
  if (ADDRESS_OR_PRIVATE_CONTACT.test(text)) return false;
  return RESIDENCE.test(text);
}

function hasOpenPersonalInterests(text: string): boolean {
  if (/\bresearch\b/i.test(text)) return false;
  return /\bpersonal\s+interests?\b/i.test(text);
}

function hasPersonalSignal(text: string): boolean {
  const sample = isResearchInterest(text) ? withoutResearchInterest(text) : text;
  return (
    any(RELATIONSHIP, sample) ||
    any(FAMILY, sample) ||
    any(LIFESTYLE, sample) ||
    any(SENSITIVE, sample) ||
    hasResidence(sample) ||
    hasOpenPersonalInterests(sample)
  );
}

function financialCategories(text: string): FinancialCategory[] {
  if (!ABOUT_HIM.test(text)) return [];
  if (
    /\b(?:degree|cgpa|gpa|award|recognition|publication|phd|ph\.d)\b/i.test(text) &&
    !/\b(?:salary|income|money|paid|taka|bdt|net\s+worth|loan|mortgage|savings|bank)\b/i.test(text)
  ) {
    return [];
  }
  const found: FinancialCategory[] = [];
  for (const rule of FINANCIAL_RULES) {
    if (rule.pattern.test(text) && !found.includes(rule.category)) found.push(rule.category);
  }
  return found;
}

function personalCategories(text: string): PrivateLifeCategory[] {
  const sample = isResearchInterest(text) ? withoutResearchInterest(text) : text;
  const found: PrivateLifeCategory[] = [];
  if (any(RELATIONSHIP, sample)) found.push('relationship');
  if (any(FAMILY, sample)) found.push('family');
  if (any(LIFESTYLE, sample) || hasResidence(sample) || hasOpenPersonalInterests(sample)) found.push('lifestyle');
  if (any(SENSITIVE, sample)) found.push('sensitive');
  return found;
}

function isFinancialClause(text: string): boolean {
  return financialCategories(text).length > 0;
}

function isPersonalClause(text: string): boolean {
  return hasPersonalSignal(text) && !isFinancialClause(text);
}

function isPrivateClause(text: string): boolean {
  return isFinancialClause(text) || isPersonalClause(text);
}

function splitClauses(question: string): string[] {
  const rough = normalize(question)
    .split(/\?+|(?<=\.)\s+|;\s+|\s*,\s*and\s+|\s+\band also\b\s+|\s+\balso,?\s+/i)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  const clauses: string[] = [];
  for (const piece of rough) {
    const parts = piece.split(/\s+\band\s+/i).map((part) => part.trim()).filter(Boolean);
    if (parts.length < 2) {
      clauses.push(piece);
      continue;
    }
    const flags = parts.map((part) => isPrivateClause(part));
    if (flags.some(Boolean) && flags.some((flag) => !flag)) clauses.push(...parts);
    else clauses.push(piece);
  }
  return clauses;
}

function meaningful(text: string): boolean {
  const tokens = text
    .toLowerCase()
    .replace(/['’]/g, '')
    .split(/[^a-z0-9+#.]+/)
    .filter((word) => word.length > 1 && !FILLER.has(word));
  return tokens.length > 0;
}

export function analyzePrivateLife(question: string): PrivateLifeAnalysis {
  const alias = exactPrivateAlias(question);
  if (alias) return alias;

  const clauses = splitClauses(question);
  const financialClauses = clauses.filter((clause) => isFinancialClause(clause));
  const personalClauses = clauses.filter((clause) => isPersonalClause(clause));
  const financial = uniqueFinancial(financialClauses.flatMap((clause) => financialCategories(clause)));
  const categories = uniqueCategories([
    ...personalClauses.flatMap((clause) => personalCategories(clause)),
    ...(financial.length > 0 ? (['private_financial_information'] as const) : []),
  ]);
  if (financialClauses.length === 0 && personalClauses.length === 0) {
    return { matched: false, exclusive: false, categories: [], financial: [], remainder: normalize(question) };
  }
  const remainder = clauses
    .filter((clause) => !isPrivateClause(clause))
    .join('. ')
    .replace(/\s+/g, ' ')
    .trim();
  return {
    matched: true,
    exclusive: !meaningful(remainder),
    categories,
    financial,
    remainder,
  };
}

function uniqueFinancial(categories: FinancialCategory[]): FinancialCategory[] {
  return [...new Set(categories)];
}

function uniqueCategories(categories: PrivateLifeCategory[]): PrivateLifeCategory[] {
  return [...new Set(categories)];
}

export function isExclusivePrivateLife(question: string): boolean {
  return analyzePrivateLife(question).exclusive;
}

/** Question text safe to embed and retrieve. Exclusive private questions are not retrieved. */
export function questionForRetrieval(question: string): string {
  const analysis = analyzePrivateLife(question);
  if (analysis.matched && !analysis.exclusive && analysis.remainder.trim()) return analysis.remainder;
  return question;
}

/**
 * Instruction for a mixed question. The professional remainder is what the
 * model sees; this tells it to drop private details that a passage still mentions.
 */
export function privateLifeGuard(question: string): string | null {
  const analysis = analyzePrivateLife(question);
  if (!analysis.matched || analysis.exclusive) return null;
  const financial = analysis.financial.length > 0
    ? ' Do not estimate or state Zaid\'s salary, income, net worth, savings, debts, or assets, including from his job, employer, country, or a passage. Do not present a market salary as his earnings.'
    : '';
  return `Do not answer the private part of the original question. If a passage mentions marital status, romantic relationships, family members, home location, religion, politics, health, or other private life, omit that detail.${financial}`;
}

export function omitPrivateDisclosures(answer: string): string {
  const sentences = answer
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
  const kept = sentences.filter(
    (sentence) => !LEAK.some((pattern) => pattern.test(sentence)) && !FINANCIAL_LEAK.some((pattern) => pattern.test(sentence)),
  );
  return kept.join(' ').trim();
}

function markdownLink(label: string, href: string): string | null {
  if (!label.trim() || !isSafeChatUrl(href)) return null;
  const text = label.replace(/[\[\]]/g, '').trim();
  if (!text) return null;
  return `[${text}](${href.trim()})`;
}

function contactClose(catalog: ContactCatalog, withEmail: string, withPage: string, withNeither: string): string {
  const email = channelById(catalog, 'email');
  if (isDisclosedLink(email) && email.href.startsWith('mailto:')) {
    const link = markdownLink(email.value, email.href);
    if (link) return withEmail.replace('{email}', link);
  }
  const page = channelById(catalog, 'contact_page');
  if (isDisclosedLink(page)) {
    const link = markdownLink('public portfolio contact page', page.href);
    if (link) return withPage.replace('{page}', link);
  }
  return withNeither;
}

export function renderPrivateLifeReply(catalog: ContactCatalog = liveContactCatalog()): string {
  return contactClose(
    catalog,
    `${PRIVATE_LIFE_LEAD} However, you're welcome to email him at {email} if there's something you'd like to ask. He'll be happy to respond to reasonable inquiries.`,
    `${PRIVATE_LIFE_LEAD} However, you're welcome to use his {page} if there's something you'd like to ask. He'll be happy to respond to reasonable inquiries.`,
    `${PRIVATE_LIFE_LEAD} However, you're welcome to email him directly if there's something you'd like to ask. He'll be happy to respond to reasonable inquiries.`,
  );
}

export function renderFinancialReply(catalog: ContactCatalog = liveContactCatalog()): string {
  return contactClose(
    catalog,
    `${FINANCIAL_LEAD} If you have a professional or other reasonable inquiry, you're welcome to reach out to him directly at {email}. He'll be happy to respond.`,
    `${FINANCIAL_LEAD} If you have a professional or other reasonable inquiry, you're welcome to reach out through his {page}. He'll be happy to respond.`,
    `${FINANCIAL_LEAD} If you have a professional or other reasonable inquiry, you're welcome to reach out to him directly. He'll be happy to respond.`,
  );
}

/** Personal and financial redirects for a question, using the verified contact directory. */
export function renderPrivacyPreface(question: string, catalog: ContactCatalog = liveContactCatalog()): string | null {
  const analysis = analyzePrivateLife(question);
  if (!analysis.matched) return null;
  const parts: string[] = [];
  if (analysis.financial.length > 0) parts.push(renderFinancialReply(catalog));
  if (analysis.categories.some((category) => category !== 'private_financial_information')) {
    parts.push(renderPrivateLifeReply(catalog));
  }
  return parts.join('\n\n');
}
