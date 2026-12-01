/**
 * Public city.
 *
 * The place is Chattogram. The sentence follows the question:
 * "from" says he is from there, "currently" says he is currently there,
 * and "right now" says he is there right now. "Based" stays "based".
 * A street address stays withheld.
 * A workplace question, such as where he works, stays on the employment path.
 */

export const FROM_CITY = 'Zaid is from Chattogram (formerly Chittagong), Bangladesh.';

export const CURRENT_CITY = 'Zaid is based in Chattogram, Bangladesh.';

export const LIVES_CITY = 'Zaid lives in Chattogram (formerly Chittagong), Bangladesh.';

const PLACE = 'Chattogram, Bangladesh';
const PLACE_WITH_FORMER_NAME = 'Chattogram (formerly Chittagong), Bangladesh';

/** Longer phrases first, so "right now" is not read as "now". */
const TIME_PHRASE =
  /\b(right now|at the moment|at present|these days|nowadays|currently|today|now)\b/i;

const LEADING_TIME = /^(?:currently|nowadays)$/i;

function timePhrase(question: string): string | null {
  return question.match(TIME_PHRASE)?.[1].toLowerCase() ?? null;
}

function withTime(question: string, lives: boolean): string | null {
  const when = timePhrase(question);
  if (!when) return null;
  if (lives) {
    const place = PLACE_WITH_FORMER_NAME;
    if (LEADING_TIME.test(when)) return `Zaid ${when} lives in ${place}.`;
    return `Zaid lives in ${place} ${when}.`;
  }
  if (LEADING_TIME.test(when)) return `Zaid is ${when} in ${PLACE}.`;
  return `Zaid is in ${PLACE} ${when}.`;
}

export function publicCitySentence(question: string): string {
  if (/\bfrom\b/i.test(question)) return FROM_CITY;
  const lives = /\b(?:live|lives|living|stay|stays|staying|reside|residing)\b/i.test(question);
  return withTime(question, lives) ?? (lives ? LIVES_CITY : CURRENT_CITY);
}

const EXACT_ADDRESS =
  /\b(?:home\s+address|residential\s+(?:address|location)|house\s+address|physical\s+address|street\s+address|where\s+exactly\s+(?:does|do|did)\s+(?:he|zaid)\s+live)\b/i;

const PROFESSIONAL =
  /\b(?:work(?:ing|s)?|employ(?:ed|ment)?|stud(?:y|ying|ies)|research(?:ing)?|publish(?:ing|ed)?|job|jobs|role|roles|position|positions|office|university|school|lab)\b/i;

const CITY_PHRASE = [
  /\bwhere\s+(?:does|do|did)\s+(?:he|zaid)\s+(?:usually\s+|currently\s+|now\s+)?(?:live|stay|reside)\b/i,
  /\bwhere(?:\s+is|\s+was|'s)\s+(?:he|zaid)\s+from\b/i,
  /\bwhere(?:\s+is|\s+was|'s)\s+(?:he|zaid)\s+(?:currently\s+|now\s+|right\s+now\s+|these\s+days\s+|originally\s+)?(?:living|based|located|staying|residing|from)\b/i,
  /\b(?:which|what)\s+(?:city|town|place)\s+(?:is|does)\s+(?:he|zaid)\s+(?:from|live|living|in|based|located)\b/i,
  /\b(?:his|zaid(?:'s)?)\s+(?:current\s+)?(?:city|hometown|home\s+city)\b/i,
];

const FILLER = new Set([
  'where', 'wheres', 'does', 'do', 'did', 'is', 'was', 'he', 'him', 'his', 'zaid', 'rehman',
  'live', 'lives', 'living', 'stay', 'stays', 'staying', 'based', 'located', 'residing',
  'reside', 'from', 'currently', 'now', 'nowadays', 'today', 'these', 'days', 'right',
  'moment', 'present', 'usually', 'originally', 'in', 'at', 'the', 'a', 'an', 'city',
  'town', 'place', 'hometown', 'home', 'current', 'chattogram', 'chittagong', 'bangladesh',
  'please', 'tell', 'me', 'about', 'and', 'of', 'to', 'just',
]);

function bareWhereabouts(text: string): boolean {
  const cleaned = text.replace(/[?!.]+/g, ' ').replace(/\s+/g, ' ').trim();
  return /^(?:and\s+)?where(?:\s+is|\s+was|\s+does|\s+did|'s)\s+(?:he|zaid)(?:\s+(?:currently|now|nowadays|today|these\s+days|right\s+now|at\s+the\s+moment|at\s+present|usually|originally))?(?:\s+(?:live|lives|living|stay|stays|staying|based|located|residing|reside|from))?(?:\s+(?:currently|now|nowadays|today|these\s+days|right\s+now|at\s+the\s+moment|at\s+present|originally))?(?:\s+(?:in|at|from))?$/i.test(
    cleaned,
  );
}

/** True when the question asks for his city, not a street address or a job. */
export function asksPublicCity(question: string): boolean {
  if (EXACT_ADDRESS.test(question) || PROFESSIONAL.test(question)) return false;
  return bareWhereabouts(question) || CITY_PHRASE.some((pattern) => pattern.test(question));
}

/** True when the message asks only for that city. */
export function isDirectPublicCityQuestion(question: string): boolean {
  if (!asksPublicCity(question)) return false;
  const tokens = question
    .toLowerCase()
    .replace(/['’]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1 && !FILLER.has(word));
  return tokens.length === 0;
}

export function tryDirectPublicCity(question: string): string | null {
  if (!isDirectPublicCityQuestion(question)) return null;
  return publicCitySentence(question);
}

/**
 * Keep the public city when a longer answer also covers another topic.
 * Drop a different city the model inferred from a workplace or a passage.
 */
export function ensurePublicCity(question: string, answer: string): string {
  if (!asksPublicCity(question)) return answer;
  const sentence = publicCitySentence(question);
  const when = timePhrase(question);
  const kept = answer
    .split(/(?<=[.!?])\s+/)
    .map((part) => part.trim())
    .filter((part) => {
      if (!part) return false;
      if (/chattogram|chittagong/i.test(part)) {
        if (!when || /\bfrom\b/i.test(question)) return true;
        return part.toLowerCase().includes(when);
      }
      if (/\b(?:lives?|based|located|staying)\s+in\b/i.test(part)) return false;
      if (/\b(?:he|zaid)\s+(?:is|was)\s+from\b/i.test(part)) return false;
      return true;
    });
  const body = kept.join(' ').trim();
  if (body.toLowerCase().includes(sentence.toLowerCase().replace(/\.$/, ''))) return body;
  return body ? `${sentence} ${body}` : sentence;
}
