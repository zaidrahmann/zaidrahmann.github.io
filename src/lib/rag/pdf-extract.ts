/**
 * PDF text extraction for unpdf 2.2.3.
 *
 * extractText(data, { mergePages: false }) returns:
 *   { totalPages: number; text: string[] }
 * One string per page, in page order. It does not return a single string.
 * Calling .trim() on `text` throws "text.trim is not a function".
 */

import { readFileSync } from 'node:fs';
import type { PdfPage } from './chunking.ts';

export class PdfReadError extends Error {
  readonly stage = 'extract';

  constructor(message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = 'PdfReadError';
    if (options?.cause !== undefined) {
      this.cause = options.cause;
    }
  }
}

/** The installed extractor did not return the unpdf 2.2.3 page-array shape. */
export class PdfExtractorContractError extends Error {
  readonly stage = 'extract';

  constructor(message: string) {
    super(message);
    this.name = 'PdfExtractorContractError';
  }
}

export function describeValueType(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (Array.isArray(value)) return `array(length=${value.length})`;
  return typeof value;
}

/**
 * Turn an unpdf extractText result into page records.
 * Empty and null page strings are skipped. A non-string page throws.
 * The error names the type only, never the page contents.
 */
export function normalizeExtractedPages(result: unknown): PdfPage[] {
  if (result === null || typeof result !== 'object' || Array.isArray(result)) {
    throw new PdfExtractorContractError(
      `unpdf extractText returned ${describeValueType(result)}, expected an object with totalPages and text`
    );
  }

  const record = result as { totalPages?: unknown; text?: unknown };
  if (!Array.isArray(record.text)) {
    throw new PdfExtractorContractError(
      `unpdf extractText text is ${describeValueType(record.text)}, expected string[] from mergePages: false`
    );
  }
  if (typeof record.totalPages !== 'number' || !Number.isInteger(record.totalPages) || record.totalPages < 0) {
    throw new PdfExtractorContractError(
      `unpdf extractText totalPages is ${describeValueType(record.totalPages)}, expected a non-negative integer`
    );
  }
  if (record.text.length !== record.totalPages) {
    throw new PdfExtractorContractError(
      `unpdf extractText returned ${record.text.length} page strings for totalPages ${record.totalPages}`
    );
  }

  const pages: PdfPage[] = [];
  for (let index = 0; index < record.text.length; index += 1) {
    const value = record.text[index];
    const pageNumber = index + 1;
    if (value == null) continue;
    if (typeof value !== 'string') {
      throw new PdfExtractorContractError(
        `unpdf page ${pageNumber} text is ${describeValueType(value)}, expected string`
      );
    }
    const text = value.trim();
    if (text.length === 0) continue;
    pages.push({ pageNumber, text });
  }
  return pages;
}

export async function extractPdfPages(filePath: string): Promise<PdfPage[]> {
  const { extractText } = await import('unpdf');
  const buffer = readFileSync(filePath);

  let result: { totalPages: number; text: string[] };
  try {
    result = await extractText(
      new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength),
      { mergePages: false }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : 'unknown extraction failure';
    throw new PdfReadError(`PDF text extraction failed: ${message}`, { cause: err });
  }

  return normalizeExtractedPages(result);
}

export function formatJobError(stage: string, err: unknown): string {
  const name = err instanceof Error ? err.name : 'UnknownError';
  const message = err instanceof Error ? err.message : 'non-error rejection';
  return `stage=${stage} class=${name}: ${message}`;
}

function errorText(err: unknown): string {
  return err instanceof Error ? `${err.name} ${err.message}` : '';
}

/** Transient Gemini quota/availability and network failures. */
export function isTransientIngestError(err: unknown): boolean {
  const text = errorText(err);
  return (
    text.includes('429') ||
    text.includes('RESOURCE_EXHAUSTED') ||
    text.includes('503') ||
    text.includes('UNAVAILABLE') ||
    text.includes('Too Many Requests') ||
    text.includes('ECONNRESET') ||
    text.includes('ETIMEDOUT') ||
    text.includes('fetch failed') ||
    text.includes('network')
  );
}

/**
 * Permanent means another attempt with the same code will fail the same way,
 * or the PDF itself cannot be extracted. A contract or TypeError is permanent
 * so it cannot retry forever, and the message says it is not a property of the PDF.
 * Quota and network errors stay retryable.
 */
export function classifyIngestError(
  err: unknown,
  stage: string
): { permanent: boolean; message: string } {
  const message = formatJobError(stage, err);

  if (err instanceof PdfReadError) {
    return { permanent: true, message };
  }

  if (err instanceof PdfExtractorContractError || err instanceof TypeError) {
    return {
      permanent: true,
      message: `${message} This is a programming error, not a property of the PDF.`,
    };
  }

  if (isTransientIngestError(err)) {
    return { permanent: false, message };
  }

  return { permanent: false, message };
}
