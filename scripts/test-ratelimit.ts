/**
 * test-ratelimit.ts
 *
 * Concurrency test for consume_dual_rate_limit.
 * Uses unique bucket keys so it does not increment the live '__global__' row.
 *
 * Requires migration 009. Do not run against production.
 *
 * Usage:
 *   npm run rag:test-ratelimit
 *   tsx scripts/test-ratelimit.ts --concurrency 20 --visitor-max 5
 */

import { loadEnv } from './_loadEnv.ts';
loadEnv();

import { createHash, randomUUID } from 'node:crypto';
import { getRagConfig } from '../src/lib/rag/config.ts';
import { getSupabaseClient, resetSupabaseClient } from '../src/lib/supabase/client.ts';
import {
  DIRECTORY_BURST_PREFIX,
  DIRECTORY_DAILY_PREFIX,
  LLM_GLOBAL_BUCKET_KEY,
} from '../src/lib/rag/rate-limit.ts';

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

type DualRow = {
  allowed: boolean;
  reason: string | null;
  primary_remaining: number;
  secondary_remaining: number;
  retry_after_seconds: number;
};

async function main(): Promise<void> {
  console.log('\n── Rate Limit Concurrency Test ─────────────────────────────\n');

  const config = getRagConfig();
  const supabase = getSupabaseClient(config);

  const concurrency = parseInt(getArg('--concurrency') ?? '20', 10);
  const visitorMax = parseInt(getArg('--visitor-max') ?? '5', 10);
  const windowSeconds = 600;
  const globalMax = 1000;
  const globalWindow = 86400;

  const testPrefix = `ratelimit-test-${randomUUID()}`;
  const visitorKey = createHash('sha256').update(testPrefix).digest('hex');
  const llmGlobalKey = `llm-test-global-${randomUUID()}`;
  const dirVisitor = createHash('sha256').update(`${testPrefix}-dir`).digest('hex');
  const dirDailyKey = DIRECTORY_DAILY_PREFIX + dirVisitor;
  const dirBurstKey = DIRECTORY_BURST_PREFIX + dirVisitor;

  const keysToDelete = [visitorKey, llmGlobalKey, dirDailyKey, dirBurstKey];

  console.log(`  Visitor key (hashed)   : ${visitorKey.slice(0, 16)}...`);
  console.log(`  LLM test global key    : ${llmGlobalKey.slice(0, 24)}...`);
  console.log(`  Concurrency            : ${concurrency}`);
  console.log(`  Visitor max            : ${visitorMax}`);
  console.log(`  Expected allowed       : ${visitorMax}`);
  console.log(`  Expected denied        : ${concurrency - visitorMax}\n`);

  const consume = async (primaryKey: string, secondaryKey: string, primaryMax: number, secondaryMax: number) => {
    const start = Date.now();
    const { data, error } = await supabase.rpc('consume_dual_rate_limit', {
      p_primary_key: primaryKey,
      p_primary_max: primaryMax,
      p_primary_window_seconds: windowSeconds,
      p_secondary_key: secondaryKey,
      p_secondary_max: secondaryMax,
      p_secondary_window_seconds: globalWindow,
    });
    return {
      allowed: (data as DualRow[] | null)?.[0]?.allowed ?? false,
      error: error?.message ?? null,
      ms: Date.now() - start,
    };
  };

  let passed = true;

  const llmPromises = Array.from({ length: concurrency }, () =>
    consume(visitorKey, llmGlobalKey, visitorMax, globalMax),
  );
  const llmResults = await Promise.all(llmPromises);
  const llmAllowed = llmResults.filter((row) => row.allowed);
  const llmDenied = llmResults.filter((row) => !row.allowed && !row.error);
  const llmErrors = llmResults.filter((row) => row.error);

  console.log('  LLM policy');
  console.log(`    Allowed : ${llmAllowed.length}`);
  console.log(`    Denied  : ${llmDenied.length}`);
  console.log(`    Errors  : ${llmErrors.length}`);

  if (llmErrors.length > 0) {
    for (const err of llmErrors) {
      console.error(`    Error: ${err.error}`);
    }
    if (llmErrors.some((err) => /consume_dual_rate_limit/i.test(err.error ?? ''))) {
      console.error('\n  consume_dual_rate_limit is missing. Apply supabase/migrations/009_dual_rate_limit.sql locally.\n');
    }
    passed = false;
  }

  if (llmAllowed.length !== visitorMax) {
    console.error(`  ✗ FAIL: Expected exactly ${visitorMax} LLM allowed, got ${llmAllowed.length}`);
    passed = false;
  } else {
    console.log(`  ✓ Exactly ${visitorMax} LLM requests allowed.`);
  }

  const dirBurstMax = visitorMax;
  const dirPromises = Array.from({ length: concurrency }, () =>
    consume(dirDailyKey, dirBurstKey, 100, dirBurstMax),
  );
  const dirResults = await Promise.all(dirPromises);
  const dirAllowed = dirResults.filter((row) => row.allowed);
  const dirErrors = dirResults.filter((row) => row.error);

  console.log('\n  Directory policy');
  console.log(`    Allowed : ${dirAllowed.length}`);
  console.log(`    Errors  : ${dirErrors.length}`);

  if (dirAllowed.length !== dirBurstMax) {
    console.error(`  ✗ FAIL: Expected exactly ${dirBurstMax} directory allowed, got ${dirAllowed.length}`);
    passed = false;
  } else {
    console.log(`  ✓ Exactly ${dirBurstMax} directory requests allowed.`);
  }

  const independence = await consume(visitorKey, llmGlobalKey, visitorMax, globalMax);
  if (independence.allowed) {
    console.error('  ✗ FAIL: LLM visitor cap should still be exhausted after directory traffic.');
    passed = false;
  } else {
    console.log('  ✓ Exhausting directory traffic did not reset the LLM visitor cap.');
  }

  const { data: globalRow, error: globalError } = await supabase
    .from('rate_limit_buckets')
    .select('key, count')
    .eq('key', LLM_GLOBAL_BUCKET_KEY)
    .maybeSingle();

  if (globalError) {
    console.error(`  ✗ FAIL: Could not read live global bucket: ${globalError.message}`);
    passed = false;
  } else if (keysToDelete.includes(globalRow?.key ?? '')) {
    console.error('  ✗ FAIL: Test keys collided with the live global bucket.');
    passed = false;
  } else {
    console.log('  ✓ Did not write to the live __global__ bucket key.');
  }

  await supabase.from('rate_limit_buckets').delete().in('key', keysToDelete);
  resetSupabaseClient();

  console.log(passed ? '\n  All assertions passed.\n' : '\n  One or more assertions failed.\n');
  process.exit(passed ? 0 : 1);
}

main().catch((err) => {
  console.error('Fatal:', (err as Error).message);
  process.exit(1);
});
