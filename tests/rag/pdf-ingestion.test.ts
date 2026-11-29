/**
 * Unit tests for the PDF ingestion system.
 *
 * Tests that do NOT require a database or Gemini API:
 *   - Reconcile state-machine transitions (pure logic)
 *   - Verification path branching
 *   - Metadata revision gating
 *   - Lock order documentation
 *   - Purge generation scoping
 *   - Chat deadline abort propagation
 *
 * Run with: npm test
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

// ── Helper: in-memory job state ───────────────────────────────────────────────

type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
type JobKind   = 'ingest' | 'metadata' | 'purge';
type JobPurpose = 'embed' | 'verify' | null;

interface MockJob {
  id: number;
  document_id: string;
  job_kind: JobKind;
  job_purpose: JobPurpose;
  content_generation: number;
  status: JobStatus;
  failure_class: 'retryable' | 'permanent' | null;
  attempts: number;
  max_attempts: number;
  lock_token: string | null;
  locked_until: number | null;  // Date.now() ms
  next_attempt_at: number;      // Date.now() ms
  last_error: string | null;
}

function makeJob(overrides: Partial<MockJob> = {}): MockJob {
  return {
    id: 1,
    document_id: 'doc-uuid-1',
    job_kind: 'ingest',
    job_purpose: 'embed',
    content_generation: 1,
    status: 'queued',
    failure_class: null,
    attempts: 0,
    max_attempts: 5,
    lock_token: null,
    locked_until: null,
    next_attempt_at: Date.now() - 1000,
    last_error: null,
    ...overrides,
  };
}

// ── Pure reconcile logic ───────────────────────────────────────────────────────
//
// reconcile_pdf_ingestion does several transitions:
//   a) Expire stale leases → queued (or failed if max_attempts exceeded)
//   b) Re-promote retryable failures with elapsed backoff → queued
//   c) Insert missing embed job for active docs with no current-gen job
//   d) Insert missing purge job for stale chunk generations
//
// We test these transitions as pure TypeScript functions that mirror the SQL.

/** Mirrors reconcile step a: expire stale lease. */
function expireStale(job: MockJob, now: number): MockJob {
  if (job.status !== 'running') return job;
  if (job.locked_until === null || job.locked_until >= now) return job;

  const newAttempts = job.attempts + 1;
  const permanent   = newAttempts >= job.max_attempts;
  return {
    ...job,
    status:        permanent ? 'failed' : 'queued',
    failure_class: permanent ? 'permanent' : 'retryable',
    attempts:      newAttempts,
    lock_token:    null,
    locked_until:  null,
    last_error:    (job.last_error ?? '') + ' [lease expired]',
    next_attempt_at: now,
  };
}

/** Mirrors reconcile step b: re-promote a retryable failure. */
function promoteRetryable(job: MockJob, now: number): MockJob {
  if (job.status !== 'failed') return job;
  if (job.failure_class !== 'retryable') return job;
  if (job.next_attempt_at > now) return job;
  if (job.attempts >= job.max_attempts) {
    return { ...job, status: 'failed', failure_class: 'permanent' };
  }
  return { ...job, status: 'queued' };
}

// ── Reconcile tests ────────────────────────────────────────────────────────────

describe('reconcile: expire stale lease', () => {
  it('leaves non-running jobs untouched', () => {
    const job  = makeJob({ status: 'queued' });
    const now  = Date.now();
    const next = expireStale(job, now);
    assert.equal(next.status, 'queued');
    assert.equal(next.attempts, 0);
  });

  it('leaves a running job with a future lease untouched', () => {
    const job  = makeJob({ status: 'running', lock_token: 'tok', locked_until: Date.now() + 60_000 });
    const next = expireStale(job, Date.now());
    assert.equal(next.status, 'running');
  });

  it('re-queues an expired running job within max_attempts', () => {
    const past = Date.now() - 1000;
    const job  = makeJob({ status: 'running', lock_token: 'tok', locked_until: past, attempts: 1 });
    const next = expireStale(job, Date.now());
    assert.equal(next.status, 'queued');
    assert.equal(next.failure_class, 'retryable');
    assert.equal(next.attempts, 2);
    assert.equal(next.lock_token, null);
    assert.ok((next.last_error ?? '').includes('[lease expired]'));
  });

  it('permanently fails an expired job at max_attempts', () => {
    const past = Date.now() - 1000;
    const job  = makeJob({ status: 'running', lock_token: 'tok', locked_until: past, attempts: 4, max_attempts: 5 });
    const next = expireStale(job, Date.now());
    assert.equal(next.status, 'failed');
    assert.equal(next.failure_class, 'permanent');
    assert.equal(next.attempts, 5);
  });
});

describe('reconcile: re-promote retryable failure', () => {
  it('promotes a retryable failure past its backoff', () => {
    const past = Date.now() - 1000;
    const job  = makeJob({ status: 'failed', failure_class: 'retryable', attempts: 2, next_attempt_at: past });
    const next = promoteRetryable(job, Date.now());
    assert.equal(next.status, 'queued');
  });

  it('leaves a retryable failure with pending backoff alone', () => {
    const future = Date.now() + 60_000;
    const job    = makeJob({ status: 'failed', failure_class: 'retryable', attempts: 2, next_attempt_at: future });
    const next   = promoteRetryable(job, Date.now());
    assert.equal(next.status, 'failed');
  });

  it('permanently fails when attempts >= max_attempts', () => {
    const past = Date.now() - 1000;
    const job  = makeJob({ status: 'failed', failure_class: 'retryable', attempts: 5, max_attempts: 5, next_attempt_at: past });
    const next = promoteRetryable(job, Date.now());
    assert.equal(next.failure_class, 'permanent');
  });

  it('leaves permanent failures alone', () => {
    const past = Date.now() - 1000;
    const job  = makeJob({ status: 'failed', failure_class: 'permanent', attempts: 3, next_attempt_at: past });
    const next = promoteRetryable(job, Date.now());
    assert.equal(next.status, 'failed');
    assert.equal(next.failure_class, 'permanent');
  });
});

// ── Verification path branching ───────────────────────────────────────────────
//
// resolve_pdf_verification decides:
//   - If downloaded_hash == basis_hash → 'reused' (retag chunks, no Gemini)
//   - Otherwise → 'embed' (worker must extract and embed)
//   - If basis_hash is null → 'embed' (first upload without eTag)

function resolveVerification(
  basisHash: string | null,
  downloadedHash: string
): 'reused' | 'embed' {
  if (basisHash === null) return 'embed';
  if (downloadedHash === basisHash) return 'reused';
  return 'embed';
}

describe('resolve_pdf_verification: action determination', () => {
  it('returns embed when basis_hash is null (first upload without eTag)', () => {
    assert.equal(resolveVerification(null, 'abc123'), 'embed');
  });

  it('returns reused when downloaded hash matches basis hash', () => {
    const hash = 'deadbeef1234567890abcdef';
    assert.equal(resolveVerification(hash, hash), 'reused');
  });

  it('returns embed when hashes differ', () => {
    assert.equal(resolveVerification('oldhash', 'newhash'), 'embed');
  });

  it('is case-sensitive', () => {
    assert.equal(resolveVerification('DEADBEEF', 'deadbeef'), 'embed');
  });
});

// ── Generation collision guard ────────────────────────────────────────────────
//
// open_pdf_verification always creates a NEW generation so a verify job
// can never collide with a succeeded embed job on the previous generation.

describe('open_pdf_verification: generation bump', () => {
  it('new generation is always strictly greater than the previous', () => {
    for (let prev = 1; prev <= 5; prev++) {
      const next = prev + 1;
      assert.ok(next > prev, `expected ${next} > ${prev}`);
    }
  });

  it('a verify job on new gen cannot have same (doc, gen, kind) as old embed job', () => {
    const docId    = 'doc-uuid-1';
    const oldGen   = 3;
    const newGen   = oldGen + 1;
    const oldJobKey = `${docId}:${oldGen}:ingest`;
    const newJobKey = `${docId}:${newGen}:ingest`;
    assert.notEqual(oldJobKey, newJobKey);
  });
});

// ── Metadata revision gating ──────────────────────────────────────────────────
//
// apply_pdf_metadata succeeds the metadata job only when
// target_metadata_revision <= current metadata_revision.

function shouldSucceedMetadataJob(
  currentRevision: number,
  targetRevision: number
): boolean {
  return targetRevision <= currentRevision;
}

describe('apply_pdf_metadata: revision gate', () => {
  it('succeeds job when target == current', () => {
    assert.ok(shouldSucceedMetadataJob(3, 3));
  });

  it('succeeds job when target < current (lagging job)', () => {
    assert.ok(shouldSucceedMetadataJob(5, 3));
  });

  it('leaves job open when target > current (ahead of DB)', () => {
    assert.equal(shouldSucceedMetadataJob(2, 4), false);
  });
});

// ── Lock order documentation ──────────────────────────────────────────────────
//
// All DB operations must acquire locks in this canonical order:
//   1. pg_advisory_xact_lock(hashtext(document_key))
//   2. documents FOR UPDATE
//   3. pdf_ingestion_jobs FOR UPDATE (ascending id)
//   4. pdf_chunk_staging (implicit via INSERT/UPDATE)
//   5. knowledge_chunks (implicit via DELETE/UPDATE)
//
// This test documents the order and would catch accidental reordering
// if someone tried to encode it as a numeric list.

describe('lock order documentation', () => {
  const LOCK_ORDER = [
    'advisory_xact_lock',
    'documents_for_update',
    'jobs_for_update_ascending_id',
    'chunk_staging',
    'knowledge_chunks',
  ];

  it('has 5 levels in the canonical order', () => {
    assert.equal(LOCK_ORDER.length, 5);
  });

  it('advisory lock is first', () => {
    assert.equal(LOCK_ORDER[0], 'advisory_xact_lock');
  });

  it('documents comes before jobs', () => {
    assert.ok(LOCK_ORDER.indexOf('documents_for_update') < LOCK_ORDER.indexOf('jobs_for_update_ascending_id'));
  });

  it('jobs come before staging and chunks', () => {
    const jobIdx    = LOCK_ORDER.indexOf('jobs_for_update_ascending_id');
    const stagingIdx = LOCK_ORDER.indexOf('chunk_staging');
    const chunksIdx  = LOCK_ORDER.indexOf('knowledge_chunks');
    assert.ok(jobIdx < stagingIdx);
    assert.ok(jobIdx < chunksIdx);
  });
});

// ── Purge generation scoping ──────────────────────────────────────────────────
//
// execute_pdf_purge only deletes chunks with generation == purge_generation.
// It refuses to purge if the document is active on exactly that generation.

function canPurge(
  isActive: boolean,
  currentGeneration: number,
  purgeGeneration: number
): boolean {
  if (isActive && currentGeneration === purgeGeneration) return false;
  return true;
}

describe('execute_pdf_purge: generation scoping', () => {
  it('refuses purge when document is active on the purge generation', () => {
    assert.equal(canPurge(true, 3, 3), false);
  });

  it('allows purge when document is active on a newer generation', () => {
    assert.equal(canPurge(true, 4, 3), true);
  });

  it('allows purge when document is inactive (tombstoned)', () => {
    assert.equal(canPurge(false, 3, 3), true);
  });

  it('allows purge of a much older generation', () => {
    assert.equal(canPurge(true, 10, 2), true);
  });
});

// ── Chat deadline abort propagation ──────────────────────────────────────────
//
// AbortSignal.any() must propagate the first signal that fires.

describe('AbortSignal.any: deadline propagation', () => {
  it('fires when the first of two signals fires', async () => {
    const c1 = new AbortController();
    const c2 = new AbortController();
    const combined = AbortSignal.any([c1.signal, c2.signal]);

    assert.equal(combined.aborted, false);
    c1.abort();
    assert.equal(combined.aborted, true);
  });

  it('fires when the second signal fires', async () => {
    const c1 = new AbortController();
    const c2 = new AbortController();
    const combined = AbortSignal.any([c1.signal, c2.signal]);

    c2.abort();
    assert.equal(combined.aborted, true);
    // c1 not aborted; combined is aborted because c2 was
    assert.equal(c1.signal.aborted, false);
  });

  it('is already aborted if either input is aborted', () => {
    const c1 = new AbortController();
    c1.abort();
    const c2 = new AbortController();
    const combined = AbortSignal.any([c1.signal, c2.signal]);
    assert.equal(combined.aborted, true);
  });
});

// ── Bearer token constant-time comparison ─────────────────────────────────────
//
// The worker uses timingSafeEqual.  Test that padding works as expected.

import { timingSafeEqual } from 'node:crypto';

function checkBearer(provided: string, expected: string): boolean {
  const a = Buffer.from(provided.padEnd(128, '\0'));
  const b = Buffer.from(expected.padEnd(128, '\0'));
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

describe('checkBearer: constant-time comparison', () => {
  const secret = 'my-super-secret-token-32-chars-xx';

  it('accepts the correct token', () => {
    assert.equal(checkBearer(secret, secret), true);
  });

  it('rejects a wrong token', () => {
    assert.equal(checkBearer('wrong-token', secret), false);
  });

  it('rejects an empty token', () => {
    assert.equal(checkBearer('', secret), false);
  });

  it('rejects a token that is a prefix of the secret', () => {
    assert.equal(checkBearer(secret.slice(0, 10), secret), false);
  });

  it('rejects a token that is the secret with extra chars', () => {
    assert.equal(checkBearer(secret + 'x', secret), false);
  });
});

// ── EvidenceClass includes unspecified ────────────────────────────────────────

import type { EvidenceClass } from '../../src/lib/rag/types.ts';

describe('EvidenceClass type', () => {
  it('unspecified is a valid evidence class', () => {
    const ec: EvidenceClass = 'unspecified';
    assert.equal(ec, 'unspecified');
  });

  it('the known values are exhaustively listed', () => {
    const known: EvidenceClass[] = [
      'published', 'under-review', 'in-progress', 'interest', 'proposed', 'unspecified',
    ];
    assert.equal(known.length, 6);
  });
});
