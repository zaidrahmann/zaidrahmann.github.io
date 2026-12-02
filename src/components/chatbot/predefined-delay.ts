/**
 * Short pause before a predefined answer is shown.
 *
 * The server has already returned. This wait runs only in the browser, and
 * only for a reply that carries a predefined variant id. Model, directory,
 * and privacy replies are shown as soon as they arrive. Restored history
 * never comes through this function.
 */

export const PREDEFINED_REPLY_DELAY_MIN_MS = 450;
export const PREDEFINED_REPLY_DELAY_MAX_MS = 1000;

const DELAY_STEPS = PREDEFINED_REPLY_DELAY_MAX_MS - PREDEFINED_REPLY_DELAY_MIN_MS + 1;

function unitInterval(random: () => number): number {
  const sample = random();
  if (!Number.isFinite(sample) || sample <= 0) return 0;
  if (sample >= 1) return 0.999999999999;
  return sample;
}

/** Inclusive range from the minimum through the maximum. Independent of variant id. */
export function predefinedReplyDelayMs(random: () => number = Math.random): number {
  return PREDEFINED_REPLY_DELAY_MIN_MS + Math.floor(unitInterval(random) * DELAY_STEPS);
}

export function isPredefinedChatReply(data: { variant_id?: unknown } | null | undefined): boolean {
  return typeof data?.variant_id === 'string' && data.variant_id.trim().length > 0;
}

export function waitForReplyDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError());
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      if (settled || signal?.aborted) return;
      settled = true;
      resolve();
    }, ms);
    const onAbort = () => {
      if (settled) return;
      settled = true;
      try {
        clearTimeout(timer);
      } catch {
        // A test timer mock may not own this id. The flag still blocks resolve.
      }
      signal?.removeEventListener('abort', onAbort);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function abortError(): DOMException {
  return new DOMException('The reply delay was cancelled.', 'AbortError');
}

export async function deliverAssistantReply(options: {
  predefined: boolean;
  random?: () => number;
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
  signal?: AbortSignal;
  show: () => void;
}): Promise<{ shown: boolean; delayMs: number }> {
  const delayMs = options.predefined ? predefinedReplyDelayMs(options.random) : 0;
  if (!options.predefined || delayMs <= 0) {
    if (options.signal?.aborted) return { shown: false, delayMs: 0 };
    options.show();
    return { shown: true, delayMs: 0 };
  }
  if (options.signal?.aborted) return { shown: false, delayMs };
  try {
    await (options.wait ?? waitForReplyDelay)(delayMs, options.signal);
  } catch {
    return { shown: false, delayMs };
  }
  if (options.signal?.aborted) return { shown: false, delayMs };
  options.show();
  return { shown: true, delayMs };
}
