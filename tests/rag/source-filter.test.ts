/**
 * Tests for source reference building and URL safety.
 * Run with: npm test
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { buildSourceReferences } from '../../src/lib/rag/retrieval.ts';
import type { RetrievedChunk } from '../../src/lib/rag/types.ts';

let _chunkCounter = 0;
function makeChunk(overrides: Partial<RetrievedChunk>): RetrievedChunk {
  const idx = _chunkCounter++;
  return {
    id: `chunk-uuid-${idx}`,
    // Use unique document_key by default so dedup doesn't collapse them
    document_key: `publications/doc-${idx}.md`,
    title: `Document ${idx}`,
    category: 'publication',
    source_kind: 'markdown',
    heading: null,
    page_start: null,
    page_end: null,
    content: 'Sample content text.',
    metadata: {},
    similarity: 0.8,
    chunk_index: 0,
    ...overrides,
  };
}

describe('buildSourceReferences', () => {
  it('filters to cited source_ids only', () => {
    const c1 = makeChunk({ id: 'id-1', title: 'A' });
    const c2 = makeChunk({ id: 'id-2', title: 'B' });
    const c3 = makeChunk({ id: 'id-3', title: 'C' });

    const refs = buildSourceReferences([c1, c2, c3], ['id-1', 'id-3']);
    assert.equal(refs.length, 2);
    assert.ok(refs.some((r) => r.title === 'A'));
    assert.ok(refs.some((r) => r.title === 'C'));
    assert.ok(!refs.some((r) => r.title === 'B'));
  });

  it('falls back to top-3 chunks when source_ids is empty', () => {
    const chunks = [1, 2, 3, 4, 5].map((i) => makeChunk({ id: `id-${i}`, title: `Doc ${i}` }));
    const refs = buildSourceReferences(chunks, []);
    assert.equal(refs.length, 3);
  });

  it('deduplicates by document_key + heading', () => {
    const c1 = makeChunk({ id: 'a', document_key: 'doc.md', heading: 'Intro' });
    const c2 = makeChunk({ id: 'b', document_key: 'doc.md', heading: 'Intro' });
    const refs = buildSourceReferences([c1, c2], ['a', 'b']);
    assert.equal(refs.length, 1);
  });

  it('assigns trusted href for known document keys', () => {
    const c = makeChunk({ id: 'cam-id', document_key: 'publications/cam-poem.md' });
    const refs = buildSourceReferences([c], [c.id]);
    assert.equal(refs[0]?.href, 'https://doi.org/10.1016/j.array.2026.101419');
  });

  it('returns null href for unknown document keys', () => {
    const c = makeChunk({ id: 'unk-id', document_key: 'unknown/document.md' });
    const refs = buildSourceReferences([c], [c.id]);
    assert.equal(refs[0]?.href, null);
  });

  it('never returns a model-generated URL', () => {
    // Even if the chunk metadata contained a URL, it cannot reach href
    const c = makeChunk({
      id: 'meta-id',
      document_key: 'publications/cam-poem.md',
      metadata: { model_suggested_url: 'javascript:alert(1)' },
    });
    const refs = buildSourceReferences([c], [c.id]);
    // href comes from the TRUSTED_HREFS lookup, not from metadata
    const href = refs[0]?.href;
    assert.ok(!href || /^https?:\/\//.test(href), 'href must be null or a safe http(s) URL');
  });

  it('builds correct citation label for PDF with page number', () => {
    const c = makeChunk({
      source_kind: 'pdf',
      title: 'My Paper',
      page_start: 5,
      heading: null,
    });
    const refs = buildSourceReferences([c], [c.id]);
    assert.ok(refs[0]?.citation_label.includes('page 5'));
  });

  it('builds correct citation label for Markdown with heading', () => {
    const c = makeChunk({ source_kind: 'markdown', title: 'My Doc', heading: 'Methods' });
    const refs = buildSourceReferences([c], [c.id]);
    assert.ok(refs[0]?.citation_label.includes('Methods'));
  });
});
