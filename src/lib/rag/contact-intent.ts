/**
 * Profile and contact questions.
 *
 * A direct request is answered from the public contact directory, not from
 * whatever a retrieved passage happens to say. A question that also asks
 * about the research still goes through retrieval; the directory is injected
 * afterwards so a fabricated email or profile URL cannot replace it.
 */

import {
  channelById,
  isDisclosedLink,
  liveContactCatalog,
  type ChannelId,
  type ContactCatalog,
  type PublicChannel,
} from '../../data/public-contact.ts';
import { publications, type Publication } from '../../data/publications.ts';
import { isSafeChatUrl, isSafeHttpUrl } from './safe-url.ts';

export type ContactIntent =
  | 'profile_link'
  | 'email_request'
  | 'contact_methods'
  | 'phone_request'
  | 'messaging_contact_request'
  | 'cv_request'
  | 'publication_link_request'
  | 'academic_document_request'
  | 'collaboration_inquiry'
  | 'professional_inquiry'
  | 'meeting_request'
  | 'private_information_request';

export type DirectoryMode = 'full' | 'profiles' | 'social' | 'none';
export type PublicationMode = 'none' | 'where' | 'list' | 'specific';

export interface ContactAnalysis {
  matched: boolean;
  deterministic: boolean;
  intents: ContactIntent[];
  channels: ChannelId[];
  directory: DirectoryMode;
  platformGloss: boolean;
  publicationMode: PublicationMode;
  publicationIds: string[];
  asksForSources: boolean;
}

export interface ContactReply {
  answer: string;
  insufficient_context: boolean;
}

const PROFILE_CHANNELS = new Set<ChannelId>([
  'linkedin',
  'github',
  'google_scholar',
  'orcid',
  'researchgate',
  'website',
]);

/**
 * Whole-message aliases. Only the normalized phrase may match — never a
 * substring of a longer question. "email" is a lookup; "explain email
 * authentication" is not.
 */
const DIRECTORY_ALIASES = new Map<string, ChannelId>([
  ['email', 'email'],
  ['e mail', 'email'],
  ['mail', 'email'],
  ['his email', 'email'],
  ['his e mail', 'email'],
  ['his mail', 'email'],
  ['email address', 'email'],
  ['e mail address', 'email'],
  ['his email address', 'email'],
  ['contact email', 'email'],
  ['professional email', 'email'],
  ['his professional email', 'email'],
  ['professional email address', 'email'],

  ['linkedin', 'linkedin'],
  ['linked in', 'linkedin'],
  ['his linkedin', 'linkedin'],
  ['his linked in', 'linkedin'],
  ['linkedin profile', 'linkedin'],
  ['linked in profile', 'linkedin'],
  ['linkedin link', 'linkedin'],
  ['linked in link', 'linkedin'],
  ['his linkedin profile', 'linkedin'],
  ['his linkedin link', 'linkedin'],

  ['github', 'github'],
  ['git hub', 'github'],
  ['his github', 'github'],
  ['his git hub', 'github'],
  ['github profile', 'github'],
  ['git hub profile', 'github'],
  ['github link', 'github'],
  ['git hub link', 'github'],
  ['his github profile', 'github'],
  ['his github link', 'github'],

  ['scholar', 'google_scholar'],
  ['google scholar', 'google_scholar'],
  ['his scholar', 'google_scholar'],
  ['his google scholar', 'google_scholar'],
  ['scholar profile', 'google_scholar'],
  ['scholar link', 'google_scholar'],
  ['google scholar profile', 'google_scholar'],
  ['google scholar link', 'google_scholar'],
  ['his scholar profile', 'google_scholar'],
  ['his google scholar link', 'google_scholar'],

  ['orcid', 'orcid'],
  ['his orcid', 'orcid'],
  ['orcid profile', 'orcid'],
  ['orcid link', 'orcid'],
  ['his orcid profile', 'orcid'],

  ['researchgate', 'researchgate'],
  ['research gate', 'researchgate'],
  ['his researchgate', 'researchgate'],
  ['his research gate', 'researchgate'],
  ['researchgate profile', 'researchgate'],
  ['research gate profile', 'researchgate'],
  ['researchgate link', 'researchgate'],
  ['research gate link', 'researchgate'],

  ['website', 'website'],
  ['personal website', 'website'],
  ['portfolio', 'website'],
  ['personal portfolio', 'website'],
  ['his website', 'website'],
  ['his portfolio', 'website'],
  ['portfolio link', 'website'],
  ['website link', 'website'],
  ['personal site', 'website'],

  ['cv', 'cv'],
  ['c v', 'cv'],
  ['resume', 'cv'],
  ['his cv', 'cv'],
  ['his resume', 'cv'],
  ['cv link', 'cv'],
  ['resume link', 'cv'],
  ['download cv', 'cv'],
  ['download resume', 'cv'],
  ['curriculum vitae', 'cv'],

  ['phone', 'phone'],
  ['number', 'phone'],
  ['numbers', 'phone'],
  ['mobile', 'phone'],
  ['telephone', 'phone'],
  ['cellphone', 'phone'],
  ['cell phone', 'phone'],
  ['his phone', 'phone'],
  ['his mobile', 'phone'],
  ['phone number', 'phone'],
  ['mobile number', 'phone'],
  ['his number', 'phone'],
  ['zaids number', 'phone'],
  ['i need his number', 'phone'],
  ['need his number', 'phone'],
  ['whats his number', 'phone'],
  ['what is his number', 'phone'],
]);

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

function exactDirectoryChannel(question: string): ChannelId | null {
  return DIRECTORY_ALIASES.get(normalizeLookupPhrase(question)) ?? null;
}

function asksForOwnedProfile(question: string): boolean {
  return (
    /\b(?:his|zaid(?:'s)?|your)\b/i.test(question) ||
    /\b(?:give|send|show|share|provide)\b/i.test(question) ||
    /\b(?:can|could|would)\s+you\b/i.test(question) ||
    /\bcan\s+i\b/i.test(question) ||
    /\bdoes\s+(?:he|zaid)\s+have\b/i.test(question) ||
    /\bdo\s+you\s+have\b/i.test(question)
  );
}

const CHANNEL_RULES: { id: ChannelId; pattern: RegExp }[] = [
  { id: 'google_scholar', pattern: /\bgoogle\s+scholar\b|\bscholar\s+profile\b/i },
  { id: 'linkedin', pattern: /\blinked\s*in\b/i },
  { id: 'github', pattern: /\bgithub\b|\bgit\s+hub\b/i },
  { id: 'orcid', pattern: /\borcid\b/i },
  { id: 'researchgate', pattern: /\bresearch\s*gate\b/i },
  { id: 'whatsapp', pattern: /\bwhats\s*app\b/i },
  { id: 'telegram', pattern: /\btelegram\b/i },
  {
    id: 'phone',
    pattern:
      /\b(?:phone|telephone)(?:\s+numbers?)?\b|\bmobile\s+numbers?\b|\b(?:his|zaid(?:'s)?)\s+mobile\b|\bcellphone\b|\bcell\s+(?:phone|number)s?\b|\bcontact\s+numbers?\b|\b(?:call|ring)\s+(?:him|zaid)\b|\bpersonal\s+(?:contact\s+)?numbers?\b|\b(?:his|zaid(?:'s)?)\s+numbers?\b(?!\s+of\b)/i,
  },
  { id: 'email', pattern: /\be-?mails?\b|\bmail\s+(?:him|zaid)\b/i },
  { id: 'cv', pattern: /\b(?:cvs?|c\.v\.s?|curriculum\s+vitae|resumes?)\b/i },
  {
    id: 'website',
    pattern:
      /\b(?:his|zaid(?:'s)?|personal|your)\s+(?:web\s*sites?|homepages?|home\s+pages?|portfolios?|sites?)\b|\b(?:the|his)\s+portfolios?\b|\bportfolio\s+links?\b|\bpersonal\s+sites?\b/i,
  },
  {
    id: 'booking',
    pattern: /\b(?:calendly|booking\s+link|book(?:ing)?\s+(?:a\s+)?(?:meeting|call|time)|schedule\s+(?:a\s+)?(?:meeting|call))\b/i,
  },
  { id: 'contact_form', pattern: /\bcontact\s+forms?\b/i },
  { id: 'name', pattern: /\bfull\s+name\b|\b(?:his|zaid(?:'s)?)\s+name\b/i },
  {
    id: 'residential_address',
    pattern:
      /\b(?:home\s+address|residential\s+(?:address|location)|house\s+address|physical\s+address|where\s+exactly\s+(?:does|do|did)\s+(?:he|zaid)\s+live)\b/i,
  },
  { id: 'office_address', pattern: /\b(?:office|work|institutional|mailing|lab|university)\s+address\b/i },
  { id: 'academic_documents', pattern: /\b(?:transcripts?|certificates?|diplomas?|mark\s*sheets?|grade\s+sheets?)\b/i },
  {
    id: 'recommendations',
    pattern:
      /\b(?:recommendation\s+letters?|letters?\s+of\s+recommendation|reference\s+letters?|letters?\s+of\s+reference|referee\s+contacts?|(?:be|act\s+as)\s+(?:a\s+)?referee)\b/i,
  },
];

const COLLAB =
  /\b(collaborat\w*|work\s+with\s+(?:him|zaid)|research\s+(?:opportunit\w*|collaboration|project)|invite\s+(?:him|zaid)\s+to\s+collaborat)\b/i;
const PROFESSIONAL =
  /\b(?:interview\s+(?:him|zaid)|invite\s+(?:him|zaid)\s+(?:for|to)\s+(?:an?\s+)?interview|(?:an?\s+)?interviews?\s+with\s+(?:him|zaid)|interview\s+invitations?|speaking\s+invitations?|invite\s+(?:him|zaid)\s+to\s+speak|keynotes?|guest\s+lectures?|podcast\s+(?:interview|invitation)s?)\b/i;
const MEETING = /\b(meet\s+with\s+(?:him|zaid)|meeting\s+with\s+(?:him|zaid)|meeting\s+requests?|set\s+up\s+a\s+meeting)\b/i;

const EXPLAINS_WORK =
  /\b(explain|describe|how\s+(?:does|did|is|was)|implement(?:ation|ed)?|method(?:ology|s)?|architectures?|results?|metrics?|scores?|dice|iou|significant|ablation|benchmarks?|outperform|trained|datasets?|compare|comparison|walk me through)\b/i;

const PUBLICATION_ALIASES: { id: string; tokens: string[]; pattern: RegExp }[] = [
  { id: 'cam-poem', tokens: ['cam', 'poem', 'contour', 'guided'], pattern: /\bcam[-\s]?poem\b|\bcontour-guided\b/i },
  { id: 'spark-nids', tokens: ['spark', 'sparkml', 'nids'], pattern: /\bspark\s*ml\b|\bsparkml\b|\bspark-nids\b/i },
  { id: 'burn-depth', tokens: ['burn', 'depth'], pattern: /\bburn[-\s]?depth\b/i },
  { id: 'feature-envy', tokens: ['feature', 'envy'], pattern: /\bfeature[-\s]?envy\b/i },
  { id: 'credittransact', tokens: ['credit', 'transact', 'credittransact'], pattern: /\bcredit\s*trans\s*act\b|\bcredittransact\b/i },
  { id: 'cse-questions', tokens: ['examination', 'questions'], pattern: /\bexamination\s+questions\b/i },
  { id: 'bdroadrisk', tokens: ['bdroadrisk', 'road', 'risk'], pattern: /\bbd\s*road\s*risk\b|\bbdroadrisk\b/i },
  { id: 'skill-assessment', tokens: ['skill', 'assessment', 'career', 'readiness'], pattern: /\bskill\s+assessment\b|\bcareer\s+readiness\b/i },
  { id: 'spark-xgboost', tokens: ['spark', 'xgboost'], pattern: /\bxgboost\b|\bspark\s*xgboost\b/i },
];

const STOP = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'am', 'do', 'does', 'did',
  'has', 'have', 'had', 'what', 'whats', 'who', 'whom', 'whose', 'which', 'when', 'where',
  'how', 'why', 'he', 'him', 'his', 'she', 'her', 'they', 'them', 'their', 'zaid', 'zaids',
  'rehman', 'i', 'me', 'my', 'you', 'your', 'we', 'our', 'please', 'tell', 'show', 'give',
  'get', 'send', 'share', 'about', 'of', 'to', 'for', 'on', 'in', 'as', 'at', 'by', 'from',
  'with', 'and', 'or', 'also', 'just', 'can', 'could', 'would', 'should', 'will', 'may',
  'might', 'there', 'any', 'some', 'all', 'every', 'both', 'too', 'find', 'see', 'view',
  'open', 'check', 'look', 'looking', 'need', 'want', 'wanted', 'like', 'know', 'profile',
  'profiles', 'link', 'links', 'url', 'urls', 'page', 'pages', 'account', 'accounts',
  'online', 'public', 'publicly', 'professional', 'official', 'verified', 'available',
  'contact', 'contacts', 'reach', 'reaching', 'touch', 'details', 'detail', 'info',
  'information', 'way', 'ways', 'best', 'through', 'using', 'via', 'directly', 'email',
  'emails', 'mail', 'address', 'addresses', 'linkedin', 'github', 'git', 'hub', 'google',
  'scholar', 'orcid', 'researchgate', 'phone', 'phones', 'mobile', 'cellphone', 'telephone',
  'number', 'numbers', 'call', 'calling', 'ring', 'whatsapp', 'telegram', 'message',
  'messaging', 'cv', 'resume', 'resumes', 'vitae', 'curriculum', 'website', 'websites',
  'site', 'portfolio', 'homepage', 'home', 'publication', 'publications', 'paper', 'papers',
  'doi', 'dois', 'manuscript', 'manuscripts', 'article', 'articles', 'download', 'list',
  'listing', 'copy', 'pdf', 'collaboration', 'collaborate', 'collaborating', 'opportunity',
  'opportunities', 'interview', 'interviews', 'speaking', 'speak', 'talk', 'keynote',
  'lecture', 'meeting', 'meetings', 'schedule', 'scheduling', 'book', 'booking', 'calendar',
  'time', 'availability', 'transcript', 'transcripts', 'certificate', 'certificates',
  'diploma', 'diplomas', 'recommendation', 'recommendations', 'letter', 'letters',
  'reference', 'references', 'referee', 'referees', 'residential', 'office', 'institutional',
  'physical', 'location', 'live', 'lives', 'living', 'social', 'media', 'network',
  'connect', 'connection', 'follow', 'request', 'requesting', 'ask', 'asking', 'include',
  'provide', 'provides', 'providing', 'provided',
  'personal', 'academic', 'private', 'name', 'names', 'full', 'invite', 'invited',
  'invitation', 'invitations', 'inviting', 'podcast', 'podcasts',
  'including', 'sources', 'source', 'citation', 'citations', 'bibliography', 'cite', 'citing',
  'currently',
  'right', 'now', 'today', 'himself', 'explain', 'explanation', 'define', 'definition',
  'meaning', 'means', 'mean', 'yes', 'thanks', 'thank', 'hello', 'hi', 'there',
]);

const COLLAB_TOPIC = new Set(['project', 'projects', 'research', 'work', 'working', 'opportunity', 'opportunities']);
const PLACE = new Set([
  'cuet', 'brac', 'bracu', 'dhaka', 'chittagong', 'chattogram', 'bangladesh', 'university', 'campus', 'lab', 'laboratory',
]);
const PERSONAL_TOKENS = new Set(['old', 'age', 'ages', 'birth', 'birthdate', 'birthday', 'born', 'date']);

const PROFILE_GLOSS: Partial<Record<ChannelId, string>> = {
  linkedin: 'LinkedIn is a professional networking site.',
  github: 'GitHub hosts public code repositories.',
  google_scholar: 'Google Scholar is a public index of scholarly publications and citations.',
  orcid: 'ORCID is a persistent identifier for researchers.',
  researchgate: 'ResearchGate is an academic networking site.',
  website: 'The website is his public portfolio.',
};

const INQUIRY_INTENTS = new Set<ContactIntent>([
  'email_request',
  'contact_methods',
  'phone_request',
  'messaging_contact_request',
  'cv_request',
  'collaboration_inquiry',
  'professional_inquiry',
  'meeting_request',
  'academic_document_request',
  'private_information_request',
]);

function normalizeQuestion(question: string): string {
  return question
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/['’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function isAsking(question: string): boolean {
  return /\b(what(?:'s| is)|whats|where|which|give|send|show|share|provide|link|url|find|list|does\s+(?:he|zaid)\s+have|do\s+you\s+have|can\s+(?:i|you)|could\s+you|would\s+you|how\s+(?:can|do|should)\s+(?:i|you)|tell\s+me|who\s+is)\b/i.test(
    question,
  );
}

function cvIsFileRequest(question: string): boolean {
  if (/\b(what(?:'s| is) on|what does|according to|listed on|from (?:his|the) (?:cv|resume)|says? about)\b/i.test(question)) {
    return false;
  }
  return true;
}

function wantsPlatformGloss(question: string): boolean {
  return (
    /\bexplain what\s+(?:a |an |the )?(?:linkedin|git\s*hub|github|google\s+scholar|orcid|research\s*gate|researchgate)\b/i.test(question) ||
    /\b(?:define|meaning of)\s+(?:a |an |the )?(?:linkedin|github|google\s+scholar|orcid|researchgate|research\s+gate)\b/i.test(question) ||
    (/\bwhat(?:'s| is)\s+(?:a |an |the )?(?:linkedin|git\s*hub|github|google\s+scholar|orcid|research\s*gate|researchgate)\b/i.test(question) &&
      !/\bwhat(?:'s| is)\s+(?:his|zaid(?:'s)?)\s+(?:linkedin|github|google\s+scholar|orcid)\b/i.test(question))
  );
}

function asksForCitedSources(question: string): boolean {
  return (
    /\b(sources|references|citations|bibliography)\b/i.test(question) ||
    /\bwhere (?:did|do) you (?:get|find) (?:that|this|it)\b/i.test(question)
  );
}

function detectChannels(question: string): ChannelId[] {
  const alias = exactDirectoryChannel(question);
  if (alias) return [alias];

  const found: { id: ChannelId; index: number }[] = [];
  for (const rule of CHANNEL_RULES) {
    const match = rule.pattern.exec(question);
    if (!match) continue;
    found.push({ id: rule.id, index: match.index });
  }
  found.sort((left, right) => left.index - right.index);
  const ordered: ChannelId[] = [];
  const seen = new Set<ChannelId>();
  for (const item of found) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    ordered.push(item.id);
  }
  return ordered.filter((id) => {
    if (id === 'cv') return cvIsFileRequest(question);
    if (id === 'email') {
      return isAsking(question) || /\b(?:e-?mail\s+(?:him|zaid)|his\s+e-?mail|mail\s+(?:him|zaid))\b/i.test(question);
    }
    if (id === 'name' || id === 'website' || PROFILE_CHANNELS.has(id)) {
      if (wantsPlatformGloss(question) && !asksForOwnedProfile(question)) return false;
      return isAsking(question);
    }
    return true;
  });
}

function directoryMode(question: string): DirectoryMode {
  const phrase = normalizeLookupPhrase(question);
  if (
    phrase === 'contact' ||
    phrase === 'contacts' ||
    phrase === 'contact info' ||
    phrase === 'contact information' ||
    phrase === 'contact details' ||
    phrase === 'his contact' ||
    phrase === 'his contacts' ||
    phrase === 'info' ||
    phrase === 'information' ||
    phrase === 'his info' ||
    phrase === 'his information'
  ) {
    return 'full';
  }
  if (/\bsocial\s+media\b/i.test(question)) return 'social';
  if (/\bprofessional\s+profiles?\b|\b(?:all|every)\s+(?:of\s+)?(?:his|zaid(?:'s)?\s+)?profiles?\b/i.test(question)) {
    return 'profiles';
  }
  if (
    /\b(?:all\s+(?:of\s+)?(?:his|zaid(?:'s)?\s+)?contact\s+details|contact\s+(?:details|info|information)|all\s+(?:his\s+)?contacts?|(?:his|zaid(?:'s)?|your)\s+contacts?(?!\s+numbers?\b)|where\s+(?:can|do)\s+i\s+find\s+him\s+online|find\s+him\s+online|how\s+(?:can|do|should)\s+i\s+(?:contact|reach)|best\s+way\s+to\s+(?:reach|contact)|get\s+in\s+touch|ways\s+to\s+(?:reach|contact))\b/i.test(
      question,
    )
  ) {
    return 'full';
  }
  return 'none';
}

function matchPublicationIds(question: string): string[] {
  const ids = new Set<string>();
  for (const alias of PUBLICATION_ALIASES) {
    if (alias.pattern.test(question) && publications.some((paper) => paper.id === alias.id)) ids.add(alias.id);
  }
  const normalized = question.toLowerCase().replace(/[–—-]/g, ' ').replace(/\s+/g, ' ');
  for (const paper of publications) {
    const title = paper.title.toLowerCase().replace(/[–—-]/g, ' ').replace(/\s+/g, ' ');
    const slice = title.slice(0, 28);
    if (slice.length >= 24 && normalized.includes(slice)) ids.add(paper.id);
  }
  return [...ids];
}

function classifyPublication(question: string, ids: string[]): PublicationMode {
  const mentionsPaper = /\b(publications?|papers?|articles?|manuscripts?|dois?|preprints?)\b/i.test(question);
  if (!mentionsPaper && ids.length === 0) return 'none';
  const substance = EXPLAINS_WORK.test(question);
  const link = /\b(dois?|links?|urls?|where\s+can\s+i|where\s+do\s+i|find|download|reads?|access|show\s+me)\b/i.test(question);
  const listish =
    /\b(publication\s+list|list\s+(?:of\s+)?(?:his\s+|zaid(?:'s)?\s+)?(?:publications|papers)|all\s+(?:of\s+)?(?:his\s+|zaid(?:'s)?\s+)?(?:publications|papers)|every\s+paper|(?:give|send|show)\s+me\s+(?:his\s+|zaid(?:'s)?\s+)?(?:publications|papers))\b/i.test(
      question,
    );
  if (ids.length > 0 && link) return 'specific';
  if (ids.length > 0 && substance) return 'none';
  if (substance && !link) return 'none';
  if (listish) return 'list';
  if (link && mentionsPaper) return /\b(list|all|every|each)\b/i.test(question) ? 'list' : 'where';
  if (/\bwhat\s+(?:are|is)\s+(?:his|zaid(?:'s)?)\s+publications?\b/i.test(question)) return 'list';
  return 'none';
}

function contentTokens(question: string): string[] {
  return question
    .toLowerCase()
    .replace(/['’]/g, '')
    .split(/[^a-z0-9+#]+/)
    .filter((word) => word.length > 1 && !STOP.has(word) && !/^\d+$/.test(word));
}

function residue(question: string, ids: string[], channels: ChannelId[], intents: ContactIntent[]): string[] {
  const ignore = new Set<string>();
  for (const alias of PUBLICATION_ALIASES) {
    if (ids.includes(alias.id)) for (const token of alias.tokens) ignore.add(token);
  }
  let tokens = contentTokens(question).filter((token) => !ignore.has(token));
  if (/\b(how old|date of birth|birth\s?date|birthday|years? old|\bage\b)\b/i.test(question)) {
    tokens = tokens.filter((token) => !PERSONAL_TOKENS.has(token));
  }
  if (channels.includes('residential_address') || channels.includes('office_address')) {
    tokens = tokens.filter((token) => !PLACE.has(token) && token !== 'exactly');
  }
  if (intents.includes('collaboration_inquiry') && tokens.every((token) => COLLAB_TOPIC.has(token))) return [];
  return tokens;
}

function uniqueIntents(intents: ContactIntent[]): ContactIntent[] {
  const seen = new Set<ContactIntent>();
  const ordered: ContactIntent[] = [];
  for (const intent of intents) {
    if (seen.has(intent)) continue;
    seen.add(intent);
    ordered.push(intent);
  }
  return ordered;
}

export function analyzeContact(question: string): ContactAnalysis {
  const text = normalizeQuestion(question);
  const alias = exactDirectoryChannel(question);
  const channels = detectChannels(text);
  const directory = directoryMode(text);
  const publicationIds = matchPublicationIds(text);
  const publicationMode = classifyPublication(text, publicationIds);
  const intents: ContactIntent[] = [];

  if (channels.includes('email')) intents.push('email_request');
  if (channels.includes('phone')) intents.push('phone_request');
  if (channels.includes('whatsapp') || channels.includes('telegram')) intents.push('messaging_contact_request');
  if (channels.includes('cv')) intents.push('cv_request');
  if (channels.some((id) => PROFILE_CHANNELS.has(id) || id === 'name')) intents.push('profile_link');
  if (directory === 'full' || channels.includes('contact_form')) intents.push('contact_methods');
  if (directory === 'profiles' || directory === 'social') intents.push('profile_link');
  if (publicationMode !== 'none') intents.push('publication_link_request');
  if (channels.includes('academic_documents')) intents.push('academic_document_request');
  if (channels.includes('residential_address') || channels.includes('office_address') || channels.includes('recommendations')) {
    intents.push('private_information_request');
  }
  if (COLLAB.test(text)) intents.push('collaboration_inquiry');
  if (PROFESSIONAL.test(text)) intents.push('professional_inquiry');
  if (MEETING.test(text) || channels.includes('booking')) intents.push('meeting_request');

  const resolved = uniqueIntents(intents);
  const matched = resolved.length > 0;
  const platformGloss = wantsPlatformGloss(text);
  const deterministic = alias
    ? matched
    : matched && !needsKnowledge(text, publicationIds, channels, resolved, platformGloss);

  return {
    matched,
    deterministic,
    intents: resolved,
    channels,
    directory,
    platformGloss,
    publicationMode,
    publicationIds,
    asksForSources: asksForCitedSources(text),
  };
}

function needsKnowledge(
  question: string,
  ids: string[],
  channels: ChannelId[],
  intents: ContactIntent[],
  platformGloss: boolean,
): boolean {
  if (intents.length === 0) return false;
  if (platformGloss) {
    const withoutGloss = question
      .replace(/\bexplain what\s+(?:a |an |the )?(?:linkedin|git\s*hub|github|google\s+scholar|orcid|research\s*gate|researchgate)\b[^?.]*/i, ' ')
      .replace(/\bwhat(?:'s| is)\s+(?:a |an |the )?(?:linkedin|git\s*hub|github|google\s+scholar|orcid|research\s*gate|researchgate)\b/i, ' ');
    if (EXPLAINS_WORK.test(withoutGloss)) return true;
    return residue(withoutGloss, ids, channels, intents).length > 0;
  }
  if (EXPLAINS_WORK.test(question)) return true;
  return residue(question, ids, channels, intents).length > 0;
}

export function isDeterministicContactQuestion(question: string): boolean {
  return analyzeContact(question).deterministic;
}

/** A contact question that also needs a retrieved passage. Documentary citations stay. */
export function contactQuestionNeedsResearchCitations(question: string): boolean {
  const analysis = analyzeContact(question);
  return analysis.matched && !analysis.deterministic;
}

function markdownLink(label: string, href: string | null): string | null {
  if (!href || !label.trim() || !isSafeChatUrl(href)) return null;
  const text = label.replace(/[\[\]]/g, '').trim();
  if (!text) return null;
  return `[${text}](${href.trim()})`;
}

function channel(catalog: ContactCatalog, id: ChannelId): PublicChannel | undefined {
  return channelById(catalog, id);
}

function emailLink(catalog: ContactCatalog): string | null {
  const email = channel(catalog, 'email');
  if (!isDisclosedLink(email)) return null;
  return markdownLink(email.value, email.href);
}

function contactPageLink(catalog: ContactCatalog): string | null {
  const page = channel(catalog, 'contact_page');
  if (!isDisclosedLink(page)) return null;
  return markdownLink('contact section', page.href);
}

function reachClause(catalog: ContactCatalog, withEmail: string, withoutEmail: string): string {
  const email = emailLink(catalog);
  if (email) return withEmail.replace('{email}', email);
  const page = contactPageLink(catalog);
  if (page) return withoutEmail.replace('{page}', page);
  return withoutEmail.replace('{page}', 'his public portfolio');
}

function linkItem(catalog: ContactCatalog, id: ChannelId): string | null {
  const entry = channel(catalog, id);
  if (!isDisclosedLink(entry)) return null;
  if (id === 'website') {
    try {
      return markdownLink(new URL(entry.href).host.replace(/^www\./, ''), entry.href);
    } catch {
      return markdownLink(entry.label, entry.href);
    }
  }
  if (id === 'email') return markdownLink(entry.value, entry.href);
  return markdownLink(entry.label, entry.href);
}

function bulletList(items: string[]): string {
  return items.map((item) => `- ${item}`).join('\n');
}

function labeledLink(catalog: ContactCatalog, id: ChannelId): string | null {
  const entry = channel(catalog, id);
  if (!isDisclosedLink(entry)) return null;
  const link = linkItem(catalog, id);
  if (!link) return null;
  return `**${entry.label}:** ${link}`;
}

function phoneSentence(catalog: ContactCatalog): string {
  return reachClause(
    catalog,
    'His phone number is not currently available through this assistant. However, you can email him at {email} to request it, and he would be happy to share it upon a reasonable request.',
    'His phone number is not currently available through this assistant. You can reach him through the {page} of his portfolio.',
  );
}

function missingMessaging(label: string, catalog: ContactCatalog): string {
  return reachClause(
    catalog,
    `I don't currently have a verified ${label} contact for him. You can reach him through his professional email at {email} instead.`,
    `I don't currently have a verified ${label} contact for him. You can reach him through the {page} of his portfolio instead.`,
  );
}

function unavailableProfile(label: string, catalog: ContactCatalog): string {
  return reachClause(
    catalog,
    `I don't currently have a verified ${label} profile link for him. You can reach him through his professional email at {email} if you need to request it.`,
    `I don't currently have a verified ${label} profile link for him. You can use the {page} of his portfolio if you need to request it.`,
  );
}

function profileSentence(id: ChannelId, question: string, catalog: ContactCatalog): string {
  const entry = channel(catalog, id);
  const affirmative = /\bdoes\s+(?:he|zaid)\s+have\b/i.test(question);
  if (!isDisclosedLink(entry)) return unavailableProfile(entry?.label ?? 'profile', catalog);
  const link = linkItem(catalog, id);
  if (!link) return unavailableProfile(entry.label, catalog);
  if (id === 'website') return `You can see his portfolio at ${link}.`;
  if (id === 'linkedin') return `You can connect with him on ${link}.`;
  if (id === 'github') return `You can find his work on ${link}.`;
  if (affirmative) return `Yes. His ${entry.label} profile is ${link}.`;
  return `You can view his ${entry.label} profile: ${link}.`;
}

function channelSentence(id: ChannelId, question: string, catalog: ContactCatalog): string | null {
  if (id === 'email') {
    const link = emailLink(catalog);
    if (link) return `You can reach him at his professional email: ${link}.`;
    const page = contactPageLink(catalog);
    if (page) return `A public email address is not listed. You can use the ${page} of his portfolio.`;
    return 'A verified public email address is not listed.';
  }
  if (id === 'name') {
    const entry = channel(catalog, 'name');
    if (entry?.disclose && entry.value) return `His name is ${entry.value}.`;
    return null;
  }
  if (id === 'phone') return phoneSentence(catalog);
  if (PROFILE_CHANNELS.has(id)) return profileSentence(id, question, catalog);
  if (id === 'cv') {
    const entry = channel(catalog, 'cv');
    if (isDisclosedLink(entry)) {
      const link = markdownLink(entry.value, entry.href);
      return link ? `You can download his CV: ${link}.` : null;
    }
    return reachClause(
      catalog,
      "I don't currently have a publicly available CV to share. You can email him at {email} if you need a copy.",
      "I don't currently have a publicly available CV to share. You can use the {page} of his portfolio to get in touch.",
    );
  }
  if (id === 'contact_form') {
    return reachClause(
      catalog,
      "There isn't a separate contact form on his portfolio. You can reach him at {email}.",
      "There isn't a separate contact form on his portfolio. You can use the {page}.",
    );
  }
  if (id === 'residential_address') {
    return reachClause(
      catalog,
      'His home address is not available through this assistant. You can reach him at {email} if you need to get in touch.',
      'His home address is not available through this assistant. You can use the {page} of his portfolio to get in touch.',
    );
  }
  if (id === 'office_address') {
    return reachClause(
      catalog,
      "I don't currently have a public office address for him. You can reach him at {email}.",
      "I don't currently have a public office address for him. You can use the {page} of his portfolio.",
    );
  }
  if (id === 'academic_documents') {
    return reachClause(
      catalog,
      'Academic transcripts and certificates are not publicly available through this assistant. If you have a legitimate reason to request them, contact him at {email}.',
      'Academic transcripts and certificates are not publicly available through this assistant. If you have a legitimate reason to request them, use the {page} of his portfolio.',
    );
  }
  if (id === 'recommendations') {
    return reachClause(
      catalog,
      'Recommendation letters and private reference details are not available through this assistant. Contact him at {email} if you would like to request one. This assistant does not share another person\'s contact details.',
      'Recommendation letters and private reference details are not available through this assistant. You can use the {page} of his portfolio. This assistant does not share another person\'s contact details.',
    );
  }
  if (id === 'booking') return null;
  return null;
}

function directoryBlock(catalog: ContactCatalog, mode: Exclude<DirectoryMode, 'none'>): string {
  if (mode === 'social') {
    const items = ['linkedin', 'github'].map((id) => linkItem(catalog, id as ChannelId)).filter((item): item is string => Boolean(item));
    if (items.length === 0) return unavailableProfile('social', catalog);
    return `Here are his social profiles:\n\n${bulletList(items)}`;
  }
  if (mode === 'profiles') {
    const items = ['linkedin', 'github', 'google_scholar', 'orcid']
      .map((id) => linkItem(catalog, id as ChannelId))
      .filter((item): item is string => Boolean(item));
    if (items.length === 0) return unavailableProfile('professional', catalog);
    return `Here are his professional profiles:\n\n${bulletList(items)}`;
  }
  const items = (['email', 'website', 'linkedin', 'github', 'google_scholar', 'orcid'] as const)
    .map((id) => labeledLink(catalog, id))
    .filter((item): item is string => Boolean(item));
  if (items.length === 0) {
    return reachClause(catalog, '', 'A public email address is not listed. You can use the {page} of his portfolio.');
  }
  const close = items.some((item) => item.startsWith('**Email:**'))
    ? '\n\nFor research or professional inquiries, the email above is the best way to reach him.'
    : '';
  return `Here are Zaid's public contact details:\n\n${bulletList(items)}${close}`;
}

function formatPaper(paper: Publication): string {
  const status = paper.status === 'under-review' ? ' (under review)' : paper.status === 'accepted' ? ' (accepted)' : '';
  if (paper.href && isSafeHttpUrl(paper.href)) {
    const link = markdownLink(paper.hrefLabel ?? 'Link', paper.href);
    if (link) return `${paper.title}${status} — ${link}`;
  }
  return `${paper.title}${status}. No public link is listed for this record.`;
}

function publicationBlock(analysis: ContactAnalysis, catalog: ContactCatalog): string | null {
  if (analysis.publicationMode === 'none') return null;
  if (analysis.publicationMode === 'specific') {
    const papers = analysis.publicationIds
      .map((id) => publications.find((paper) => paper.id === id))
      .filter((paper): paper is Publication => Boolean(paper));
    if (papers.length === 0) {
      return `I don't have a verified publication link matching that request. ${wherePublications(catalog)}`;
    }
    return papers.map((paper) => formatPaper(paper)).join('\n\n');
  }
  if (analysis.publicationMode === 'list') {
    const lines = publications.map((paper) => `- ${formatPaper(paper)}`);
    return `These are the publication records on his portfolio. A link is included only where a public DOI or publisher page is already listed.\n\n${lines.join('\n')}`;
  }
  return wherePublications(catalog);
}

function wherePublications(catalog: ContactCatalog): string {
  const page = channel(catalog, 'publications');
  const parts: string[] = [];
  if (isDisclosedLink(page)) {
    const link = markdownLink('portfolio', page.href);
    if (link) parts.push(`His publications are listed on his ${link}.`);
  }
  const also = ['google_scholar', 'orcid']
    .map((id) => linkItem(catalog, id as ChannelId))
    .filter((item): item is string => Boolean(item));
  if (also.length === 1) parts.push(`You can also use his ${also[0]} profile.`);
  if (also.length === 2) parts.push(`You can also use his ${also[0]} and ${also[1]} profiles.`);
  return parts.join(' ') || "I don't currently have a verified publications link for him.";
}

function inquiryBlocks(analysis: ContactAnalysis, catalog: ContactCatalog, emailAlready: boolean): string[] {
  const blocks: string[] = [];
  if (analysis.intents.includes('collaboration_inquiry') && analysis.directory !== 'full') {
    blocks.push(
      emailAlready
        ? 'For a collaboration, include the project idea, relevant background, and how you would like to work together.'
        : reachClause(
            catalog,
            'You can reach him at {email} about a collaboration. Include the project idea, relevant background, and how you would like to work together.',
            'You can use the {page} of his portfolio to discuss a collaboration. Include the project idea, relevant background, and how you would like to work together.',
          ),
    );
  }
  if (analysis.intents.includes('professional_inquiry')) {
    blocks.push(
      reachClause(
        catalog,
        'For an interview or speaking invitation, email him at {email}. This assistant cannot promise that he is available or that an invitation will be accepted.',
        'For an interview or speaking invitation, use the {page} of his portfolio. This assistant cannot promise that he is available or that an invitation will be accepted.',
      ),
    );
  }
  if (analysis.intents.includes('meeting_request')) {
    const booking = channel(catalog, 'booking');
    if (isDisclosedLink(booking)) {
      const link = markdownLink('booking page', booking.href);
      if (link) blocks.push(`You can request a meeting through his ${link}. That page is the place to check availability.`);
    } else {
      blocks.push(
        reachClause(
          catalog,
          'There isn\'t a public booking link. Email him at {email} to discuss a suitable time. This assistant cannot schedule a meeting or confirm that he is available.',
          'There isn\'t a public booking link. You can use the {page} of his portfolio to ask about a suitable time. This assistant cannot schedule a meeting or confirm that he is available.',
        ),
      );
    }
  }
  return blocks;
}

function glossBlock(analysis: ContactAnalysis): string | null {
  if (!analysis.platformGloss) return null;
  const lines = analysis.channels
    .map((id) => PROFILE_GLOSS[id])
    .filter((line): line is string => Boolean(line));
  return lines.length > 0 ? lines.join(' ') : null;
}

const DIRECTORY_COVERS = new Set<ChannelId>([
  'email',
  'website',
  'linkedin',
  'github',
  'google_scholar',
  'orcid',
]);

export function renderDeterministicContact(
  question: string,
  catalog: ContactCatalog = liveContactCatalog(),
): ContactReply | null {
  const analysis = analyzeContact(question);
  if (!analysis.deterministic) return null;

  const parts: string[] = [];
  const covered = new Set<ChannelId>();

  if (analysis.directory !== 'none') {
    parts.push(directoryBlock(catalog, analysis.directory));
    const coveredIds: ChannelId[] =
      analysis.directory === 'social'
        ? ['linkedin', 'github']
        : analysis.directory === 'profiles'
          ? ['linkedin', 'github', 'google_scholar', 'orcid']
          : [...DIRECTORY_COVERS];
    for (const id of coveredIds) covered.add(id);
  }

  const messagingIds = analysis.channels.filter((id) => id === 'whatsapp' || id === 'telegram');
  for (const id of analysis.channels) {
    if (covered.has(id) || id === 'whatsapp' || id === 'telegram' || id === 'booking') continue;
    const sentence = channelSentence(id, question, catalog);
    if (!sentence) continue;
    parts.push(sentence);
    covered.add(id);
  }

  if (messagingIds.length > 0) {
    const disclosed = messagingIds.filter((id) => isDisclosedLink(channel(catalog, id)));
    const missing = messagingIds.filter((id) => !isDisclosedLink(channel(catalog, id)));
    for (const id of disclosed) {
      const sentence = profileSentence(id, question, catalog);
      if (sentence) parts.push(sentence);
    }
    if (missing.length === 2) parts.push(missingMessaging('WhatsApp or Telegram', catalog));
    else if (missing.length === 1) {
      const label = channel(catalog, missing[0])?.label ?? 'messaging';
      parts.push(missingMessaging(label, catalog));
    }
  }

  const papers = publicationBlock(analysis, catalog);
  if (papers) parts.push(papers);

  const emailAlready = covered.has('email') || parts.some((part) => part.includes('mailto:'));
  parts.push(...inquiryBlocks(analysis, catalog, emailAlready));

  const gloss = glossBlock(analysis);
  if (gloss) parts.push(gloss);

  if (analysis.asksForSources) {
    const page = contactPageLink(catalog);
    parts.push(
      page
        ? `These details are the ones published on his ${page}.`
        : 'These details come from the public portfolio profile.',
    );
  }

  const answer = parts.map((part) => part.trim()).filter(Boolean).join('\n\n');
  return { answer, insufficient_context: false };
}

function wantsVerifiedEmail(analysis: ContactAnalysis): boolean {
  if (analysis.directory === 'full') return true;
  if (analysis.channels.includes('email')) return true;
  return analysis.intents.some((intent) => INQUIRY_INTENTS.has(intent));
}

export function contactFactsForPrompt(
  question: string,
  catalog: ContactCatalog = liveContactCatalog(),
): string | null {
  const analysis = analyzeContact(question);
  if (!analysis.matched || analysis.deterministic) return null;
  const lines = [
    'Public contact values computed by the server. Repeat them exactly when the visitor asks how to reach Zaid.',
    'Do not invent an email address, phone number, messaging account, profile URL, DOI, or CV link.',
    'Do not claim that you can forward a message, schedule a meeting, or accept an invitation.',
    'Do not state a home address, and do not share another person\'s contact details.',
  ];
  const email = channel(catalog, 'email');
  if (isDisclosedLink(email)) lines.push(`Professional email: ${email.value}`);
  else lines.push('No professional email is approved for disclosure.');
  lines.push('No phone, WhatsApp, or Telegram contact is approved for disclosure.');
  for (const id of analysis.channels) {
    if (id === 'email' || id === 'phone' || id === 'whatsapp' || id === 'telegram') continue;
    const entry = channel(catalog, id);
    if (isDisclosedLink(entry)) lines.push(`${entry.label}: ${entry.href}`);
    else if (entry) lines.push(`${entry.label}: not approved for disclosure.`);
  }
  if (analysis.publicationMode === 'specific') {
    for (const id of analysis.publicationIds) {
      const paper = publications.find((item) => item.id === id);
      if (!paper) continue;
      lines.push(paper.href ? `Publication "${paper.title}": ${paper.href}` : `Publication "${paper.title}": no public URL.`);
    }
  }
  return lines.join('\n');
}

const EMAIL_PATTERN = /\b[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const URL_PATTERN = /https?:\/\/[^\s<>)\]]+/gi;
const PHONE_PATTERN = /(?:\+\d{1,3}[\s.-])?(?:\(?\d{2,4}\)?[\s.-]){1,3}\d{3,4}/g;

export function stripUndisclosedPhoneNumbers(
  answer: string,
  catalog: ContactCatalog = liveContactCatalog(),
): string {
  const phone = channel(catalog, 'phone');
  if (isDisclosedLink(phone) || (phone?.disclose && phone.value)) return answer;
  return answer.replace(PHONE_PATTERN, (match) => {
    const digits = match.replace(/\D/g, '');
    if (digits.length < 10 || digits.length > 15) return match;
    if (!/[+\s().-]/.test(match)) return match;
    return '';
  });
}

function sameResource(candidate: string, verified: string): boolean {
  try {
    const left = new URL(candidate);
    const right = new URL(verified);
    const host = (value: URL) => value.host.replace(/^www\./, '');
    if (host(left) !== host(right)) return false;
    if (right.search && left.search !== right.search) return false;
    const prefix = right.pathname.replace(/\/+$/, '') || '/';
    const path = left.pathname.replace(/\/+$/, '') || '/';
    return path === prefix || path.startsWith(`${prefix}/`);
  } catch {
    return false;
  }
}

function hostOf(value: string): string | null {
  try {
    return new URL(value).host.replace(/^www\./, '');
  } catch {
    return null;
  }
}

function replaceForeignProfiles(answer: string, catalog: ContactCatalog): string {
  const tracked = ['linkedin', 'github', 'google_scholar', 'orcid', 'researchgate', 'website'] as const;
  return answer.replace(URL_PATTERN, (raw) => {
    const cleaned = raw.replace(/[.,]+$/, '');
    const suffix = raw.slice(cleaned.length);
    const host = hostOf(cleaned);
    if (!host) return raw;
    for (const id of tracked) {
      const entry = channel(catalog, id);
      const verifiedHost = entry && isDisclosedLink(entry) ? hostOf(entry.href) : null;
      const knownHost = verifiedHost ?? (id === 'researchgate' ? 'researchgate.net' : null);
      if (!knownHost || host !== knownHost) continue;
      if (id === 'website') return raw;
      if (entry && isDisclosedLink(entry) && sameResource(cleaned, entry.href)) return raw;
      if (entry && isDisclosedLink(entry)) return `${entry.href}${suffix}`;
      return suffix.trim() ? suffix : '';
    }
    return raw;
  });
}

function allowedPublicationUrls(): Set<string> {
  const allowed = new Set<string>();
  for (const paper of publications) {
    if (paper.href && isSafeHttpUrl(paper.href)) allowed.add(paper.href);
  }
  return allowed;
}

function stripUnknownDois(answer: string, analysis: ContactAnalysis): string {
  if (!analysis.intents.includes('publication_link_request')) return answer;
  const allowed = allowedPublicationUrls();
  return answer.replace(URL_PATTERN, (raw) => {
    const cleaned = raw.replace(/[.,]+$/, '');
    if (!/doi\.org/i.test(cleaned)) return raw;
    return allowed.has(cleaned) ? raw : '';
  });
}

function replaceForeignEmails(answer: string, catalog: ContactCatalog): string {
  const email = channel(catalog, 'email');
  const verified = isDisclosedLink(email) ? email.value.toLowerCase() : null;
  return answer.replace(EMAIL_PATTERN, (found) => {
    if (verified && found.toLowerCase() === verified) return found;
    return verified ?? '';
  });
}

function supplementMissing(question: string, analysis: ContactAnalysis, answer: string, catalog: ContactCatalog): string {
  const pieces: string[] = [];
  const email = channel(catalog, 'email');
  if (
    wantsVerifiedEmail(analysis) &&
    isDisclosedLink(email) &&
    !answer.toLowerCase().includes(email.value.toLowerCase())
  ) {
    const link = emailLink(catalog);
    if (link) pieces.push(`You can reach him at ${link}.`);
  }
  if (analysis.channels.includes('phone') && !/not currently available through this assistant/i.test(answer)) {
    pieces.push(phoneSentence(catalog));
  }
  for (const id of analysis.channels) {
    if (id === 'email' || id === 'phone' || id === 'whatsapp' || id === 'telegram') continue;
    const entry = channel(catalog, id);
    if (isDisclosedLink(entry) && !answer.includes(entry.href)) {
      const sentence = channelSentence(id, question, catalog);
      if (sentence) pieces.push(sentence);
    }
  }
  if (analysis.publicationMode === 'specific') {
    for (const id of analysis.publicationIds) {
      const paper = publications.find((item) => item.id === id);
      if (paper?.href && isSafeHttpUrl(paper.href) && !answer.includes(paper.href)) {
        pieces.push(formatPaper(paper));
      }
    }
  } else if (analysis.publicationMode === 'where' || analysis.publicationMode === 'list') {
    const page = channel(catalog, 'publications');
    if (isDisclosedLink(page) && !answer.includes(page.href)) pieces.push(wherePublications(catalog));
  }
  if (analysis.intents.includes('collaboration_inquiry') && !/project idea/i.test(answer)) {
    pieces.push(
      'For a collaboration, include the project idea, relevant background, and how you would like to work together.',
    );
  }
  return pieces.join('\n\n');
}

function tidy(text: string): string {
  return text
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ +([.,;:])/g, '$1')
    .replace(/\(\s*\)/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Removes contact details the directory does not approve and appends any
 * verified value the draft omitted. Research prose around those values is kept.
 */
export function applyAuthoritativeContact(
  question: string,
  answer: string,
  catalog: ContactCatalog = liveContactCatalog(),
): string {
  const analysis = analyzeContact(question);
  let next = stripUndisclosedPhoneNumbers(answer, catalog);
  if (!analysis.matched) return tidy(next);
  next = replaceForeignEmails(next, catalog);
  next = replaceForeignProfiles(next, catalog);
  next = stripUnknownDois(next, analysis);
  const extra = supplementMissing(question, analysis, next, catalog);
  if (extra) next = `${next.trim()}\n\n${extra}`;
  return tidy(next);
}
