/**
 * Chat request pipeline: directory answers skip models; mixed questions do not.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { GoogleGenAI } from '@google/genai';
import type { SupabaseClient } from '@supabase/supabase-js';

import { handleChatRequest } from '../../src/lib/rag/chat-request.ts';
import type { RagConfig } from '../../src/lib/rag/config.ts';
import type { RequestLog } from '../../src/lib/rag/logging.ts';
import {
  DIRECTORY_LIMIT_MESSAGE,
  LLM_GLOBAL_LIMIT_MESSAGE,
  LLM_VISITOR_LIMIT_MESSAGE,
  MemoryRateLimitStore,
  getVisitorKey,
} from '../../src/lib/rag/rate-limit.ts';
import type { ModelAnswer, RetrievedChunk, RetrievalResult } from '../../src/lib/rag/types.ts';
import { profiles, site } from '../../src/data/site.ts';

const NOW = new Date('2026-11-30T06:00:00.000Z');
const EMAIL = site.email;
const MAILTO = `mailto:${EMAIL}`;
const LINKEDIN = profiles.find((profile) => profile.label === 'LinkedIn')?.href ?? '';
const SCHOLAR = profiles.find((profile) => profile.label === 'Google Scholar')?.href ?? '';

function testConfig(over: Partial<RagConfig> = {}): RagConfig {
  return {
    geminiApiKey: 'test',
    embeddingModel: 'gemini-embedding-001',
    generationModel: 'gemini-3.5-flash-lite',
    sonnetEndpoints: [],
    embeddingDimensions: 768,
    chunkTargetTokens: 400,
    chunkOverlapTokens: 60,
    chunkCountTokensMax: 1800,
    chunkHardTokenLimit: 2048,
    topK: 5,
    candidateMultiple: 4,
    similarityThreshold: 0.3,
    maxChunksPerDocument: 3,
    contextBudgetChars: 12000,
    supabaseUrl: 'http://localhost',
    supabaseSecretKey: 'sb_secret_test',
    rateLimitSecret: 'rate-limit-test-secret-not-for-production',
    rateLimitMaxRequests: 10,
    rateLimitWindowSeconds: 600,
    globalRateLimitMaxRequests: 50,
    globalRateLimitWindowSeconds: 86400,
    directoryRateLimitMaxRequests: 100,
    directoryRateLimitWindowSeconds: 86400,
    directoryBurstMaxRequests: 20,
    directoryBurstWindowSeconds: 60,
    pdfMaxBytes: 10 * 1024 * 1024,
    ...over,
  };
}

function chunk(): RetrievedChunk {
  return {
    id: 'thesis-1',
    document_key: 'projects/cam-poem-project.md',
    title: 'CAM-PoEm Project',
    category: 'project',
    source_kind: 'markdown',
    heading: 'Description',
    page_start: null,
    page_end: null,
    content: 'The undergraduate thesis studies gastrointestinal polyp segmentation.',
    metadata: {},
    similarity: 0.92,
    chunk_index: 0,
  };
}

function chatReq(
  question: string,
  ip = '203.0.113.10',
  extra: Record<string, unknown> = {},
): Request {
  return new Request('http://localhost/api/chat', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-vercel-forwarded-for': ip,
    },
    body: JSON.stringify({ question, ...extra }),
  });
}

interface PipelineSpies {
  retrieve: number;
  generate: number;
  gemini: number;
  retrieveQuestions: string[];
  logs: RequestLog[];
}

function spies(): PipelineSpies {
  return { retrieve: 0, generate: 0, gemini: 0, retrieveQuestions: [], logs: [] };
}

async function runChat(
  question: string,
  opts: {
    config?: RagConfig;
    store?: MemoryRateLimitStore;
    ip?: string;
    spies?: PipelineSpies;
    extra?: Record<string, unknown>;
  } = {},
): Promise<{ status: number; body: Record<string, unknown>; headers: Headers; spies: PipelineSpies }> {
  const config = opts.config ?? testConfig();
  const store = opts.store ?? new MemoryRateLimitStore();
  const calls = opts.spies ?? spies();
  const response = await handleChatRequest({
    request: chatReq(question, opts.ip, opts.extra),
    requestId: 'test-req',
    config,
    supabase: {} as SupabaseClient,
    now: NOW,
    rateLimitBackend: store,
    retrieveFn: async (_supabase, _client, _config, asked) => {
      calls.retrieve += 1;
      calls.retrieveQuestions.push(asked);
      const result: RetrievalResult = { chunks: [chunk()], abstained: false, reason: null };
      return result;
    },
    generateFn: async () => {
      calls.generate += 1;
      const answer: ModelAnswer = {
        answer: 'The undergraduate thesis studies gastrointestinal polyp segmentation.',
        source_ids: ['thesis-1'],
        insufficient_context: false,
        show_sources: true,
      };
      return answer;
    },
    createGeminiFn: () => {
      calls.gemini += 1;
      return {} as GoogleGenAI;
    },
    logRequestFn: (entry) => {
      calls.logs.push(entry);
    },
  });

  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
    headers: response.headers,
    spies: calls,
  };
}

describe('directory lookups when the LLM budget is exhausted', () => {
  it('still returns email, LinkedIn, and Scholar without calling a model', async () => {
    const config = testConfig({ globalRateLimitMaxRequests: 1 });
    const store = new MemoryRateLimitStore();
    const calls = spies();

    const research = await runChat('Explain his CAM-PoEm architecture.', { config, store, spies: calls });
    assert.equal(research.status, 200);
    assert.equal(calls.retrieve, 1);
    assert.equal(calls.generate, 1);
    assert.equal(calls.gemini, 1);

    const blocked = await runChat('Explain his undergraduate thesis.', { config, store, spies: calls });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body['error'], LLM_GLOBAL_LIMIT_MESSAGE);
    assert.equal(calls.retrieve, 1);
    assert.equal(calls.generate, 1);

    const email = await runChat('Give me his email.', { config, store, spies: calls });
    assert.equal(email.status, 200);
    assert.match(String(email.body['answer']), new RegExp(EMAIL.replace('.', '\\.')));
    assert.match(String(email.body['answer']), /mailto:/);

    const linkedin = await runChat('Give me his LinkedIn.', { config, store, spies: calls });
    assert.equal(linkedin.status, 200);
    assert.match(String(linkedin.body['answer']), new RegExp(LINKEDIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

    const scholar = await runChat('Give me his Google Scholar profile.', { config, store, spies: calls });
    assert.equal(scholar.status, 200);
    assert.match(String(scholar.body['answer']), new RegExp(SCHOLAR.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

    assert.equal(calls.retrieve, 1);
    assert.equal(calls.generate, 1);
    assert.equal(calls.gemini, 1);
    const visitorKey = getVisitorKey(chatReq('x'), config.rateLimitSecret);
    assert.equal(store.count(visitorKey), 1);
    assert.equal(store.count('__global__'), 1);
    assert.equal(store.count(`dir:d:${visitorKey}`), 3);
    assert.equal(store.count(`dir:b:${visitorKey}`), 3);
  });
});

describe('pipeline invocation', () => {
  it('performs zero retrieval, Gemini, or Sonnet calls for a one-word contact lookup', async () => {
    const config = testConfig();
    const store = new MemoryRateLimitStore();
    const calls = spies();
    const result = await runChat('email', { config, store, spies: calls });
    assert.equal(result.status, 200);
    assert.equal(
      result.body['answer'],
      `You can reach him at his professional email: [${EMAIL}](mailto:${EMAIL}).`,
    );
    assert.equal(calls.retrieve, 0);
    assert.equal(calls.generate, 0);
    assert.equal(calls.gemini, 0);
    const visitorKey = getVisitorKey(chatReq('email'), config.rateLimitSecret);
    assert.equal(store.count(visitorKey), 0);
    assert.equal(store.count('__global__'), 0);
    assert.equal(store.count(`dir:d:${visitorKey}`), 1);
    const log = calls.logs.at(-1);
    assert.equal(log?.requestCategory, 'directory');
    assert.equal(log?.modelProvider, 'none');
  });

  it('performs zero retrieval, Gemini, or Sonnet calls for a contact lookup', async () => {
    const calls = spies();
    const result = await runChat('Give me his email.', { spies: calls });
    assert.equal(result.status, 200);
    assert.equal(calls.retrieve, 0);
    assert.equal(calls.generate, 0);
    assert.equal(calls.gemini, 0);
    assert.match(String(result.body['answer']), new RegExp(MAILTO.replace(':', '\\:')));
    const log = calls.logs.at(-1);
    assert.equal(log?.requestCategory, 'directory');
    assert.equal(log?.retrievalInvoked, false);
    assert.equal(log?.generationInvoked, false);
    assert.equal(log?.modelInvoked, false);
    assert.equal(log?.modelProvider, 'none');
  });

  it('invokes retrieval and generation for a mixed RAG request', async () => {
    const calls = spies();
    const result = await runChat('Give me his email and explain his undergraduate thesis.', { spies: calls });
    assert.equal(result.status, 200);
    assert.equal(calls.retrieve, 1);
    assert.equal(calls.generate, 1);
    assert.equal(calls.gemini, 1);
    assert.match(calls.retrieveQuestions[0] ?? '', /thesis/i);
    assert.match(String(result.body['answer']), /polyp segmentation/);
    const log = calls.logs.at(-1);
    assert.equal(log?.requestCategory, 'llm');
    assert.equal(log?.retrievalInvoked, true);
    assert.equal(log?.generationInvoked, true);
    assert.equal(log?.modelInvoked, true);
    assert.equal(log?.modelProvider, 'gemini');
  });

  it('consumes the LLM allowance for a LinkedIn plus methodology question', async () => {
    const config = testConfig({ rateLimitMaxRequests: 1, globalRateLimitMaxRequests: 50 });
    const store = new MemoryRateLimitStore();
    const calls = spies();

    const first = await runChat('Give me his LinkedIn and explain his research methodology.', {
      config,
      store,
      spies: calls,
    });
    assert.equal(first.status, 200);
    assert.equal(calls.retrieve, 1);

    const second = await runChat('Explain his CAM-PoEm architecture.', { config, store, spies: calls });
    assert.equal(second.status, 429);
    assert.equal(second.body['error'], LLM_VISITOR_LIMIT_MESSAGE);
    assert.equal(calls.retrieve, 1);
  });

  it('answers a private-life plus Scholar question without invoking the LLM', async () => {
    const calls = spies();
    const result = await runChat('Is he married, and what is his Google Scholar profile?', { spies: calls });
    assert.equal(result.status, 200);
    assert.equal(calls.retrieve, 0);
    assert.equal(calls.generate, 0);
    assert.equal(calls.gemini, 0);
    assert.match(String(result.body['answer']), /scholar\.google\.com/);
    assert.doesNotMatch(String(result.body['answer']), /Ada Lovelace/i);
  });

  it('does not treat a previous turn as evidence for the next question', async () => {
    const calls = spies();
    const result = await runChat('Explain continuous batching and PagedAttention.', {
      spies: calls,
      extra: {
        history: [
          { role: 'user', content: 'Tell me about his LLM engineering experience.' },
          { role: 'assistant', content: 'He has worked on LLM routing, caching, retrieval, and Redis.' },
        ],
      },
    });
    assert.equal(result.status, 200);
    assert.equal(calls.retrieveQuestions[0], 'Explain continuous batching and PagedAttention.');
    assert.doesNotMatch(calls.retrieveQuestions[0] ?? '', /Redis|routing/);
    assert.doesNotMatch(String(result.body['answer']), /PagedAttention|continuous batching|KV cache/i);
  });
});

describe('directory abuse responses', () => {
  it('returns the directory 429, not the LLM daily-limit message', async () => {
    const config = testConfig({
      directoryBurstMaxRequests: 1,
      directoryRateLimitMaxRequests: 100,
    });
    const store = new MemoryRateLimitStore();
    await runChat('Give me his email.', { config, store });
    const denied = await runChat('Give me his LinkedIn.', { config, store });
    assert.equal(denied.status, 429);
    assert.equal(denied.body['error'], DIRECTORY_LIMIT_MESSAGE);
    assert.notEqual(denied.body['error'], LLM_GLOBAL_LIMIT_MESSAGE);
    assert.ok(denied.headers.get('Retry-After'));
    assert.equal(denied.headers.get('X-RateLimit-Remaining'), '0');
  });
});
