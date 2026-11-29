/**
 * ingest-knowledge.ts
 *
 * Ingests knowledge-base Markdown files into Supabase.
 *
 * Usage:
 *   npm run rag:ingest           — embed and store changed files
 *   npm run rag:ingest:dry       — dry run (no API calls, no DB writes)
 *   tsx scripts/ingest-knowledge.ts --prune   — also remove DB rows for
 *                                               deleted Markdown files
 *
 * Prerequisites:
 *   - .env.local with GEMINI_API_KEY, SUPABASE_URL, SUPABASE_SECRET_KEY, etc.
 *   - SQL migrations 001–005 applied in Supabase.
 *   - knowledge-base/ directory populated (run rag:sync-knowledge first).
 */

import { join } from 'node:path';
import { loadEnv } from './_loadEnv.ts';

loadEnv();

import { getRagConfig } from '../src/lib/rag/config.ts';
import { getSupabaseClient, probeConnection } from '../src/lib/supabase/client.ts';
import { createGeminiClient } from '../src/lib/rag/embeddings.ts';
import {
  discoverMarkdownFiles,
  toDocumentKey,
  dryRunReport,
  processMarkdownFile,
  pruneRemovedMarkdown,
  getDocumentByKey,
} from '../src/lib/rag/ingestion.ts';
import { hashContent } from '../src/lib/rag/chunking.ts';
import { readFileSync } from 'node:fs';

const KB_DIR = join(process.cwd(), 'knowledge-base');
const DRY_RUN = process.argv.includes('--dry-run');
const PRUNE = process.argv.includes('--prune');

async function main(): Promise<void> {
  console.log('\n── RAG Markdown Ingestion ──────────────────────────────────\n');

  if (DRY_RUN) {
    console.log('DRY RUN — no API calls, no database writes.\n');
  }

  const config = getRagConfig();

  // Discover files
  const files = discoverMarkdownFiles(KB_DIR);
  if (files.length === 0) {
    console.log('No Markdown files found in knowledge-base/');
    console.log('Run: npm run rag:sync-knowledge');
    return;
  }

  if (DRY_RUN) {
    // Load existing hashes from DB for dry run
    const supabase = getSupabaseClient(config);
    const { data: dbDocs } = await supabase
      .from('documents')
      .select('document_key, active_content_hash')
      .eq('source_kind', 'markdown');

    const existingMap = new Map<string, string | null>(
      (dbDocs ?? []).map((d: { document_key: string; active_content_hash: string | null }) => [
        d.document_key,
        d.active_content_hash,
      ])
    );

    // Add undefined for files not in DB
    for (const f of files) {
      const key = toDocumentKey(f, KB_DIR);
      if (!existingMap.has(key)) existingMap.set(key, undefined as unknown as null);
    }

    dryRunReport(files, KB_DIR, existingMap, config);
    return;
  }

  // Live run — probe DB first
  console.log('Probing database connection...');
  await probeConnection(config);
  console.log('  ✓ Connected as service_role\n');

  const supabase = getSupabaseClient(config);
  const client = createGeminiClient(config.geminiApiKey);

  const results: Array<{ key: string; status: string; chunks?: number; error?: string }> = [];

  for (const filePath of files) {
    const docKey = toDocumentKey(filePath, KB_DIR);
    process.stdout.write(`  Processing ${docKey}...`);

    const result = await processMarkdownFile(
      filePath,
      docKey,
      supabase,
      client,
      config
    );

    switch (result.status) {
      case 'skipped':
        console.log(' [unchanged]');
        break;
      case 'completed':
        console.log(` ✓ ${result.chunksWritten} chunk(s)`);
        break;
      case 'failed':
        console.log(` ✗ ${result.error}`);
        break;
    }

    results.push({
      key: docKey,
      status: result.status,
      chunks: result.chunksWritten,
      error: result.error,
    });
  }

  // Prune
  if (PRUNE) {
    console.log('\nPruning removed Markdown documents...');
    const keys = files.map((f) => toDocumentKey(f, KB_DIR));
    const pruned = await pruneRemovedMarkdown(supabase, keys);
    console.log(`  Pruned ${pruned} document(s).`);
  }

  // Summary
  const completed = results.filter((r) => r.status === 'completed');
  const skipped = results.filter((r) => r.status === 'skipped');
  const failed = results.filter((r) => r.status === 'failed');
  const totalChunks = completed.reduce((sum, r) => sum + (r.chunks ?? 0), 0);

  console.log('\n── Summary ─────────────────────────────────────────────────');
  console.log(`  Completed : ${completed.length} (${totalChunks} chunks written)`);
  console.log(`  Skipped   : ${skipped.length} (unchanged)`);
  console.log(`  Failed    : ${failed.length}`);
  if (failed.length > 0) {
    for (const f of failed) {
      console.error(`    ✗ ${f.key}: ${f.error}`);
    }
    process.exit(1);
  }

  console.log('\nDone.\n');
}

main().catch((err) => {
  console.error('\nFatal error:', (err as Error).message);
  process.exit(1);
});
