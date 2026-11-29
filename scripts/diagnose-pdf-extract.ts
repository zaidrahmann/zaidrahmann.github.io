/**
 * Print the shape of unpdf 2.2.3 extraction for a local PDF.
 * Does not upload, embed, or write to Supabase.
 *
 * Usage: npx tsx scripts/diagnose-pdf-extract.ts path/to/file.pdf
 */

import { readFileSync } from 'node:fs';
import { extractText } from 'unpdf';

const filePath = process.argv[2];
if (!filePath) {
  console.error('Usage: npx tsx scripts/diagnose-pdf-extract.ts <file.pdf>');
  process.exit(1);
}

const buffer = readFileSync(filePath);
const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
const result = await extractText(bytes, { mergePages: false });

const pageTypes = result.text.map((page) => (page == null ? String(page) : typeof page));
console.log(JSON.stringify({
  package: 'unpdf',
  mergePages: false,
  totalPagesType: typeof result.totalPages,
  totalPages: result.totalPages,
  textType: Array.isArray(result.text) ? 'array' : typeof result.text,
  textLength: Array.isArray(result.text) ? result.text.length : null,
  pageTypes,
  pageCharLengths: result.text.map((page) => (typeof page === 'string' ? page.trim().length : null)),
  textHasTrim: typeof (result.text as unknown as { trim?: unknown }).trim === 'function',
}, null, 2));
