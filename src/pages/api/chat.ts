/**
 * POST /api/chat
 *
 * Server-rendered Astro API endpoint for the RAG chatbot.
 * This is the ONLY page that renders on-demand. All other portfolio pages
 * remain statically prerendered.
 *
 * Security:
 *   - API keys are read from process.env inside the request (never at build).
 *   - Supabase secret key never reaches the browser.
 *   - Visitor IP is taken from x-vercel-forwarded-for (Vercel-trusted header).
 *   - IP is hashed server-side before storage.
 *   - Internal errors are logged but never exposed in responses.
 */

export const prerender = false;

import type { APIRoute } from 'astro';
import { createHash } from 'node:crypto';
import { getRagConfig } from '../../lib/rag/config.ts';
import { getSupabaseClient } from '../../lib/supabase/client.ts';
import { createGeminiClient } from '../../lib/rag/embeddings.ts';
import { retrieve, buildSourceReferences } from '../../lib/rag/retrieval.ts';
import { generate } from '../../lib/rag/generation.ts';
import { validateChatRequest } from '../../lib/rag/validation.ts';
import {
  createRequestId,
  logRequest,
  logError,
} from '../../lib/rag/logging.ts';
import type { ChatResponse } from '../../lib/rag/types.ts';

// ── Security headers ──────────────────────────────────────────────────────────

function secureHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    'X-Frame-Options': 'DENY',
  };
}

function errorResponse(status: number, message: string, requestId: string): Response {
  return new Response(
    JSON.stringify({ error: message, request_id: requestId }),
    { status, headers: secureHeaders() }
  );
}

// ── Visitor key ───────────────────────────────────────────────────────────────

function getVisitorKey(request: Request, secret: string): string {
  // Use only x-vercel-forwarded-for (Vercel's trusted header).
  // Raw IP is never stored. If the header is absent (local dev), use 'untrusted'.
  const ip = request.headers.get('x-vercel-forwarded-for')?.trim() ?? 'untrusted';
  // Basic IP format check: allow IPv4, IPv6, and 'untrusted'
  const safeIp = /^[\d.:a-fA-F]+$/.test(ip) ? ip : 'untrusted';
  return createHash('sha256')
    .update(secret + ':' + safeIp)
    .digest('hex');
}

// ── Rate limit check ──────────────────────────────────────────────────────────

type RateLimitRow = {
  allowed: boolean;
  reason: string | null;
  visitor_remaining: number;
  global_remaining: number;
};

async function checkRateLimit(
  supabase: ReturnType<typeof getSupabaseClient>,
  visitorKey: string,
  config: ReturnType<typeof getRagConfig>
): Promise<{ allowed: boolean; reason: string | null }> {
  const { data, error } = await supabase.rpc('consume_rate_limit', {
    p_visitor_key: visitorKey,
    p_visitor_max: config.rateLimitMaxRequests,
    p_visitor_window_seconds: config.rateLimitWindowSeconds,
    p_global_max: config.globalRateLimitMaxRequests,
    p_global_window_seconds: config.globalRateLimitWindowSeconds,
  });

  if (error) {
    // Rate limit check failure — allow request but log the error
    console.error(`[rate-limit] RPC error: ${error.message}`);
    return { allowed: true, reason: null };
  }

  const row = (data as RateLimitRow[] | null)?.[0];
  if (!row) return { allowed: true, reason: null };

  return { allowed: row.allowed, reason: row.reason ?? null };
}

// ── Main handler ──────────────────────────────────────────────────────────────

// 45-second hard deadline for the entire chat request lifecycle.
// The generation step already has its own 25 s timeout; this outer deadline
// guards against slow retrieval + slow generation together.
const CHAT_DEADLINE_MS = 45_000;

export const POST: APIRoute = async ({ request }) => {
  const requestId = createRequestId();
  const startMs = Date.now();

  // Application-level deadline — fires after 45 s regardless of step.
  const deadlineController = new AbortController();
  const deadlineTimer = setTimeout(() => deadlineController.abort(), CHAT_DEADLINE_MS);
  const chatSignal = deadlineController.signal;

  // ── Method and content-type check ────────────────────────────────────────
  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    return errorResponse(415, 'Content-Type must be application/json.', requestId);
  }

  // ── Parse and validate request body ──────────────────────────────────────
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse(400, 'Invalid JSON body.', requestId);
  }

  const validation = validateChatRequest(body);
  if (!validation.valid || !validation.question) {
    return errorResponse(400, validation.error ?? 'Invalid request.', requestId);
  }

  const question = validation.question;
  const categoryFilter = validation.category;

  // ── Load config (reads process.env) ──────────────────────────────────────
  let config: ReturnType<typeof getRagConfig>;
  try {
    config = getRagConfig();
  } catch (err) {
    logError(requestId, 'internal', (err as Error).message);
    return errorResponse(503, 'Service is not configured. Please try again later.', requestId);
  }

  let supabase: ReturnType<typeof getSupabaseClient>;
  let gemini: ReturnType<typeof createGeminiClient>;
  try {
    supabase = getSupabaseClient(config);
    gemini = createGeminiClient(config.geminiApiKey);
  } catch (err) {
    logError(requestId, 'internal', (err as Error).message);
    return errorResponse(503, 'The assistant could not start. Please try again later.', requestId);
  }

  // ── Rate limiting ─────────────────────────────────────────────────────────
  const visitorKey = getVisitorKey(request, config.rateLimitSecret);
  let rateLimitResult: Awaited<ReturnType<typeof checkRateLimit>>;
  try {
    rateLimitResult = await checkRateLimit(supabase, visitorKey, config);
  } catch (err) {
    logError(requestId, 'database', (err as Error).message);
    return errorResponse(503, 'Unable to reach the knowledge base. Please try again.', requestId);
  }

  if (!rateLimitResult.allowed) {
    logRequest({
      requestId,
      rateLimitEvent: rateLimitResult.reason ?? 'rate_limited',
      httpStatus: 429,
    });

    const userMessage =
      rateLimitResult.reason === 'global_budget_exceeded'
        ? 'The assistant has reached its daily usage limit. Please try again tomorrow.'
        : 'Too many requests. Please wait a moment and try again.';

    return errorResponse(429, userMessage, requestId);
  }

  // ── Retrieval ─────────────────────────────────────────────────────────────
  const retrievalStart = Date.now();
  let retrievalResult: Awaited<ReturnType<typeof retrieve>>;

  try {
    retrievalResult = await retrieve(supabase, gemini, config, question, categoryFilter, chatSignal);
  } catch (err) {
    const msg = (err as Error).message;
    logError(requestId, 'retrieval', msg);
    return errorResponse(503, 'Unable to search the knowledge base. Please try again.', requestId);
  }

  const retrievalDurationMs = Date.now() - retrievalStart;

  // ── Generation ────────────────────────────────────────────────────────────
  const generationStart = Date.now();
  let modelAnswer: Awaited<ReturnType<typeof generate>>;

  try {
    modelAnswer = await generate(gemini, config, question, retrievalResult, chatSignal);
  } catch (err) {
    const msg = (err as Error).message;
    const isQuota =
      msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED') || msg.includes('quota');
    const isTimeout = msg.includes('abort') || msg.includes('timeout');

    logError(requestId, isQuota ? 'generation' : isTimeout ? 'timeout' : 'generation', msg);

    const userMessage = isQuota
      ? 'The AI service is temporarily unavailable due to usage limits. Please try again later.'
      : isTimeout
      ? 'The request timed out. Please try a shorter or simpler question.'
      : 'Unable to generate an answer. Please try again.';

    return errorResponse(503, userMessage, requestId);
  }

  const generationDurationMs = Date.now() - generationStart;

  // Clear the deadline timer — we finished within the budget.
  clearTimeout(deadlineTimer);

  // ── Build source references ───────────────────────────────────────────────
  const sources = buildSourceReferences(
    retrievalResult.chunks,
    modelAnswer.source_ids
  );

  // ── Log ───────────────────────────────────────────────────────────────────
  logRequest({
    requestId,
    durationMs: Date.now() - startMs,
    retrievalDurationMs,
    generationDurationMs,
    chunkCount: retrievalResult.chunks.length,
    abstained: modelAnswer.insufficient_context,
    httpStatus: 200,
  });

  // ── Response ──────────────────────────────────────────────────────────────
  const response: ChatResponse = {
    answer: modelAnswer.answer,
    sources,
    insufficient_context: modelAnswer.insufficient_context,
    request_id: requestId,
  };

  return new Response(JSON.stringify(response), {
    status: 200,
    headers: secureHeaders(),
  });
};

// ── Reject non-POST methods ───────────────────────────────────────────────────

export const GET: APIRoute = () =>
  new Response(JSON.stringify({ error: 'Method not allowed.' }), {
    status: 405,
    headers: { ...secureHeaders(), Allow: 'POST' },
  });
