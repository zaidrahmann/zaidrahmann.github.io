/**
 * Retrieval pipeline — the ONLY entry point for fetching relevant chunks.
 *
 * retrieve() returns { chunks, abstained, reason }.
 * generation.ts consumes this result without knowing whether chunks came
 * from vector search or (in a future version) full-text search.
 *
 * Steps:
 *   1. Embed the question (RETRIEVAL_QUERY task type).
 *   2. Query match_knowledge_chunks with a candidate pool 4× the top-k.
 *   3. Apply similarity threshold.
 *   4. Remove duplicate content (same hash).
 *   5. Apply source diversity (max N chunks per document).
 *   6. Respect context character budget.
 *   7. Abstain if no chunks remain.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { GoogleGenAI } from '@google/genai';
import type { RagConfig } from './config.ts';
import type { RetrievedChunk, RetrievalResult, SourceReference } from './types.ts';
import { embedWithRetry } from './embeddings.ts';

// ── Source URL resolution ─────────────────────────────────────────────────────

/**
 * Known trusted hrefs derived from src/data at build time.
 * These are the only links the assistant may send to the browser.
 * Model-generated URLs are never used.
 */
const TRUSTED_HREFS: Record<string, string> = {
  'publications/cam-poem.md': 'https://doi.org/10.1016/j.array.2026.101419',
  'publications/spark-nids.md': 'https://beei.org/index.php/EEI/article/view/13925',
  'publications/burn-depth.md': 'https://doi.org/10.1109/icecte69292.2026.11429352',
  'publications/feature-envy.md': 'https://doi.org/10.1109/icecte69292.2026.11429407',
  'publications/credittransact.md': 'https://doi.org/10.1109/i-smac70384.2026.11747227',
  'publications/cse-questions.md': 'https://doi.org/10.1109/i-smac70384.2026.11747476',
  'publications/bdroadrisk.md': 'https://doi.org/10.1109/i-smac70384.2026.11747566',
  'projects/documind-rag.md': 'https://github.com/zaidrahmann/DocuMind-RAG',
  'projects/fithoba.md': 'https://github.com/zaidrahmann/FitHoba',
  'experience/sysonex.md': 'https://sysonex.com/',
  'experience/cuet.md': 'https://cuet.ac.bd/',
  'experience/sj-innovation.md': 'https://sjinnovation.com/',
};

function getTrustedHref(documentKey: string): string | null {
  return TRUSTED_HREFS[documentKey] ?? null;
}

function buildCitationLabel(chunk: RetrievedChunk): string {
  if (chunk.source_kind === 'pdf' && chunk.page_start != null) {
    return `${chunk.title}, page ${chunk.page_start}`;
  }
  if (chunk.heading) {
    return `${chunk.title} — ${chunk.heading}`;
  }
  return chunk.title;
}

// ── Retrieval ─────────────────────────────────────────────────────────────────

export async function retrieve(
  supabase: SupabaseClient,
  client: GoogleGenAI,
  config: RagConfig,
  question: string,
  categoryFilter?: string,
  signal?: AbortSignal
): Promise<RetrievalResult> {
  // 1. Embed the question
  const queryEmbedding = await embedWithRetry(
    client,
    config,
    question,
    'RETRIEVAL_QUERY',
    3,
    signal
  );

  if (signal?.aborted) throw new Error('Retrieval aborted by caller.');

  // 2. Query Supabase — fetch a larger candidate pool for diversity filtering.
  // SET LOCAL statement_timeout guards the SQL from running past 10 s.
  const candidateCount = config.topK * config.candidateMultiple;

  const { data, error } = await supabase.rpc('match_knowledge_chunks', {
    query_embedding: queryEmbedding,
    match_count: candidateCount,
    filter_categories: categoryFilter ? [categoryFilter] : null,
    min_similarity: config.similarityThreshold,
    query_model: config.embeddingModel,
  });

  if (error) {
    throw new Error(`match_knowledge_chunks failed: ${error.message}`);
  }

  let candidates = (data ?? []) as RetrievedChunk[];

  // 3. Similarity threshold already applied in SQL, but confirm
  candidates = candidates.filter((c) => c.similarity >= config.similarityThreshold);

  if (candidates.length === 0) {
    return {
      chunks: [],
      abstained: true,
      reason: 'No chunks met the similarity threshold.',
    };
  }

  // 4. Remove duplicate content (same hash)
  const seenHashes = new Set<string>();
  candidates = candidates.filter((c) => {
    const hash = (c as RetrievedChunk & { content_hash: string }).content_hash ?? c.content.slice(0, 64);
    if (seenHashes.has(hash)) return false;
    seenHashes.add(hash);
    return true;
  });

  // 5. Source diversity — at most N chunks per document
  const docCounts = new Map<string, number>();
  const diverse: RetrievedChunk[] = [];

  for (const chunk of candidates) {
    const count = docCounts.get(chunk.document_key) ?? 0;
    if (count >= config.maxChunksPerDocument) continue;
    docCounts.set(chunk.document_key, count + 1);
    diverse.push(chunk);
    if (diverse.length >= config.topK * 2) break; // allow some extra for budget
  }

  // 6. Context size budget
  let totalChars = 0;
  const final: RetrievedChunk[] = [];
  for (const chunk of diverse) {
    if (totalChars + chunk.content.length > config.contextBudgetChars) break;
    final.push(chunk);
    totalChars += chunk.content.length;
    if (final.length >= config.topK) break;
  }

  if (final.length === 0) {
    return {
      chunks: [],
      abstained: true,
      reason: 'No chunks remained after diversity and budget filtering.',
    };
  }

  return { chunks: final, abstained: false, reason: null };
}

// ── Build source references for the browser ───────────────────────────────────

/**
 * Build SourceReference objects from retrieved chunks.
 * Uses model's source_ids to select which chunks to cite.
 * Falls back to all retrieved chunks if source_ids is empty.
 */
export function buildSourceReferences(
  retrievedChunks: RetrievedChunk[],
  sourceIds: string[]
): SourceReference[] {
  const cited = sourceIds.length > 0
    ? retrievedChunks.filter((c) => sourceIds.includes(c.id))
    : retrievedChunks.slice(0, 3);

  // Deduplicate by document_key
  const seen = new Set<string>();
  const refs: SourceReference[] = [];

  for (const chunk of cited) {
    const dedupeKey = `${chunk.document_key}:${chunk.heading ?? ''}:${chunk.page_start ?? ''}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    refs.push({
      title: chunk.title,
      document_key: chunk.document_key,
      category: chunk.category,
      source_kind: chunk.source_kind,
      heading: chunk.heading,
      page_start: chunk.page_start,
      page_end: chunk.page_end,
      href: chunk.source_kind === 'markdown'
        ? getTrustedHref(chunk.document_key)
        : null, // PDF signed URLs minted separately if needed
      citation_label: buildCitationLabel(chunk),
    });
  }

  return refs;
}
