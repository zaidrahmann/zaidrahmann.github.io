/**
 * Completed age from the portfolio date of birth.
 * Calendar comparisons are independent of the machine timezone.
 * Visitor answers go through composeVisitorChat, the same body POST /api/chat returns.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  PORTFOLIO_TIME_ZONE,
  ageAtInstant,
  calculateAge,
  calendarDateInTimeZone,
  parseCalendarDate,
  type CalendarDate,
} from '../../src/lib/rag/age.ts';
import { authoritativeFactsForPrompt, portfolioBirthDate } from '../../src/lib/rag/personal-facts.ts';
import { buildUserPrompt } from '../../src/lib/rag/prompts.ts';
import { composeVisitorChat } from '../../src/lib/rag/visitor-response.ts';

const BIRTH: CalendarDate = { year: 2001, month: 3, day: 31 };
const NOON_30_NOV_2026 = new Date('2026-11-30T06:00:00.000Z');

function ageAnswer(now: Date, birthDate?: unknown): string {
  const body = composeVisitorChat({
    question: 'how old is he',
    now,
    ...(birthDate !== undefined ? { birthDate } : {}),
  });
  assert.deepEqual(body.sources, []);
  return body.answer;
}

describe('calculateAge', () => {
  it('is 25 on 30 November 2026', () => {
    assert.equal(calculateAge(BIRTH, { year: 2026, month: 11, day: 30 }), 25);
  });

  it('is still 25 on 30 March 2027, the day before the birthday', () => {
    assert.equal(calculateAge(BIRTH, { year: 2027, month: 3, day: 30 }), 25);
  });

  it('is 26 on the birthday, 31 March 2027', () => {
    assert.equal(calculateAge(BIRTH, { year: 2027, month: 3, day: 31 }), 26);
  });

  it('is 26 on 1 April 2027', () => {
    assert.equal(calculateAge(BIRTH, { year: 2027, month: 4, day: 1 }), 26);
  });

  it('treats 29 February as reached on 1 March in a non-leap year', () => {
    const leapBirth = { year: 2004, month: 2, day: 29 };
    assert.equal(calculateAge(leapBirth, { year: 2027, month: 2, day: 28 }), 22);
    assert.equal(calculateAge(leapBirth, { year: 2027, month: 3, day: 1 }), 23);
    assert.equal(calculateAge(leapBirth, { year: 2028, month: 2, day: 28 }), 23);
    assert.equal(calculateAge(leapBirth, { year: 2028, month: 2, day: 29 }), 24);
  });

  it('rejects an impossible 29 February and a future birthdate', () => {
    assert.equal(parseCalendarDate({ year: 2001, month: 2, day: 29 }), null);
    assert.equal(parseCalendarDate({ year: 1900, month: 2, day: 29 }), null);
    assert.deepEqual(parseCalendarDate({ year: 2000, month: 2, day: 29 }), {
      year: 2000,
      month: 2,
      day: 29,
    });
    assert.equal(calculateAge({ year: 2030, month: 1, day: 1 }, { year: 2026, month: 11, day: 30 }), null);
    assert.equal(calculateAge({ year: 2001, month: 3, day: 31.5 }, { year: 2026, month: 11, day: 30 }), null);
  });
});

describe('Asia/Dhaka calendar', () => {
  it('reads the birthdate as calendar numbers, not as a UTC instant', () => {
    assert.deepEqual(parseCalendarDate('2001-03-31'), BIRTH);
    assert.equal(parseCalendarDate('2001-03-31T00:00:00.000Z'), null);
    assert.equal(PORTFOLIO_TIME_ZONE, 'Asia/Dhaka');
  });

  it('changes the calendar day at Dhaka midnight, which is still the previous UTC day', () => {
    const beforeMidnight = new Date('2027-03-30T17:59:00.000Z');
    const midnight = new Date('2027-03-30T18:00:00.000Z');

    assert.equal(midnight.getUTCDate(), 30);
    assert.deepEqual(calendarDateInTimeZone(beforeMidnight, PORTFOLIO_TIME_ZONE), {
      year: 2027,
      month: 3,
      day: 30,
    });
    assert.deepEqual(calendarDateInTimeZone(midnight, PORTFOLIO_TIME_ZONE), {
      year: 2027,
      month: 3,
      day: 31,
    });
    assert.equal(ageAtInstant(BIRTH, beforeMidnight), 25);
    assert.equal(ageAtInstant(BIRTH, midnight), 26);
  });

  it('crosses a 29 February birthday at Dhaka midnight', () => {
    const leapBirth = { year: 2004, month: 2, day: 29 };
    const before = new Date('2028-02-28T17:59:00.000Z');
    const onLeapDay = new Date('2028-02-28T18:00:00.000Z');
    const nonLeapEve = new Date('2027-02-28T17:59:00.000Z');
    const marchFirst = new Date('2027-02-28T18:00:00.000Z');

    assert.equal(ageAtInstant(leapBirth, before), 23);
    assert.equal(ageAtInstant(leapBirth, onLeapDay), 24);
    assert.equal(ageAtInstant(leapBirth, nonLeapEve), 22);
    assert.equal(ageAtInstant(leapBirth, marchFirst), 23);
  });
});

describe('visitor age answer', () => {
  it('uses the portfolio birthdate: 25 on 30 November 2026, with no sources', () => {
    assert.deepEqual(portfolioBirthDate(), BIRTH);
    const answer = ageAnswer(NOON_30_NOV_2026);
    assert.match(answer, /\bZaid is 25 years old\b/);
    assert.doesNotMatch(answer, /30 November 2026/);
    assert.doesNotMatch(answer, /\b24\b/);
  });

  it('stays 25 through 30 March 2027 and turns 26 on the birthday', () => {
    assert.match(ageAnswer(new Date('2027-03-30T06:00:00.000Z')), /\bZaid is 25 years old\b/);
    assert.doesNotMatch(ageAnswer(new Date('2027-03-30T06:00:00.000Z')), /30 March 2027/);
    assert.match(ageAnswer(new Date('2027-03-30T18:00:00.000Z')), /\bZaid is 26 years old\b/);
    assert.doesNotMatch(ageAnswer(new Date('2027-03-30T18:00:00.000Z')), /31 March 2027/);
    assert.match(ageAnswer(new Date('2027-04-01T06:00:00.000Z')), /\bZaid is 26 years old\b/);
    assert.doesNotMatch(ageAnswer(new Date('2027-04-01T06:00:00.000Z')), /1 April 2027/);
  });

  it('does not guess when the birthdate is missing or invalid', () => {
    for (const birthDate of [null, { year: 2001, month: 2, day: 29 }, '2001-03-31T00:00:00.000Z']) {
      const answer = ageAnswer(NOON_30_NOV_2026, birthDate);
      assert.doesNotMatch(answer, /\d/);
      assert.match(answer, /date of birth/i);
    }
  });

  it('gives the calculated age to a mixed prompt and ignores a stale age in the model answer', () => {
    const facts = authoritativeFactsForPrompt(
      'how old is he and what is his CGPA?',
      NOON_30_NOV_2026,
    );
    assert.ok(facts);
    assert.match(facts, /31 March 2001/);
    assert.match(facts, /25 years/);
    assert.match(facts, /Ignore every other age/);

    const prompt = buildUserPrompt('how old is he and what is his CGPA?', [], facts);
    assert.match(prompt, /AUTHORITATIVE_PERSONAL_FACTS=/);
    assert.match(prompt, /source_ids/);
    assert.equal(authoritativeFactsForPrompt('What is his CGPA?', NOON_30_NOV_2026), null);

    const mixed = composeVisitorChat({
      question: 'how old is he and what is his CGPA?',
      now: NOON_30_NOV_2026,
      birthDate: null,
      retrieval: {
        chunks: [],
        abstained: true,
        reason: null,
      },
      model: {
        answer: 'He is 24 years old (as of early 2026) and his CGPA is 3.53/4.00.',
        source_ids: [],
        insufficient_context: false,
        show_sources: false,
      },
    });
    assert.doesNotMatch(mixed.answer, /24 years old/);
    assert.doesNotMatch(mixed.answer, /as of/i);
    assert.match(mixed.answer, /3\.53/);
    assert.deepEqual(mixed.sources, []);
  });

  it('answers a rephrased age question without the calendar date', () => {
    const body = composeVisitorChat({
      question: 'What is his age?',
      now: NOON_30_NOV_2026,
    });
    assert.equal(body.answer, 'He is 25.');
    assert.deepEqual(body.sources, []);
  });
});
