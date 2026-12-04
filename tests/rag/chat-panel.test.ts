/**
 * Tests for the phone-layout keyboard detection helpers.
 *
 * shouldPinChatPanel() decides whether to override inset: 0 with an explicit
 * visual-viewport box when the on-screen keyboard is covering part of the
 * screen. Focusing the input alone is NOT a pinning condition; the panel
 * already fills the layout viewport and an early explicit height would leave
 * the composer underneath the keyboard.
 *
 * chatPanelBox() returns a {top, height} box clamped to the visual viewport.
 * It never forces a minimum height larger than the visible area.
 *
 * PHONE_CHAT_QUERY must match portrait phones (width clause) and landscape
 * phones (height + coarse-pointer clause) while excluding desktop windows.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  chatPanelBox,
  composerEnterSubmits,
  decideComposerSubmit,
  isSendDisabled,
  KEYBOARD_COVER_THRESHOLD,
  PHONE_CHAT_QUERY,
  shouldPinChatPanel,
  type ComposerState,
} from '../../src/components/chatbot/render.ts';

const phone = {
  narrow: true,
  open: true,
  baseline: 700,
  viewportHeight: 700,
  offsetTop: 0,
  focused: false,
};

describe('shouldPinChatPanel', () => {
  it('does not pin when the panel is closed', () => {
    assert.equal(shouldPinChatPanel({ ...phone, open: false }), false);
  });

  it('does not pin on a wide / desktop screen', () => {
    assert.equal(shouldPinChatPanel({ ...phone, narrow: false }), false);
  });

  it('leaves the resting mobile layout alone while the keyboard is closed', () => {
    assert.equal(shouldPinChatPanel(phone), false);
  });

  it('does not pin when focus alone changes — no viewport coverage or pan', () => {
    // Focusing the composer must NOT pin. An explicit height written before the
    // keyboard resizes the layout viewport would leave the composer off-screen.
    assert.equal(shouldPinChatPanel({ ...phone, focused: true }), false);
  });

  it('does not pin when focus is true but no baseline has been stored', () => {
    assert.equal(shouldPinChatPanel({ ...phone, baseline: 0, focused: true }), false);
  });

  it(`pins when keyboard coverage reaches the threshold (${KEYBOARD_COVER_THRESHOLD}px)`, () => {
    // baseline=700, viewportHeight=628 → covered = 700-628-0 = 72 ≥ 72 → pin
    assert.equal(
      shouldPinChatPanel({ ...phone, viewportHeight: 700 - KEYBOARD_COVER_THRESHOLD }),
      true,
    );
  });

  it(`does not pin when keyboard coverage is one pixel below the threshold (${KEYBOARD_COVER_THRESHOLD - 1}px)`, () => {
    // baseline=700, viewportHeight=629 → covered = 700-629-0 = 71 < 72 → no pin
    assert.equal(
      shouldPinChatPanel({ ...phone, viewportHeight: 700 - KEYBOARD_COVER_THRESHOLD + 1 }),
      false,
    );
  });

  it(`pins when WebKit pans the visual viewport by at least the threshold`, () => {
    assert.equal(
      shouldPinChatPanel({ ...phone, offsetTop: KEYBOARD_COVER_THRESHOLD, viewportHeight: 700 }),
      true,
    );
  });

  it('does not pin when the WebKit pan is one pixel below the threshold', () => {
    assert.equal(
      shouldPinChatPanel({ ...phone, offsetTop: KEYBOARD_COVER_THRESHOLD - 1, viewportHeight: 700 }),
      false,
    );
  });

  it('does not pin on a wide screen even when focused with a covered viewport', () => {
    assert.equal(
      shouldPinChatPanel({ ...phone, narrow: false, viewportHeight: 390, focused: true }),
      false,
    );
  });

  it('pins in landscape when the keyboard shrinks a shorter baseline', () => {
    // baseline captured in landscape at 360px; keyboard reduces it to 180px.
    // covered = 360 - 180 - 0 = 180 >= 72 → pin.
    assert.equal(
      shouldPinChatPanel({ ...phone, baseline: 360, viewportHeight: 180 }),
      true,
    );
  });

  it('does not pin in landscape when the viewport matches the landscape baseline', () => {
    // No keyboard; baseline equals viewportHeight.
    assert.equal(
      shouldPinChatPanel({ ...phone, baseline: 360, viewportHeight: 360 }),
      false,
    );
  });
});

describe('chatPanelBox', () => {
  it('fills the visual viewport exactly with the default margin of 0', () => {
    assert.deepEqual(chatPanelBox(0, 390), { top: 0, height: 390 });
    assert.deepEqual(chatPanelBox(120, 390), { top: 120, height: 390 });
  });

  it('applies a symmetric margin when specified', () => {
    assert.deepEqual(chatPanelBox(0, 390, 8), { top: 8, height: 374 });
    assert.deepEqual(chatPanelBox(120, 390, 8), { top: 128, height: 374 });
  });

  it('handles a viewport shorter than 220px without forcing a 220px minimum', () => {
    assert.deepEqual(chatPanelBox(0, 100), { top: 0, height: 100 });
    assert.deepEqual(chatPanelBox(0, 50), { top: 0, height: 50 });
  });

  it('never returns a negative height when the margin is very large', () => {
    const box = chatPanelBox(0, 100, 300);
    assert.ok(box.height >= 0, `height ${box.height} should be ≥ 0`);
  });

  it('never returns a height greater than viewportHeight', () => {
    const box = chatPanelBox(0, 390, 0);
    assert.ok(box.height <= 390, `height ${box.height} should be ≤ 390`);
  });

  it('handles a zero-height viewport gracefully', () => {
    assert.deepEqual(chatPanelBox(0, 0), { top: 0, height: 0 });
  });
});

const idle: ComposerState = {
  value: '',
  loading: false,
  confirming: false,
  paused: false,
};

describe('composer submission', () => {
  it('keeps Send disabled when the input is initially empty', () => {
    const state = { ...idle, value: '' };
    assert.equal(isSendDisabled(state), true);
    assert.deepEqual(decideComposerSubmit(state), { accept: false, reason: 'empty' });
  });

  it('keeps Send disabled for a spaces-only draft', () => {
    const state = { ...idle, value: '   ' };
    assert.equal(isSendDisabled(state), true);
    assert.deepEqual(decideComposerSubmit(state), { accept: false, reason: 'empty' });
  });

  it('keeps Send disabled for newline and whitespace-only drafts', () => {
    for (const value of ['\n', '\n\n', '\t', ' \t\r\n ']) {
      const state = { ...idle, value };
      assert.equal(isSendDisabled(state), true, JSON.stringify(value));
      assert.deepEqual(decideComposerSubmit(state), { accept: false, reason: 'empty' });
    }
  });

  it('enables Send after meaningful text and disables it again when that text is deleted', () => {
    assert.equal(isSendDisabled({ ...idle, value: '' }), true);
    assert.equal(isSendDisabled({ ...idle, value: 'What is his research?' }), false);
    assert.equal(isSendDisabled({ ...idle, value: '  What is his research?  ' }), false);
    assert.equal(isSendDisabled({ ...idle, value: '' }), true);
    assert.equal(isSendDisabled({ ...idle, value: '   ' }), true);
    assert.equal(isSendDisabled({ ...idle, value: '\n' }), true);
  });

  it('does not submit on Enter when the input is empty or whitespace', () => {
    assert.equal(composerEnterSubmits('Enter', false, false, idle), false);
    assert.equal(composerEnterSubmits('Enter', false, false, { ...idle, value: '   ' }), false);
    assert.equal(composerEnterSubmits('Enter', false, false, { ...idle, value: '\n\n' }), false);
    assert.equal(decideComposerSubmit(idle).accept, false);
  });

  it('does not let Shift+Enter submit, including a real draft', () => {
    assert.equal(composerEnterSubmits('Enter', true, false, { ...idle, value: 'hello' }), false);
    assert.equal(composerEnterSubmits('Enter', true, false, idle), false);
  });

  it('refuses a button-click submission when the draft is empty', () => {
    const state = { ...idle, value: ' \n ' };
    assert.equal(isSendDisabled(state), true);
    assert.deepEqual(decideComposerSubmit(state), { accept: false, reason: 'empty' });
  });

  it('accepts a valid message from Enter and from the shared submit handler', () => {
    const state = { ...idle, value: '  What is his research?  ' };
    assert.equal(isSendDisabled(state), false);
    assert.equal(composerEnterSubmits('Enter', false, false, state), true);
    assert.deepEqual(decideComposerSubmit(state), {
      accept: true,
      question: 'What is his research?',
    });
  });

  it('refuses a duplicate submission while a request is in progress', () => {
    const state = {
      value: 'What is his research?',
      loading: true,
      confirming: false,
      paused: false,
    };
    assert.equal(isSendDisabled(state), true);
    assert.equal(composerEnterSubmits('Enter', false, false, state), false);
    assert.deepEqual(decideComposerSubmit(state), { accept: false, reason: 'busy' });
  });

  it('restores Send only when the draft still has meaningful text after loading', () => {
    const draft = 'What is his research?';
    assert.equal(isSendDisabled({ ...idle, value: draft, loading: true }), true);
    assert.equal(isSendDisabled({ ...idle, value: '' }), true);
    assert.equal(isSendDisabled({ ...idle, value: draft }), false);
    assert.equal(isSendDisabled({ ...idle, value: draft, confirming: true }), true);
    assert.equal(isSendDisabled({ ...idle, value: draft, paused: true }), true);
  });
});

describe('PHONE_CHAT_QUERY', () => {
  it('contains the 640px width clause (portrait phones)', () => {
    assert.ok(
      PHONE_CHAT_QUERY.includes('640px'),
      `Expected "640px" in: ${PHONE_CHAT_QUERY}`,
    );
  });

  it('contains the 520px height clause (landscape phones)', () => {
    assert.ok(
      PHONE_CHAT_QUERY.includes('520px'),
      `Expected "520px" in: ${PHONE_CHAT_QUERY}`,
    );
  });

  it('contains the coarse-pointer clause to exclude mouse-driven desktops', () => {
    assert.ok(
      PHONE_CHAT_QUERY.includes('coarse'),
      `Expected "coarse" in: ${PHONE_CHAT_QUERY}`,
    );
  });
});
