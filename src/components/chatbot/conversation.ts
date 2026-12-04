/**
 * Conversation lifecycle for the portfolio assistant.
 *
 * The model request is a single question. The follow-up state that can leak
 * into the next question is the predefined variant list in sessionStorage,
 * plus a reply that resolves after the visitor has started a new chat.
 * Abort cancels the network call. It does not stop a response that has
 * already resolved. Callers compare epochs before changing messages,
 * loading state, or seen.
 *
 * One current conversation is stored in sessionStorage. Close keeps it.
 * New chat deletes it. Nothing is written to localStorage.
 */

import { isVisitorResourceUrl } from '../../lib/rag/safe-url.ts';

export const PREDEFINED_SEEN_KEY = 'chat-predefined-seen';
export const TRANSCRIPT_KEY = 'chat-transcript';

export const TRANSCRIPT_TURN_LIMIT = 20;
export const TRANSCRIPT_JSON_LIMIT = 150_000;

export const CONFIRM_CLEAR = 'Starting a new chat clears this conversation.';
export const CONFIRM_DISCARD_REPLY =
  'A reply is still arriving. Starting a new chat discards this conversation.';

const QUESTION_LIMIT = 1000;
const ANSWER_LIMIT = 20_000;
const ERROR_LIMIT = 300;
const INTENT_ID = /^[a-z0-9-]{1,40}$/;
const TURN_ID = /^[A-Za-z0-9_-]{1,80}$/;

export interface StoredSource {
  title: string;
  href: string;
}

export interface StoredTurn {
  id: string;
  question: string;
  answer: string | null;
  sources: StoredSource[];
  error: string | null;
  intent: string;
}

export interface ConversationState {
  open: boolean;
  turns: StoredTurn[];
  draft: string;
  seen: Record<string, string[]>;
  loading: boolean;
  confirming: boolean;
  epoch: number;
}

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface ResolvedCompletion {
  epoch: number;
  turn: StoredTurn | null;
  seen: Record<string, string[]> | null;
  loading: boolean;
}

export type NewChatFocus = 'composer-input' | 'composer-form';

export function createConversation(): ConversationState {
  return {
    open: false,
    turns: [],
    draft: '',
    seen: {},
    loading: false,
    confirming: false,
    epoch: 0,
  };
}

export function shouldConfirmNewChat(input: {
  turns: number;
  draft: string;
  loading: boolean;
}): boolean {
  if (input.loading) return true;
  if (input.turns > 0) return true;
  return input.draft.trim().length > 0;
}

export function confirmationMessage(loading: boolean): string {
  return loading ? CONFIRM_DISCARD_REPLY : CONFIRM_CLEAR;
}

export function focusAfterConfirmationOpened(): 'keep-conversation' {
  return 'keep-conversation';
}

/** Cancel keeps the panel open and returns to New chat. Close moves focus to the launcher. */
export function focusAfterConfirmationCancelled(panelStaysOpen: boolean): 'new-chat' | 'launcher' {
  return panelStaysOpen ? 'new-chat' : 'launcher';
}

/**
 * Desktop focuses the textarea. A phone focuses the composer form instead,
 * because focusing the textarea opens the on-screen keyboard.
 */
export function focusAfterNewChat(phone: boolean): NewChatFocus {
  return phone ? 'composer-form' : 'composer-input';
}

export function escapeAction(confirming: boolean): 'cancel-confirmation' | 'close-panel' {
  return confirming ? 'cancel-confirmation' : 'close-panel';
}

export function completionBelongsToConversation(currentEpoch: number, capturedEpoch: number): boolean {
  return currentEpoch === capturedEpoch;
}

export function requestNewChat(state: ConversationState): ConversationState {
  if (!shouldConfirmNewChat({ turns: state.turns.length, draft: state.draft, loading: state.loading })) {
    return resetConversation(state);
  }
  return { ...state, confirming: true };
}

export function cancelNewChat(state: ConversationState): ConversationState {
  return { ...state, confirming: false };
}

export function confirmNewChat(state: ConversationState): ConversationState {
  return resetConversation(state);
}

export function closeConversation(state: ConversationState): ConversationState {
  return { ...state, open: false, confirming: false };
}

export function reopenConversation(state: ConversationState): ConversationState {
  return { ...state, open: true };
}

export function acceptNewChat(state: ConversationState, store: KeyValueStore | null): ConversationState {
  const next = confirmNewChat(state);
  clearConversationStorage(store);
  return next;
}

/**
 * A resolved payload is applied only when its epoch is still current.
 * The payload may already be in memory. Abort does not make this return false.
 */
export function applyResolvedCompletion(
  state: ConversationState,
  completion: ResolvedCompletion,
): { state: ConversationState; applied: boolean } {
  if (!completionBelongsToConversation(state.epoch, completion.epoch)) {
    return { state, applied: false };
  }
  const turns = completion.turn ? upsertTurn(state.turns, completion.turn) : state.turns;
  return {
    applied: true,
    state: {
      ...state,
      turns,
      seen: completion.seen ?? state.seen,
      loading: completion.loading,
    },
  };
}

export function isCompletedTurn(turn: StoredTurn): boolean {
  return Boolean((turn.answer && turn.answer.trim()) || (turn.error && turn.error.trim()));
}

export function upsertTurn(turns: readonly StoredTurn[], turn: StoredTurn): StoredTurn[] {
  if (!isCompletedTurn(turn)) return trimTranscript(turns);
  const index = turns.findIndex((item) => item.id === turn.id);
  const next = index === -1 ? [...turns, turn] : turns.map((item, itemIndex) => (itemIndex === index ? turn : item));
  return trimTranscript(next);
}

export function trimTranscript(turns: readonly StoredTurn[]): StoredTurn[] {
  let next = turns.filter(isCompletedTurn).slice(-TRANSCRIPT_TURN_LIMIT);
  while (next.length > 1 && JSON.stringify(next).length > TRANSCRIPT_JSON_LIMIT) {
    next = next.slice(1);
  }
  if (next.length === 1 && JSON.stringify(next).length > TRANSCRIPT_JSON_LIMIT) {
    const only = next[0];
    const shrunk: StoredTurn = {
      ...only,
      answer: only.answer ? only.answer.slice(0, 2000) : null,
      error: only.error ? only.error.slice(0, ERROR_LIMIT) : null,
      sources: only.sources.slice(0, 4),
    };
    if (!isCompletedTurn(shrunk) || JSON.stringify([shrunk]).length > TRANSCRIPT_JSON_LIMIT) {
      return [];
    }
    return [shrunk];
  }
  return next;
}

export function normalizeStoredTurn(value: unknown): StoredTurn | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const question = clipText(record.question, QUESTION_LIMIT);
  if (!question) return null;
  const id = typeof record.id === 'string' && TURN_ID.test(record.id) ? record.id : '';
  if (!id) return null;
  const answer = clipText(record.answer, ANSWER_LIMIT);
  const error = clipText(record.error, ERROR_LIMIT);
  const intent = typeof record.intent === 'string' && INTENT_ID.test(record.intent.trim()) ? record.intent.trim() : '';
  const turn: StoredTurn = {
    id,
    question,
    answer,
    sources: storedSources(record.sources),
    error,
    intent,
  };
  return isCompletedTurn(turn) ? turn : null;
}

export function parseTranscript(raw: string | null | undefined): StoredTurn[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const turns: StoredTurn[] = [];
    for (const item of parsed) {
      const turn = normalizeStoredTurn(item);
      if (turn) turns.push(turn);
    }
    return trimTranscript(turns);
  } catch {
    return [];
  }
}

export function readTranscript(store: KeyValueStore | null): StoredTurn[] {
  if (!store) return [];
  try {
    return parseTranscript(store.getItem(TRANSCRIPT_KEY));
  } catch {
    return [];
  }
}

export function writeTranscript(store: KeyValueStore | null, turns: readonly StoredTurn[]): boolean {
  if (!store) return false;
  try {
    const trimmed = trimTranscript(turns);
    if (trimmed.length === 0) {
      store.removeItem(TRANSCRIPT_KEY);
      return true;
    }
    store.setItem(TRANSCRIPT_KEY, JSON.stringify(trimmed));
    return true;
  } catch {
    return false;
  }
}

export function clearConversationStorage(store: KeyValueStore | null): void {
  if (!store) return;
  try {
    store.removeItem(TRANSCRIPT_KEY);
    store.removeItem(PREDEFINED_SEEN_KEY);
  } catch {
    // Storage can be blocked. The in-memory conversation is already cleared.
  }
}

function resetConversation(state: ConversationState): ConversationState {
  return {
    ...state,
    turns: [],
    draft: '',
    seen: {},
    loading: false,
    confirming: false,
    epoch: state.epoch + 1,
  };
}

function storedSources(value: unknown): StoredSource[] {
  if (!Array.isArray(value)) return [];
  const sources: StoredSource[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (sources.length >= 8) break;
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const title = clipText(record.title, 200);
    const href = typeof record.href === 'string' ? record.href.trim() : '';
    if (!title || !isVisitorResourceUrl(href) || isVisitorResourceUrl(title) || seen.has(href)) continue;
    seen.add(href);
    sources.push({ title, href });
  }
  return sources;
}

function clipText(value: unknown, limit: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, limit);
}
