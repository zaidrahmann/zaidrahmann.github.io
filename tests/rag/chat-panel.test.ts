/**
 * Phone Chrome keyboard placement.
 * innerHeight tracks the visual viewport on iOS, so the pin decision must
 * use the height captured before the keyboard opened.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { chatPanelBox, shouldPinChatPanel } from '../../src/components/chatbot/render.ts';

const phone = {
  narrow: true,
  open: true,
  baseline: 700,
  viewportHeight: 700,
  offsetTop: 0,
  focused: false,
};

describe('shouldPinChatPanel', () => {
  it('pins as soon as the composer is focused on a phone', () => {
    assert.equal(shouldPinChatPanel({ ...phone, focused: true }), true);
  });

  it('pins on focus even when no closed-keyboard baseline was stored', () => {
    assert.equal(
      shouldPinChatPanel({ ...phone, baseline: 0, focused: true }),
      true,
    );
  });

  it('pins when the visual viewport shrinks even if innerHeight shrinks with it', () => {
    assert.equal(
      shouldPinChatPanel({ ...phone, viewportHeight: 390, focused: true }),
      true,
    );
  });

  it('pins when WebKit pans the visual viewport without waiting for focus', () => {
    assert.equal(
      shouldPinChatPanel({ ...phone, offsetTop: 160, viewportHeight: 390, focused: false }),
      true,
    );
  });

  it('leaves the resting mobile layout alone while the keyboard is closed', () => {
    assert.equal(shouldPinChatPanel(phone), false);
  });

  it('does not pin on a wide screen', () => {
    assert.equal(
      shouldPinChatPanel({ ...phone, narrow: false, viewportHeight: 390, focused: true }),
      false,
    );
  });
});

describe('chatPanelBox', () => {
  it('fills the visible area above the keyboard', () => {
    assert.deepEqual(chatPanelBox(0, 390), { top: 8, height: 374 });
    assert.deepEqual(chatPanelBox(120, 390), { top: 128, height: 374 });
  });
});
