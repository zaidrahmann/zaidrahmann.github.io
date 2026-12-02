/**
 * POST /api/chat request lifecycle.
 *
 * Order: validate → predefined exact match → classify (existing
 * shouldBypassRetrieval) → consume the matching rate-limit policy → return a
 * predefined or directory answer, or run RAG.
 * Predefined and directory answers never construct a Gemini client and never
 * call retrieve or generate. Predefined prompts use the directory rate limit.
 */

import type { GoogleGenAI } from '@google/genai';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createGeminiClient } from './embeddings.ts';
import { retrieve } from './retrieval.ts';
import { generate } from './generation.ts';
import { contactFactsForPrompt } from './contact-intent.ts';
import { authoritativeFactsForPrompt } from './personal-facts.ts';
import { privateLifeGuard, questionForRetrieval } from './private-life.ts';
import { composeVisitorChat } from './visitor-response.ts';
import { predefinedSources, resolvePredefinedIntent, selectPredefinedVariant } from './predefined.ts';
import { validateChatRequest } from './validation.ts';
import { logError, logRequest, type RequestLog } from './logging.ts';
import type { RagConfig } from './config.ts';
import type { ChatResponse, ModelAnswer, RetrievalResult } from './types.ts';
import { classifyModelFailure, modelFailureMessage } from './model-failure.ts';
import {
  LLM_ALLOWANCE_MESSAGE,
  LLM_BACKEND_UNAVAILABLE_MESSAGE,
  LLM_GLOBAL_BUCKET_KEY,
  classifyChatRateLimitPolicy,
  consumePolicyRateLimit,
  createSupabaseRateLimitBackend,
  getVisitorKey,
  llmAllowanceHold,
  policyRateLimitHeaders,
  readRateLimitBuckets,
  type ChatRateLimitPolicy,
  type RateLimitBackend,
  type RateLimitBucketSnapshot,
} from './rate-limit.ts';

const CHAT_DEADLINE_MS = 45_000;

export function chatSecurityHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    'X-Frame-Options': 'DENY',
  };
}

export function chatErrorResponse(
  status: number,
  message: string,
  requestId: string,
  extraHeaders: Record<string, string> = {},
  resetsAt: string | null = null,
): Response {
  const body: { error: string; request_id: string; resets_at?: string } = {
    error: message,
    request_id: requestId,
  };
  if (resetsAt) body.resets_at = resetsAt;
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...chatSecurityHeaders(), ...extraHeaders },
  });
}

export interface HandleChatRequestInput {
  request: Request;
  requestId: string;
  config?: RagConfig;
  loadConfig?: () => RagConfig;
  supabase?: SupabaseClient;
  getSupabase?: (config: RagConfig) => SupabaseClient;
  now?: Date;
  startMs?: number;
  rateLimitBackend?: RateLimitBackend;
  retrieveFn?: typeof retrieve;
  generateFn?: typeof generate;
  createGeminiFn?: (apiKey: string) => GoogleGenAI;
  logRequestFn?: (entry: RequestLog) => void;
  logErrorFn?: (requestId: string, category: string, message: string) => void;
  /** Injectable source of randomness for predefined variant selection. */
  random?: () => number;
}

function jsonChat(body: ChatResponse, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { ...chatSecurityHeaders(), ...extraHeaders },
  });
}

export async function handleChatRequest(input: HandleChatRequestInput): Promise<Response> {
  const requestId = input.requestId;
  const startMs = input.startMs ?? Date.now();
  const writeLog = input.logRequestFn ?? logRequest;
  const writeError = input.logErrorFn ?? logError;

  const deadlineController = new AbortController();
  const deadlineTimer = setTimeout(() => deadlineController.abort(), CHAT_DEADLINE_MS);
  const chatSignal = deadlineController.signal;

  try {
    return await runChat(input, requestId, startMs, chatSignal, writeLog, writeError);
  } finally {
    clearTimeout(deadlineTimer);
  }
}

async function runChat(
  input: HandleChatRequestInput,
  requestId: string,
  startMs: number,
  chatSignal: AbortSignal,
  writeLog: (entry: RequestLog) => void,
  writeError: (requestId: string, category: string, message: string) => void,
): Promise<Response> {
  const contentType = input.request.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    return chatErrorResponse(415, 'Content-Type must be application/json.', requestId);
  }

  let body: unknown;
  try {
    body = await input.request.json();
  } catch {
    return chatErrorResponse(400, 'Invalid JSON body.', requestId);
  }

  const validation = validateChatRequest(body);
  if (!validation.valid || !validation.question) {
    return chatErrorResponse(400, validation.error ?? 'Invalid request.', requestId);
  }

  const question = validation.question;
  const categoryFilter = validation.category;

  let config: RagConfig;
  try {
    config = input.config ?? input.loadConfig!();
  } catch (err) {
    writeError(requestId, 'internal', (err as Error).message);
    return chatErrorResponse(503, 'Service is not configured. Please try again later.', requestId);
  }

  let supabase: SupabaseClient;
  try {
    supabase = input.supabase ?? input.getSupabase!(config);
  } catch (err) {
    writeError(requestId, 'internal', (err as Error).message);
    return chatErrorResponse(503, 'The assistant could not start. Please try again later.', requestId);
  }

  const predefined = resolvePredefinedIntent(question, validation.intent);
  const policy = predefined ? 'directory' : classifyChatRateLimitPolicy(question);
  const requestCategory: RequestLog['requestCategory'] = predefined ? 'predefined' : policy;
  const visitorKey = getVisitorKey(input.request, config.rateLimitSecret);
  const backend = input.rateLimitBackend ?? createSupabaseRateLimitBackend(supabase);
  const now = input.now ?? new Date();

  const rateLimit = await consumePolicyRateLimit({
    backend,
    policy,
    visitorKey,
    config,
    nowMs: now.getTime(),
    onRpcError: (message) => {
      console.error(`[rate-limit] RPC error: ${message}`);
    },
  });

  if (!rateLimit.allowed) {
    if (rateLimit.reason === 'backend_unavailable') {
      // Rate-limit backend is unreachable: fail closed for LLM traffic.
      // Return 503 without calling retrieve or generate.
      writeLog({
        requestId,
        requestCategory,
        rateLimitPolicy: policy,
        rateLimitEvent: 'backend_unavailable',
        retrievalInvoked: false,
        generationInvoked: false,
        modelInvoked: false,
        modelProvider: 'none',
        httpStatus: 503,
      });
      return chatErrorResponse(
        503,
        rateLimit.message ?? LLM_BACKEND_UNAVAILABLE_MESSAGE,
        requestId,
      );
    }
    // Quota denial: visitor or global allowance exhausted.
    writeLog({
      requestId,
      requestCategory,
      rateLimitPolicy: policy,
      rateLimitEvent: rateLimit.reason ?? 'rate_limited',
      retrievalInvoked: false,
      generationInvoked: false,
      modelInvoked: false,
      modelProvider: 'none',
      httpStatus: 429,
    });
    return chatErrorResponse(
      429,
      rateLimit.message ?? LLM_ALLOWANCE_MESSAGE,
      requestId,
      policyRateLimitHeaders(rateLimit),
      rateLimit.resetsAt,
    );
  }

  const rateHeaders = policyRateLimitHeaders(rateLimit);

  if (predefined) {
    const variant = selectPredefinedVariant(predefined, validation.seen, input.random);
    writeLog({
      requestId,
      requestCategory: 'predefined',
      rateLimitPolicy: 'directory',
      rateLimitEvent: rateLimit.failOpen ? 'rpc_error_fail_open' : undefined,
      durationMs: Date.now() - startMs,
      retrievalDurationMs: 0,
      generationDurationMs: 0,
      chunkCount: 0,
      retrievalInvoked: false,
      generationInvoked: false,
      modelInvoked: false,
      modelProvider: 'none',
      abstained: false,
      httpStatus: 200,
    });
    const response: ChatResponse = {
      answer: variant.text,
      sources: predefinedSources(predefined),
      insufficient_context: false,
      request_id: requestId,
      variant_id: variant.id,
    };
    return jsonChat(response, rateHeaders);
  }

  if (policy === 'directory') {
    const direct = composeVisitorChat({ question, now });
    writeLog({
      requestId,
      requestCategory: 'directory',
      rateLimitPolicy: 'directory',
      rateLimitEvent: rateLimit.failOpen ? 'rpc_error_fail_open' : undefined,
      durationMs: Date.now() - startMs,
      retrievalDurationMs: 0,
      generationDurationMs: 0,
      chunkCount: 0,
      retrievalInvoked: false,
      generationInvoked: false,
      modelInvoked: false,
      modelProvider: 'none',
      abstained: direct.insufficient_context,
      httpStatus: 200,
    });
    const response: ChatResponse = {
      answer: direct.answer,
      sources: direct.sources,
      insufficient_context: direct.insufficient_context,
      request_id: requestId,
    };
    return jsonChat(response, rateHeaders);
  }

  return runLlmPipeline({
    input,
    config,
    supabase,
    question,
    categoryFilter,
    now,
    requestId,
    startMs,
    chatSignal,
    rateHeaders,
    policy,
    failOpen: rateLimit.failOpen,
    writeLog,
    writeError,
  });
}

async function runLlmPipeline(opts: {
  input: HandleChatRequestInput;
  config: RagConfig;
  supabase: SupabaseClient;
  question: string;
  categoryFilter?: string;
  now: Date;
  requestId: string;
  startMs: number;
  chatSignal: AbortSignal;
  rateHeaders: Record<string, string>;
  policy: ChatRateLimitPolicy;
  failOpen: boolean;
  writeLog: (entry: RequestLog) => void;
  writeError: (requestId: string, category: string, message: string) => void;
}): Promise<Response> {
  const {
    input,
    config,
    supabase,
    question,
    categoryFilter,
    now,
    requestId,
    startMs,
    chatSignal,
    rateHeaders,
    policy,
    failOpen,
    writeLog,
    writeError,
  } = opts;

  let gemini: GoogleGenAI;
  try {
    const create = input.createGeminiFn ?? createGeminiClient;
    gemini = create(config.geminiApiKey);
  } catch (err) {
    writeError(requestId, 'internal', (err as Error).message);
    return chatErrorResponse(503, 'The assistant could not start. Please try again later.', requestId);
  }

  const asked = questionForRetrieval(question);
  const retrieveFn = input.retrieveFn ?? retrieve;
  const generateFn = input.generateFn ?? generate;

  const retrievalStart = Date.now();
  let retrievalResult: RetrievalResult;
  try {
    retrievalResult = await retrieveFn(supabase, gemini, config, asked, categoryFilter, chatSignal);
  } catch (err) {
    const kind = classifyModelFailure(err);
    writeError(
      requestId,
      kind === 'timeout' ? 'timeout' : 'retrieval',
      err instanceof Error ? err.message : 'retrieval failed',
    );
    return chatErrorResponse(503, modelFailureMessage(kind, 'retrieval'), requestId);
  }
  const retrievalDurationMs = Date.now() - retrievalStart;

  const generationStart = Date.now();
  let modelAnswer: ModelAnswer;
  try {
    const facts = [authoritativeFactsForPrompt(asked, now), contactFactsForPrompt(asked), privateLifeGuard(question)]
      .filter((part): part is string => Boolean(part))
      .join('\n\n');
    modelAnswer = await generateFn(
      gemini,
      config,
      asked,
      retrievalResult,
      chatSignal,
      facts.length > 0 ? facts : null,
    );
  } catch (err) {
    const kind = classifyModelFailure(err);
    writeError(
      requestId,
      kind === 'timeout' ? 'timeout' : 'generation',
      err instanceof Error ? err.message : 'generation failed',
    );
    return chatErrorResponse(503, modelFailureMessage(kind, 'generation'), requestId);
  }
  const generationDurationMs = Date.now() - generationStart;

  const visitor = composeVisitorChat({
    question,
    now,
    retrieval: retrievalResult,
    model: modelAnswer,
  });

  const modelInvoked = true;
  const modelProvider = modelInvoked
    ? config.sonnetEndpoints.length > 0
      ? 'sonnet'
      : 'gemini'
    : 'none';

  writeLog({
    requestId,
    requestCategory: 'llm',
    rateLimitPolicy: policy,
    rateLimitEvent: failOpen ? 'rpc_error_fail_open' : undefined,
    durationMs: Date.now() - startMs,
    retrievalDurationMs,
    generationDurationMs,
    chunkCount: retrievalResult.chunks.length,
    retrievalInvoked: true,
    generationInvoked: true,
    modelInvoked,
    modelProvider,
    abstained: visitor.insufficient_context,
    httpStatus: 200,
  });

  const response: ChatResponse = {
    answer: visitor.answer,
    sources: visitor.sources,
    insufficient_context: visitor.insufficient_context,
    request_id: requestId,
  };
  return jsonChat(response, rateHeaders);
}

export interface HandleChatStatusInput {
  request: Request;
  requestId: string;
  config?: RagConfig;
  loadConfig?: () => RagConfig;
  supabase?: SupabaseClient;
  getSupabase?: (config: RagConfig) => SupabaseClient;
  now?: Date;
  readBuckets?: (keys: readonly string[]) => Promise<RateLimitBucketSnapshot[]> | RateLimitBucketSnapshot[];
}

/**
 * Current LLM allowance for this visitor. Reads bucket rows and does not
 * increment them. A read failure leaves the composer usable; POST still enforces.
 */
export async function handleChatStatus(input: HandleChatStatusInput): Promise<Response> {
  const requestId = input.requestId;
  let config: RagConfig;
  try {
    config = input.config ?? input.loadConfig!();
  } catch (err) {
    console.error(`[rate-limit] status config error: ${(err as Error).message}`);
    return chatErrorResponse(503, 'Service is not configured. Please try again later.', requestId);
  }

  const now = input.now ?? new Date();
  const visitorKey = getVisitorKey(input.request, config.rateLimitSecret);
  const keys = [visitorKey, LLM_GLOBAL_BUCKET_KEY];

  let rows: RateLimitBucketSnapshot[];
  try {
    if (input.readBuckets) {
      rows = await input.readBuckets(keys);
    } else {
      const supabase = input.supabase ?? input.getSupabase!(config);
      rows = await readRateLimitBuckets(supabase, keys);
    }
  } catch (err) {
    console.error(`[rate-limit] status read failed: ${(err as Error).message}`);
    return new Response(JSON.stringify({ limited: false }), {
      status: 200,
      headers: chatSecurityHeaders(),
    });
  }

  const hold = llmAllowanceHold(now.getTime(), rows, visitorKey, {
    visitorMax: config.rateLimitMaxRequests,
    visitorWindowSeconds: config.rateLimitWindowSeconds,
    globalMax: config.globalRateLimitMaxRequests,
    globalWindowSeconds: config.globalRateLimitWindowSeconds,
  });

  if (!hold) {
    return new Response(JSON.stringify({ limited: false }), {
      status: 200,
      headers: chatSecurityHeaders(),
    });
  }

  return new Response(
    JSON.stringify({
      limited: true,
      error: LLM_ALLOWANCE_MESSAGE,
      resets_at: hold.resetsAt,
    }),
    {
      status: 200,
      headers: {
        ...chatSecurityHeaders(),
        'Retry-After': String(hold.retryAfterSeconds),
      },
    },
  );
}
