/**
 * Countdown copy and local reset times for an application allowance denial.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  ALLOWANCE_DESCRIPTION,
  ALLOWANCE_SERVER_MESSAGE,
  allowanceDescription,
  allowanceView,
  formatClock,
  formatResetTime,
  formatTimeZoneName,
} from '../../src/components/chatbot/allowance.ts';

const RESET = '2026-11-30T13:43:22.000Z';

describe('formatClock', () => {
  it('renders the remaining interval as a zero-padded clock', () => {
    assert.equal(formatClock(1000), '00:00:01');
    assert.equal(formatClock(1500), '00:00:02');
    assert.equal(formatClock(59_000), '00:00:59');
    assert.equal(formatClock(60_000), '00:01:00');
    assert.equal(formatClock(61_000), '00:01:01');
    assert.equal(formatClock(90_000), '00:01:30');
    assert.equal(formatClock(3_600_000), '01:00:00');
    assert.equal(formatClock(3_661_000), '01:01:01');
    assert.equal(formatClock((1 * 3600 + 21 * 60) * 1000), '01:21:00');
    assert.equal(formatClock(7_200_000), '02:00:00');
  });
});

describe('allowanceView', () => {
  it('locks until the server reset instant and then opens', () => {
    const now = Date.parse('2026-11-30T13:41:52.000Z');
    const locked = allowanceView(RESET, now, 'Asia/Dhaka');
    assert.equal(locked.locked, true);
    assert.equal(locked.countdown, '00:01:30');
    assert.match(locked.availableAt, /Monday, November 30/);
    assert.match(locked.availableAt, /7:43\s*PM/);
    assert.doesNotMatch(locked.availableAt, /GMT/i);
    assert.match(locked.timeZoneName, /Bangladesh Standard Time|GMT\+6/);

    const lastMoment = allowanceView(RESET, Date.parse(RESET) - 1, 'Asia/Dhaka');
    assert.equal(lastMoment.locked, true);
    assert.equal(lastMoment.countdown, '00:00:01');

    const open = allowanceView(RESET, Date.parse(RESET), 'Asia/Dhaka');
    assert.equal(open.locked, false);
    assert.equal(open.countdown, '');
    assert.equal(open.availableAt, '');
    assert.equal(open.timeZoneName, '');
  });

  it('renders the same instant in the visitor timezone', () => {
    const dhaka = formatResetTime(RESET, 'Asia/Dhaka');
    const newYork = formatResetTime(RESET, 'America/New_York');
    const auckland = formatResetTime(RESET, 'Pacific/Auckland');
    const dhakaZone = formatTimeZoneName(RESET, 'Asia/Dhaka');
    const newYorkZone = formatTimeZoneName(RESET, 'America/New_York');
    const aucklandZone = formatTimeZoneName(RESET, 'Pacific/Auckland');

    assert.match(dhaka, /November 30/);
    assert.match(dhaka, /7:43\s*PM/);
    assert.match(newYork, /November 30/);
    assert.match(newYork, /8:43\s*AM/);
    assert.match(auckland, /December 1/);
    assert.match(auckland, /2:43\s*AM/);
    assert.notEqual(dhaka, newYork);
    assert.notEqual(newYork, auckland);
    assert.notEqual(dhakaZone, newYorkZone);
    assert.notEqual(newYorkZone, aucklandZone);
    assert.doesNotMatch(dhaka, /GMT\+6/);
    assert.doesNotMatch(newYork, /GMT\+6/);
  });

  it('ignores an unparseable reset instead of inventing a duration', () => {
    const view = allowanceView('not-a-time', Date.now(), 'UTC');
    assert.equal(view.locked, false);
  });

  it('uses the designed allowance sentence and keeps a different denial', () => {
    assert.equal(allowanceDescription(''), ALLOWANCE_DESCRIPTION);
    assert.equal(allowanceDescription(ALLOWANCE_SERVER_MESSAGE), ALLOWANCE_DESCRIPTION);
    assert.equal(
      allowanceDescription('Please wait a moment before trying again.'),
      'Please wait a moment before trying again.',
    );
  });
});
