/**
 * Markdown ingestion pipeline.
 *
 * Flow per document:
 *   1. Read file and compute content hash.
 *   2. Compare with active_content_hash in documents table.
 *      If unchanged → skip.
 *   3. Parse front matter and chunk the body.
 *   4. For each chunk, call countTokens. If over limit, re-split.
 *   5. Embed all chunks (RETRIEVAL_DOCUMENT task type).
 *   6. Call replace_document_chunks RPC — atomic at the PostgreSQL level.
 *   7. On failure, call mark_document_failed RPC and continue.
 *
 * The replace_document_chunks RPC:
 *   - Acquires advisory lock on document_key.
 *   - Verifies the expected content hash.
 *   - Deletes old active chunks.
 *   - Inserts new chunks.
 *   - Updates active_content_hash.
 *   All in one transaction. Previous version is preserved on any failure.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { GoogleGenAI } from '@google/genai';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { RagConfig } from './config.ts';
import type { ChunkInput, DocumentRecord, EvidenceClass, SourceKind } from './types.ts';
import {
  chunkMarkdown,
  hashContent,
  estimateTokens,
  packChunks,
  extractUnits,
  parseFrontMatter,
} from './chunking.ts';
import { embedWithRetry, TokenLimitError } from './embeddings.ts';
import { log } from './logging.ts';

// ── File discovery ────────────────────────────────────────────────────────────

export function discoverMarkdownFiles(dir: string): string[] {
  const files: string[] = [];

  function walk(current: string): void {
    const entries = readdirSync(current);
    for (const entry of entries) {
      const full = join(current, entry);
      const stat = statSync(full);
      if (stat.isDirectory()) {
        walk(full);
      } else if (entry.endsWith('.md')) {
        files.push(full);
      }
    }
  }

  walk(dir);
  return files.sort();
}

/** Convert an absolute file path to its knowledge-base document_key. */
export function toDocumentKey(absolutePath: string, kbDir: string): string {
  return relative(kbDir, absolutePath).replace(/\\/g, '/');
}

// ── Database helpers ──────────────────────────────────────────────────────────

export async function getDocumentByKey(
  supabase: SupabaseClient,
  documentKey: string
): Promise<DocumentRecord | null> {
  const { data, error } = await supabase
    .from('documents')
    .select('*')
    .eq('document_key', documentKey)
    .maybeSingle();

  if (error) throw new Error(`getDocumentByKey failed: ${error.message}`);
  return (data as DocumentRecord | null);
}

// ── Re-split a chunk that exceeds token limit ─────────────────────────────────

function resplitChunk(chunk: ChunkInput, targetTokens: number): ChunkInput[] {
  // Fallback: re-chunk just the content of this single chunk at half the target
  const units = extractUnits(chunk.content);
  const meta = {
    document_key: chunk.document_key,
    title: chunk.title,
    category: chunk.category,
    source_kind: chunk.source_kind,
    evidence_class: chunk.evidence_class,
  };
  const smaller = packChunks(units, meta, {
    targetTokens: Math.floor(targetTokens * 0.6),
    overlapTokens: 30,
  });
  if (smaller.length === 0) return [chunk]; // last resort: return as-is
  // Re-index
  return smaller.map((c, i) => ({ ...c, chunk_index: i }));
}

// ── Embed all chunks with token guard ─────────────────────────────────────────

async function embedChunks(
  chunks: ChunkInput[],
  client: GoogleGenAI,
  config: RagConfig
): Promise<Array<ChunkInput & { embedding: number[] }>> {
  const results: Array<ChunkInput & { embedding: number[] }> = [];

  for (const chunk of chunks) {
    let embedding: number[];
    try {
      embedding = await embedWithRetry(
        client,
        config,
        chunk.content,
        'RETRIEVAL_DOCUMENT'
      );
    } catch (err) {
      if (err instanceof TokenLimitError) {
        // Re-split and retry each sub-chunk
        log('warn', {
          msg: 'Chunk exceeds token limit, re-splitting',
          document_key: chunk.document_key,
          chunk_index: chunk.chunk_index,
          tokenCount: err.tokenCount,
        });
        const smaller = resplitChunk(chunk, config.chunkTargetTokens);
        for (const sub of smaller) {
          const subEmbed = await embedWithRetry(
            client,
            config,
            sub.content,
            'RETRIEVAL_DOCUMENT'
          );
          results.push({ ...sub, embedding: subEmbed });
        }
        continue;
      }
      throw err;
    }
    results.push({ ...chunk, embedding });
  }

  return results;
}

// ── Atomic replace via RPC ─────────────────────────────────────────────────────

async function replaceChunks(
  supabase: SupabaseClient,
  config: RagConfig,
  documentKey: string,
  expectedHash: string | null,
  newHash: string,
  frontMatterData: Record<string, string>,
  embeddedChunks: Array<ChunkInput & { embedding: number[] }>
): Promise<void> {
  const chunksPayload = embeddedChunks.map((c) => ({
    chunk_index: c.chunk_index,
    content: c.content,
    embedding: c.embedding,
    heading: c.heading ?? null,
    page_start: c.page_start ?? null,
    page_end: c.page_end ?? null,
    metadata: c.metadata,
    content_hash: c.content_hash,
  }));

  const { error } = await supabase.rpc('replace_document_chunks', {
    p_document_key: documentKey,
    p_expected_hash: expectedHash,
    p_new_hash: newHash,
    p_embedding_model: config.embeddingModel,
    p_embedding_dimensions: config.embeddingDimensions,
    p_title: frontMatterData['title'] ?? documentKey,
    p_category: frontMatterData['category'] ?? 'general',
    p_source_kind: 'markdown' as SourceKind,
    p_evidence_class: (frontMatterData['evidence_class'] ?? 'published') as EvidenceClass,
    p_description: frontMatterData['description'] ?? null,
    p_chunks: chunksPayload,
  });

  if (error) {
    throw new Error(`replace_document_chunks failed: ${error.message}`);
  }
}

// ── Mark document failed ───────────────────────────────────────────────────────

async function markFailed(
  supabase: SupabaseClient,
  documentKey: string,
  errorMessage: string
): Promise<void> {
  const { error } = await supabase.rpc('mark_document_failed', {
    p_document_key: documentKey,
    p_error: errorMessage,
  });
  if (error) {
    console.error(`[mark_failed] RPC error for ${documentKey}: ${error.message}`);
  }
}

// ── Process one Markdown file ─────────────────────────────────────────────────

export interface ProcessResult {
  documentKey: string;
  status: 'skipped' | 'completed' | 'failed';
  chunksWritten?: number;
  error?: string;
}

export async function processMarkdownFile(
  absolutePath: string,
  documentKey: string,
  supabase: SupabaseClient,
  client: GoogleGenAI,
  config: RagConfig
): Promise<ProcessResult> {
  const fileContent = readFileSync(absolutePath, 'utf8');
  const newHash = hashContent(fileContent);

  // Check existing state in DB
  let existing: DocumentRecord | null = null;
  try {
    existing = await getDocumentByKey(supabase, documentKey);
  } catch (err) {
    return {
      documentKey,
      status: 'failed',
      error: `DB lookup failed: ${(err as Error).message}`,
    };
  }

  if (existing?.active_content_hash === newHash) {
    return { documentKey, status: 'skipped' };
  }

  const expectedHash = existing?.active_content_hash ?? null;

  const { data: frontMatterData } = parseFrontMatter(fileContent);

  // Chunk
  const chunks = chunkMarkdown(fileContent, documentKey, {
    targetTokens: config.chunkTargetTokens,
    overlapTokens: config.chunkOverlapTokens,
  });

  if (chunks.length === 0) {
    await markFailed(supabase, documentKey, 'No chunks produced from document.');
    return {
      documentKey,
      status: 'failed',
      error: 'No chunks produced.',
    };
  }

  // Embed
  let embeddedChunks: Array<ChunkInput & { embedding: number[] }>;
  try {
    embeddedChunks = await embedChunks(chunks, client, config);
  } catch (err) {
    const msg = (err as Error).message;
    await markFailed(supabase, documentKey, `Embedding failed: ${msg}`);
    return { documentKey, status: 'failed', error: msg };
  }

  // Atomic replace
  try {
    await replaceChunks(
      supabase,
      config,
      documentKey,
      expectedHash,
      newHash,
      frontMatterData,
      embeddedChunks
    );
  } catch (err) {
    const msg = (err as Error).message;
    await markFailed(supabase, documentKey, `Replace failed: ${msg}`);
    return { documentKey, status: 'failed', error: msg };
  }

  return {
    documentKey,
    status: 'completed',
    chunksWritten: embeddedChunks.length,
  };
}

// ── Prune removed documents ───────────────────────────────────────────────────

export async function pruneRemovedMarkdown(
  supabase: SupabaseClient,
  existingKeys: string[]
): Promise<number> {
  const { data: dbDocs, error } = await supabase
    .from('documents')
    .select('id, document_key')
    .eq('source_kind', 'markdown');

  if (error) throw new Error(`Prune query failed: ${error.message}`);
  if (!dbDocs) return 0;

  const keySet = new Set(existingKeys);
  const toDelete = (dbDocs as Array<{ id: string; document_key: string }>).filter(
    (d) => !keySet.has(d.document_key)
  );

  for (const doc of toDelete) {
    const { error: deleteError } = await supabase
      .from('documents')
      .delete()
      .eq('id', doc.id);
    if (deleteError) {
      throw new Error(
        `Prune delete failed for ${doc.document_key}: ${deleteError.message}`
      );
    }
    log('info', { msg: 'Pruned removed document', document_key: doc.document_key });
  }

  return toDelete.length;
}

// ── Dry-run helpers ───────────────────────────────────────────────────────────

export function dryRunReport(
  files: string[],
  kbDir: string,
  existingMap: Map<string, string | null>,
  config: RagConfig
): void {
  let unchanged = 0;
  let toProcess = 0;
  let newDocs = 0;
  let totalEstimatedChunks = 0;

  for (const filePath of files) {
    const docKey = toDocumentKey(filePath, kbDir);
    const fileContent = readFileSync(filePath, 'utf8');
    const newHash = hashContent(fileContent);
    const existingHash = existingMap.get(docKey);

    const changed = existingHash !== newHash;
    if (!changed) {
      unchanged++;
      continue;
    }

    toProcess++;
    if (existingHash === undefined) newDocs++;

    const chunks = chunkMarkdown(fileContent, docKey, {
      targetTokens: config.chunkTargetTokens,
      overlapTokens: config.chunkOverlapTokens,
    });
    totalEstimatedChunks += chunks.length;
    console.log(`  [changed] ${docKey} → ~${chunks.length} chunk(s)`);
  }

  console.log('');
  console.log(`Discovered : ${files.length} file(s)`);
  console.log(`Unchanged  : ${unchanged}`);
  console.log(`To process : ${toProcess} (${newDocs} new, ${toProcess - newDocs} updated)`);
  console.log(`Est chunks : ~${totalEstimatedChunks}`);
}
