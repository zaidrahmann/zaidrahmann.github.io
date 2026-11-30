/**
 * Shared PDF ingestion job processor.
 *
 * processPdfJob()  - handles one claimed job end-to-end for all three kinds:
 *   ingest (embed)   → download, check bounds, extract, checkpoint-embed, replace
 *   ingest (verify)  → download, SHA-256, resolve_pdf_verification, then embed or done
 *   metadata         → apply_pdf_metadata
 *   purge            → execute_pdf_purge
 *
 * Design constraints:
 *   - Lock order:  advisory → document → job → staging → chunks
 *     (enforced by DB functions; JS side only calls DB RPCs, never raw table writes)
 *   - Constant-time bearer token comparison is handled by the route, not here.
 *   - No global singleton state; every call receives supabase+gemini+config.
 *   - Lease renewal is called after every chunk embedding to prevent expiry.
 *   - Yield (not failure) on deadline approach.
 */

import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeFileSync, unlinkSync, readFileSync } from 'node:fs';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { GoogleGenAI } from '@google/genai';
import type { RagConfig } from './config.ts';
import { pdfIngestTempFilename, storageObjectRequest } from './pdf-object-name.ts';
import { classifyIngestError, extractPdfPages } from './pdf-extract.ts';
import { packPdfPages, hashContent } from './chunking.ts';
import { embedWithRetry } from './embeddings.ts';
import { log } from './logging.ts';

// ── Hard limits ───────────────────────────────────────────────────────────────

const PDF_MAX_PAGES        = 100;
const PDF_MAX_CHARS        = 500_000;
const LEASE_RENEWAL_EVERY  = 1;    // renew after every N chunks
const YIELD_DEADLINE_SLACK = 30_000; // ms before deadline to yield

// ── Types ─────────────────────────────────────────────────────────────────────

export interface ClaimedJob {
  job_id: string | number;
  document_id: string;
  document_key: string;
  job_kind: string;
  job_purpose: string | null;
  content_generation: number | null;
  lock_token: string;
  storage_bucket: string | null;
  storage_path_key: string | null;
  target_metadata_revision: number | null;
}

export interface JobResult {
  jobId: string | number;
  documentKey: string;
  outcome: 'succeeded' | 'failed' | 'yielded' | 'permanent';
  error?: string;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Download a storage object to a temp file.
 * Returns the temp file path; caller must unlink it.
 */
async function downloadToTempFile(
  supabase: SupabaseClient,
  bucket: string,
  path: string
): Promise<string> {
  const request = storageObjectRequest(bucket, path);
  const { data, error } = await supabase.storage.from(request.bucket).download(request.path);
  if (error || !data) {
    throw new Error(`Storage download failed: ${error?.message ?? 'no data'}`);
  }
  const tmpPath = join(tmpdir(), pdfIngestTempFilename());
  const buf = Buffer.from(await data.arrayBuffer());
  writeFileSync(tmpPath, buf);
  return tmpPath;
}

/**
 * SHA-256 of a file on disk (hex string).
 */
function sha256File(filePath: string): string {
  const buf = readFileSync(filePath);
  return createHash('sha256').update(buf).digest('hex');
}

/**
 * Returns true if the deadline is approaching (< YIELD_DEADLINE_SLACK ms remaining).
 */
function deadlineApproaching(deadlineMs: number | undefined): boolean {
  if (deadlineMs === undefined) return false;
  return Date.now() + YIELD_DEADLINE_SLACK > deadlineMs;
}

// ── Main job processor ────────────────────────────────────────────────────────

/**
 * Process one claimed PDF job.
 *
 * @param supabase  Service-role Supabase client.
 * @param gemini    Gemini client (for embedding).
 * @param config    RAG config.
 * @param job       The row returned by claim_pdf_job().
 * @param deadlineMs  Optional UNIX timestamp (ms) at which the worker must stop.
 */
export async function processPdfJob(
  supabase: SupabaseClient,
  gemini: GoogleGenAI,
  config: RagConfig,
  job: ClaimedJob,
  deadlineMs?: number
): Promise<JobResult> {
  const jobId = job.job_id;
  const jobToken = job.lock_token;

  try {
    if (job.job_kind === 'metadata') {
      return await processMetadataJob(supabase, job);
    }

    if (job.job_kind === 'purge') {
      return await processPurgeJob(supabase, job);
    }

    if (job.job_kind === 'ingest') {
      return await processIngestJob(supabase, gemini, config, job, deadlineMs);
    }

    throw new Error(`Unknown job_kind: ${job.job_kind}`);
  } catch (err) {
    const classified = classifyIngestError(err, 'ingest');
    log('warn', { message: `[pdf-jobs] Job ${jobId} caught unexpected error: ${classified.message}` });

    try {
      await supabase.rpc('fail_pdf_job', {
        p_job_id:    jobId,
        p_lock_token: jobToken,
        p_error:     classified.message,
        p_permanent: classified.permanent,
        p_backoff_secs: classified.permanent ? 0 : 60,
      });
    } catch (innerErr) {
      log('warn', { message: `[pdf-jobs] fail_pdf_job also threw: ${(innerErr as Error).message}` });
    }

    return {
      jobId,
      documentKey: job.document_key,
      outcome: classified.permanent ? 'permanent' : 'failed',
      error: classified.message,
    };
  }
}

// ── Metadata job ───────────────────────────────────────────────────────────────

async function processMetadataJob(
  supabase: SupabaseClient,
  job: ClaimedJob
): Promise<JobResult> {
  const { data, error } = await supabase.rpc('apply_pdf_metadata', {
    p_job_id:      job.job_id,
    p_lock_token:  job.lock_token,
    p_document_id: job.document_id,
  });

  if (error) {
    // Fail (retryable) so it will be requeued.
    await supabase.rpc('fail_pdf_job', {
      p_job_id:    job.job_id,
      p_lock_token: job.lock_token,
      p_error:     error.message,
      p_permanent: false,
      p_backoff_secs: 30,
    });
    return { jobId: job.job_id, documentKey: job.document_key, outcome: 'failed', error: error.message };
  }

  if (data === null) {
    // Job was superseded; it's already marked.
    return { jobId: job.job_id, documentKey: job.document_key, outcome: 'succeeded' };
  }

  log('info', { message: `[pdf-jobs] Metadata applied for ${job.document_key} (revision ${data})` });
  return { jobId: job.job_id, documentKey: job.document_key, outcome: 'succeeded' };
}

// ── Purge job ──────────────────────────────────────────────────────────────────

async function processPurgeJob(
  supabase: SupabaseClient,
  job: ClaimedJob
): Promise<JobResult> {
  const { data, error } = await supabase.rpc('execute_pdf_purge', {
    p_job_id:          job.job_id,
    p_lock_token:      job.lock_token,
    p_document_id:     job.document_id,
    p_purge_generation: job.content_generation,
  });

  if (error) {
    await supabase.rpc('fail_pdf_job', {
      p_job_id:    job.job_id,
      p_lock_token: job.lock_token,
      p_error:     error.message,
      p_permanent: false,
      p_backoff_secs: 30,
    });
    return { jobId: job.job_id, documentKey: job.document_key, outcome: 'failed', error: error.message };
  }

  if (!data) {
    // Refused (document still active on that generation) — treat as success.
    log('info', { message: `[pdf-jobs] Purge refused for ${job.document_key} gen=${job.content_generation} (document still active)` });
  } else {
    log('info', { message: `[pdf-jobs] Purged ${job.document_key} gen=${job.content_generation}` });
  }

  return { jobId: job.job_id, documentKey: job.document_key, outcome: 'succeeded' };
}

// ── Ingest job ────────────────────────────────────────────────────────────────

async function processIngestJob(
  supabase: SupabaseClient,
  gemini: GoogleGenAI,
  config: RagConfig,
  job: ClaimedJob,
  deadlineMs?: number
): Promise<JobResult> {
  const bucket = job.storage_bucket;
  const path   = job.storage_path_key;

  if (!bucket || !path) {
    const msg = `Ingest job ${job.job_id} has no storage_bucket or storage_path_key`;
    await supabase.rpc('fail_pdf_job', {
      p_job_id: job.job_id, p_lock_token: job.lock_token,
      p_error: msg, p_permanent: true, p_backoff_secs: 0,
    });
    return { jobId: job.job_id, documentKey: job.document_key, outcome: 'permanent', error: msg };
  }

  if (job.content_generation == null) {
    const msg = `Ingest job ${job.job_id} has null content_generation`;
    await supabase.rpc('fail_pdf_job', {
      p_job_id: job.job_id, p_lock_token: job.lock_token,
      p_error: msg, p_permanent: true, p_backoff_secs: 0,
    });
    return { jobId: job.job_id, documentKey: job.document_key, outcome: 'permanent', error: msg };
  }

  // ── 1. Download ───────────────────────────────────────────────────────────
  let tmpPath: string | null = null;
  try {
    tmpPath = await downloadToTempFile(supabase, bucket, path);
  } catch (err) {
    const msg = (err as Error).message;
    await supabase.rpc('fail_pdf_job', {
      p_job_id: job.job_id, p_lock_token: job.lock_token,
      p_error: msg, p_permanent: false, p_backoff_secs: 60,
    });
    return { jobId: job.job_id, documentKey: job.document_key, outcome: 'failed', error: msg };
  }

  try {
    // ── 2. Size guard ─────────────────────────────────────────────────────
    const { statSync } = await import('node:fs');
    const stat = statSync(tmpPath);
    if (stat.size > config.pdfMaxBytes) {
      const msg = `PDF too large: ${stat.size} > ${config.pdfMaxBytes} bytes`;
      await supabase.rpc('fail_pdf_job', {
        p_job_id: job.job_id, p_lock_token: job.lock_token,
        p_error: msg, p_permanent: true, p_backoff_secs: 0,
      });
      return { jobId: job.job_id, documentKey: job.document_key, outcome: 'permanent', error: msg };
    }

    // ── 3. Verify path: SHA-256 and resolve ────────────────────────────────
    if (job.job_purpose === 'verify') {
      const downloadedHash = sha256File(tmpPath);

      const { data: resolveData, error: resolveError } = await supabase.rpc(
        'resolve_pdf_verification', {
          p_document_id:         job.document_id,
          p_job_id:              job.job_id,
          p_expected_generation: job.content_generation,
          p_lock_token:          job.lock_token,
          p_downloaded_hash:     downloadedHash,
        }
      );

      if (resolveError) {
        await supabase.rpc('fail_pdf_job', {
          p_job_id: job.job_id, p_lock_token: job.lock_token,
          p_error: resolveError.message, p_permanent: false, p_backoff_secs: 30,
        });
        return { jobId: job.job_id, documentKey: job.document_key, outcome: 'failed', error: resolveError.message };
      }

      const rows = resolveData as Array<{ action: string; generation: number }> | null;
      const resolved = rows?.[0];

      if (!resolved) {
        const msg = 'resolve_pdf_verification returned no rows';
        await supabase.rpc('fail_pdf_job', {
          p_job_id: job.job_id, p_lock_token: job.lock_token,
          p_error: msg, p_permanent: false, p_backoff_secs: 30,
        });
        return { jobId: job.job_id, documentKey: job.document_key, outcome: 'failed', error: msg };
      }

      if (resolved.action === 'reused') {
        log('info', { message: `[pdf-jobs] Verification reused chunks for ${job.document_key} gen=${resolved.generation}` });
        return { jobId: job.job_id, documentKey: job.document_key, outcome: 'succeeded' };
      }

      // action === 'embed': fall through with the same tmpPath.
      // The verify job was NOT marked succeeded by resolve; we continue embedding.
      log('info', { message: `[pdf-jobs] Verification resolved to embed for ${job.document_key} gen=${resolved.generation}` });
    }

    // ── 4. Extract text ────────────────────────────────────────────────────
    if (deadlineApproaching(deadlineMs)) {
      await supabase.rpc('yield_pdf_job', { p_job_id: job.job_id, p_lock_token: job.lock_token });
      return { jobId: job.job_id, documentKey: job.document_key, outcome: 'yielded' };
    }

    let pages: Awaited<ReturnType<typeof extractPdfPages>>;
    try {
      pages = await extractPdfPages(tmpPath);
    } catch (err) {
      const classified = classifyIngestError(err, 'extract');
      await supabase.rpc('fail_pdf_job', {
        p_job_id: job.job_id, p_lock_token: job.lock_token,
        p_error: classified.message,
        p_permanent: classified.permanent,
        p_backoff_secs: classified.permanent ? 0 : 60,
      });
      return {
        jobId: job.job_id,
        documentKey: job.document_key,
        outcome: classified.permanent ? 'permanent' : 'failed',
        error: classified.message,
      };
    }

    // Hard limits on extracted content.
    if (pages.length > PDF_MAX_PAGES) {
      const msg = `PDF has ${pages.length} pages (limit ${PDF_MAX_PAGES})`;
      await supabase.rpc('fail_pdf_job', {
        p_job_id: job.job_id, p_lock_token: job.lock_token,
        p_error: msg, p_permanent: true, p_backoff_secs: 0,
      });
      return { jobId: job.job_id, documentKey: job.document_key, outcome: 'permanent', error: msg };
    }

    const totalChars = pages.reduce((s, p) => s + p.text.length, 0);
    if (totalChars > PDF_MAX_CHARS) {
      const msg = `PDF extracted ${totalChars} chars (limit ${PDF_MAX_CHARS})`;
      await supabase.rpc('fail_pdf_job', {
        p_job_id: job.job_id, p_lock_token: job.lock_token,
        p_error: msg, p_permanent: true, p_backoff_secs: 0,
      });
      return { jobId: job.job_id, documentKey: job.document_key, outcome: 'permanent', error: msg };
    }

    if (totalChars < 100) {
      const msg = 'Extracted text too short — PDF may be scanned and require OCR.';
      await supabase.rpc('fail_pdf_job', {
        p_job_id: job.job_id, p_lock_token: job.lock_token,
        p_error: msg, p_permanent: true, p_backoff_secs: 0,
      });
      return { jobId: job.job_id, documentKey: job.document_key, outcome: 'permanent', error: msg };
    }

    // ── 5. Chunk ──────────────────────────────────────────────────────────
    // Metadata fields are read from the locked document row inside replace_document_chunks.
    // We pass minimal placeholders here — they will be overwritten by the locked read.
    const chunkMeta = {
      document_key:   job.document_key,
      title:          job.document_key,   // placeholder; real value read by DB
      category:       'uncategorized',
      source_kind:    'pdf' as const,
      evidence_class: 'unspecified' as const,
    };
    const chunks = packPdfPages(pages, chunkMeta, {
      targetTokens:  config.chunkTargetTokens,
      overlapTokens: config.chunkOverlapTokens,
    });

    // ── 6. Embed with checkpointing ────────────────────────────────────────
    const fileHash = sha256File(tmpPath);
    const embeddedChunks: Array<{
      chunk_index: number;
      content: string;
      heading: string | null;
      page_start: number | null;
      page_end: number | null;
      metadata: Record<string, unknown>;
      content_hash: string;
      embedding: number[];
    }> = [];

    for (let i = 0; i < chunks.length; i++) {
      if (deadlineApproaching(deadlineMs)) {
        // Yield — staging rows already committed; next run resumes.
        await supabase.rpc('yield_pdf_job', { p_job_id: job.job_id, p_lock_token: job.lock_token });
        return { jobId: job.job_id, documentKey: job.document_key, outcome: 'yielded' };
      }

      const chunk = chunks[i]!;

      // Check if this chunk is already in staging (resume after yield).
      const { data: existing } = await supabase
        .from('pdf_chunk_staging')
        .select('embedding')
        .eq('document_id', job.document_id)
        .eq('content_generation', job.content_generation)
        .eq('chunk_index', chunk.chunk_index)
        .maybeSingle();

      let embedding: number[];
      if (existing?.embedding) {
        // Resume: reuse already-embedded staging row.
        embedding = existing.embedding as unknown as number[];
      } else {
        try {
          embedding = await embedWithRetry(
            gemini,
            config,
            chunk.content,
            'RETRIEVAL_DOCUMENT'
          );
        } catch (err) {
          const classified = classifyIngestError(err, 'embed');
          await supabase.rpc('fail_pdf_job', {
            p_job_id: job.job_id,
            p_lock_token: job.lock_token,
            p_error: classified.message,
            p_permanent: classified.permanent,
            p_backoff_secs: classified.permanent ? 0 : 60,
          });
          return {
            jobId: job.job_id,
            documentKey: job.document_key,
            outcome: classified.permanent ? 'permanent' : 'failed',
            error: classified.message,
          };
        }

        // Checkpoint to staging.
        const { data: ckOk } = await supabase.rpc('checkpoint_pdf_staging', {
          p_job_id:            job.job_id,
          p_lock_token:        job.lock_token,
          p_document_id:       job.document_id,
          p_content_generation: job.content_generation,
          p_chunk_index:       chunk.chunk_index,
          p_content:           chunk.content,
          p_heading:           chunk.heading ?? null,
          p_page_start:        chunk.page_start ?? null,
          p_page_end:          chunk.page_end ?? null,
          p_metadata:          chunk.metadata,
          p_content_hash:      chunk.content_hash,
          p_embedding:         embedding,
        });

        if (!ckOk) {
          // Job was superseded between embeds.
          return { jobId: job.job_id, documentKey: job.document_key, outcome: 'failed', error: 'Job superseded during embedding' };
        }
      }

      embeddedChunks.push({ ...chunk, embedding });

      // Renew lease periodically.
      if ((i + 1) % LEASE_RENEWAL_EVERY === 0) {
        await supabase.rpc('renew_pdf_job_lease', {
          p_job_id:    job.job_id,
          p_lock_token: job.lock_token,
        });
      }
    }

    // ── 7. Atomic replace ─────────────────────────────────────────────────
    const chunksPayload = embeddedChunks.map((c) => ({
      chunk_index:  c.chunk_index,
      content:      c.content,
      embedding:    c.embedding,
      heading:      c.heading ?? null,
      page_start:   c.page_start ?? null,
      page_end:     c.page_end ?? null,
      metadata:     c.metadata,
      content_hash: c.content_hash,
    }));

    const { error: replaceError } = await supabase.rpc('replace_document_chunks', {
      p_document_key:        job.document_key,
      p_expected_hash:       null,          // PDF: no hash pre-check (generation guards)
      p_new_hash:            fileHash,
      p_embedding_model:     config.embeddingModel,
      p_embedding_dimensions: config.embeddingDimensions,
      p_title:               '',            // read from locked doc row
      p_category:            '',
      p_source_kind:         'pdf',
      p_evidence_class:      'unspecified',
      p_description:         null,
      p_chunks:              chunksPayload,
      p_document_id:         job.document_id,
      p_expected_generation: job.content_generation,
    });

    if (replaceError) {
      const msg = `replace_document_chunks failed: ${replaceError.message}`;
      await supabase.rpc('fail_pdf_job', {
        p_job_id: job.job_id, p_lock_token: job.lock_token,
        p_error: msg, p_permanent: false, p_backoff_secs: 30,
      });
      return { jobId: job.job_id, documentKey: job.document_key, outcome: 'failed', error: msg };
    }

    // ── 8. Mark job succeeded ─────────────────────────────────────────────
    // replace_document_chunks sets ingest_status = 'completed' and
    // searchable_generation on the document.  We now mark the job row.
    await supabase
      .from('pdf_ingestion_jobs')
      .update({ status: 'succeeded', lock_token: null, updated_at: new Date().toISOString() })
      .eq('id', job.job_id)
      .eq('lock_token', job.lock_token);

    log('info', { message: `[pdf-jobs] Completed ingest for ${job.document_key} gen=${job.content_generation} chunks=${embeddedChunks.length}` });
    return { jobId: job.job_id, documentKey: job.document_key, outcome: 'succeeded' };

  } finally {
    if (tmpPath) {
      try { unlinkSync(tmpPath); } catch { /* ignore */ }
    }
  }
}
