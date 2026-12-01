/**
 * Input and output validation for the chat endpoint.
 */

import type { ModelAnswer } from './types.ts';

const MAX_QUESTION_LENGTH = 1000;
const MIN_QUESTION_LENGTH = 1;

/**
 * Allowlist of `category` values that correspond to actual knowledge-base
 * front matter.  An unknown value is silently dropped rather than causing a
 * 400, so the widget always gets an answer even if it sends a stale category.
 */
const ALLOWED_RETRIEVAL_CATEGORIES = new Set([
  'profile',
  'education',
  'skills',
  'research',
  'project',
  'publication',
  'experience',
]);

export interface ValidationResult {
  valid: boolean;
  error?: string;
}

export function validateQuestion(question: unknown): ValidationResult {
  if (typeof question !== 'string') {
    return { valid: false, error: 'Question must be a string.' };
  }

  const trimmed = question.trim();

  if (trimmed.length < MIN_QUESTION_LENGTH) {
    return { valid: false, error: 'Question cannot be empty.' };
  }

  if (trimmed.length > MAX_QUESTION_LENGTH) {
    return {
      valid: false,
      error: `Question must be ${MAX_QUESTION_LENGTH} characters or fewer.`,
    };
  }

  return { valid: true };
}

export function normalizeQuestion(question: string): string {
  return question.trim().replace(/\s+/g, ' ');
}

/**
 * Validate the JSON object returned by the generation model.
 * Throws if the structure is wrong.
 */
export function validateModelAnswer(raw: unknown): ModelAnswer {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Generated answer is not an object.');
  }

  const obj = raw as Record<string, unknown>;

  if (typeof obj['answer'] !== 'string') {
    throw new Error('Generated answer missing "answer" string field.');
  }

  if (!Array.isArray(obj['source_ids'])) {
    throw new Error('Generated answer missing "source_ids" array field.');
  }

  if (typeof obj['insufficient_context'] !== 'boolean') {
    throw new Error('Generated answer missing "insufficient_context" boolean field.');
  }

  const showSources = obj['show_sources'];

  return {
    answer: obj['answer'] as string,
    source_ids: (obj['source_ids'] as unknown[]).map(String),
    insufficient_context: obj['insufficient_context'] as boolean,
    show_sources: typeof showSources === 'boolean' ? showSources : null,
  };
}

/**
 * Validate the POST /api/chat request body.
 */
export function validateChatRequest(body: unknown): {
  valid: boolean;
  question?: string;
  category?: string;
  error?: string;
} {
  if (typeof body !== 'object' || body === null) {
    return { valid: false, error: 'Request body must be a JSON object.' };
  }

  const obj = body as Record<string, unknown>;
  const qResult = validateQuestion(obj['question']);

  if (!qResult.valid) {
    return { valid: false, error: qResult.error };
  }

  const rawCategory =
    typeof obj['category'] === 'string' ? obj['category'].trim().toLowerCase() : undefined;
  const category =
    rawCategory !== undefined && ALLOWED_RETRIEVAL_CATEGORIES.has(rawCategory)
      ? rawCategory
      : undefined;

  return {
    valid: true,
    question: normalizeQuestion(obj['question'] as string),
    category,
  };
}
