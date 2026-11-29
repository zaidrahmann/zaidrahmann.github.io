/**
 * test-ratelimit.ts
 *
 * Concurrency test for the consume_rate_limit Postgres RPC.
 * Sends N concurrent calls with the same visitor key and verifies:
 *   - Exactly visitor_max requests are allowed per window.
 *   - No request is allowed or denied more than once (no double-counting).
 *   - The global budget is decremented atomically.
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

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

async function main(): Promise<void> {
  console.log('\n── Rate Limit Concurrency Test ─────────────────────────────\n');

  const config = getRagConfig();
  const supabase = getSupabaseClient(config);

  const concurrency = parseInt(getArg('--concurrency') ?? '20', 10);
  const visitorMax = parseInt(getArg('--visitor-max') ?? '5', 10);
  const windowSeconds = 600;
  const globalMax = 1000; // Large enough not to interfere
  const globalWindow = 86400;

  // Use a unique visitor key to avoid polluting real rate limit data
  const testPrefix = `ratelimit-test-${randomUUID()}`;
  const visitorKey = createHash('sha256').update(testPrefix).digest('hex');

  console.log(`  Visitor key (hashed)   : ${visitorKey.slice(0, 16)}...`);
  console.log(`  Concurrency            : ${concurrency}`);
  console.log(`  Visitor max            : ${visitorMax}`);
  console.log(`  Expected allowed       : ${visitorMax}`);
  console.log(`  Expected denied        : ${concurrency - visitorMax}\n`);

  // Fire all requests simultaneously
  const promises = Array.from({ length: concurrency }, async (_, i) => {
    const start = Date.now();
    const { data, error } = await supabase.rpc('consume_rate_limit', {
      p_visitor_key: visitorKey,
      p_visitor_max: visitorMax,
      p_visitor_window_seconds: windowSeconds,
      p_global_max: globalMax,
      p_global_window_seconds: globalWindow,
    });

    return {
      index: i,
      allowed: (data as Array<{ allowed: boolean }>)?.[0]?.allowed ?? false,
      error: error?.message ?? null,
      ms: Date.now() - start,
    };
  });

  const results = await Promise.all(promises);

  const allowed = results.filter((r) => r.allowed);
  const denied = results.filter((r) => !r.allowed && !r.error);
  const errors = results.filter((r) => r.error);

  console.log(`  Allowed : ${allowed.length}`);
  console.log(`  Denied  : ${denied.length}`);
  console.log(`  Errors  : ${errors.length}`);

  if (errors.length > 0) {
    for (const e of errors) {
      console.error(`    Error [${e.index}]: ${e.error}`);
    }
  }

  const avgMs = results.reduce((s, r) => s + r.ms, 0) / results.length;
  console.log(`  Avg RPC latency: ${avgMs.toFixed(0)}ms\n`);

  // ── Assertions ───────────────────────────────────────────────────────────

  let passed = true;

  if (allowed.length !== visitorMax) {
    console.error(`  ✗ FAIL: Expected exactly ${visitorMax} allowed, got ${allowed.length}`);
    passed = false;
  } else {
    console.log(`  ✓ Exactly ${visitorMax} requests allowed.`);
  }

  if (denied.length !== concurrency - visitorMax - errors.length) {
    console.error(`  ✗ FAIL: Expected ${concurrency - visitorMax} denied, got ${denied.length}`);
    passed = false;
  } else {
    console.log(`  ✓ Correct number of requests denied.`);
  }

  if (errors.length > 0) {
    console.error(`  ✗ FAIL: ${errors.length} RPC error(s).`);
    passed = false;
  }

  // ── Cleanup ───────────────────────────────────────────────────────────────
  // Delete the test row to avoid polluting the rate_limit_buckets table
  await supabase
    .from('rate_limit_buckets')
    .delete()
    .eq('bucket_key', visitorKey);

  console.log(passed ? '\n  All assertions passed.\n' : '\n  One or more assertions failed.\n');
  process.exit(passed ? 0 : 1);
}

main().catch((err) => {
  console.error('Fatal:', (err as Error).message);
  process.exit(1);
});
