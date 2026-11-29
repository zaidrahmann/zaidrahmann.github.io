/**
 * PDF extraction regression tests.
 * The installed unpdf is 2.2.3: mergePages false returns text as string[].
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { packPdfPages } from '../../src/lib/rag/chunking.ts';
import {
  PdfExtractorContractError,
  PdfReadError,
  classifyIngestError,
  extractPdfPages,
  normalizeExtractedPages,
} from '../../src/lib/rag/pdf-extract.ts';
import { buildTextPdf } from './pdf-fixture.ts';

const META = {
  document_key: 'pdf-object/fixture.pdf',
  title: 'Fixture',
  category: 'test',
  source_kind: 'pdf' as const,
  evidence_class: 'unspecified' as const,
};

function writePdf(name: string, bytes: Uint8Array): { dir: string; path: string } {
  const dir = mkdtempSync(join(tmpdir(), 'rag-pdf-'));
  const path = join(dir, name);
  writeFileSync(path, bytes);
  return { dir, path };
}

describe('installed unpdf 2.2.3 extractText shape', () => {
  it('returns text as a string array when mergePages is false', async () => {
    const { extractText } = await import('unpdf');
    const result = await extractText(buildTextPdf(['Alpha page']), { mergePages: false });

    assert.equal(typeof result.totalPages, 'number');
    assert.equal(Array.isArray(result.text), true);
    assert.equal(typeof result.text[0], 'string');
    assert.equal(typeof (result.text as unknown as { trim?: unknown }).trim, 'undefined');
    assert.throws(
      () => (result.text as unknown as { trim: () => string }).trim(),
      /trim is not a function/
    );
  });
});

describe('normalizeExtractedPages', () => {
  it('keeps a normal page string and trims it', () => {
    const pages = normalizeExtractedPages({
      totalPages: 1,
      text: ['  CAM-PoEm abstract  '],
    });
    assert.deepEqual(pages, [{ pageNumber: 1, text: 'CAM-PoEm abstract' }]);
  });

  it('skips an empty page and keeps later page numbers', () => {
    const pages = normalizeExtractedPages({
      totalPages: 3,
      text: ['First', '   ', 'Third'],
    });
    assert.deepEqual(pages, [
      { pageNumber: 1, text: 'First' },
      { pageNumber: 3, text: 'Third' },
    ]);
  });

  it('skips a null page without stringifying it', () => {
    const pages = normalizeExtractedPages({
      totalPages: 2,
      text: ['First', null],
    });
    assert.deepEqual(pages, [{ pageNumber: 1, text: 'First' }]);
  });

  it('reports a non-string page by type and does not include its contents', () => {
    assert.throws(
      () => normalizeExtractedPages({
        totalPages: 1,
        text: [{ body: 'private page text' }],
      }),
      (err: unknown) => {
        assert.ok(err instanceof PdfExtractorContractError);
        assert.match(err.message, /page 1 text is object/);
        assert.equal(err.message.includes('private page text'), false);
        return true;
      }
    );
  });

  it('preserves order and page numbers across multiple pages', () => {
    const pages = normalizeExtractedPages({
      totalPages: 3,
      text: ['One', 'Two', 'Three'],
    });
    assert.deepEqual(pages.map((page) => page.pageNumber), [1, 2, 3]);
    assert.deepEqual(pages.map((page) => page.text), ['One', 'Two', 'Three']);
  });

  it('rejects the old string-shaped text field', () => {
    assert.throws(
      () => normalizeExtractedPages({ totalPages: 1, text: 'one string' }),
      PdfExtractorContractError
    );
  });
});

describe('extractPdfPages', () => {
  it('extracts a real multi-page PDF into page-aware chunks without calling trim on the array', async () => {
    const bytes = buildTextPdf([
      'Alpha page explains the contour guided model in enough words to stand alone.',
      'Beta page explains the positional encoding in enough words to stand alone.',
    ]);
    const { dir, path } = writePdf('fixture.pdf', bytes);
    try {
      const pages = await extractPdfPages(path);
      assert.deepEqual(pages.map((page) => page.pageNumber), [1, 2]);
      for (const page of pages) {
        assert.equal(typeof page.text, 'string');
        page.text.trim();
      }
      assert.match(pages[0]!.text, /Alpha page/);
      assert.match(pages[1]!.text, /Beta page/);

      const chunks = packPdfPages(pages, META, { targetTokens: 8, overlapTokens: 0 });
      assert.ok(chunks.length >= 2);
      assert.equal(chunks[0]!.page_start, 1);
      assert.ok(chunks.some((chunk) => chunk.page_end === 2));
      for (const chunk of chunks) {
        assert.equal(typeof chunk.content, 'string');
        assert.ok(chunk.content.trim().length > 0);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('raises PdfReadError for a malformed PDF', async () => {
    const { dir, path } = writePdf('broken.pdf', Buffer.from('this is not a pdf'));
    try {
      await assert.rejects(
        () => extractPdfPages(path),
        (err: unknown) => {
          assert.ok(err instanceof PdfReadError);
          assert.match(err.message, /PDF text extraction failed/);
          return true;
        }
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('classifyIngestError', () => {
  it('keeps an unreadable PDF permanent and names the stage and class', () => {
    const result = classifyIngestError(new PdfReadError('PDF text extraction failed: Invalid PDF'), 'extract');
    assert.equal(result.permanent, true);
    assert.match(result.message, /stage=extract class=PdfReadError/);
  });

  it('marks unexpected extractor output as a programming error, not a PDF property', () => {
    const result = classifyIngestError(
      new PdfExtractorContractError('unpdf page 1 text is object, expected string'),
      'extract'
    );
    assert.equal(result.permanent, true);
    assert.match(result.message, /class=PdfExtractorContractError/);
    assert.match(result.message, /not a property of the PDF/);
  });

  it('keeps Gemini 429 and 503 retryable', () => {
    assert.equal(classifyIngestError(new Error('429 RESOURCE_EXHAUSTED'), 'embed').permanent, false);
    assert.equal(classifyIngestError(new Error('503 UNAVAILABLE'), 'embed').permanent, false);
  });

  it('keeps a transient network error retryable', () => {
    const result = classifyIngestError(new Error('fetch failed'), 'ingest');
    assert.equal(result.permanent, false);
    assert.match(result.message, /stage=ingest class=Error/);
  });

  it('does not hide a TypeError as an ordinary PDF failure', () => {
    const result = classifyIngestError(new TypeError('text.trim is not a function'), 'extract');
    assert.equal(result.permanent, true);
    assert.match(result.message, /class=TypeError/);
    assert.match(result.message, /not a property of the PDF/);
    assert.equal(result.message.includes('CAM-PoEm'), false);
  });
});
