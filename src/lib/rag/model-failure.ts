/**
 * Classifies failures thrown by Gemini (or the local Sonnet path) after the
 * application rate limiter has already allowed the request.
 *
 * The returned kind selects a visitor sentence. The raw provider body is
 * never included in that sentence.
 */

export const MODEL_QUOTA_MESSAGE =
  'The AI service is temporarily experiencing usage limitations. Please try again later.';

export const MODEL_TEMPORARY_MESSAGE =
  'The AI service is temporarily unavailable. Please try again later.';

export const MODEL_TIMEOUT_MESSAGE =
  'The request timed out. Please try a shorter or simpler question.';

export const MODEL_NETWORK_MESSAGE =
  'The assistant could not reach the AI service. Please try again.';

export const MODEL_GENERATION_MESSAGE =
  'Unable to generate an answer. Please try again.';

export const MODEL_RETRIEVAL_MESSAGE =
  'Unable to search the knowledge base. Please try again.';

export type ModelFailureKind = 'quota' | 'temporary' | 'timeout' | 'network' | 'other';

function failureText(err: unknown): string {
  if (err instanceof Error) return `${err.name} ${err.message}`;
  if (typeof err === 'string') return err;
  return '';
}

function failureStatus(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const record = err as { status?: unknown; code?: unknown };
  if (typeof record.status === 'number' && record.status >= 100 && record.status < 600) {
    return record.status;
  }
  if (typeof record.code === 'number' && record.code >= 100 && record.code < 600) {
    return record.code;
  }
  return null;
}

/**
 * Quota is checked before timeout text, because a provider 429 is not our
 * abort timer. Network socket errors are checked before the word "timeout"
 * so ETIMEDOUT is not described as a question that took too long.
 */
export function classifyModelFailure(err: unknown): ModelFailureKind {
  const lower = failureText(err).toLowerCase();
  const status = failureStatus(err);

  const quota =
    status === 429
    || lower.includes('resource_exhausted')
    || lower.includes('quota')
    || lower.includes('too many requests');
  if (quota) return 'quota';

  const network =
    lower.includes('econnreset')
    || lower.includes('etimedout')
    || lower.includes('enotfound')
    || lower.includes('eai_again')
    || lower.includes('fetch failed')
    || lower.includes('network');
  if (network) return 'network';

  if (lower.includes('abort') || lower.includes('timeout')) return 'timeout';

  const temporary =
    status === 500
    || status === 502
    || status === 503
    || status === 504
    || lower.includes('unavailable')
    || lower.includes('deadline_exceeded')
    || lower.includes('overloaded')
    || lower.includes('bad gateway')
    || /\binternal\b/.test(lower);
  if (temporary) return 'temporary';

  return 'other';
}

export function modelFailureMessage(
  kind: ModelFailureKind,
  stage: 'retrieval' | 'generation',
): string {
  if (kind === 'quota') return MODEL_QUOTA_MESSAGE;
  if (kind === 'temporary') return MODEL_TEMPORARY_MESSAGE;
  if (kind === 'timeout') return MODEL_TIMEOUT_MESSAGE;
  if (kind === 'network') return MODEL_NETWORK_MESSAGE;
  return stage === 'retrieval' ? MODEL_RETRIEVAL_MESSAGE : MODEL_GENERATION_MESSAGE;
}
