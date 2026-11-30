/**
 * PDF ingestion pipeline.
 *
 * Uses unpdf for text extraction (Node.js only — never bundled to browser).
 *
 * Flow:
 *   upload   → validate → store in Supabase Storage → create document record
 *   process  → fetch from storage → extract text → chunk → embed → replace
 *   reprocess→ same as process, starts fresh even if previously completed
 *   delete   → remove chunks, storage object, document row
 *
 * Failure handling:
 *   - Empty, corrupt, or encrypted PDFs → status: failed, error recorded.
 *   - Text below minimum length → OCR required message, not marked completed.
 *   - Failed reprocess does NOT delete previous successful chunks.
 *   - On any error after a successful previous run, previous chunks survive.
 */

import { readFileSync, createReadStream } from 'node:fs';
import { basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { RagConfig } from './config.ts';
import type { ChunkInput, DocumentRecord, EvidenceClass } from './types.ts';
import { packPdfPages, hashContent, type PdfPage } from './chunking.ts';
import { embedWithRetry } from './embeddings.ts';
import { extractPdfPages } from './pdf-extract.ts';
import { isPdfStorageObjectNameAllowed, storageObjectRequest } from './pdf-object-name.ts';
import { log } from './logging.ts';

export { extractPdfPages } from './pdf-extract.ts';

const PDF_MAGIC = '%PDF';
const MIN_EXTRACTED_CHARS = 100; // below this → likely scanned, needs OCR
const STORAGE_BUCKET = 'portfolio-documents';

// ── Validation ────────────────────────────────────────────────────────────────

export function validatePdfFile(
  filePath: string,
  maxBytes: number
): { valid: boolean; error?: string } {
  if (!filePath.toLowerCase().endsWith('.pdf')) {
    return { valid: false, error: 'File must have a .pdf extension.' };
  }

  const stat = statSync(filePath);
  if (stat.size === 0) {
    return { valid: false, error: 'PDF file is empty.' };
  }
  if (stat.size > maxBytes) {
    return {
      valid: false,
      error: `PDF file exceeds size limit: ${stat.size} bytes > ${maxBytes} bytes.`,
    };
  }

  // Check PDF magic bytes
  const fd = openSync(filePath, 'r');
  const buf = Buffer.alloc(4);
  readSync(fd, buf, 0, 4, 0);
  closeSync(fd);
  if (buf.toString('ascii') !== PDF_MAGIC) {
    return { valid: false, error: 'File does not appear to be a valid PDF (missing %PDF header).' };
  }

  return { valid: true };
}

// ── Upload to Supabase Storage ─────────────────────────────────────────────────

export async function uploadPdfToStorage(
  supabase: SupabaseClient,
  filePath: string,
  documentUuid: string
): Promise<string> {
  const filename = basename(filePath);
  const storagePath = `documents/${documentUuid}/${filename}`;
  if (!isPdfStorageObjectNameAllowed(storagePath)) {
    throw new Error(
      'Storage object name is not an allowed PDF key. Spaces are allowed; "..", backslashes, a leading slash, and characters outside the PDF allowlist are not.'
    );
  }
  const buffer = readFileSync(filePath);
  const request = storageObjectRequest(STORAGE_BUCKET, storagePath);

  const { error } = await supabase.storage
    .from(request.bucket)
    .upload(request.path, buffer, {
      contentType: 'application/pdf',
      upsert: false,
    });

  if (error) {
    throw new Error(`Storage upload failed: ${error.message}`);
  }

  return storagePath;
}

// ── Signed URL for citations ───────────────────────────────────────────────────

export async function getSignedUrl(
  supabase: SupabaseClient,
  storagePath: string,
  expiresInSeconds = 3600
): Promise<string | null> {
  const { data, error } = await supabase.storage
    .from(STORAGE_BUCKET)
    .createSignedUrl(storagePath, expiresInSeconds);

  if (error || !data?.signedUrl) return null;
  return data.signedUrl;
}

// ── Process PDF: extract, chunk, embed, replace ───────────────────────────────

export interface PdfProcessResult {
  documentKey: string;
  status: 'skipped' | 'completed' | 'failed';
  pageCount?: number;
  chunksWritten?: number;
  error?: string;
}

export async function processPdf(
  supabase: SupabaseClient,
  client: GoogleGenAI,
  config: RagConfig,
  documentKey: string,
  localFilePath: string,
  meta: {
    title: string;
    category: string;
    evidenceClass: EvidenceClass;
    description?: string;
  },
  forceReprocess = false
): Promise<PdfProcessResult> {
  // Load document record
  const { data: docData } = await supabase
    .from('documents')
    .select('*')
    .eq('document_key', documentKey)
    .maybeSingle();

  const existing = docData as DocumentRecord | null;

  // Compute content hash
  const buffer = readFileSync(localFilePath);
  const newHash = hashContent(buffer.toString('base64'));

  if (
    !forceReprocess &&
    existing?.active_content_hash === newHash &&
    existing?.ingest_status === 'completed'
  ) {
    return { documentKey, status: 'skipped' };
  }

  const expectedHash = existing?.active_content_hash ?? null;

  // Extract text
  let pages: PdfPage[];
  try {
    pages = await extractPdfPages(localFilePath);
  } catch (err) {
    const msg = (err as Error).message;
    await supabase.rpc('mark_document_failed', {
      p_document_key: documentKey,
      p_error: `Extraction failed: ${msg}`,
    });
    return { documentKey, status: 'failed', error: msg };
  }

  const totalText = pages.map((p) => p.text).join('\n');
  if (totalText.length < MIN_EXTRACTED_CHARS) {
    const msg =
      'Extracted text is too short. The PDF may be scanned and requires OCR. ' +
      'OCR is not implemented in this version.';
    await supabase.rpc('mark_document_failed', {
      p_document_key: documentKey,
      p_error: msg,
    });
    return { documentKey, status: 'failed', error: msg };
  }

  // Chunk
  const chunkMeta = {
    document_key: documentKey,
    title: meta.title,
    category: meta.category,
    source_kind: 'pdf' as const,
    evidence_class: meta.evidenceClass,
  };
  const chunks = packPdfPages(pages, chunkMeta, {
    targetTokens: config.chunkTargetTokens,
    overlapTokens: config.chunkOverlapTokens,
  });

  // Embed
  const embeddedChunks: Array<ChunkInput & { embedding: number[] }> = [];
  for (const chunk of chunks) {
    const embedding = await embedWithRetry(
      client,
      config,
      chunk.content,
      'RETRIEVAL_DOCUMENT'
    );
    embeddedChunks.push({ ...chunk, embedding });
  }

  // Atomic replace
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

  const { error: replaceError } = await supabase.rpc('replace_document_chunks', {
    p_document_key: documentKey,
    p_expected_hash: expectedHash,
    p_new_hash: newHash,
    p_embedding_model: config.embeddingModel,
    p_embedding_dimensions: config.embeddingDimensions,
    p_title: meta.title,
    p_category: meta.category,
    p_source_kind: 'pdf',
    p_evidence_class: meta.evidenceClass,
    p_description: meta.description ?? null,
    p_chunks: chunksPayload,
  });

  if (replaceError) {
    const msg = replaceError.message;
    await supabase.rpc('mark_document_failed', {
      p_document_key: documentKey,
      p_error: `Replace failed: ${msg}`,
    });
    return { documentKey, status: 'failed', error: msg };
  }

  // Update page count
  await supabase
    .from('documents')
    .update({ page_count: pages.length })
    .eq('document_key', documentKey);

  return {
    documentKey,
    status: 'completed',
    pageCount: pages.length,
    chunksWritten: embeddedChunks.length,
  };
}

// ── Node fs imports for validation ────────────────────────────────────────────
// Imported here to keep the top of the file cleaner

import { statSync, openSync, readSync, closeSync } from 'node:fs';
