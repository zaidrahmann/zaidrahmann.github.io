/**
 * ingest-pdf.ts
 *
 * CLI tool for PDF document management.
 *
 * Usage:
 *   npm run rag:pdf -- upload <path/to/file.pdf> --title "Title" --category publication
 *   npm run rag:pdf -- process <document-key>
 *   npm run rag:pdf -- reprocess <document-key>
 *   npm run rag:pdf -- delete <document-key>
 *   npm run rag:pdf -- list
 *   npm run rag:pdf -- dry-run <path/to/file.pdf>
 *
 * Prerequisites:
 *   - .env.local populated
 *   - SQL migrations 001–005 applied
 *   - Private Supabase Storage bucket 'portfolio-documents' created
 */

import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { loadEnv } from './_loadEnv.ts';

loadEnv();

import { getRagConfig } from '../src/lib/rag/config.ts';
import { getSupabaseClient, probeConnection } from '../src/lib/supabase/client.ts';
import { createGeminiClient } from '../src/lib/rag/embeddings.ts';
import {
  validatePdfFile,
  uploadPdfToStorage,
  processPdf,
  extractPdfPages,
} from '../src/lib/rag/pdf.ts';
import { estimateTokens } from '../src/lib/rag/chunking.ts';
import type { EvidenceClass } from '../src/lib/rag/types.ts';

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

async function cmdUpload(filePath: string): Promise<void> {
  const config = getRagConfig();
  const validation = validatePdfFile(filePath, config.pdfMaxBytes);
  if (!validation.valid) {
    console.error(`Upload failed: ${validation.error}`);
    process.exit(1);
  }

  const title = getArg('--title') ?? basename(filePath, '.pdf');
  const category = getArg('--category') ?? 'publication';
  const evidenceClass = (getArg('--evidence-class') ?? 'published') as EvidenceClass;
  const description = getArg('--description');

  await probeConnection(config);
  const supabase = getSupabaseClient(config);

  // Create document record first
  const documentUuid = randomUUID();
  const documentKey = `pdf/${documentUuid}/${basename(filePath)}`;

  const storagePath = await uploadPdfToStorage(supabase, filePath, documentUuid);

  const { error: insertError } = await supabase.from('documents').insert({
    id: documentUuid,
    document_key: documentKey,
    title,
    filename: basename(filePath),
    storage_path: storagePath,
    source_kind: 'pdf',
    category,
    evidence_class: evidenceClass,
    description: description ?? null,
    ingest_status: 'uploaded',
  });

  if (insertError) {
    console.error(`Failed to create document record: ${insertError.message}`);
    process.exit(1);
  }

  console.log(`\n  Uploaded: ${filePath}`);
  console.log(`  Document key: ${documentKey}`);
  console.log(`  Storage path: ${storagePath}`);
  console.log(`\n  Run process to ingest:`);
  console.log(`  npm run rag:pdf -- process "${documentKey}"\n`);
}

async function cmdProcess(documentKey: string, force = false): Promise<void> {
  const config = getRagConfig();
  await probeConnection(config);
  const supabase = getSupabaseClient(config);
  const client = createGeminiClient(config.geminiApiKey);

  // Fetch document record
  const { data: docData, error: docError } = await supabase
    .from('documents')
    .select('*')
    .eq('document_key', documentKey)
    .maybeSingle();

  if (docError || !docData) {
    console.error(`Document not found: ${documentKey}`);
    process.exit(1);
  }

  const doc = docData as {
    storage_path: string;
    title: string;
    category: string;
    evidence_class: EvidenceClass;
    description: string | null;
  };

  // Download from storage to a temp file
  const { data: fileData, error: downloadError } = await supabase.storage
    .from('portfolio-documents')
    .download(doc.storage_path);

  if (downloadError || !fileData) {
    console.error(`Download failed: ${downloadError?.message ?? 'No data returned'}`);
    process.exit(1);
  }

  // Write to temp file
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { writeFileSync, unlinkSync } = await import('node:fs');

  const tmpPath = join(tmpdir(), `rag-pdf-${randomUUID()}.pdf`);
  const arrayBuffer = await fileData.arrayBuffer();
  writeFileSync(tmpPath, Buffer.from(arrayBuffer));

  try {
    console.log(`Processing ${documentKey}...`);
    const result = await processPdf(supabase, client, config, documentKey, tmpPath, {
      title: doc.title,
      category: doc.category,
      evidenceClass: doc.evidence_class,
      description: doc.description ?? undefined,
    }, force);

    switch (result.status) {
      case 'skipped':
        console.log('  [unchanged] Content hash matches. Use --force to reprocess.');
        break;
      case 'completed':
        console.log(`  ✓ ${result.pageCount} pages, ${result.chunksWritten} chunks written.`);
        break;
      case 'failed':
        console.error(`  ✗ ${result.error}`);
        process.exit(1);
    }
  } finally {
    unlinkSync(tmpPath);
  }
}

async function cmdDelete(documentKey: string): Promise<void> {
  const config = getRagConfig();
  await probeConnection(config);
  const supabase = getSupabaseClient(config);

  const { data: docData } = await supabase
    .from('documents')
    .select('id, storage_path')
    .eq('document_key', documentKey)
    .maybeSingle();

  if (!docData) {
    console.error(`Document not found: ${documentKey}`);
    process.exit(1);
  }

  const doc = docData as { id: string; storage_path: string | null };

  // Delete storage object
  if (doc.storage_path) {
    const { error } = await supabase.storage
      .from('portfolio-documents')
      .remove([doc.storage_path]);
    if (error) console.warn(`Storage delete warning: ${error.message}`);
  }

  // Cascade deletes knowledge_chunks via FK
  const { error: dbError } = await supabase
    .from('documents')
    .delete()
    .eq('id', doc.id);

  if (dbError) {
    console.error(`Delete failed: ${dbError.message}`);
    process.exit(1);
  }

  console.log(`  ✓ Deleted ${documentKey}`);
}

async function cmdList(): Promise<void> {
  const config = getRagConfig();
  const supabase = getSupabaseClient(config);

  const { data, error } = await supabase
    .from('documents')
    .select('document_key, title, ingest_status, source_kind, page_count, updated_at')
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
  for (const d of data as Array<{
    document_key: string;
    title: string;
    ingest_status: string;
    page_count: number | null;
    updated_at: string;
  }>) {
    console.log(
      `  ${d.ingest_status.padEnd(12)} ${d.title} (${d.page_count ?? '?'} pages) — ${d.document_key}`
    );
  }
}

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
  const estTokens = estimateTokens(pages.map((p) => p.text).join('\n'));

  console.log(`  Pages:            ${pages.length}`);
  console.log(`  Total characters: ${totalChars}`);
  console.log(`  Estimated tokens: ~${estTokens}`);
  console.log(`  Within limit:     ${estTokens < config.chunkHardTokenLimit * pages.length ? 'Yes (chunked)' : 'Will be split'}`);
  console.log(`\n  First page (${pages[0]?.text.length ?? 0} chars):`);
  console.log(`  ${(pages[0]?.text ?? '').slice(0, 200)}...`);
}

// ── Entry point ───────────────────────────────────────────────────────────────

const command = process.argv[2];
const arg = process.argv[3];

switch (command) {
  case 'upload':
    if (!arg) { console.error('Usage: upload <file.pdf>'); process.exit(1); }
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
  default:
    console.log('Commands: upload, process, reprocess, delete, list, dry-run');
    process.exit(1);
}
