/**
 * Structured server-side logging.
 *
 * Rules:
 * - Log request id, durations, chunk count, error category, rate-limit events.
 * - Never log the question text, API keys, or raw IP addresses.
 * - Never log full environment variables.
 */

import { randomUUID } from 'node:crypto';

export function createRequestId(): string {
  return randomUUID().slice(0, 8);
}

export interface RequestLog {
  requestId: string;
  durationMs?: number;
  embeddingDurationMs?: number;
  retrievalDurationMs?: number;
  generationDurationMs?: number;
  chunkCount?: number;
  errorCategory?: string;
  rateLimitEvent?: string;
  requestCategory?: 'directory' | 'llm' | 'predefined';
  rateLimitPolicy?: 'directory' | 'llm';
  retrievalInvoked?: boolean;
  generationInvoked?: boolean;
  modelInvoked?: boolean;
  modelProvider?: 'gemini' | 'sonnet' | 'none';
  abstained?: boolean;
  httpStatus?: number;
}

export function log(
  level: 'info' | 'warn' | 'error',
  data: Record<string, unknown>
): void {
  const entry = JSON.stringify({ level, ts: new Date().toISOString(), ...data });
  if (level === 'error') {
    console.error(entry);
  } else if (level === 'warn') {
    console.warn(entry);
  } else {
    console.log(entry);
  }
}

export function logRequest(requestLog: RequestLog): void {
  log('info', requestLog as unknown as Record<string, unknown>);
}

export function logError(requestId: string, category: string, message: string): void {
  log('error', { requestId, errorCategory: category, message });
}
