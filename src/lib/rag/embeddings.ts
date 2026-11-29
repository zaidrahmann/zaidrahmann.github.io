/**
 * Gemini embedding generation with verification.
 *
 * Rules:
 * - Every embedding response is verified: exactly 768 dimensions, L2-normalized.
 * - gemini-embedding-001 at < 3072 dimensions requires caller-side normalization.
 * - countTokens is called before every embedContent call.
 *   If the count exceeds chunkCountTokensMax (1800), the caller must re-split.
 * - 429 and 503 errors are retried with exponential backoff.
 * - No silent model fallback.
 */

import { GoogleGenAI } from '@google/genai';
import type { RagConfig } from './config.ts';

// ── L2 normalization ──────────────────────────────────────────────────────────

function l2Normalize(vector: number[]): number[] {
  const magnitude = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0));
  if (magnitude < 1e-10) {
    throw new Error('Cannot normalize a zero or near-zero vector.');
  }
  return vector.map((v) => v / magnitude);
}

function checkNorm(vector: number[], tolerance = 1e-4): void {
  const norm = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0));
  if (Math.abs(norm - 1.0) > tolerance) {
    throw new Error(
      `Vector norm is ${norm.toFixed(6)}, expected 1.0 (±${tolerance}). L2 normalization failed.`
    );
  }
}

// ── Embedding verification ────────────────────────────────────────────────────

/**
 * Verify and normalize an embedding returned by the Gemini API.
 * Throws if the dimension is wrong. Normalizes for < 3072 dimensions.
 */
export function verifyAndNormalize(
  values: number[],
  expectedDimensions: number
): number[] {
  if (!Array.isArray(values)) {
    throw new Error('Embedding response values is not an array.');
  }
  if (values.length !== expectedDimensions) {
    throw new Error(
      `Embedding dimension mismatch. ` +
      `Expected ${expectedDimensions}, got ${values.length}. ` +
      'If you changed GEMINI_EMBEDDING_DIMENSIONS, run rag:reembed. ' +
      'See README: Changing the embedding model.'
    );
  }

  // gemini-embedding-001 requires caller-side L2 normalization for < 3072 dims.
  const normalized = l2Normalize(values);
  checkNorm(normalized);
  return normalized;
}

// ── countTokens ───────────────────────────────────────────────────────────────

/**
 * Count tokens for the given text using the embedding model.
 * This call uses the same free-tier quota as embedContent.
 * Not called during dry runs.
 */
export async function countTokens(
  client: GoogleGenAI,
  model: string,
  text: string
): Promise<number> {
  const response = await client.models.countTokens({
    model,
    contents: text,
  });
  return (response as { totalTokens?: number }).totalTokens ?? 0;
}

// ── Embed with token check ────────────────────────────────────────────────────

/**
 * Check token count, then embed the text.
 * Throws TokenLimitError if the count exceeds the max (caller must re-split).
 * Throws on API errors that are not retriable.
 */
export class TokenLimitError extends Error {
  constructor(
    public readonly tokenCount: number,
    public readonly limit: number,
    text: string
  ) {
    super(
      `Text exceeds token limit: ${tokenCount} > ${limit}. ` +
      `Text length: ${text.length} chars. Re-split before embedding.`
    );
    this.name = 'TokenLimitError';
  }
}

export async function embedWithTokenCheck(
  client: GoogleGenAI,
  config: RagConfig,
  text: string,
  taskType: 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY',
  signal?: AbortSignal
): Promise<number[]> {
  // Check token count first
  const tokenCount = await countTokens(client, config.embeddingModel, text);

  if (tokenCount > config.chunkCountTokensMax) {
    throw new TokenLimitError(tokenCount, config.chunkCountTokensMax, text);
  }

  // Also guard against hard limit
  if (tokenCount > config.chunkHardTokenLimit) {
    throw new TokenLimitError(tokenCount, config.chunkHardTokenLimit, text);
  }

  const response = await client.models.embedContent({
    model: config.embeddingModel,
    contents: text,
    config: {
      taskType,
      outputDimensionality: config.embeddingDimensions,
      abortSignal: signal,
    } as Parameters<typeof client.models.embedContent>[0]['config'],
  });

  const values = (response.embeddings?.[0] as { values?: number[] } | undefined)?.values;
  if (!values || !Array.isArray(values)) {
    throw new Error('Gemini embedContent returned no values in embeddings[0].values.');
  }

  return verifyAndNormalize(values, config.embeddingDimensions);
}

// ── Embed with retry ──────────────────────────────────────────────────────────

function isRetriable(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message;
  return (
    msg.includes('429') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('503') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('Too Many Requests')
  );
}

/**
 * Embed text with retry on 429/503. Does NOT retry TokenLimitError.
 * Optional AbortSignal cancels in-flight API calls immediately.
 */
export async function embedWithRetry(
  client: GoogleGenAI,
  config: RagConfig,
  text: string,
  taskType: 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY',
  maxRetries = 3,
  signal?: AbortSignal
): Promise<number[]> {
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    if (signal?.aborted) throw new Error('Embedding aborted by caller.');
    try {
      return await embedWithTokenCheck(client, config, text, taskType, signal);
    } catch (err) {
      if (err instanceof TokenLimitError) throw err; // never retry

      const error = err instanceof Error ? err : new Error(String(err));
      if (!isRetriable(error)) throw error;

      lastError = error;
      const delay = Math.pow(2, attempt) * 1500 + Math.random() * 500;
      console.warn(
        `  [embed] Attempt ${attempt + 1} failed (${error.message.slice(0, 60)}). ` +
        `Retrying in ${Math.round(delay)}ms...`
      );
      await new Promise((r) => setTimeout(r, delay));
    }
  }

  throw lastError ?? new Error('Embedding failed after retries.');
}

// ── Create Gemini client ──────────────────────────────────────────────────────

export function createGeminiClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({ apiKey });
}
