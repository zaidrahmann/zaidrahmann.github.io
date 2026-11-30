/**
 * Tiered chat rate limits.
 *
 * Deterministic directory answers (email, LinkedIn, Scholar, age, exclusive
 * private-life redirects) use their own visitor daily and burst counters.
 * RAG/LLM answers use the existing per-visitor and global daily counters.
 * The two policies never share a bucket.
 *
 * Counters record accepted requests: a slot is taken when the request is
 * admitted, before retrieval or generation. A later model failure still
 * consumes that slot. A 429 does not increment any counter.
 */

import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { RagConfig } from './config.ts';
import { shouldBypassRetrieval } from './visitor-response.ts';

export type ChatRateLimitPolicy = 'directory' | 'llm';

export const LLM_GLOBAL_BUCKET_KEY = '__global__';
export const DIRECTORY_DAILY_PREFIX = 'dir:d:';
export const DIRECTORY_BURST_PREFIX = 'dir:b:';

export const LLM_VISITOR_LIMIT_MESSAGE =
  'Too many requests. Please wait a moment and try again.';
export const LLM_GLOBAL_LIMIT_MESSAGE =
  'The assistant has reached its daily usage limit. Please try again tomorrow.';
export const DIRECTORY_LIMIT_MESSAGE =
  "You're making contact-directory requests a little too frequently. Please wait a moment before trying again.";

export type RateLimitReason =
  | 'visitor_rate_limit'
  | 'global_budget_exceeded'
  | 'directory_daily'
  | 'directory_burst'
  | 'primary_rate_limit'
  | 'secondary_rate_limit';

export interface RateLimitBucketState {
  windowStartMs: number;
  count: number;
}

export interface DualConsumeLimits {
  primaryMax: number;
  primaryWindowSeconds: number;
  secondaryMax: number;
  secondaryWindowSeconds: number;
}

export interface DualConsumeRow {
  allowed: boolean;
  reason: string | null;
  primaryRemaining: number;
  secondaryRemaining: number;
  retryAfterSeconds: number;
}

export interface DualConsumeOutcome extends DualConsumeRow {
  nextPrimary: RateLimitBucketState;
  nextSecondary: RateLimitBucketState;
  write: boolean;
}

export interface PolicyRateLimitResult {
  allowed: boolean;
  policy: ChatRateLimitPolicy;
  reason: RateLimitReason | null;
  message: string | null;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
  failOpen: boolean;
}

export interface RateLimitBackend {
  consumeDual(args: {
    primaryKey: string;
    secondaryKey: string;
    limits: DualConsumeLimits;
    nowMs: number;
  }): Promise<DualConsumeRow>;
}

const IP_PATTERN = /^[\d.:a-fA-F]+$/;

export function classifyChatRateLimitPolicy(question: string): ChatRateLimitPolicy {
  return shouldBypassRetrieval(question) ? 'directory' : 'llm';
}

/**
 * Hash of RATE_LIMIT_SECRET plus the trusted Vercel IP header.
 * Raw IPs are never stored. x-forwarded-for and similar headers are ignored.
 */
export function getVisitorKey(request: Request, secret: string): string {
  const ip = request.headers.get('x-vercel-forwarded-for')?.trim() ?? 'untrusted';
  const safeIp = IP_PATTERN.test(ip) ? ip : 'untrusted';
  return createHash('sha256')
    .update(secret + ':' + safeIp)
    .digest('hex');
}

export function policyBucketKeys(
  policy: ChatRateLimitPolicy,
  visitorKey: string,
): { primaryKey: string; secondaryKey: string } {
  if (policy === 'directory') {
    return {
      primaryKey: DIRECTORY_DAILY_PREFIX + visitorKey,
      secondaryKey: DIRECTORY_BURST_PREFIX + visitorKey,
    };
  }
  return {
    primaryKey: visitorKey,
    secondaryKey: LLM_GLOBAL_BUCKET_KEY,
  };
}

export function policyLimits(
  policy: ChatRateLimitPolicy,
  config: Pick<
    RagConfig,
    | 'rateLimitMaxRequests'
    | 'rateLimitWindowSeconds'
    | 'globalRateLimitMaxRequests'
    | 'globalRateLimitWindowSeconds'
    | 'directoryRateLimitMaxRequests'
    | 'directoryRateLimitWindowSeconds'
    | 'directoryBurstMaxRequests'
    | 'directoryBurstWindowSeconds'
  >,
): DualConsumeLimits {
  if (policy === 'directory') {
    return {
      primaryMax: config.directoryRateLimitMaxRequests,
      primaryWindowSeconds: config.directoryRateLimitWindowSeconds,
      secondaryMax: config.directoryBurstMaxRequests,
      secondaryWindowSeconds: config.directoryBurstWindowSeconds,
    };
  }
  return {
    primaryMax: config.rateLimitMaxRequests,
    primaryWindowSeconds: config.rateLimitWindowSeconds,
    secondaryMax: config.globalRateLimitMaxRequests,
    secondaryWindowSeconds: config.globalRateLimitWindowSeconds,
  };
}

export function remainingOf(max: number, count: number): number {
  return Math.max(0, max - count);
}

export function retryAfterSeconds(
  windowStartMs: number,
  windowSeconds: number,
  nowMs: number,
): number {
  const endMs = windowStartMs + windowSeconds * 1000;
  return Math.max(1, Math.ceil((endMs - nowMs) / 1000));
}

function snapshotBucket(
  bucket: RateLimitBucketState | undefined,
  nowMs: number,
  windowSeconds: number,
): RateLimitBucketState {
  if (!bucket || nowMs - bucket.windowStartMs > windowSeconds * 1000) {
    return { windowStartMs: nowMs, count: 0 };
  }
  return { windowStartMs: bucket.windowStartMs, count: bucket.count };
}

/**
 * One atomic decision over two fixed windows. PostgreSQL
 * consume_dual_rate_limit must stay in lock-step with this function.
 */
export function consumeDualBuckets(
  nowMs: number,
  primary: RateLimitBucketState | undefined,
  secondary: RateLimitBucketState | undefined,
  limits: DualConsumeLimits,
): DualConsumeOutcome {
  const nextPrimary = snapshotBucket(primary, nowMs, limits.primaryWindowSeconds);
  const nextSecondary = snapshotBucket(secondary, nowMs, limits.secondaryWindowSeconds);

  if (nextPrimary.count >= limits.primaryMax) {
    return {
      allowed: false,
      reason: 'primary_rate_limit',
      primaryRemaining: remainingOf(limits.primaryMax, nextPrimary.count),
      secondaryRemaining: remainingOf(limits.secondaryMax, nextSecondary.count),
      retryAfterSeconds: retryAfterSeconds(
        nextPrimary.windowStartMs,
        limits.primaryWindowSeconds,
        nowMs,
      ),
      nextPrimary,
      nextSecondary,
      write: false,
    };
  }

  if (nextSecondary.count >= limits.secondaryMax) {
    return {
      allowed: false,
      reason: 'secondary_rate_limit',
      primaryRemaining: remainingOf(limits.primaryMax, nextPrimary.count),
      secondaryRemaining: remainingOf(limits.secondaryMax, nextSecondary.count),
      retryAfterSeconds: retryAfterSeconds(
        nextSecondary.windowStartMs,
        limits.secondaryWindowSeconds,
        nowMs,
      ),
      nextPrimary,
      nextSecondary,
      write: false,
    };
  }

  const writtenPrimary = { windowStartMs: nextPrimary.windowStartMs, count: nextPrimary.count + 1 };
  const writtenSecondary = {
    windowStartMs: nextSecondary.windowStartMs,
    count: nextSecondary.count + 1,
  };

  return {
    allowed: true,
    reason: null,
    primaryRemaining: remainingOf(limits.primaryMax, writtenPrimary.count),
    secondaryRemaining: remainingOf(limits.secondaryMax, writtenSecondary.count),
    retryAfterSeconds: 0,
    nextPrimary: writtenPrimary,
    nextSecondary: writtenSecondary,
    write: true,
  };
}

export function mapPolicyReason(
  policy: ChatRateLimitPolicy,
  reason: string | null,
): RateLimitReason | null {
  if (!reason) return null;
  if (policy === 'directory') {
    if (reason === 'primary_rate_limit' || reason === 'directory_daily') return 'directory_daily';
    if (reason === 'secondary_rate_limit' || reason === 'directory_burst') return 'directory_burst';
  } else {
    if (reason === 'primary_rate_limit' || reason === 'visitor_rate_limit') return 'visitor_rate_limit';
    if (reason === 'secondary_rate_limit' || reason === 'global_budget_exceeded') {
      return 'global_budget_exceeded';
    }
  }
  return null;
}

export function visitorMessageForReason(reason: RateLimitReason | null): string | null {
  if (reason === 'global_budget_exceeded') return LLM_GLOBAL_LIMIT_MESSAGE;
  if (reason === 'visitor_rate_limit') return LLM_VISITOR_LIMIT_MESSAGE;
  if (reason === 'directory_daily' || reason === 'directory_burst') return DIRECTORY_LIMIT_MESSAGE;
  return null;
}

export function policyRateLimitHeaders(result: PolicyRateLimitResult): Record<string, string> {
  const headers: Record<string, string> = {
    'X-RateLimit-Limit': String(result.limit),
    'X-RateLimit-Remaining': String(result.remaining),
  };
  if (!result.allowed && result.retryAfterSeconds > 0) {
    headers['Retry-After'] = String(result.retryAfterSeconds);
  }
  return headers;
}

function interpretRow(
  policy: ChatRateLimitPolicy,
  limits: DualConsumeLimits,
  row: DualConsumeRow,
): PolicyRateLimitResult {
  const reason = mapPolicyReason(policy, row.reason);
  const exceededSecondary =
    reason === 'global_budget_exceeded' || reason === 'directory_burst';
  const limit = exceededSecondary ? limits.secondaryMax : limits.primaryMax;
  const remaining = exceededSecondary ? row.secondaryRemaining : row.primaryRemaining;
  return {
    allowed: row.allowed,
    policy,
    reason,
    message: row.allowed ? null : visitorMessageForReason(reason) ?? LLM_VISITOR_LIMIT_MESSAGE,
    limit,
    remaining,
    retryAfterSeconds: row.allowed ? 0 : row.retryAfterSeconds,
    failOpen: false,
  };
}

export async function consumePolicyRateLimit(opts: {
  backend: RateLimitBackend;
  policy: ChatRateLimitPolicy;
  visitorKey: string;
  config: RagConfig;
  nowMs?: number;
  onRpcError?: (message: string) => void;
}): Promise<PolicyRateLimitResult> {
  const limits = policyLimits(opts.policy, opts.config);
  const keys = policyBucketKeys(opts.policy, opts.visitorKey);
  try {
    const row = await opts.backend.consumeDual({
      primaryKey: keys.primaryKey,
      secondaryKey: keys.secondaryKey,
      limits,
      nowMs: opts.nowMs ?? Date.now(),
    });
    return interpretRow(opts.policy, limits, row);
  } catch (err) {
    opts.onRpcError?.((err as Error).message);
    return {
      allowed: true,
      policy: opts.policy,
      reason: null,
      message: null,
      limit: limits.primaryMax,
      remaining: limits.primaryMax,
      retryAfterSeconds: 0,
      failOpen: true,
    };
  }
}

class Mutex {
  private chain: Promise<void> = Promise.resolve();

  run<T>(fn: () => T | Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

/** In-memory dual-bucket store for tests. Serialises consumes like the SQL advisory lock. */
export class MemoryRateLimitStore implements RateLimitBackend {
  private readonly buckets = new Map<string, RateLimitBucketState>();
  private readonly mutex = new Mutex();

  async consumeDual(args: {
    primaryKey: string;
    secondaryKey: string;
    limits: DualConsumeLimits;
    nowMs: number;
  }): Promise<DualConsumeRow> {
    return this.mutex.run(() => {
      const outcome = consumeDualBuckets(
        args.nowMs,
        this.buckets.get(args.primaryKey),
        this.buckets.get(args.secondaryKey),
        args.limits,
      );
      if (outcome.write) {
        this.buckets.set(args.primaryKey, outcome.nextPrimary);
        this.buckets.set(args.secondaryKey, outcome.nextSecondary);
      }
      return {
        allowed: outcome.allowed,
        reason: outcome.reason,
        primaryRemaining: outcome.primaryRemaining,
        secondaryRemaining: outcome.secondaryRemaining,
        retryAfterSeconds: outcome.retryAfterSeconds,
      };
    });
  }

  count(key: string): number {
    return this.buckets.get(key)?.count ?? 0;
  }

  setCount(key: string, count: number, windowStartMs: number): void {
    this.buckets.set(key, { count, windowStartMs });
  }

  keys(): string[] {
    return [...this.buckets.keys()];
  }
}

function isMissingRpc(message: string, name: string): boolean {
  const lower = message.toLowerCase();
  return lower.includes(name.toLowerCase()) && (
    lower.includes('could not find')
    || lower.includes('does not exist')
    || lower.includes('schema cache')
    || message.includes('PGRST202')
    || message.includes('42883')
  );
}

type DualSqlRow = {
  allowed: boolean;
  reason: string | null;
  primary_remaining: number;
  secondary_remaining: number;
  retry_after_seconds: number;
};

function fromDualSql(row: DualSqlRow): DualConsumeRow {
  return {
    allowed: row.allowed,
    reason: row.reason,
    primaryRemaining: row.primary_remaining,
    secondaryRemaining: row.secondary_remaining,
    retryAfterSeconds: row.retry_after_seconds,
  };
}

export function createSupabaseRateLimitBackend(supabase: SupabaseClient): RateLimitBackend {
  return {
    async consumeDual(args) {
      const { data, error } = await supabase.rpc('consume_dual_rate_limit', {
        p_primary_key: args.primaryKey,
        p_primary_max: args.limits.primaryMax,
        p_primary_window_seconds: args.limits.primaryWindowSeconds,
        p_secondary_key: args.secondaryKey,
        p_secondary_max: args.limits.secondaryMax,
        p_secondary_window_seconds: args.limits.secondaryWindowSeconds,
      });

      if (!error) {
        const row = (data as DualSqlRow[] | null)?.[0];
        if (!row) throw new Error('consume_dual_rate_limit returned no row.');
        return fromDualSql(row);
      }

      const llmFallback =
        args.secondaryKey === LLM_GLOBAL_BUCKET_KEY
        && isMissingRpc(error.message, 'consume_dual_rate_limit');

      if (!llmFallback) throw new Error(error.message);

      const legacy = await supabase.rpc('consume_rate_limit', {
        p_visitor_key: args.primaryKey,
        p_visitor_max: args.limits.primaryMax,
        p_visitor_window_seconds: args.limits.primaryWindowSeconds,
        p_global_max: args.limits.secondaryMax,
        p_global_window_seconds: args.limits.secondaryWindowSeconds,
      });

      if (legacy.error) throw new Error(legacy.error.message);

      const old = (legacy.data as Array<{
        allowed: boolean;
        reason: string | null;
        visitor_remaining: number;
        global_remaining: number;
      }> | null)?.[0];

      if (!old) throw new Error('consume_rate_limit returned no row.');

      return {
        allowed: old.allowed,
        reason: old.reason,
        primaryRemaining: old.visitor_remaining,
        secondaryRemaining: old.global_remaining,
        retryAfterSeconds: old.allowed ? 0 : 1,
      };
    },
  };
}
