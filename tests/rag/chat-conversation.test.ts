/**
 * New chat clears the current conversation and ignores replies that belong
 * to the previous one. Close only hides the panel.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  CONFIRM_CLEAR,
  CONFIRM_DISCARD_REPLY,
  PREDEFINED_SEEN_KEY,
  TRANSCRIPT_JSON_LIMIT,
  TRANSCRIPT_KEY,
  TRANSCRIPT_TURN_LIMIT,
  acceptNewChat,
  applyResolvedCompletion,
  cancelNewChat,
  closeConversation,
  completionBelongsToConversation,
  confirmationMessage,
  createConversation,
  escapeAction,
  focusAfterConfirmationCancelled,
  focusAfterConfirmationOpened,
  focusAfterNewChat,
  parseTranscript,
  readTranscript,
  reopenConversation,
  trimTranscript,
  requestNewChat,
  shouldConfirmNewChat,
  writeTranscript,
  type ConversationState,
  type KeyValueStore,
  type StoredTurn,
} from '../../src/components/chatbot/conversation.ts';

function memoryStore(initial: Record<string, string> = {}): KeyValueStore & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem(key: string) {
      return data.has(key) ? data.get(key)! : null;
    },
    setItem(key: string, value: string) {
      data.set(key, value);
    },
    removeItem(key: string) {
      data.delete(key);
    },
  };
}

function turn(id: string, question = 'What is his research?'): StoredTurn {
  return {
    id,
    question,
    answer: `Answer for ${id}.`,
    sources: [{ title: 'Research', href: 'https://example.com/research' }],
    error: null,
    intent: 'research',
  };
}

function active(): ConversationState {
  return {
    ...createConversation(),
    open: true,
    turns: [turn('t1')],
    draft: 'follow up',
    seen: { research: ['research-overview-1'] },
    loading: false,
    confirming: false,
    epoch: 4,
  };
}

describe('close and reopen', () => {
  it('keeps the conversation when the panel closes', () => {
    const started = active();
    const closed = closeConversation(started);
    assert.equal(closed.open, false);
    assert.deepEqual(closed.turns, started.turns);
    assert.equal(closed.draft, started.draft);
    assert.deepEqual(closed.seen, started.seen);
    assert.equal(closed.epoch, started.epoch);
    assert.equal(closed.loading, false);
  });

  it('restores the same conversation when the panel reopens', () => {
    const closed = closeConversation(active());
    const reopened = reopenConversation(closed);
    assert.equal(reopened.open, true);
    assert.deepEqual(reopened.turns, closed.turns);
    assert.equal(reopened.draft, closed.draft);
    assert.deepEqual(reopened.seen, closed.seen);
    assert.equal(reopened.epoch, closed.epoch);
  });

  it('dismisses a confirmation on close without clearing the conversation', () => {
    const confirming = requestNewChat(active());
    const closed = closeConversation(confirming);
    assert.equal(closed.confirming, false);
    assert.equal(closed.turns.length, 1);
    assert.equal(closed.draft, 'follow up');
    assert.deepEqual(closed.seen.research, ['research-overview-1']);
  });
});

describe('new chat confirmation', () => {
  it('skips confirmation when the welcome state is empty', () => {
    const welcome = { ...createConversation(), open: true };
    assert.equal(shouldConfirmNewChat({ turns: 0, draft: '', loading: false }), false);
    const next = requestNewChat(welcome);
    assert.equal(next.confirming, false);
    assert.equal(next.turns.length, 0);
    assert.equal(next.epoch, welcome.epoch + 1);
  });

  it('asks before clearing a turn, a draft, or a reply in flight', () => {
    assert.equal(shouldConfirmNewChat({ turns: 1, draft: '', loading: false }), true);
    assert.equal(shouldConfirmNewChat({ turns: 0, draft: '  hello ', loading: false }), true);
    assert.equal(shouldConfirmNewChat({ turns: 0, draft: '', loading: true }), true);
    const next = requestNewChat(active());
    assert.equal(next.confirming, true);
    assert.equal(next.epoch, 4);
    assert.equal(next.turns.length, 1);
    assert.equal(confirmationMessage(false), CONFIRM_CLEAR);
    assert.equal(confirmationMessage(true), CONFIRM_DISCARD_REPLY);
  });

  it('leaves the conversation unchanged when confirmation is cancelled', () => {
    const started = active();
    const cancelled = cancelNewChat(requestNewChat(started));
    assert.equal(cancelled.confirming, false);
    assert.deepEqual(cancelled.turns, started.turns);
    assert.equal(cancelled.draft, started.draft);
    assert.deepEqual(cancelled.seen, started.seen);
    assert.equal(cancelled.epoch, started.epoch);
    assert.equal(cancelled.loading, started.loading);
  });

  it('clears turns, draft, seen, and stored history when the visitor confirms', () => {
    const store = memoryStore({
      [TRANSCRIPT_KEY]: JSON.stringify([turn('t1')]),
      [PREDEFINED_SEEN_KEY]: JSON.stringify({ research: ['research-overview-1'] }),
    });
    const next = acceptNewChat(active(), store);
    assert.equal(next.confirming, false);
    assert.deepEqual(next.turns, []);
    assert.equal(next.draft, '');
    assert.deepEqual(next.seen, {});
    assert.equal(next.loading, false);
    assert.equal(next.epoch, 5);
    assert.equal(store.getItem(TRANSCRIPT_KEY), null);
    assert.equal(store.getItem(PREDEFINED_SEEN_KEY), null);
    assert.equal(readTranscript(store).length, 0);
  });

  it('uses Escape to cancel the confirmation instead of closing the panel', () => {
    assert.equal(escapeAction(true), 'cancel-confirmation');
    assert.equal(escapeAction(false), 'close-panel');
    const cancelled = cancelNewChat(requestNewChat(active()));
    assert.equal(cancelled.open, true);
    assert.equal(cancelled.turns.length, 1);
  });
});

describe('focus targets', () => {
  it('focuses Keep conversation when confirmation opens', () => {
    assert.equal(focusAfterConfirmationOpened(), 'keep-conversation');
  });

  it('returns focus to New chat when the confirmation is cancelled', () => {
    assert.equal(focusAfterConfirmationCancelled(true), 'new-chat');
    assert.equal(focusAfterConfirmationCancelled(false), 'launcher');
  });

  it('focuses the textarea on desktop and the composer form on a phone', () => {
    assert.equal(focusAfterNewChat(false), 'composer-input');
    assert.equal(focusAfterNewChat(true), 'composer-form');
    assert.notEqual(focusAfterNewChat(true), 'composer-input');
  });
});

describe('stale completions', () => {
  it('ignores a payload that is already in hand after the conversation epoch changes', () => {
    const store = memoryStore();
    const started = { ...active(), loading: true, epoch: 2 };
    const confirmed = acceptNewChat(started, store);
    const completion = {
      epoch: 2,
      turn: turn('late'),
      seen: { research: ['research-overview-1', 'research-overview-2'] },
      loading: false,
    };
    const result = applyResolvedCompletion(confirmed, completion);
    assert.equal(result.applied, false);
    assert.equal(completionBelongsToConversation(confirmed.epoch, completion.epoch), false);
    assert.deepEqual(result.state, confirmed);
    assert.deepEqual(result.state.turns, []);
    assert.deepEqual(result.state.seen, {});
    assert.equal(result.state.loading, false);
  });

  it('does not clear loading or write seen for a newer conversation', () => {
    const current = { ...createConversation(), open: true, epoch: 3, loading: true };
    const stale = applyResolvedCompletion(current, {
      epoch: 1,
      turn: turn('old'),
      seen: { projects: ['projects-1'] },
      loading: false,
    });
    assert.equal(stale.applied, false);
    assert.equal(stale.state.loading, true);
    assert.deepEqual(stale.state.seen, {});
    assert.equal(stale.state.turns.length, 0);
  });

  it('applies a completion that still belongs to the current conversation', () => {
    const current = { ...createConversation(), open: true, epoch: 3, loading: true };
    const result = applyResolvedCompletion(current, {
      epoch: 3,
      turn: turn('t9'),
      seen: { research: ['research-overview-1'] },
      loading: false,
    });
    assert.equal(result.applied, true);
    assert.equal(result.state.loading, false);
    assert.equal(result.state.turns.length, 1);
    assert.deepEqual(result.state.seen.research, ['research-overview-1']);
  });
});

describe('session transcript', () => {
  it('round-trips completed turns and drops an in-flight turn', () => {
    const store = memoryStore();
    const pending: StoredTurn = { ...turn('pending'), answer: null, error: null, sources: [] };
    assert.equal(writeTranscript(store, [turn('t1'), pending]), true);
    const restored = readTranscript(store);
    assert.equal(restored.length, 1);
    assert.equal(restored[0].id, 't1');
    assert.equal(restored[0].sources[0].href, 'https://example.com/research');
  });

  it('drops unsafe sources and malformed history', () => {
    const raw = JSON.stringify([
      {
        id: 't1',
        question: 'Where did he study?',
        answer: 'BRAC University.',
        sources: [
          { title: 'Education', href: 'https://example.com/education' },
          { title: 'Secret', href: 'http://user:pass@example.com/secret' },
          { title: 'https://example.com/title-is-a-url', href: 'https://example.com/ok' },
        ],
        error: null,
        intent: 'education',
      },
      { id: 'bad', question: '' },
    ]);
    const parsed = parseTranscript(raw);
    assert.equal(parsed.length, 1);
    assert.deepEqual(parsed[0].sources, [{ title: 'Education', href: 'https://example.com/education' }]);
    assert.deepEqual(parseTranscript('{'), []);
    assert.deepEqual(parseTranscript('null'), []);
  });

  it('keeps only the newest turns inside the size cap', () => {
    const many = Array.from({ length: TRANSCRIPT_TURN_LIMIT + 5 }, (_, index) => turn(`t${index}`));
    const store = memoryStore();
    writeTranscript(store, many);
    const restored = readTranscript(store);
    assert.equal(restored.length, TRANSCRIPT_TURN_LIMIT);
    assert.equal(restored[0].id, 't5');
    assert.equal(restored.at(-1)?.id, `t${TRANSCRIPT_TURN_LIMIT + 4}`);

    const bulky = turn('keep');
    bulky.answer = 'y'.repeat(80_000);
    const huge = turn('huge');
    huge.answer = 'x'.repeat(80_000);
    const trimmed = trimTranscript([bulky, huge]);
    assert.equal(trimmed.length, 1);
    assert.equal(trimmed[0].id, 'huge');
    assert.ok(JSON.stringify(trimmed).length <= TRANSCRIPT_JSON_LIMIT);
  });
});
