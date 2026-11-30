/**
 * Regression tests for PDF storage object names.
 *
 * The SQL predicate in migration 008 is the live gate. These tests lock the
 * application copy, the migration text, Storage URL round-trip, and the rule
 * that local temp files are UUID names.
 */

import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  isPdfStorageObjectNameAllowed,
  pdfIngestTempFilename,
  pdfObjectDocumentKey,
  storageObjectRequest,
} from '../../src/lib/rag/pdf-object-name.ts';

const ROOT = join(import.meta.dirname, '..', '..');
const MIGRATION = join(
  ROOT,
  'supabase',
  'migrations',
  '008_allow_spaces_in_pdf_storage_names.sql'
);

function read(relativePath: string): string {
  return readFileSync(join(ROOT, relativePath), 'utf8');
}

/**
 * Mirrors the WHATWG parse in @supabase/storage-js validateStorageUrl.
 * Spaces are percent-encoded in the request and decoded back to the same key.
 * Slashes stay separators. ".." and "\" are not preserved, which is why the
 * predicate rejects them before a download.
 */
function storageKeyAfterClientUrlParse(bucket: string, objectName: string): string {
  const url = new URL(`https://storage.local/object/${bucket}/${objectName}`);
  const prefix = `/object/${bucket}/`;
  assert.equal(url.pathname.startsWith(prefix), true);
  return url.pathname
    .slice(prefix.length)
    .split('/')
    .map((segment) => decodeURIComponent(segment))
    .join('/');
}

describe('pdf storage object names', () => {
  it('allows spaces in filenames and folder names', () => {
    const allowed = [
      'about zaid.pdf',
      'CAM-PoEm.pdf',
      'Research Paper 2026.pdf',
      'My Documents/Research Paper.pdf',
      'My Documents/Sub Folder/Research Paper.pdf',
      'My Documents/Sub Folder/Research Paper 2026.pdf',
      'About Zaid.PDF',
      'Paper (final).pdf',
    ];
    for (const name of allowed) {
      assert.equal(isPdfStorageObjectNameAllowed(name), true, name);
    }
  });

  it('rejects traversal, backslashes, leading slashes, bad extensions, and other characters', () => {
    const rejected = [
      null,
      undefined,
      '',
      'about\\zaid.pdf',
      'My Documents\\Research Paper.pdf',
      '..',
      '../about zaid.pdf',
      'My Documents/../Research Paper.pdf',
      'foo..bar.pdf',
      '..pdf',
      '/about zaid.pdf',
      '/My Documents/Research Paper.pdf',
      'about zaid.txt',
      'about zaid.pdf.exe',
      'about zaid.pdf.txt',
      'about@zaid.pdf',
      'about#zaid.pdf',
      'Zaïd.pdf',
      'about\nzaid.pdf',
      'about\tzaid.pdf',
      'a%20b.pdf',
    ];
    for (const name of rejected) {
      assert.equal(isPdfStorageObjectNameAllowed(name), false, String(name));
    }
  });

  it('rejects names longer than 1024 characters and allows a 1024-character name', () => {
    const maxAllowed = `${'a'.repeat(1020)}.pdf`;
    const tooLong = `${'a'.repeat(1021)}.pdf`;
    assert.equal(Array.from(maxAllowed).length, 1024);
    assert.equal(Array.from(tooLong).length, 1025);
    assert.equal(isPdfStorageObjectNameAllowed(maxAllowed), true);
    assert.equal(isPdfStorageObjectNameAllowed(tooLong), false);
    assert.equal(isPdfStorageObjectNameAllowed(`${'a'.repeat(1020)}..pdf`), false);
  });

  it('preserves spaces in the document key and the Storage API argument', () => {
    const name = 'My Documents/Research Paper.pdf';
    assert.equal(pdfObjectDocumentKey(name), 'pdf-object/My Documents/Research Paper.pdf');
    assert.equal(pdfObjectDocumentKey('about zaid.pdf'), 'pdf-object/about zaid.pdf');

    const request = storageObjectRequest('portfolio-documents', name);
    assert.equal(request.bucket, 'portfolio-documents');
    assert.equal(request.path, name);
    assert.equal(storageKeyAfterClientUrlParse(request.bucket, request.path), name);
    assert.equal(
      storageKeyAfterClientUrlParse('portfolio-documents', 'about zaid.pdf'),
      'about zaid.pdf'
    );
  });

  it('does not preserve dot-dot or backslash through the Storage URL parser', () => {
    const dotted = storageKeyAfterClientUrlParse(
      'portfolio-documents',
      'My Documents/../secret.pdf'
    );
    assert.equal(dotted, 'secret.pdf');

    const slashed = new URL(
      'https://storage.local/object/portfolio-documents/about\\zaid.pdf'
    );
    assert.equal(slashed.pathname.includes('\\'), false);
    assert.equal(slashed.pathname.endsWith('/about/zaid.pdf'), true);
  });

  it('names local temp PDFs with a UUID and not the storage object name', () => {
    const objectName = 'My Documents/Research Paper.pdf';
    const filename = pdfIngestTempFilename();
    assert.match(
      filename,
      /^rag-pdf-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.pdf$/
    );
    assert.equal(filename.includes(' '), false);
    assert.equal(filename.includes(objectName), false);
    assert.equal(pdfIngestTempFilename.length, 0);
  });
});

describe('pdf storage name migration and call sites', () => {
  const migration = readFileSync(MIGRATION, 'utf8');

  it('removes the space alternative and keeps the other SQL restrictions', () => {
    assert.equal(migration.includes("E'\\\\.\\\\.| |\\\\\\\\'"), false);
    assert.equal(migration.includes("E'\\\\.\\\\.|\\\\\\\\'"), true);
    assert.equal(migration.includes("left(p_name, 1) <> '/'"), true);
    assert.equal(migration.includes("length(p_name) <= 1024"), true);
    assert.equal(migration.includes("lower(p_name) LIKE '%.pdf'"), true);
    assert.equal(migration.includes('^[a-z0-9._ ()\\-/]+\\.pdf$'), true);
    assert.equal(migration.includes('IF NOT rag_private.pdf_storage_name_allowed(v_name)'), true);
    assert.equal(migration.includes("v_doc_key := 'pdf-object/' || v_name;"), true);
  });

  it('passes storage keys through the client API and uses UUID temp names', () => {
    const jobs = read('src/lib/rag/pdf-jobs.ts');
    const cli = read('scripts/ingest-pdf.ts');
    const pdf = read('src/lib/rag/pdf.ts');

    assert.equal(jobs.includes('.download(request.path)'), true);
    assert.equal(jobs.includes('pdfIngestTempFilename()'), true);
    assert.equal(jobs.includes('child_process'), false);
    assert.equal(cli.includes('.download(request.path)'), true);
    assert.equal(cli.includes('.remove([request.path])'), true);
    assert.equal(cli.includes('pdfIngestTempFilename()'), true);
    assert.equal(cli.includes('spawn'), false);
    assert.equal(cli.includes('exec('), false);
    assert.equal(pdf.includes('.upload(request.path,'), true);
    assert.equal(pdf.includes('isPdfStorageObjectNameAllowed(storagePath)'), true);
  });
});
