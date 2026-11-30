/**
 * PDF object-name rules for the portfolio-documents bucket.
 *
 * This is the application copy of rag_private.pdf_storage_name_allowed
 * in supabase/migrations/008_allow_spaces_in_pdf_storage_names.sql.
 * The live gate is that SQL function. Keep the two predicates the same.
 *
 * Ordinary ASCII spaces are allowed in file and folder names. The check
 * still rejects null, names longer than 1024 characters, "..", backslashes,
 * a leading "/", a non-.pdf extension, and any other character.
 */

import { randomUUID } from 'node:crypto';

/** PostgreSQL length() counts characters. Array.from matches that for these names. */
function characterLength(value: string): number {
  return Array.from(value).length;
}

/**
 * True when a storage.objects.name may become a PDF document.
 * The character class is applied to the lowercased name, matching the SQL.
 */
export function isPdfStorageObjectNameAllowed(name: unknown): boolean {
  if (typeof name !== 'string') return false;
  if (characterLength(name) > 1024) return false;
  if (/\.\.|\\/.test(name)) return false;
  if (name.startsWith('/')) return false;
  const lower = name.toLowerCase();
  if (!lower.endsWith('.pdf')) return false;
  return /^[a-z0-9._ ()\-/]+\.pdf$/.test(lower);
}

/**
 * Document identity for a storage object. The object name is appended as-is,
 * including spaces and folder separators.
 */
export function pdfObjectDocumentKey(objectName: string): string {
  return `pdf-object/${objectName}`;
}

/**
 * Arguments for the Supabase Storage API. The object name is not rewritten,
 * encoded, or interpolated into another command.
 */
export function storageObjectRequest(
  bucket: string,
  objectName: string
): { bucket: string; path: string } {
  return { bucket, path: objectName };
}

/**
 * Local temp PDF name. It is a UUID and does not accept the storage object name,
 * so a space or folder separator in the key cannot become a filesystem path.
 */
export function pdfIngestTempFilename(): string {
  return `rag-pdf-${randomUUID()}.pdf`;
}
