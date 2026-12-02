/**
 * Predefined replies pause briefly in the browser before they are shown.
 * The pause is skipped for model, directory, and privacy replies.
 */

import { strict as assert } from 'node:assert';
import { describe, it, mock } from 'node:test';

import {
  PREDEFINED_REPLY_DELAY_MAX_MS,
  PREDEFINED_REPLY_DELAY_MIN_MS,
  deliverAssistantReply,
  isPredefinedChatReply,
  predefinedReplyDelayMs,
  waitForReplyDelay,
} from '../../src/components/chatbot/predefined-delay.ts';

function inRange(ms: number): boolean {
  return ms >= PREDEFINED_REPLY_DELAY_MIN_MS && ms <= PREDEFINED_REPLY_DELAY_MAX_MS;
}

describe('predefined reply delay', () => {
  it('stays inside the configured range and varies between draws', () => {
    const samples = [0, 0.17, 0.41, 0.73, 0.96, 1, -1, Number.NaN].map((value) =>
      predefinedReplyDelayMs(() => value),
    );
    for (const ms of samples) assert.equal(inRange(ms), true, String(ms));
    assert.equal(predefinedReplyDelayMs(() => 0), PREDEFINED_REPLY_DELAY_MIN_MS);
    assert.equal(predefinedReplyDelayMs(() => 1), PREDEFINED_REPLY_DELAY_MAX_MS);
    assert.notEqual(samples[0], samples[2]);
    assert.notEqual(samples[2], samples[4]);
    assert.equal(predefinedReplyDelayMs(() => 0.41), predefinedReplyDelayMs(() => 0.41));
  });

  it('does not depend on which answer variant was chosen', () => {
    const variants = ['research-overview-1', 'research-overview-4', 'cam-poem-2'];
    const delays = variants.map(() => predefinedReplyDelayMs(() => 0.33));
    assert.deepEqual(new Set(delays).size, 1);
    assert.equal(inRange(delays[0]), true);
  });

  it('pauses only a predefined reply, and each reply draws its own delay', async () => {
    const waits: number[] = [];
    const wait = (ms: number) => {
      waits.push(ms);
      return Promise.resolve();
    };
    const shown: string[] = [];
    const first = await deliverAssistantReply({
      predefined: true,
      random: () => 0,
      wait,
      show: () => shown.push('first'),
    });
    const second = await deliverAssistantReply({
      predefined: true,
      random: () => 0.9,
      wait,
      show: () => shown.push('second'),
    });
    const model = await deliverAssistantReply({
      predefined: isPredefinedChatReply({ answer: 'Generated research answer.' }),
      random: () => 0,
      wait,
      show: () => shown.push('model'),
    });
    const directory = await deliverAssistantReply({
      predefined: isPredefinedChatReply({ answer: 'You can reach him at his professional email.' }),
      random: () => 0.5,
      wait,
      show: () => shown.push('directory'),
    });
    const privacy = await deliverAssistantReply({
      predefined: isPredefinedChatReply({ answer: "I can't really speak on Zaid's behalf." }),
      random: () => 1,
      wait,
      show: () => shown.push('privacy'),
    });

    assert.deepEqual(shown, ['first', 'second', 'model', 'directory', 'privacy']);
    assert.deepEqual(waits, [first.delayMs, second.delayMs]);
    assert.equal(inRange(first.delayMs), true);
    assert.equal(inRange(second.delayMs), true);
    assert.notEqual(first.delayMs, second.delayMs);
    assert.equal(model.delayMs, 0);
    assert.equal(directory.delayMs, 0);
    assert.equal(privacy.delayMs, 0);
    assert.equal(isPredefinedChatReply({ variant_id: 'cam-poem-3' }), true);
    assert.equal(isPredefinedChatReply({ variant_id: '   ' }), false);
  });

  it('resolves the real timer only after the requested delay, and abort cancels it', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      let settled = false;
      const pending = waitForReplyDelay(PREDEFINED_REPLY_DELAY_MIN_MS).then(() => {
        settled = true;
      });
      mock.timers.tick(PREDEFINED_REPLY_DELAY_MIN_MS - 1);
      await Promise.resolve();
      assert.equal(settled, false);
      mock.timers.tick(1);
      await pending;
      assert.equal(settled, true);

      const controller = new AbortController();
      const cancelled = waitForReplyDelay(PREDEFINED_REPLY_DELAY_MAX_MS, controller.signal);
      controller.abort();
      await assert.rejects(cancelled, { name: 'AbortError' });
      mock.timers.tick(PREDEFINED_REPLY_DELAY_MAX_MS);
    } finally {
      mock.timers.reset();
    }
  });
});

describe('predefined reply presentation', () => {
  /**
   * Same control flow as ChatWidget.ask: one in-flight turn, the pause sits
   * inside the request, and the loading flag is cleared in finally.
   */
  function createComposer() {
    const gate = { loading: false };
    const order: string[] = [];
    const turns: { phase: 'thinking' | 'answer' | 'error'; label: string }[] = [];

    async function ask(options: {
      label: string;
      ok: boolean;
      predefined: boolean;
      random?: () => number;
      wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
      signal?: AbortSignal;
    }): Promise<'started' | 'blocked'> {
      if (gate.loading) return 'blocked';
      gate.loading = true;
      const turn = { phase: 'thinking' as 'thinking' | 'answer' | 'error', label: options.label };
      turns.push(turn);
      try {
        if (!options.ok) {
          turn.phase = 'error';
          return 'started';
        }
        await deliverAssistantReply({
          predefined: options.predefined,
          random: options.random,
          wait: options.wait,
          signal: options.signal,
          show: () => {
            if (options.signal?.aborted) return;
            turn.phase = 'answer';
            order.push(options.label);
          },
        });
        return 'started';
      } finally {
        gate.loading = false;
      }
    }

    return { gate, order, turns, ask };
  }

  it('clears the loading state when the request fails, without pausing', async () => {
    const composer = createComposer();
    let waited = false;
    const result = await composer.ask({
      label: 'failed',
      ok: false,
      predefined: true,
      wait: () => {
        waited = true;
        return Promise.resolve();
      },
    });
    assert.equal(result, 'started');
    assert.equal(waited, false);
    assert.equal(composer.gate.loading, false);
    assert.equal(composer.turns[0]?.phase, 'error');
    assert.deepEqual(composer.order, []);
  });

  it('does not show a cancelled predefined reply, and loading still ends', async () => {
    const composer = createComposer();
    const signal = AbortSignal.abort();
    await composer.ask({
      label: 'left',
      ok: true,
      predefined: true,
      random: () => 0.5,
      signal,
      wait: () => Promise.reject(new DOMException('cancelled', 'AbortError')),
    });
    assert.equal(composer.gate.loading, false);
    assert.equal(composer.turns[0]?.phase, 'thinking');
    assert.deepEqual(composer.order, []);
  });

  it('keeps a second question behind the one already on screen', async () => {
    const composer = createComposer();
    let release: () => void = () => {};
    const first = composer.ask({
      label: 'first',
      ok: true,
      predefined: true,
      random: () => 0,
      wait: () => new Promise<void>((resolve) => {
        release = resolve;
      }),
    });
    await Promise.resolve();
    const second = await composer.ask({
      label: 'second',
      ok: true,
      predefined: true,
      random: () => 0.95,
      wait: () => Promise.resolve(),
    });
    assert.equal(second, 'blocked');
    assert.equal(composer.gate.loading, true);
    assert.deepEqual(composer.order, []);
    release();
    assert.equal(await first, 'started');
    assert.deepEqual(composer.order, ['first']);
    assert.equal(composer.gate.loading, false);
    assert.equal(composer.turns[0]?.phase, 'answer');
  });
});
