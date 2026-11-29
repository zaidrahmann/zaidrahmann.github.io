/**
 * POST /api/rag/ingest-worker
 *
 * PDF ingestion worker invoked by:
 *   - pg_net from the storage trigger (best-effort, 2 s timeout)
 *   - pg_cron reconcile (every minute)
 *   - Manual curl for local testing
 *
 * Authentication: constant-time Bearer token check against
 *   PDF_INGEST_WEBHOOK_SECRET environment variable.
 *
 * Response: 202 Accepted immediately; actual work runs via waitUntil()
 *   (Vercel) or is awaited directly (local/non-Vercel).
 *
 * Concurrency: claims and processes one job per invocation.  pg_cron fires
 *   every minute so queued work is drained gradually.  The trigger fires on
 *   every upload so burst uploads are handled quickly.
 *
 * Security:
 *   - Bearer token compared with timingSafeEqual (constant-time).
 *   - Secret never echoed in responses.
 *   - Internal errors are logged but never sent to callers.
 */

export const prerender = false;

import type { APIRoute } from 'astro';
import { timingSafeEqual } from 'node:crypto';
import { getRagConfig } from '../../../lib/rag/config.ts';
import { getSupabaseClient } from '../../../lib/supabase/client.ts';
import { createGeminiClient } from '../../../lib/rag/embeddings.ts';
import { processPdfJob, type ClaimedJob } from '../../../lib/rag/pdf-jobs.ts';
import { log } from '../../../lib/rag/logging.ts';

// Max batch size per invocation (avoid runaway worker).
const MAX_JOBS_PER_INVOCATION = 3;

// ── Constant-time bearer token comparison ─────────────────────────────────────

function checkBearer(authHeader: string | null, expected: string): boolean {
  if (!authHeader) return false;
  const prefix = 'Bearer ';
  if (!authHeader.startsWith(prefix)) return false;
  const provided = authHeader.slice(prefix.length);

  // Pad both to the same length to prevent length-based timing oracle.
  const a = Buffer.from(provided.padEnd(128, '\0'));
  const b = Buffer.from(expected.padEnd(128, '\0'));
  if (a.length !== b.length) return false;

  return timingSafeEqual(a, b);
}

// ── Worker batch ───────────────────────────────────────────────────────────────

async function runBatch(deadlineMs: number | undefined): Promise<void> {
  let config: ReturnType<typeof getRagConfig>;
  try {
    config = getRagConfig();
  } catch (err) {
    log('error', { message: `[ingest-worker] Config error: ${(err as Error).message}` });
    return;
  }

  const supabase = getSupabaseClient(config);
  const gemini   = createGeminiClient(config.geminiApiKey);

  for (let i = 0; i < MAX_JOBS_PER_INVOCATION; i++) {
    // Check deadline before claiming a new job.
    if (deadlineMs !== undefined && Date.now() + 35_000 > deadlineMs) {
      log('info', { message: '[ingest-worker] Deadline approaching; stopping batch early.' });
      break;
    }

    // Claim one job (single-row result or empty).
    const { data: claimRows, error: claimError } = await supabase.rpc('claim_pdf_job');

    if (claimError) {
      log('error', { message: `[ingest-worker] claim_pdf_job error: ${claimError.message}` });
      break;
    }

    const rows = claimRows as ClaimedJob[] | null;
    if (!rows || rows.length === 0) {
      // No more queued work.
      break;
    }

    const job = rows[0]!;
    log('info', { message: `[ingest-worker] Processing job ${job.job_id} kind=${job.job_kind} purpose=${job.job_purpose ?? '-'} doc=${job.document_key}` });

    const result = await processPdfJob(supabase, gemini, config, job, deadlineMs);
    log('info', { message: `[ingest-worker] Job ${result.jobId} → ${result.outcome}${result.error ? ': ' + result.error : ''}` });

    // If we yielded, stop processing more jobs this invocation.
    if (result.outcome === 'yielded') break;
  }
}

// ── Main handler ───────────────────────────────────────────────────────────────

export const POST: APIRoute = async ({ request }) => {
  // ── 1. Auth ────────────────────────────────────────────────────────────────
  let secret: string | undefined;
  try {
    // getRagConfig() reads process.env; we only need the secret here.
    // Avoid a full config parse just to check the secret.
    secret = process.env['PDF_INGEST_WEBHOOK_SECRET'];
  } catch {
    // ignore
  }

  if (!secret) {
    // Not configured — fail closed.
    log('warn', { message: '[ingest-worker] PDF_INGEST_WEBHOOK_SECRET not set; rejecting request.' });
    return new Response(JSON.stringify({ error: 'Not configured.' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (!checkBearer(request.headers.get('Authorization'), secret)) {
    return new Response(JSON.stringify({ error: 'Unauthorized.' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // ── 2. Determine deadline ──────────────────────────────────────────────────
  // On Vercel, getDeadline() returns the UNIX timestamp (ms) at which the
  // platform will terminate the function.  Locally it returns undefined.
  let deadlineMs: number | undefined;
  try {
    const { getDeadline } = await import('@vercel/functions');
    const dl = getDeadline();
    deadlineMs = dl ? dl.getTime() : undefined;
  } catch {
    // @vercel/functions not available locally.
    deadlineMs = undefined;
  }

  // ── 3. Respond immediately, then process ──────────────────────────────────
  const batchPromise = runBatch(deadlineMs);

  if (deadlineMs !== undefined) {
    // On Vercel: extend function lifetime after 202 response.
    try {
      const { waitUntil } = await import('@vercel/functions');
      waitUntil(batchPromise);
    } catch {
      // waitUntil not available — await inline.
      await batchPromise;
    }
  } else {
    // Local: await directly (no waitUntil semantics needed).
    await batchPromise;
  }

  return new Response(JSON.stringify({ accepted: true }), {
    status: 202,
    headers: { 'Content-Type': 'application/json' },
  });
};

// ── Reject non-POST methods ────────────────────────────────────────────────────

export const GET: APIRoute = () =>
  new Response(JSON.stringify({ error: 'Method not allowed.' }), {
    status: 405,
    headers: { 'Content-Type': 'application/json', Allow: 'POST' },
  });
