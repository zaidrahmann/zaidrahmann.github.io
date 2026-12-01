/**
 * Independent LLM and directory rate-limit policies.
 * Counters are in-memory here; the SQL function is a lock-step port.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  DEFAULT_GLOBAL_RATE_LIMIT_MAX_REQUESTS,
  DEFAULT_GLOBAL_RATE_LIMIT_WINDOW_SECONDS,
  type RagConfig,
} from '../../src/lib/rag/config.ts';
import {
  DIRECTORY_BURST_PREFIX,
  DIRECTORY_DAILY_PREFIX,
  DIRECTORY_LIMIT_MESSAGE,
  LLM_ALLOWANCE_MESSAGE,
  LLM_BACKEND_UNAVAILABLE_MESSAGE,
  LLM_GLOBAL_BUCKET_KEY,
  LLM_GLOBAL_LIMIT_MESSAGE,
  LLM_VISITOR_LIMIT_MESSAGE,
  MemoryRateLimitStore,
  classifyChatRateLimitPolicy,
  consumePolicyRateLimit,
  createSupabaseRateLimitBackend,
  getVisitorKey,
  llmAllowanceHold,
  policyBucketKeys,
  policyRateLimitHeaders,
  type RateLimitBackend,
} from '../../src/lib/rag/rate-limit.ts';

const NOW = new Date('2026-11-30T06:00:00.000Z');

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

function visitorRequest(ip: string, spoof?: string): Request {
  const headers = new Headers({ 'content-type': 'application/json' });
  headers.set('x-vercel-forwarded-for', ip);
  if (spoof) headers.set('x-forwarded-for', spoof);
  return new Request('http://localhost/api/chat', { method: 'POST', headers });
}

async function take(
  store: MemoryRateLimitStore,
  policy: 'directory' | 'llm',
  visitorKey: string,
  config: RagConfig,
  nowMs = NOW.getTime(),
) {
  return consumePolicyRateLimit({ backend: store, policy, visitorKey, config, nowMs });
}

describe('shared allowance defaults', () => {
  it('uses 100 requests in a fixed 24-hour window', () => {
    assert.equal(DEFAULT_GLOBAL_RATE_LIMIT_MAX_REQUESTS, 100);
    assert.equal(DEFAULT_GLOBAL_RATE_LIMIT_WINDOW_SECONDS, 86400);
    assert.equal(LLM_GLOBAL_LIMIT_MESSAGE, LLM_ALLOWANCE_MESSAGE);
    assert.equal(LLM_VISITOR_LIMIT_MESSAGE, LLM_ALLOWANCE_MESSAGE);
    assert.doesNotMatch(LLM_ALLOWANCE_MESSAGE, /tomorrow|google|quota|daily/i);
  });
});

describe('chat rate-limit policy classification', () => {
  it('treats direct directory lookups as directory policy', () => {
    for (const question of [
      'Give me his email.',
      'Give me his LinkedIn.',
      'Give me his Google Scholar profile.',
      'Give me his GitHub.',
      'Give me his ORCID.',
      'Give me all his contact details.',
      'email',
      'linkedin',
      'github',
      'scholar',
      'CV',
    ]) {
      assert.equal(classifyChatRateLimitPolicy(question), 'directory', question);
    }
  });

  it('treats a private-life question plus a profile lookup as directory policy', () => {
    assert.equal(
      classifyChatRateLimitPolicy('Is he married, and what is his Google Scholar profile?'),
      'directory',
    );
  });

  it('treats mixed research questions as LLM policy', () => {
    for (const question of [
      'Give me his email and explain his undergraduate thesis.',
      'Give me his LinkedIn and explain his research methodology.',
      'Explain the research behind his Google Scholar publications.',
      'Explain his CAM-PoEm architecture.',
      'email and explain his thesis',
      'Explain email authentication.',
      'What is Google Scholar?',
    ]) {
      assert.equal(classifyChatRateLimitPolicy(question), 'llm', question);
    }
  });
});

describe('visitor key hashing', () => {
  const secret = 'rate-limit-test-secret-not-for-production';

  it('reads only x-vercel-forwarded-for', () => {
    const trusted = getVisitorKey(visitorRequest('203.0.113.10'), secret);
    const spoofed = getVisitorKey(visitorRequest('203.0.113.10', '198.51.100.9'), secret);
    assert.equal(trusted, spoofed);
  });

  it('does not trust x-forwarded-for when the Vercel header is missing', () => {
    const headers = new Headers({
      'content-type': 'application/json',
      'x-forwarded-for': '198.51.100.1',
    });
    const missing = getVisitorKey(new Request('http://localhost/api/chat', { headers }), secret);
    const untrusted = getVisitorKey(new Request('http://localhost/api/chat'), secret);
    assert.equal(missing, untrusted);
  });
});

describe('independent counters', () => {
  it('does not increment LLM counters for a directory consume', async () => {
    const config = testConfig();
    const store = new MemoryRateLimitStore();
    const visitorKey = getVisitorKey(visitorRequest('203.0.113.10'), config.rateLimitSecret);
    const keys = policyBucketKeys('directory', visitorKey);

    const result = await take(store, 'directory', visitorKey, config);
    assert.equal(result.allowed, true);
    assert.equal(store.count(keys.primaryKey), 1);
    assert.equal(store.count(keys.secondaryKey), 1);
    assert.equal(store.count(visitorKey), 0);
    assert.equal(store.count(LLM_GLOBAL_BUCKET_KEY), 0);
  });

  it('increments LLM visitor and global counters for an LLM consume', async () => {
    const config = testConfig();
    const store = new MemoryRateLimitStore();
    const visitorKey = getVisitorKey(visitorRequest('203.0.113.10'), config.rateLimitSecret);

    const result = await take(store, 'llm', visitorKey, config);
    assert.equal(result.allowed, true);
    assert.equal(store.count(visitorKey), 1);
    assert.equal(store.count(LLM_GLOBAL_BUCKET_KEY), 1);
    assert.equal(store.count(DIRECTORY_DAILY_PREFIX + visitorKey), 0);
    assert.equal(store.count(DIRECTORY_BURST_PREFIX + visitorKey), 0);
  });

  it('lets directory requests succeed when the LLM global budget is exhausted', async () => {
    const config = testConfig({ globalRateLimitMaxRequests: 1 });
    const store = new MemoryRateLimitStore();
    const visitorKey = getVisitorKey(visitorRequest('203.0.113.10'), config.rateLimitSecret);

    assert.equal((await take(store, 'llm', visitorKey, config)).allowed, true);
    const llmDenied = await take(store, 'llm', visitorKey, config);
    assert.equal(llmDenied.allowed, false);
    assert.equal(llmDenied.reason, 'global_budget_exceeded');
    assert.equal(llmDenied.message, LLM_GLOBAL_LIMIT_MESSAGE);
    assert.equal(store.count(LLM_GLOBAL_BUCKET_KEY), 1);

    const directory = await take(store, 'directory', visitorKey, config);
    assert.equal(directory.allowed, true);
    assert.equal(store.count(LLM_GLOBAL_BUCKET_KEY), 1);
    assert.equal(store.count(visitorKey), 1);
    assert.equal(store.count(DIRECTORY_DAILY_PREFIX + visitorKey), 1);
  });

  it('lets LLM requests succeed when the directory limit is exhausted', async () => {
    const config = testConfig({ directoryRateLimitMaxRequests: 1, directoryBurstMaxRequests: 20 });
    const store = new MemoryRateLimitStore();
    const visitorKey = getVisitorKey(visitorRequest('203.0.113.10'), config.rateLimitSecret);

    assert.equal((await take(store, 'directory', visitorKey, config)).allowed, true);
    const denied = await take(store, 'directory', visitorKey, config);
    assert.equal(denied.allowed, false);
    assert.equal(denied.reason, 'directory_daily');
    assert.equal(denied.message, DIRECTORY_LIMIT_MESSAGE);
    assert.equal(store.count(LLM_GLOBAL_BUCKET_KEY), 0);

    const llm = await take(store, 'llm', visitorKey, config);
    assert.equal(llm.allowed, true);
    assert.equal(store.count(LLM_GLOBAL_BUCKET_KEY), 1);
  });

  it('blocks a visitor after the LLM per-visitor allowance', async () => {
    const config = testConfig({
      rateLimitMaxRequests: 2,
      globalRateLimitMaxRequests: 50,
    });
    const store = new MemoryRateLimitStore();
    const visitorKey = getVisitorKey(visitorRequest('203.0.113.10'), config.rateLimitSecret);

    assert.equal((await take(store, 'llm', visitorKey, config)).allowed, true);
    assert.equal((await take(store, 'llm', visitorKey, config)).allowed, true);
    const denied = await take(store, 'llm', visitorKey, config);
    assert.equal(denied.allowed, false);
    assert.equal(denied.reason, 'visitor_rate_limit');
    assert.equal(denied.message, LLM_VISITOR_LIMIT_MESSAGE);
    assert.equal(store.count(visitorKey), 2);
    assert.equal(store.count(LLM_GLOBAL_BUCKET_KEY), 2);
  });

  it('enforces directory burst without touching the daily LLM budget', async () => {
    const config = testConfig({
      directoryBurstMaxRequests: 3,
      directoryRateLimitMaxRequests: 100,
    });
    const store = new MemoryRateLimitStore();
    const visitorKey = getVisitorKey(visitorRequest('203.0.113.10'), config.rateLimitSecret);

    for (let i = 0; i < 3; i += 1) {
      assert.equal((await take(store, 'directory', visitorKey, config)).allowed, true);
    }
    const denied = await take(store, 'directory', visitorKey, config);
    assert.equal(denied.allowed, false);
    assert.equal(denied.reason, 'directory_burst');
    assert.equal(denied.message, DIRECTORY_LIMIT_MESSAGE);
    assert.equal(store.count(DIRECTORY_BURST_PREFIX + visitorKey), 3);
    assert.equal(store.count(DIRECTORY_DAILY_PREFIX + visitorKey), 3);
    assert.equal(store.count(LLM_GLOBAL_BUCKET_KEY), 0);
    assert.ok(denied.retryAfterSeconds > 0);
    assert.equal(policyRateLimitHeaders(denied)['Retry-After'], String(denied.retryAfterSeconds));
  });

  it('does not count a rejected request as successful usage', async () => {
    const config = testConfig({ rateLimitMaxRequests: 1, globalRateLimitMaxRequests: 50 });
    const store = new MemoryRateLimitStore();
    const visitorKey = getVisitorKey(visitorRequest('203.0.113.10'), config.rateLimitSecret);

    assert.equal((await take(store, 'llm', visitorKey, config)).allowed, true);
    assert.equal((await take(store, 'llm', visitorKey, config)).allowed, false);
    assert.equal((await take(store, 'llm', visitorKey, config)).allowed, false);
    assert.equal(store.count(visitorKey), 1);
    assert.equal(store.count(LLM_GLOBAL_BUCKET_KEY), 1);
  });

  it('resets a window after it expires', async () => {
    const config = testConfig({
      directoryBurstMaxRequests: 1,
      directoryBurstWindowSeconds: 60,
      directoryRateLimitMaxRequests: 100,
    });
    const store = new MemoryRateLimitStore();
    const visitorKey = getVisitorKey(visitorRequest('203.0.113.10'), config.rateLimitSecret);
    const t0 = NOW.getTime();

    assert.equal((await take(store, 'directory', visitorKey, config, t0)).allowed, true);
    assert.equal((await take(store, 'directory', visitorKey, config, t0 + 1_000)).allowed, false);
    const after = await take(store, 'directory', visitorKey, config, t0 + 61_000);
    assert.equal(after.allowed, true);
    assert.equal(store.count(DIRECTORY_BURST_PREFIX + visitorKey), 1);
  });
});

describe('reset calculation', () => {
  it('sets Retry-After to the remaining fixed window, not a calendar day', async () => {
    const config = testConfig({ globalRateLimitMaxRequests: 1, globalRateLimitWindowSeconds: 86400 });
    const store = new MemoryRateLimitStore();
    const visitorKey = getVisitorKey(visitorRequest('203.0.113.10'), config.rateLimitSecret);
    const t0 = NOW.getTime();

    assert.equal((await take(store, 'llm', visitorKey, config, t0)).allowed, true);
    const denied = await take(store, 'llm', visitorKey, config, t0 + 60_000);
    const expected = Math.ceil((86_400_000 - 60_000) / 1000);
    assert.equal(denied.reason, 'global_budget_exceeded');
    assert.equal(denied.retryAfterSeconds, expected);
    assert.equal(denied.resetsAt, new Date(t0 + 60_000 + expected * 1000).toISOString());
    assert.equal(store.count(LLM_GLOBAL_BUCKET_KEY), 1);
    assert.equal((await take(store, 'llm', visitorKey, config, t0 + 60_000)).allowed, false);
    assert.equal(store.count(LLM_GLOBAL_BUCKET_KEY), 1);
  });

  it('keeps a second IP inside its own allowance when the first IP is blocked', async () => {
    const config = testConfig({ rateLimitMaxRequests: 1, globalRateLimitMaxRequests: 100 });
    const store = new MemoryRateLimitStore();
    const first = getVisitorKey(visitorRequest('203.0.113.10'), config.rateLimitSecret);
    const second = getVisitorKey(visitorRequest('203.0.113.20'), config.rateLimitSecret);

    assert.equal((await take(store, 'llm', first, config)).allowed, true);
    const denied = await take(store, 'llm', first, config);
    assert.equal(denied.reason, 'visitor_rate_limit');
    assert.equal(denied.message, LLM_VISITOR_LIMIT_MESSAGE);
    assert.equal((await take(store, 'llm', second, config)).allowed, true);
    assert.equal(store.count(first), 1);
    assert.equal(store.count(second), 1);
    assert.notEqual(first, second);
  });

  it('chooses the later end when the per-IP window and the shared window are both closed', () => {
    const store = new MemoryRateLimitStore();
    const visitorKey = 'visitor-hash';
    const t0 = NOW.getTime();
    store.setCount(visitorKey, 10, t0);
    store.setCount(LLM_GLOBAL_BUCKET_KEY, 100, t0);
    const before = store.count(LLM_GLOBAL_BUCKET_KEY);
    const hold = llmAllowanceHold(
      t0 + 1000,
      store.readBuckets([visitorKey, LLM_GLOBAL_BUCKET_KEY]),
      visitorKey,
      {
        visitorMax: 10,
        visitorWindowSeconds: 600,
        globalMax: 100,
        globalWindowSeconds: 86400,
      },
    );
    assert.equal(hold?.retryAfterSeconds, Math.ceil((86_400_000 - 1000) / 1000));
    assert.equal(store.count(LLM_GLOBAL_BUCKET_KEY), before);

    const expired = llmAllowanceHold(
      t0 + 86_400_000 + 1,
      store.readBuckets([visitorKey, LLM_GLOBAL_BUCKET_KEY]),
      visitorKey,
      {
        visitorMax: 10,
        visitorWindowSeconds: 600,
        globalMax: 100,
        globalWindowSeconds: 86400,
      },
    );
    assert.equal(expired, null);
  });
});

describe('concurrency', () => {
  it('does not let concurrent directory requests exceed the burst cap', async () => {
    const config = testConfig({
      directoryBurstMaxRequests: 5,
      directoryRateLimitMaxRequests: 100,
    });
    const store = new MemoryRateLimitStore();
    const visitorKey = getVisitorKey(visitorRequest('203.0.113.10'), config.rateLimitSecret);

    const results = await Promise.all(
      Array.from({ length: 20 }, () => take(store, 'directory', visitorKey, config)),
    );
    assert.equal(results.filter((row) => row.allowed).length, 5);
    assert.equal(results.filter((row) => !row.allowed).length, 15);
    assert.equal(store.count(DIRECTORY_BURST_PREFIX + visitorKey), 5);
    assert.equal(store.count(LLM_GLOBAL_BUCKET_KEY), 0);
  });

  it('does not let concurrent LLM requests exceed the visitor cap', async () => {
    const config = testConfig({
      rateLimitMaxRequests: 4,
      globalRateLimitMaxRequests: 50,
    });
    const store = new MemoryRateLimitStore();
    const visitorKey = getVisitorKey(visitorRequest('203.0.113.10'), config.rateLimitSecret);

    const results = await Promise.all(
      Array.from({ length: 16 }, () => take(store, 'llm', visitorKey, config)),
    );
    assert.equal(results.filter((row) => row.allowed).length, 4);
    assert.equal(results.filter((row) => !row.allowed).length, 12);
    assert.equal(store.count(visitorKey), 4);
    assert.equal(store.count(LLM_GLOBAL_BUCKET_KEY), 4);
  });
});

describe('supabase backend fallback', () => {
  it('falls back to consume_rate_limit for LLM traffic if the dual RPC is missing', async () => {
    const calls: string[] = [];
    const supabase = {
      rpc: async (name: string) => {
        calls.push(name);
        if (name === 'consume_dual_rate_limit') {
          return { data: null, error: { message: 'Could not find the function public.consume_dual_rate_limit' } };
        }
        return {
          data: [{
            allowed: true,
            reason: null,
            visitor_remaining: 9,
            global_remaining: 49,
          }],
          error: null,
        };
      },
    };
    const backend = createSupabaseRateLimitBackend(supabase as never);
    const row = await backend.consumeDual({
      primaryKey: 'visitor-hash',
      secondaryKey: LLM_GLOBAL_BUCKET_KEY,
      limits: {
        primaryMax: 10,
        primaryWindowSeconds: 600,
        secondaryMax: 50,
        secondaryWindowSeconds: 86400,
      },
      nowMs: NOW.getTime(),
    });
    assert.deepEqual(calls, ['consume_dual_rate_limit', 'consume_rate_limit']);
    assert.equal(row.allowed, true);
    assert.equal(row.primaryRemaining, 9);
    assert.equal(row.secondaryRemaining, 49);
  });

  it('does not fall back to the LLM RPC for a directory bucket', async () => {
    const supabase = {
      rpc: async (name: string) => {
        if (name === 'consume_dual_rate_limit') {
          return { data: null, error: { message: 'Could not find the function public.consume_dual_rate_limit' } };
        }
        throw new Error(`unexpected rpc ${name}`);
      },
    };
    const backend = createSupabaseRateLimitBackend(supabase as never);
    await assert.rejects(
      () => backend.consumeDual({
        primaryKey: 'dir:d:visitor-hash',
        secondaryKey: 'dir:b:visitor-hash',
        limits: {
          primaryMax: 100,
          primaryWindowSeconds: 86400,
          secondaryMax: 20,
          secondaryWindowSeconds: 60,
        },
        nowMs: NOW.getTime(),
      }),
      /consume_dual_rate_limit/,
    );
  });
});

// ── consumePolicyRateLimit: backend unavailable ───────────────────────────────

describe('consumePolicyRateLimit: backend unavailable', () => {
  const throwingBackend: RateLimitBackend = {
    consumeDual: async () => {
      throw new Error('connection refused');
    },
  };

  it('denies an LLM request and sets reason to backend_unavailable', async () => {
    const result = await consumePolicyRateLimit({
      backend: throwingBackend,
      policy: 'llm',
      visitorKey: 'test-visitor',
      config: testConfig(),
      nowMs: NOW.getTime(),
    });
    assert.equal(result.allowed, false);
    assert.equal(result.reason, 'backend_unavailable');
    assert.equal(result.failOpen, false);
    assert.equal(result.message, LLM_BACKEND_UNAVAILABLE_MESSAGE);
  });

  it('calls onRpcError before denying an LLM request', async () => {
    const errors: string[] = [];
    await consumePolicyRateLimit({
      backend: throwingBackend,
      policy: 'llm',
      visitorKey: 'test-visitor',
      config: testConfig(),
      nowMs: NOW.getTime(),
      onRpcError: (m) => errors.push(m),
    });
    assert.equal(errors.length, 1);
    assert.match(errors[0]!, /connection refused/);
  });

  it('allows a directory request and sets failOpen when backend throws', async () => {
    const result = await consumePolicyRateLimit({
      backend: throwingBackend,
      policy: 'directory',
      visitorKey: 'test-visitor',
      config: testConfig(),
      nowMs: NOW.getTime(),
    });
    assert.equal(result.allowed, true);
    assert.equal(result.failOpen, true);
    assert.equal(result.reason, null);
  });

  it('directory backend failure does not leak an LLM unavailable message', async () => {
    const result = await consumePolicyRateLimit({
      backend: throwingBackend,
      policy: 'directory',
      visitorKey: 'test-visitor',
      config: testConfig(),
      nowMs: NOW.getTime(),
    });
    assert.equal(result.message, null);
    assert.notEqual(result.message, LLM_BACKEND_UNAVAILABLE_MESSAGE);
  });
});
