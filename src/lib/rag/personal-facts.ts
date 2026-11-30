/**
 * Deterministic personal facts.
 *
 * Date of birth lives once, on site.dateOfBirth. Age is completed years in
 * Asia/Dhaka at the instant the request is answered. A direct question is
 * answered here so a stale age in a retrieved passage cannot override it.
 * A mixed question still goes through the model, with the calculated values
 * injected into the prompt and checked again on the way out.
 */

import { site } from '../../data/site.ts';
import {
  PORTFOLIO_TIME_ZONE,
  ageAtInstant,
  calculateAge,
  calendarDateInTimeZone,
  formatCalendarDate,
  parseCalendarDate,
  type CalendarDate,
} from './age.ts';
import { explicitlyRequestsSources } from './citation-policy.ts';

const AGE_UNAVAILABLE =
  "I don't have a reliable date of birth for Zaid, so I can't calculate his age.";

const BIRTH_UNAVAILABLE =
  "I don't have a reliable date of birth for Zaid in the portfolio profile.";

const FILLER = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'am',
  'do', 'does', 'did', 'has', 'have', 'had',
  'what', 'whats', 'who', 'whom', 'whose', 'which', 'when', 'how',
  'he', 'him', 'his', 'she', 'her', 'they', 'them', 'their', 'zaid', 'rehman',
  'i', 'me', 'my', 'you', 'your', 'we', 'our',
  'please', 'tell', 'about', 'of', 'to', 'for', 'on', 'in', 'as', 'at', 'by',
  'and', 'or', 'also', 'now', 'today', 'currently', 'right', 'current', 'present',
  'just', 'there', 'any', 'can', 'could', 'would', 'should',
  'old', 'age', 'years', 'year', 'birth', 'birthdate', 'birthdates', 'birthday',
  'birthdays', 'date', 'born', 's',
]);

export function portfolioBirthDate(): CalendarDate | null {
  return parseCalendarDate(site.dateOfBirth);
}

export function asksForCurrentAge(question: string): boolean {
  if (/\bhow old was\b/i.test(question)) return false;
  if (/\bas of\b/i.test(question) && !/\bas of (?:today|now)\b/i.test(question)) return false;
  if (/\bage\s+(?:on|in|at)\b/i.test(question)) return false;
  if (/\bhow old (?:is|are)\b/i.test(question)) return true;
  if (/\b(?:what(?:'s| is)|whats)\b[^?\n]{0,40}\bage\b/i.test(question)) return true;
  if (/\b(?:current|present) age\b/i.test(question)) return true;
  if (/\b(?:his|zaid(?:'s)?)\s+age\b/i.test(question) && !/\bage\s+at\b/i.test(question)) return true;
  return false;
}

export function asksForBirthDate(question: string): boolean {
  return (
    /\b(birth\s?dates?|birthdates?|birthdays?|date of birth)\b/i.test(question) ||
    /\bwhen was (?:he|zaid) born\b/i.test(question)
  );
}

function residualTopics(question: string): string[] {
  return question
    .toLowerCase()
    .replace(/['’]/g, '')
    .split(/[^a-z0-9+#.]+/)
    .filter((word) => word.length > 0 && !FILLER.has(word) && !/^\d+$/.test(word));
}

/**
 * True when the question asks only for current age, date of birth, or both,
 * and does not ask for sources or any other topic.
 */
export function isDirectPersonalQuestion(question: string): boolean {
  if (explicitlyRequestsSources(question)) return false;
  if (!asksForCurrentAge(question) && !asksForBirthDate(question)) return false;
  return residualTopics(question).length === 0;
}

export interface DirectPersonalAnswer {
  answer: string;
  insufficient_context: boolean;
}

export function tryDirectPersonalAnswer(
  question: string,
  now: Date,
  birth: CalendarDate | null = portfolioBirthDate(),
): DirectPersonalAnswer | null {
  if (!isDirectPersonalQuestion(question)) return null;
  return personalFactSentences(question, now, birth);
}

/**
 * Age and birthdate sentences for a question that also asks for something else
 * the server can answer, such as a public email. Null when neither fact is asked.
 */
export function personalFactSentences(
  question: string,
  now: Date,
  birth: CalendarDate | null = portfolioBirthDate(),
): DirectPersonalAnswer | null {
  const wantsAge = asksForCurrentAge(question);
  const wantsBirth = asksForBirthDate(question);
  if (!wantsAge && !wantsBirth) return null;
  const today = calendarDateInTimeZone(now, PORTFOLIO_TIME_ZONE);
  const age = birth && today ? calculateAge(birth, today) : null;

  if (wantsAge && (age == null || !today)) {
    return { answer: AGE_UNAVAILABLE, insufficient_context: true };
  }
  if (wantsBirth && !wantsAge && !birth) {
    return { answer: BIRTH_UNAVAILABLE, insufficient_context: true };
  }
  if (!birth || !today) {
    return { answer: BIRTH_UNAVAILABLE, insufficient_context: true };
  }

  const born = `Zaid was born on ${formatCalendarDate(birth)}.`;
  const years = age === 1 ? 'year' : 'years';
  const aged = currentAgeSentence(question, age ?? 0);

  if (wantsBirth && wantsAge && age != null) {
    return {
      answer: `Zaid was born on ${formatCalendarDate(birth)}, which makes him ${age} ${years} old.`,
      insufficient_context: false,
    };
  }
  if (wantsAge && age != null) return { answer: aged, insufficient_context: false };
  return { answer: born, insufficient_context: false };
}

/**
 * A current-age question gets one short sentence.
 * "How old is he?" names him. "What is his age?" can stay as "He is 25."
 * The calendar date is omitted unless the visitor asks for a particular day.
 */
export function currentAgeSentence(question: string, age: number): string {
  const years = age === 1 ? 'year' : 'years';
  if (asksForAgeOnDate(question)) {
    return `Zaid is ${age} ${years} old.`;
  }
  if (/\bhow old\b/i.test(question)) return `Zaid is ${age} ${years} old.`;
  return `He is ${age}.`;
}

export function asksForAgeOnDate(question: string): boolean {
  if (/\bhow old was\b/i.test(question)) return true;
  if (/\bage\s+(?:on|in|at)\b/i.test(question)) return true;
  return /\bas of\b/i.test(question) && !/\bas of (?:today|now)\b/i.test(question);
}

/**
 * Prompt block for a question the model still has to write, because it asks
 * for age or birthdate together with something else. Null when the question
 * does not ask for either fact.
 */
export function authoritativeFactsForPrompt(
  question: string,
  now: Date,
  birth: CalendarDate | null = portfolioBirthDate(),
): string | null {
  const wantsAge = asksForCurrentAge(question);
  const wantsBirth = asksForBirthDate(question);
  if (!wantsAge && !wantsBirth) return null;

  if (!birth) {
    return [
      'No reliable date of birth is available.',
      'Do not state a date of birth or a numeric age.',
      'Do not copy an age or a birthdate from the retrieved passages.',
    ].join('\n');
  }

  const today = calendarDateInTimeZone(now, PORTFOLIO_TIME_ZONE);
  const age = today ? calculateAge(birth, today) : null;
  const lines = [
    `Date of birth: ${formatCalendarDate(birth)}. Use this date and no other.`,
  ];

  if (wantsAge) {
    if (age == null || !today) {
      lines.push('A completed age could not be calculated. Do not state a numeric age.');
    } else {
      lines.push(
        `Completed age: ${age} ${age === 1 ? 'year' : 'years'}, as of ${formatCalendarDate(today)} (${PORTFOLIO_TIME_ZONE}).`,
        'The server calculated this age. State that age and no other.',
        'Do not include the reference date unless the visitor asks for his age on a particular date.',
        'Ignore every other age, including ages written in the retrieved passages.',
      );
    }
  }

  return lines.join('\n');
}

export function applyAuthoritativeAge(answer: string, age: number, today: CalendarDate, question = ''): string {
  const replacement = String(age);
  const asOf = formatCalendarDate(today);
  let next = answer.replace(/\b\d{1,3}(?=\s+years?\s+old\b)/gi, replacement);
  next = next.replace(/\b(age(?:\s+is|\s+of|:)?\s+)\d{1,3}\b/gi, `$1${replacement}`);
  next = next.replace(/\b(makes him\s+)\d{1,3}\b/gi, `$1${replacement}`);
  if (asksForAgeOnDate(question)) {
    next = next.replace(/\bas of\s+early\s+\d{4}\b/gi, `as of ${asOf}`);
    return next;
  }
  next = next.replace(/\s*\(\s*as of [^)]+\)/gi, '');
  next = next.replace(/\s+as of\s+(?:early\s+)?(?:\d{1,2}\s+\w+\s+\d{4}|\d{4})\b/gi, '');
  return next.replace(/\s+/g, ' ').trim();
}

export function removeUngroundedAge(answer: string): string {
  return answer
    .replace(/\b\d{1,3}\s+years?\s+old\b/gi, 'an age I cannot calculate without a reliable date of birth')
    .replace(/\b(age(?:\s+is|\s+of|:)?\s+)\d{1,3}\b/gi, '$1unknown')
    .replace(/\s*\(\s*as of [^)]+\)/gi, '')
    .replace(/\s+as of\s+(?:early\s+)?(?:\d{1,2}\s+\w+\s+\d{4}|\d{4})\b/gi, '');
}
