/**
 * Countdown copy and local reset times for an application allowance denial.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { allowanceView, formatCountdown, formatResetTime } from '../../src/components/chatbot/allowance.ts';

const RESET = '2026-11-30T13:43:22.000Z';

describe('formatCountdown', () => {
  it('counts hours, minutes, and seconds from the remaining interval', () => {
    assert.equal(formatCountdown(1000), '1 second');
    assert.equal(formatCountdown(1500), '2 seconds');
    assert.equal(formatCountdown(59_000), '59 seconds');
    assert.equal(formatCountdown(60_000), '1 minute');
    assert.equal(formatCountdown(61_000), '1 minute 1 second');
    assert.equal(formatCountdown(3_600_000), '1 hour');
    assert.equal(formatCountdown(3_661_000), '1 hour 1 minute');
    assert.equal(formatCountdown(7_200_000), '2 hours');
  });
});

describe('allowanceView', () => {
  it('locks until the server reset instant and then opens', () => {
    const now = Date.parse('2026-11-30T13:41:52.000Z');
    const locked = allowanceView(RESET, now, 'Asia/Dhaka');
    assert.equal(locked.locked, true);
    assert.equal(locked.countdown, 'Back in 1 minute 30 seconds');
    assert.match(locked.availableAt, /^Ready at /);
    assert.match(locked.availableAt, /7:43\s*PM/);

    const lastMoment = allowanceView(RESET, Date.parse(RESET) - 1, 'Asia/Dhaka');
    assert.equal(lastMoment.locked, true);
    assert.match(lastMoment.countdown, /1 second/);

    const open = allowanceView(RESET, Date.parse(RESET), 'Asia/Dhaka');
    assert.equal(open.locked, false);
    assert.equal(open.countdown, '');
    assert.equal(open.availableAt, '');
  });

  it('renders the same instant in the visitor timezone', () => {
    const dhaka = formatResetTime(RESET, 'Asia/Dhaka');
    const newYork = formatResetTime(RESET, 'America/New_York');
    const auckland = formatResetTime(RESET, 'Pacific/Auckland');

    assert.match(dhaka, /Nov 30/);
    assert.match(dhaka, /7:43\s*PM/);
    assert.match(newYork, /Nov 30/);
    assert.match(newYork, /8:43\s*AM/);
    assert.match(auckland, /Dec 1/);
    assert.match(auckland, /2:43\s*AM/);
    assert.notEqual(dhaka, newYork);
    assert.notEqual(newYork, auckland);
  });

  it('ignores an unparseable reset instead of inventing a duration', () => {
    const view = allowanceView('not-a-time', Date.now(), 'UTC');
    assert.equal(view.locked, false);
  });
});
