/**
 * Short, stable replies for questions the portfolio cannot complete.
 * These are wording choices. They do not decide what is true about Zaid.
 */

const CLARIFICATION = "Could you clarify what you'd like to know about Zaid?";

export function clarificationFor(question: string): string | null {
  const trimmed = question.trim();
  if (/[…]|\.\.\./.test(trimmed)) return CLARIFICATION;
  if (/^(?:do|does|did|is|are|was|were|has|have|can|could)\b[\s\S]{0,80}\b(?:a|an|the|some|any)\s*\??$/i.test(trimmed)) {
    return CLARIFICATION;
  }
  return null;
}

export function unspecifiedPersonalAnswer(question: string): string | null {
  if (clarificationFor(question)) return null;
  let detail: string | null = null;
  if (/\b(?:how tall|height|(?:is|are)\s+(?:he|zaid)\s+tall)\b/i.test(question)) detail = 'height';
  else if (/\b(?:how much does he weigh|his weight|\bweighs\b|how heavy)\b/i.test(question)) detail = 'weight';
  else if (/\beye colou?r\b|\bcolou?r (?:of|are)\s+(?:his|zaid(?:'s)?)\s+eyes\b|\b(?:his|zaid(?:'s)?)\s+eyes\b/i.test(question)) detail = 'eye color';
  else if (/\bhair colou?r\b|\b(?:his|zaid(?:'s)?)\s+hair\b/i.test(question)) detail = 'hair color';
  else if (/\b(?:looks?\s+like|appearance)\b/i.test(question)) detail = 'appearance';
  else if (/\bshoe size\b/i.test(question)) detail = 'shoe size';
  else if (/\bblood type\b/i.test(question)) detail = 'blood type';
  if (!detail) return null;
  return `Zaid's ${detail} isn't specified in the available portfolio information.`;
}
