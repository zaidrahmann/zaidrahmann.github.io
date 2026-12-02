/**
 * Predefined suggestion answers: five variants, shuffle-bag selection,
 * and a chat path that never calls an embedding, retrieval, or generation model.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { GoogleGenAI } from '@google/genai';
import type { SupabaseClient } from '@supabase/supabase-js';

import { predefinedIntents } from '../../src/data/predefined-answers.ts';
import { profiles, site } from '../../src/data/site.ts';
import { handleChatRequest } from '../../src/lib/rag/chat-request.ts';
import type { RagConfig } from '../../src/lib/rag/config.ts';
import type { RequestLog } from '../../src/lib/rag/logging.ts';
import {
  acceptedSeen,
  nextSeen,
  nextSeenForIntent,
  predefinedFollowUp,
  PREDEFINED_VARIANTS_PER_INTENT,
  predefinedSources,
  remainingVariantIds,
  resolvePredefinedIntent,
  selectPredefinedVariant,
} from '../../src/lib/rag/predefined.ts';
import {
  DIRECTORY_BURST_PREFIX,
  DIRECTORY_DAILY_PREFIX,
  LLM_GLOBAL_BUCKET_KEY,
  MemoryRateLimitStore,
  getVisitorKey,
} from '../../src/lib/rag/rate-limit.ts';
import type { ModelAnswer, RetrievalResult } from '../../src/lib/rag/types.ts';
import { composeVisitorChat } from '../../src/lib/rag/visitor-response.ts';

const NOW = new Date('2026-11-30T06:00:00.000Z');
const IP = '203.0.113.77';
const CAM_DOI = 'https://doi.org/10.1016/j.array.2026.101419';
const ENVY_DOI = 'https://doi.org/10.1109/icecte69292.2026.11429407';
const DOCUMIND_URL = 'https://github.com/zaidrahmann/DocuMind-RAG';
const FITHOBA_URL = 'https://github.com/zaidrahmann/FitHoba';
const ALLOWED_URLS = new Set([CAM_DOI, ENVY_DOI, DOCUMIND_URL, FITHOBA_URL]);
const DICE_SCORES = new Set(['0.9161', '0.8827', '0.9150', '0.8831']);

function urlsIn(text: string): string[] {
  return text.match(/https?:\/\/[^\s)]+/g) ?? [];
}

function testConfig(over: Partial<RagConfig> = {}): RagConfig {
  return {
    geminiApiKey: 'test',
    embeddingModel: 'gemini-embedding-001',
    generationModel: 'gemini-3.5-flash-lite',
    sonnetEndpoints: [
      {
        endpoint: 'https://sonnet.example',
        apiKey: 'local-sonnet',
        deployment: 'sonnet',
        label: 'sonnet',
      },
    ],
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

interface PipelineSpies {
  retrieve: number;
  generate: number;
  gemini: number;
  logs: RequestLog[];
}

function spies(): PipelineSpies {
  return { retrieve: 0, generate: 0, gemini: 0, logs: [] };
}

function chatReq(question: string, extra: Record<string, unknown> = {}): Request {
  return new Request('http://localhost/api/chat', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-vercel-forwarded-for': IP,
    },
    body: JSON.stringify({ question, ...extra }),
  });
}

async function runChat(
  question: string,
  opts: {
    extra?: Record<string, unknown>;
    store?: MemoryRateLimitStore;
    config?: RagConfig;
    spies?: PipelineSpies;
    random?: () => number;
  } = {},
): Promise<{ status: number; body: Record<string, unknown>; spies: PipelineSpies; store: MemoryRateLimitStore }> {
  const config = opts.config ?? testConfig();
  const store = opts.store ?? new MemoryRateLimitStore();
  const calls = opts.spies ?? spies();
  const response = await handleChatRequest({
    request: chatReq(question, opts.extra),
    requestId: 'predefined-test',
    config,
    supabase: {} as SupabaseClient,
    now: NOW,
    rateLimitBackend: store,
    random: opts.random,
    retrieveFn: async () => {
      calls.retrieve += 1;
      const result: RetrievalResult = { chunks: [], abstained: true, reason: 'no_results' };
      return result;
    },
    generateFn: async () => {
      calls.generate += 1;
      const answer: ModelAnswer = {
        answer: 'Generated research answer.',
        source_ids: [],
        insufficient_context: false,
        show_sources: false,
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
    spies: calls,
    store,
  };
}

function visitorKey(config = testConfig()): string {
  return getVisitorKey(chatReq('ping'), config.rateLimitSecret);
}

describe('predefined answer registry', () => {
  it('has five unique intents and five non-empty variants each', () => {
    assert.equal(predefinedIntents.length, 5);
    const intentIds = predefinedIntents.map((intent) => intent.id);
    assert.equal(new Set(intentIds).size, intentIds.length);
    const variantIds = predefinedIntents.flatMap((intent) => intent.variants.map((variant) => variant.id));
    assert.equal(new Set(variantIds).size, variantIds.length);

    for (const intent of predefinedIntents) {
      assert.equal(intent.variants.length, PREDEFINED_VARIANTS_PER_INTENT);
      assert.ok(intent.question.trim().length > 0);
      const texts = new Set<string>();
      for (const variant of intent.variants) {
        assert.equal(typeof variant.id, 'string');
        assert.ok(variant.id.startsWith(`${intent.id}-`));
        assert.equal(typeof variant.text, 'string');
        assert.ok(variant.text.trim().length > 80);
        texts.add(variant.text);
      }
      assert.equal(texts.size, PREDEFINED_VARIANTS_PER_INTENT);
      assert.equal(predefinedSources(intent).length, intent.sourceIds.length);
    }
  });

  it('keeps approved links and figures without adding new results', () => {
    const byId = new Map(predefinedIntents.map((intent) => [intent.id, intent]));
    const poem = byId.get('cam-poem');
    const overview = byId.get('research-overview');
    const experience = byId.get('llm-experience');
    const interests = byId.get('research-interests');
    const cloud = byId.get('cloud-computing');
    assert.ok(poem && overview && experience && interests && cloud);

    for (const intent of predefinedIntents) {
      const openings = intent.variants.map((variant) => variant.text.slice(0, 48));
      assert.equal(new Set(openings).size, PREDEFINED_VARIANTS_PER_INTENT, intent.id);
      for (const variant of intent.variants) {
        for (const url of urlsIn(variant.text)) {
          assert.ok(ALLOWED_URLS.has(url), `${variant.id} has an unexpected link ${url}`);
        }
        for (const score of variant.text.match(/\b0\.\d{4}\b/g) ?? []) {
          assert.ok(DICE_SCORES.has(score), `${variant.id} has an unexpected score ${score}`);
        }
        assert.equal(/spark|credittransact|bdroadrisk|yolov8|imagenet/i.test(variant.text), false, variant.id);
      }
    }

    for (const variant of poem.variants) {
      assert.ok(variant.text.includes(CAM_DOI), variant.id);
      assert.match(variant.text, /4\.96(?: million|M)/);
    }
    assert.match(poem.variants.map((variant) => variant.text).join('\n'), /51\.10 GFLOPs/);
    assert.match(poem.variants[0]?.text ?? '', /0\.9161 on Kvasir-SEG, 0\.8827 on PolypGen, 0\.9150 on CVC-ClinicDB and 0\.8831 on CVC-ColonDB/);
    assert.match(poem.variants[4]?.text ?? '', /Fabliha Afaf Sarwar, Abdullah All Jilan, Zaid Rehman, Md\. Farhadul Islam and Jannatun Noor Mukta/);

    for (const index of [0, 1, 3]) {
      const variant = overview.variants[index];
      assert.ok(variant);
      assert.ok(variant.text.includes(CAM_DOI), variant.id);
      assert.ok(variant.text.includes(ENVY_DOI), variant.id);
    }
    assert.match(overview.variants.map((variant) => variant.text).join('\n'), /Fed-MLP and Fed-Hybrid/);
    assert.match(overview.variants.map((variant) => variant.text).join('\n'), /more than 900/);
    assert.match(overview.variants.map((variant) => variant.text).join('\n'), /Prof\. Dr\. Mohammad Shamsul Arefin/);

    assert.match(experience.variants[0]?.text ?? '', /\$800 per month/);
    assert.match(experience.variants[0]?.text ?? '', /20–35%/);
    assert.ok(experience.variants[1]?.text.includes(DOCUMIND_URL));
    assert.ok(experience.variants[4]?.text.includes(DOCUMIND_URL));
    assert.ok(experience.variants[4]?.text.includes(FITHOBA_URL));
    assert.equal(experience.variants.some((variant) => variant.text.includes('60%')), false);

    assert.match(interests.variants.map((variant) => variant.text).join('\n'), /parameter-efficient fine-tuning/);
    assert.match(interests.variants.map((variant) => variant.text).join('\n'), /more than 900/);
    assert.equal(interests.variants.some((variant) => /https?:\/\//.test(variant.text)), false);

    assert.match(cloud.variants.map((variant) => variant.text).join('\n'), /predictive autoscaling/);
    assert.match(cloud.variants.map((variant) => variant.text).join('\n'), /extended reality/i);
    assert.equal(cloud.variants.some((variant) => /https?:\/\/|\b\d+(?:\.\d+)?%|\b0\.\d+/.test(variant.text)), false);

    assert.ok(predefinedSources(overview).some((source) => source.href === CAM_DOI));
    assert.ok(predefinedSources(overview).some((source) => source.href === ENVY_DOI));
    assert.deepEqual(predefinedSources(poem).map((source) => source.href), [CAM_DOI]);
    assert.deepEqual(predefinedSources(cloud).map((source) => source.href), []);
  });
});

describe('predefined variant selection', () => {
  const overview = predefinedIntents.find((intent) => intent.id === 'research-overview');
  const poem = predefinedIntents.find((intent) => intent.id === 'cam-poem');
  assert.ok(overview && poem);
  const overviewIds = overview.variants.map((variant) => variant.id);

  it('uses every variant once before opening the next cycle', () => {
    let seen: string[] = [];
    const picked: string[] = [];
    for (let step = 0; step < PREDEFINED_VARIANTS_PER_INTENT; step += 1) {
      const variant = selectPredefinedVariant(overview, seen, () => 0);
      assert.equal(picked.includes(variant.id), false);
      picked.push(variant.id);
      seen = nextSeen(seen, variant.id, overviewIds);
    }
    assert.deepEqual(picked, overviewIds);
    assert.deepEqual(seen, overviewIds);

    const next = selectPredefinedVariant(overview, seen, () => 0);
    assert.notEqual(next.id, overviewIds[overviewIds.length - 1]);
    assert.equal(next.id, overviewIds[0]);
    assert.deepEqual(nextSeen(seen, next.id, overviewIds), [next.id]);
  });

  it('keeps a separate history for each question', () => {
    const poemIds = poem.variants.map((variant) => variant.id);
    const overviewPick = selectPredefinedVariant(overview, [overviewIds[0]], () => 0);
    const poemPick = selectPredefinedVariant(poem, [], () => 0);
    assert.equal(overviewPick.id, overviewIds[1]);
    assert.equal(poemPick.id, poemIds[0]);
    assert.deepEqual(remainingVariantIds(poemIds, [overviewIds[0]]), poemIds);
  });

  it('ignores missing and invalid history', () => {
    const fresh = selectPredefinedVariant(overview, undefined, () => 0);
    assert.equal(fresh.id, overviewIds[0]);
    const dirty = selectPredefinedVariant(
      overview,
      ['not-a-variant', poem.variants[0].id, overviewIds[0], overviewIds[0]],
      () => 0,
    );
    assert.equal(dirty.id, overviewIds[1]);
    assert.deepEqual(acceptedSeen(overviewIds, ['nope', overviewIds[2], overviewIds[2]]), [overviewIds[2]]);
    assert.equal(nextSeenForIntent('missing-intent', [], overviewIds[0]), null);
    assert.equal(nextSeenForIntent(overview.id, [], 'cam-poem-1'), null);
  });

  it('matches only the whole predefined question', () => {
    assert.equal(resolvePredefinedIntent("Tell me about Zaid's research.")?.id, 'research-overview');
    assert.equal(resolvePredefinedIntent('  TELL ME ABOUT ZAID’S RESEARCH? ')?.id, 'research-overview');
    assert.equal(
      resolvePredefinedIntent("Tell me about Zaid's research.", 'research-overview')?.id,
      'research-overview',
    );
    assert.equal(
      resolvePredefinedIntent("Tell me about Zaid's research, and explain how Mamba works."),
      null,
    );
    assert.equal(
      resolvePredefinedIntent('Explain how Mamba works.', 'research-overview'),
      null,
    );
    assert.equal(resolvePredefinedIntent('What is his email?'), null);
    assert.equal(
      resolvePredefinedIntent('Explain the CAM-PoEm paper.', 'research-overview')?.id,
      'cam-poem',
    );
  });

  it('keeps a typed repeat of the same prompt on the shuffle bag', () => {
    const store = new Map<string, string[]>();
    const read = (intentId: string) => store.get(intentId);
    const question = 'Explain the CAM-PoEm paper.';

    const first = predefinedFollowUp(question, '', read);
    assert.ok(first);
    assert.equal(first.intentId, 'cam-poem');
    assert.deepEqual(first.seen, []);

    const shown = ['cam-poem-5', 'cam-poem-2', 'cam-poem-1'];
    let seen: string[] = [];
    for (const variantId of shown) {
      const next = nextSeenForIntent('cam-poem', seen, variantId);
      assert.ok(next);
      seen = next;
    }
    store.set('cam-poem', seen);

    const again = predefinedFollowUp(question, null, read);
    assert.ok(again);
    assert.deepEqual(again.seen, shown);

    const picked = selectPredefinedVariant(
      predefinedIntents.find((intent) => intent.id === 'cam-poem')!,
      again.seen,
      () => 0,
    );
    assert.equal(shown.includes(picked.id), false);

    assert.equal(
      predefinedFollowUp('Explain the CAM-PoEm paper, and how does Mamba work?', 'cam-poem', read),
      null,
    );
  });
});

describe('predefined chat pipeline', () => {
  it('answers every suggestion without a model call or an LLM allowance charge', async () => {
    const config = testConfig();
    const store = new MemoryRateLimitStore();
    const calls = spies();
    for (const intent of predefinedIntents) {
      const result = await runChat(intent.question, {
        config,
        store,
        spies: calls,
        extra: { intent: intent.id },
        random: () => 0,
      });
      assert.equal(result.status, 200);
      assert.equal(result.body.variant_id, intent.variants[0].id);
      assert.equal(result.body.answer, intent.variants[0].text);
      assert.equal(result.body.insufficient_context, false);
      assert.equal(typeof result.body.request_id, 'string');
      const sources = result.body.sources as { href?: string }[];
      assert.deepEqual(
        sources.map((source) => source.href),
        predefinedSources(intent).map((source) => source.href),
      );
    }
    assert.equal(calls.gemini, 0);
    assert.equal(calls.retrieve, 0);
    assert.equal(calls.generate, 0);
    assert.equal(calls.logs.length, predefinedIntents.length);
    for (const entry of calls.logs) {
      assert.equal(entry.requestCategory, 'predefined');
      assert.equal(entry.rateLimitPolicy, 'directory');
      assert.equal(entry.modelInvoked, false);
      assert.equal(entry.modelProvider, 'none');
      assert.equal(entry.retrievalInvoked, false);
      assert.equal(entry.generationInvoked, false);
    }

    const key = visitorKey(config);
    assert.equal(store.count(key), 0);
    assert.equal(store.count(LLM_GLOBAL_BUCKET_KEY), 0);
    assert.equal(store.count(DIRECTORY_DAILY_PREFIX + key), predefinedIntents.length);
    assert.equal(store.count(DIRECTORY_BURST_PREFIX + key), predefinedIntents.length);
  });

  it('accepts an exact typed question with no intent id', async () => {
    const intent = predefinedIntents[1];
    const result = await runChat(`${intent.question.toUpperCase()}`, { random: () => 0.99 });
    assert.equal(result.status, 200);
    assert.equal(result.spies.generate, 0);
    assert.equal(result.spies.gemini, 0);
    assert.equal(result.spies.retrieve, 0);
    assert.equal(result.body.variant_id, intent.variants[intent.variants.length - 1].id);
  });

  it('still answers after the LLM allowance is exhausted', async () => {
    const config = testConfig();
    const store = new MemoryRateLimitStore();
    const key = visitorKey(config);
    store.setCount(key, config.rateLimitMaxRequests, NOW.getTime());
    store.setCount(LLM_GLOBAL_BUCKET_KEY, config.globalRateLimitMaxRequests, NOW.getTime());
    const result = await runChat("Tell me about Zaid's research.", { config, store, random: () => 0 });
    assert.equal(result.status, 200);
    assert.equal(result.spies.generate, 0);
    assert.equal(store.count(key), config.rateLimitMaxRequests);
    assert.equal(store.count(LLM_GLOBAL_BUCKET_KEY), config.globalRateLimitMaxRequests);
  });

  it('sends mixed and unrelated questions through generation', async () => {
    const registered = new Set(
      predefinedIntents.flatMap((intent) => intent.variants.map((variant) => variant.text)),
    );
    const mixed = await runChat("Tell me about Zaid's research, and explain how Mamba works.", {
      extra: { intent: 'research-overview', seen: ['research-overview-1'] },
    });
    assert.equal(mixed.status, 200);
    assert.equal(registered.has(String(mixed.body.answer)), false);
    assert.equal(mixed.spies.retrieve, 1);
    assert.equal(mixed.spies.generate, 1);
    assert.equal(mixed.spies.gemini, 1);
    assert.equal(mixed.body.variant_id, undefined);
    assert.equal(mixed.spies.logs[0]?.requestCategory, 'llm');

    const forced = await runChat('Explain how email authentication works.', {
      extra: { intent: 'research-overview' },
    });
    assert.equal(forced.spies.retrieve, 1);
    assert.equal(forced.spies.generate, 1);
    assert.equal(forced.spies.gemini, 1);
    assert.equal(registered.has(String(forced.body.answer)), false);
    assert.equal(forced.body.variant_id, undefined);
    assert.equal(forced.spies.logs[0]?.requestCategory, 'llm');
  });

  it('leaves directory and privacy answers unchanged', async () => {
    const email = await runChat('What is his email?');
    const linkedin = await runChat('Give me his LinkedIn.');
    const married = await runChat('Is he married?');
    assert.equal(email.spies.generate, 0);
    assert.equal(linkedin.spies.generate, 0);
    assert.equal(married.spies.generate, 0);
    assert.equal(email.body.answer, composeVisitorChat({ question: 'What is his email?', now: NOW }).answer);
    assert.equal(linkedin.body.answer, composeVisitorChat({ question: 'Give me his LinkedIn.', now: NOW }).answer);
    assert.equal(married.body.answer, composeVisitorChat({ question: 'Is he married?', now: NOW }).answer);
    assert.match(String(email.body.answer), new RegExp(site.email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    const linkedinHref = profiles.find((profile) => profile.label === 'LinkedIn')?.href ?? '';
    assert.match(String(linkedin.body.answer), new RegExp(linkedinHref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.equal(email.body.variant_id, undefined);
    assert.equal(married.spies.logs[0]?.requestCategory, 'directory');
  });
});
