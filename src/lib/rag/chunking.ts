/**
 * Text chunking for the RAG pipeline.
 *
 * Strategy:
 *   - Split Markdown on headings, then pack whole paragraphs.
 *   - Keep fenced code blocks and Markdown tables intact.
 *   - If a single block exceeds the target, split on line boundaries.
 *   - Never emit a chunk that is only a heading or a short fragment.
 *   - Every chunk records title, document_key, category, source_kind,
 *     evidence_class, heading, and content_hash.
 *
 * Token estimation: ceil(characters / 3) — conservative overestimate.
 * This is NOT Gemini's tokenizer. The countTokens API call before
 * embedContent is what actually enforces the limit.
 *
 * PDF chunking is handled in pdf.ts, which calls packPdfPages() below.
 */

import { createHash } from 'node:crypto';
import type { ChunkInput, ChunkMeta } from './types.ts';

// ── Token estimation ──────────────────────────────────────────────────────────

/**
 * Conservative token estimate. chars/3 overestimates typical English.
 * Not Gemini's tokenizer — used only for splitting decisions.
 * The real check happens via countTokens before each embedContent call.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3);
}

export function hashContent(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

// ── Front matter parsing ──────────────────────────────────────────────────────

export interface FrontMatter {
  document_key: string;
  title: string;
  category: string;
  source_kind: 'markdown' | 'pdf';
  evidence_class: string;
  href?: string;
  [key: string]: unknown;
}

export function parseFrontMatter(content: string): {
  data: Record<string, string>;
  body: string;
} {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) return { data: {}, body: content };

  const data: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const key = line.slice(0, colonIdx).trim();
    let value = line.slice(colonIdx + 1).trim();
    // Strip surrounding quotes
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    if (key) data[key] = value;
  }

  return { data, body: match[2] };
}

// ── Semantic unit types ───────────────────────────────────────────────────────

type UnitType = 'heading' | 'paragraph' | 'code' | 'table' | 'list_item' | 'blank';

interface SemanticUnit {
  type: UnitType;
  content: string;
  estimatedTokens: number;
  headingLevel?: number;
}

// ── Extract semantic units from Markdown body ─────────────────────────────────

export function extractUnits(body: string): SemanticUnit[] {
  const units: SemanticUnit[] = [];
  const lines = body.split(/\r?\n/);

  let inCodeBlock = false;
  let inTable = false;
  let codeLines: string[] = [];
  let tableLines: string[] = [];
  let paragraphLines: string[] = [];

  function flushParagraph(): void {
    const text = paragraphLines.join('\n').trim();
    if (text) {
      units.push({
        type: 'paragraph',
        content: text,
        estimatedTokens: estimateTokens(text),
      });
    }
    paragraphLines = [];
  }

  function flushCode(): void {
    if (codeLines.length === 0) return;
    const text = codeLines.join('\n');
    units.push({ type: 'code', content: text, estimatedTokens: estimateTokens(text) });
    codeLines = [];
  }

  function flushTable(): void {
    if (tableLines.length === 0) return;
    const text = tableLines.join('\n').trim();
    if (text) {
      units.push({ type: 'table', content: text, estimatedTokens: estimateTokens(text) });
    }
    tableLines = [];
  }

  for (const line of lines) {
    // ── Code block state ──────────────────────────────────────────────────────
    if (inCodeBlock) {
      codeLines.push(line);
      if (line.trim().match(/^```/) && codeLines.length > 1) {
        inCodeBlock = false;
        flushCode();
      }
      continue;
    }

    if (line.trim().match(/^```/)) {
      flushParagraph();
      flushTable();
      inCodeBlock = true;
      codeLines = [line];
      continue;
    }

    // ── Table detection ───────────────────────────────────────────────────────
    const isTableLine = /^\|.+\|/.test(line.trim());
    if (isTableLine) {
      if (!inTable) flushParagraph();
      inTable = true;
      tableLines.push(line);
      continue;
    }
    if (inTable) {
      inTable = false;
      flushTable();
    }

    // ── Heading ───────────────────────────────────────────────────────────────
    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      flushParagraph();
      units.push({
        type: 'heading',
        content: headingMatch[2].trim(),
        estimatedTokens: estimateTokens(line),
        headingLevel: headingMatch[1].length,
      });
      continue;
    }

    // ── Blank line = paragraph break ──────────────────────────────────────────
    if (line.trim() === '' || line.startsWith('<!--')) {
      flushParagraph();
      continue;
    }

    paragraphLines.push(line);
  }

  // Flush anything remaining
  flushParagraph();
  flushCode();
  flushTable();

  return units;
}

// ── Chunk packing ─────────────────────────────────────────────────────────────

export interface ChunkingOptions {
  targetTokens: number;
  overlapTokens: number;
}

/**
 * Pack semantic units from one document into ChunkInput records.
 * Returns chunks with chunk_index starting at 0.
 * Does not embed or validate token counts via API.
 */
export function packChunks(
  units: SemanticUnit[],
  meta: ChunkMeta,
  opts: ChunkingOptions
): ChunkInput[] {
  const { targetTokens, overlapTokens } = opts;
  const overlapChars = overlapTokens * 3; // approx chars for overlap text

  const chunks: ChunkInput[] = [];
  let activeHeading: string | null = null;
  let currentParts: string[] = [];
  let currentTokens = 0;
  let overlapText = '';

  function emitChunk(): void {
    if (currentParts.length === 0) return;

    const bodyText = currentParts.join('\n\n').trim();
    if (!bodyText) {
      currentParts = [];
      currentTokens = 0;
      return;
    }

    // Prepend overlap from previous chunk
    const content = overlapText
      ? `${overlapText}\n\n${bodyText}`.trim()
      : bodyText;

    chunks.push({
      ...meta,
      chunk_index: chunks.length,
      content,
      heading: activeHeading,
      page_start: null,
      page_end: null,
      metadata: {},
      content_hash: hashContent(content),
    });

    // Compute overlap text: last ~overlapChars characters of body text
    overlapText =
      bodyText.length > overlapChars
        ? bodyText.slice(-overlapChars)
        : bodyText;

    currentParts = [];
    currentTokens = 0;
  }

  function addLargeUnit(unit: SemanticUnit): void {
    // Split a unit that is larger than targetTokens on line boundaries.
    // Preserves heading context, never splits mid-line.
    const prefix = activeHeading ? `[${activeHeading}]\n\n` : '';
    const lines = unit.content.split('\n');
    let lineParts: string[] = [];
    let lineTokens = 0;

    for (const line of lines) {
      const lt = estimateTokens(line + '\n');
      if (lineTokens + lt > targetTokens && lineParts.length > 0) {
        currentParts.push(prefix + lineParts.join('\n'));
        currentTokens += estimateTokens(currentParts[currentParts.length - 1]!);
        emitChunk();
        lineParts = [line];
        lineTokens = lt;
      } else {
        lineParts.push(line);
        lineTokens += lt;
      }
    }

    if (lineParts.length > 0) {
      currentParts.push(prefix + lineParts.join('\n'));
      currentTokens += lineTokens;
    }
  }

  for (const unit of units) {
    if (unit.type === 'heading') {
      // Track heading but do not emit a heading-only chunk
      activeHeading = unit.content;
      continue;
    }

    if (unit.type === 'blank') continue;

    // A single unit larger than the target — split it
    if (unit.estimatedTokens > targetTokens) {
      emitChunk();
      addLargeUnit(unit);
      continue;
    }

    // Adding this unit would exceed the target — emit current and start fresh
    if (currentTokens + unit.estimatedTokens > targetTokens && currentParts.length > 0) {
      emitChunk();
    }

    currentParts.push(unit.content);
    currentTokens += unit.estimatedTokens;
  }

  // Emit remaining
  emitChunk();

  return chunks;
}

// ── Main Markdown chunking entry point ────────────────────────────────────────

/**
 * Chunk a full Markdown document (front matter + body) into ChunkInput records.
 */
export function chunkMarkdown(
  fileContent: string,
  documentKey: string,
  opts: ChunkingOptions
): ChunkInput[] {
  const { data, body } = parseFrontMatter(fileContent);

  const meta: ChunkMeta = {
    document_key: documentKey,
    title: data['title'] ?? documentKey,
    category: data['category'] ?? 'general',
    source_kind: 'markdown',
    evidence_class: (data['evidence_class'] as ChunkMeta['evidence_class']) ?? 'published',
  };

  const units = extractUnits(body);
  return packChunks(units, meta, opts);
}

// ── PDF page-aware chunking ───────────────────────────────────────────────────

export interface PdfPage {
  pageNumber: number;
  text: string;
}

/**
 * Chunk PDF pages into ChunkInput records.
 * Page boundaries are preserved when possible.
 * Each chunk records page_start and page_end.
 */
export function packPdfPages(
  pages: PdfPage[],
  meta: ChunkMeta,
  opts: ChunkingOptions
): ChunkInput[] {
  const { targetTokens, overlapTokens } = opts;
  const overlapChars = overlapTokens * 3;

  const chunks: ChunkInput[] = [];
  let currentLines: string[] = [];
  let currentTokens = 0;
  let currentPageStart = 1;
  let currentPageEnd = 1;
  let overlapText = '';

  function emitPdfChunk(): void {
    if (currentLines.length === 0) return;
    const bodyText = currentLines.join('\n').trim();
    if (!bodyText) {
      currentLines = [];
      currentTokens = 0;
      return;
    }

    const content = overlapText
      ? `${overlapText}\n\n${bodyText}`.trim()
      : bodyText;

    chunks.push({
      ...meta,
      chunk_index: chunks.length,
      content,
      heading: null,
      page_start: currentPageStart,
      page_end: currentPageEnd,
      metadata: {},
      content_hash: hashContent(content),
    });

    overlapText =
      bodyText.length > overlapChars ? bodyText.slice(-overlapChars) : bodyText;

    currentLines = [];
    currentTokens = 0;
  }

  for (const page of pages) {
    const pageTokens = estimateTokens(page.text);
    const pageText = page.text.trim();
    if (!pageText) continue;

    if (currentTokens + pageTokens > targetTokens && currentLines.length > 0) {
      emitPdfChunk();
      currentPageStart = page.pageNumber;
    }

    // If a single page is larger than target, split it line-by-line
    if (pageTokens > targetTokens) {
      const lines = pageText.split('\n');
      for (const line of lines) {
        const lt = estimateTokens(line + '\n');
        if (currentTokens + lt > targetTokens && currentLines.length > 0) {
          emitPdfChunk();
          currentPageStart = page.pageNumber;
        }
        currentLines.push(line);
        currentTokens += lt;
        currentPageEnd = page.pageNumber;
      }
    } else {
      currentLines.push(pageText);
      currentTokens += pageTokens;
      currentPageEnd = page.pageNumber;
    }
  }

  emitPdfChunk();
  return chunks;
}
