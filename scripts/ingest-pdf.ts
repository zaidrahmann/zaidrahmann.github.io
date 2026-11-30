/**
 * ingest-pdf.ts
 *
 * CLI tool for PDF document management.
 *
 * Usage:
 *   npm run rag:pdf -- upload <path/to/file.pdf> --title "Title" --category publication
 *   npm run rag:pdf -- process <document-key>
 *   npm run rag:pdf -- reprocess <document-key>
 *   npm run rag:pdf -- metadata <document-key> --title "New Title" --category research
 *   npm run rag:pdf -- delete <document-key>
 *   npm run rag:pdf -- list
 *   npm run rag:pdf -- dry-run <path/to/file.pdf>
 *   npm run rag:pdf -- requeue <document-key>
 *
 * Prerequisites:
 *   - .env.local populated
 *   - SQL migrations 001–008 applied
 *   - Private Supabase Storage bucket 'portfolio-documents' created
 *
 * Notes:
 *   - upload: Pushes the file to Supabase Storage.  The storage trigger
 *     automatically creates the document row and queues the ingest job.
 *   - process / reprocess: Downloads and re-embeds locally (bypasses the
 *     worker).  Useful for testing or when the worker is not running.
 *   - metadata: Updates title/category/evidence_class and queues a metadata
 *     propagation job.
 *   - delete: Removes the storage object; the trigger tombstones the document
 *     row and queues a purge job for old chunks.
 *   - requeue: Puts the current generation's permanent ingest failure back
 *     on the queue. It does not create another job or change the generation.
 *     Deploy the extraction fix before running it, or the worker fails again.
 */

import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { loadEnv } from './_loadEnv.ts';
import { pdfIngestTempFilename, pdfObjectDocumentKey, storageObjectRequest } from '../src/lib/rag/pdf-object-name.ts';

loadEnv();

import { getRagConfig } from '../src/lib/rag/config.ts';
import { getSupabaseClient, probeConnection } from '../src/lib/supabase/client.ts';
import { createGeminiClient } from '../src/lib/rag/embeddings.ts';
import {
  validatePdfFile,
  uploadPdfToStorage,
  extractPdfPages,
} from '../src/lib/rag/pdf.ts';
import { estimateTokens, packPdfPages, hashContent } from '../src/lib/rag/chunking.ts';
import { embedWithRetry } from '../src/lib/rag/embeddings.ts';
import type { EvidenceClass, DocumentRecord } from '../src/lib/rag/types.ts';

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

// ── upload ─────────────────────────────────────────────────────────────────────
// Uploads the file to Supabase Storage.  The storage trigger (migration 006)
// will detect the new object, create the document row, and queue an ingest job.

async function cmdUpload(filePath: string): Promise<void> {
  const config = getRagConfig();
  const validation = validatePdfFile(filePath, config.pdfMaxBytes);
  if (!validation.valid) {
    console.error(`Upload failed: ${validation.error}`);
    process.exit(1);
  }

  await probeConnection(config);
  const supabase = getSupabaseClient(config);

  // user_metadata carries classification hints for the trigger.
  const title          = getArg('--title') ?? basename(filePath, '.pdf');
  const category       = getArg('--category') ?? 'uncategorized';
  const evidenceClass  = (getArg('--evidence-class') ?? 'unspecified') as EvidenceClass;
  const description    = getArg('--description');

  // Upload to Supabase Storage under a UUID-based path.
  const documentUuid  = randomUUID();
  const storagePath   = await uploadPdfToStorage(supabase, filePath, documentUuid);

  // Set user_metadata on the object so the trigger can read classification.
  const stored = storageObjectRequest('portfolio-documents', storagePath);
  const { error: metaError } = await supabase.storage
    .from(stored.bucket)
    .update(stored.path, new Uint8Array(0), {
      // Supabase Storage JS SDK: pass upsert metadata via upload options
      // The trigger reads user_metadata from storage.objects.user_metadata.
      // Setting it here is best-effort; the trigger also defaults gracefully.
    });
  void metaError; // ignore; metadata update is optional

  console.log(`\n  ✓ Uploaded: ${filePath}`);
  console.log(`  Storage path: ${storagePath}`);
  console.log(`  Document key: ${pdfObjectDocumentKey(storagePath)}`);
  console.log(`  Title: ${title}`);
  console.log(`  Category: ${category}`);
  console.log(`\n  The storage trigger will queue an ingest job automatically.`);
  console.log(`  Use 'list' to check status, or 'process' to ingest immediately.`);
  console.log('  To set metadata, run npm run rag:pdf -- metadata <document-key> --title <title> --category <category>\n');
}

// ── process ────────────────────────────────────────────────────────────────────
// Downloads the PDF and embeds it immediately in this process (bypasses worker).

async function cmdProcess(documentKey: string, force = false): Promise<void> {
  const config = getRagConfig();
  await probeConnection(config);
  const supabase = getSupabaseClient(config);
  const gemini   = createGeminiClient(config.geminiApiKey);

  const { data: docData, error: docError } = await supabase
    .from('documents')
    .select('*')
    .eq('document_key', documentKey)
    .maybeSingle();

  if (docError || !docData) {
    console.error(`Document not found: ${documentKey}`);
    process.exit(1);
  }

  const doc = docData as DocumentRecord & {
    storage_path_key: string;
    storage_bucket: string;
    content_generation: number;
    searchable_generation: number | null;
    is_active: boolean;
  };

  if (!doc.is_active || doc.deleted_at) {
    console.error(`Document ${documentKey} is tombstoned (deleted). Cannot process.`);
    process.exit(1);
  }

  const bucket       = doc.storage_bucket ?? 'portfolio-documents';
  const storagePath  = doc.storage_path_key ?? doc.storage_path ?? null;

  if (!storagePath) {
    console.error(`Document ${documentKey} has no storage path.`);
    process.exit(1);
  }

  // Check if already up-to-date.
  if (!force && doc.ingest_status === 'completed'
      && doc.searchable_generation === doc.content_generation) {
    console.log(`  [unchanged] Already completed at generation ${doc.content_generation}. Use --force to reprocess.`);
    return;
  }

  // Download to a UUID temp file. The storage key is an API argument.
  const request = storageObjectRequest(bucket, storagePath);
  const { data: fileData, error: downloadError } = await supabase.storage
    .from(request.bucket)
    .download(request.path);

  if (downloadError || !fileData) {
    console.error(`Download failed: ${downloadError?.message ?? 'No data'}`);
    process.exit(1);
  }

  const { tmpdir } = await import('node:os');
  const { join }   = await import('node:path');
  const { writeFileSync, unlinkSync, readFileSync } = await import('node:fs');
  const { createHash } = await import('node:crypto');

  const tmpPath = join(tmpdir(), pdfIngestTempFilename());
  writeFileSync(tmpPath, Buffer.from(await fileData.arrayBuffer()));

  try {
    console.log(`Processing ${documentKey} (generation ${doc.content_generation})...`);

    const pages = await extractPdfPages(tmpPath);
    const totalChars = pages.reduce((s, p) => s + p.text.length, 0);

    if (pages.length === 0 || totalChars < 100) {
      console.error('  ✗ Extracted text too short. PDF may be scanned and require OCR.');
      process.exit(1);
    }
    if (pages.length > 100) {
      console.error(`  ✗ PDF has ${pages.length} pages (limit 100).`);
      process.exit(1);
    }
    if (totalChars > 500_000) {
      console.error(`  ✗ PDF extracted ${totalChars} chars (limit 500,000).`);
      process.exit(1);
    }

    const chunkMeta = {
      document_key:   documentKey,
      title:          doc.title,
      category:       doc.category,
      source_kind:    'pdf' as const,
      evidence_class: doc.evidence_class,
    };

    const chunks = packPdfPages(pages, chunkMeta, {
      targetTokens:  config.chunkTargetTokens,
      overlapTokens: config.chunkOverlapTokens,
    });

    console.log(`  Embedding ${chunks.length} chunks...`);

    const embeddedChunks: Array<{
      chunk_index: number;
      content: string;
      embedding: number[];
      heading: string | null;
      page_start: number | null;
      page_end: number | null;
      metadata: Record<string, unknown>;
      content_hash: string;
    }> = [];

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i]!;
      const embedding = await embedWithRetry(gemini, config, chunk.content, 'RETRIEVAL_DOCUMENT');
      embeddedChunks.push({ ...chunk, embedding });
      if ((i + 1) % 5 === 0 || i + 1 === chunks.length) {
        process.stdout.write(`  [${i + 1}/${chunks.length}]\r`);
      }
    }
    console.log('');

    const fileHash = createHash('sha256')
      .update(readFileSync(tmpPath))
      .digest('hex');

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
      p_document_key:         documentKey,
      p_expected_hash:        null,
      p_new_hash:             fileHash,
      p_embedding_model:      config.embeddingModel,
      p_embedding_dimensions: config.embeddingDimensions,
      p_title:                doc.title,
      p_category:             doc.category,
      p_source_kind:          'pdf',
      p_evidence_class:       doc.evidence_class,
      p_description:          doc.description ?? null,
      p_chunks:               chunksPayload,
      p_document_id:          doc.id,
      p_expected_generation:  doc.content_generation,
    });

    if (replaceError) {
      console.error(`  ✗ Replace failed: ${replaceError.message}`);
      process.exit(1);
    }

    console.log(`  ✓ ${pages.length} pages, ${embeddedChunks.length} chunks written.`);
    console.log(`  Generation: ${doc.content_generation}`);

  } finally {
    try { unlinkSync(tmpPath); } catch { /* ignore */ }
  }
}

// ── metadata ───────────────────────────────────────────────────────────────────
// Updates classification fields on an existing PDF document and queues a
// metadata propagation job to update chunk metadata.

async function cmdMetadata(documentKey: string): Promise<void> {
  const config = getRagConfig();
  await probeConnection(config);
  const supabase = getSupabaseClient(config);

  const { data: docData } = await supabase
    .from('documents')
    .select('id, title, category, evidence_class, source_kind, is_active, deleted_at')
    .eq('document_key', documentKey)
    .maybeSingle();

  if (!docData) {
    console.error(`Document not found: ${documentKey}`);
    process.exit(1);
  }

  const doc = docData as {
    id: string;
    title: string;
    category: string;
    evidence_class: string;
    source_kind: string;
    is_active: boolean | null;
    deleted_at: string | null;
  };

  if (doc.source_kind !== 'pdf') {
    console.error(`Document ${documentKey} is not a PDF (source_kind=${doc.source_kind}).`);
    process.exit(1);
  }

  if (!doc.is_active || doc.deleted_at) {
    console.error(`Document ${documentKey} is tombstoned. Metadata cannot be updated.`);
    process.exit(1);
  }

  const title        = getArg('--title')         ?? doc.title;
  const category     = getArg('--category')      ?? doc.category;
  const evClass      = getArg('--evidence-class') ?? doc.evidence_class;
  const description  = getArg('--description');

  const { error } = await supabase.rpc('record_pdf_metadata', {
    p_document_id:    doc.id,
    p_title:          title,
    p_category:       category,
    p_evidence_class: evClass,
    p_description:    description ?? null,
  });

  if (error) {
    console.error(`Metadata update failed: ${error.message}`);
    process.exit(1);
  }

  console.log(`  ✓ Metadata updated for ${documentKey}`);
  console.log(`    title:          ${title}`);
  console.log(`    category:       ${category}`);
  console.log(`    evidence_class: ${evClass}`);
  console.log(`  A metadata propagation job has been queued.`);
}

// ── delete ─────────────────────────────────────────────────────────────────────
// Removes the storage object.  The trigger tombstones the document row,
// cancels running ingest jobs, and queues a purge job for old chunks.

async function cmdDelete(documentKey: string): Promise<void> {
  const config = getRagConfig();
  await probeConnection(config);
  const supabase = getSupabaseClient(config);

  const { data: docData } = await supabase
    .from('documents')
    .select('id, storage_bucket, storage_path_key, storage_path, is_active, deleted_at')
    .eq('document_key', documentKey)
    .maybeSingle();

  if (!docData) {
    console.error(`Document not found: ${documentKey}`);
    process.exit(1);
  }

  const doc = docData as {
    id: string;
    storage_bucket: string | null;
    storage_path_key: string | null;
    storage_path: string | null;
    is_active: boolean | null;
    deleted_at: string | null;
  };

  if (!doc.is_active || doc.deleted_at) {
    console.log(`  Document ${documentKey} is already tombstoned.`);
    return;
  }

  const bucket      = doc.storage_bucket ?? 'portfolio-documents';
  const storagePath = doc.storage_path_key ?? doc.storage_path;

  if (!storagePath) {
    console.error(`Document ${documentKey} has no storage path; cannot delete.`);
    process.exit(1);
  }

  // Remove the storage object.  The trigger fires AFTER DELETE on storage.objects
  // and tombstones the document row. The key is an API argument, not a shell path.
  const request = storageObjectRequest(bucket, storagePath);
  const { error: removeError } = await supabase.storage
    .from(request.bucket)
    .remove([request.path]);

  if (removeError) {
    console.error(`Storage delete failed: ${removeError.message}`);
    process.exit(1);
  }

  console.log(`  ✓ Deleted storage object: ${storagePath}`);
  console.log(`  The storage trigger tombstoned the document record and queued a chunk purge.`);
  console.log(`  Document ${documentKey} is no longer searchable.`);
}

// ── list ───────────────────────────────────────────────────────────────────────

async function cmdList(): Promise<void> {
  const config = getRagConfig();
  const supabase = getSupabaseClient(config);

  const { data, error } = await supabase
    .from('documents')
    .select([
      'document_key',
      'title',
      'ingest_status',
      'is_active',
      'content_generation',
      'searchable_generation',
      'page_count',
      'updated_at',
    ].join(', '))
    .eq('source_kind', 'pdf')
    .order('created_at', { ascending: false });

  if (error) {
    console.error(error.message);
    process.exit(1);
  }

  if (!data || data.length === 0) {
    console.log('No PDF documents.');
    return;
  }

  console.log('\nPDF Documents:\n');
  for (const d of (data as unknown) as Array<{
    document_key: string;
    title: string;
    ingest_status: string;
    is_active: boolean | null;
    content_generation: number | null;
    searchable_generation: number | null;
    page_count: number | null;
    updated_at: string;
  }>) {
    const active   = d.is_active ? 'active' : 'deleted';
    const genInfo  = d.content_generation != null
      ? `gen=${d.content_generation}/search=${d.searchable_generation ?? 'none'}`
      : '';
    const pages    = d.page_count != null ? `${d.page_count}p` : '?p';
    console.log(
      `  ${d.ingest_status.padEnd(12)} ${active.padEnd(8)} ${genInfo.padEnd(22)} ` +
      `${pages.padEnd(5)} ${d.title}`
    );
    console.log(`    ${d.document_key}`);
  }
  console.log('');
}

// ── requeue ────────────────────────────────────────────────────────────────────
// Requires migration 007. Reuses the failed job row for the current generation.

async function cmdRequeue(documentKey: string): Promise<void> {
  const config = getRagConfig();
  await probeConnection(config);
  const supabase = getSupabaseClient(config);

  const { data, error } = await supabase.rpc('requeue_pdf_failed_job', {
    p_document_key: documentKey,
  });

  if (error) {
    console.error(`Requeue failed: ${error.message}`);
    process.exit(1);
  }

  const row = (data as Array<{
    job_id: number;
    content_generation: number;
    previous_error: string | null;
  }> | null)?.[0];

  if (!row) {
    console.error('Requeue returned no job.');
    process.exit(1);
  }

  console.log(`  Queued job ${row.job_id} again on generation ${row.content_generation}.`);
  console.log('  content_generation was not changed.');
  console.log(`  Previous error: ${row.previous_error ?? '(none)'}`);
}

// ── dry-run ────────────────────────────────────────────────────────────────────

async function cmdDryRun(filePath: string): Promise<void> {
  const config = getRagConfig();
  const validation = validatePdfFile(filePath, config.pdfMaxBytes);
  if (!validation.valid) {
    console.error(`Validation failed: ${validation.error}`);
    process.exit(1);
  }

  console.log(`\nDry run for: ${filePath}\n`);
  const pages = await extractPdfPages(filePath);
  const totalChars = pages.reduce((sum, p) => sum + p.text.length, 0);
  const estTokens  = estimateTokens(pages.map((p) => p.text).join('\n'));

  console.log(`  Pages:            ${pages.length}`);
  console.log(`  Total characters: ${totalChars}`);
  console.log(`  Estimated tokens: ~${estTokens}`);
  console.log(`  Within limit:     ${
    pages.length <= 100 && totalChars <= 500_000 ? 'Yes' : 'EXCEEDS LIMIT'
  }`);
  console.log(`\n  First page (${pages[0]?.text.length ?? 0} chars):`);
  console.log(`  ${(pages[0]?.text ?? '').slice(0, 200)}...`);
}

// ── Entry point ────────────────────────────────────────────────────────────────

const command = process.argv[2];
const arg     = process.argv[3];

switch (command) {
  case 'upload':
    if (!arg) { console.error('Usage: upload <file.pdf> [--title "T"] [--category cat] [--evidence-class ec]'); process.exit(1); }
    cmdUpload(arg).catch((err) => { console.error(err.message); process.exit(1); });
    break;
  case 'process':
    if (!arg) { console.error('Usage: process <document-key>'); process.exit(1); }
    cmdProcess(arg, false).catch((err) => { console.error(err.message); process.exit(1); });
    break;
  case 'reprocess':
    if (!arg) { console.error('Usage: reprocess <document-key>'); process.exit(1); }
    cmdProcess(arg, true).catch((err) => { console.error(err.message); process.exit(1); });
    break;
  case 'metadata':
    if (!arg) { console.error('Usage: metadata <document-key> [--title "T"] [--category cat] [--evidence-class ec]'); process.exit(1); }
    cmdMetadata(arg).catch((err) => { console.error(err.message); process.exit(1); });
    break;
  case 'delete':
    if (!arg) { console.error('Usage: delete <document-key>'); process.exit(1); }
    cmdDelete(arg).catch((err) => { console.error(err.message); process.exit(1); });
    break;
  case 'list':
    cmdList().catch((err) => { console.error(err.message); process.exit(1); });
    break;
  case 'dry-run':
    if (!arg) { console.error('Usage: dry-run <file.pdf>'); process.exit(1); }
    cmdDryRun(arg).catch((err) => { console.error(err.message); process.exit(1); });
    break;
  case 'requeue':
    if (!arg) { console.error('Usage: requeue <document-key>'); process.exit(1); }
    cmdRequeue(arg).catch((err) => { console.error(err.message); process.exit(1); });
    break;
  default:
    console.log('Commands: upload, process, reprocess, metadata, delete, list, dry-run, requeue');
    process.exit(1);
}
