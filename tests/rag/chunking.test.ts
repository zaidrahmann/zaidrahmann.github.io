/**
 * Unit tests for chunking utilities.
 * Run with: npm test
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

// Import the functions we want to test
import {
  estimateTokens,
  hashContent,
  parseFrontMatter,
  chunkMarkdown,
  type ChunkingOptions,
} from '../../src/lib/rag/chunking.ts';

const DEFAULT_OPTS: ChunkingOptions = { targetTokens: 400, overlapTokens: 60 };

// ── estimateTokens ────────────────────────────────────────────────────────────

describe('estimateTokens', () => {
  it('uses chars/3 (ceiling)', () => {
    // 9 chars → 3 tokens
    assert.equal(estimateTokens('123456789'), 3);
    // 10 chars → ceil(10/3) = 4
    assert.equal(estimateTokens('1234567890'), 4);
    // empty string → 0
    assert.equal(estimateTokens(''), 0);
  });

  it('is more conservative than chars/4', () => {
    const text = 'a'.repeat(1200);
    const estimate = estimateTokens(text);
    const chars4 = Math.ceil(text.length / 4);
    assert.ok(estimate > chars4, `chars/3 (${estimate}) should be > chars/4 (${chars4})`);
  });
});

// ── hashContent ───────────────────────────────────────────────────────────────

describe('hashContent', () => {
  it('returns a 64-character hex string', () => {
    const h = hashContent('hello');
    assert.equal(h.length, 64);
    assert.match(h, /^[0-9a-f]+$/);
  });

  it('is deterministic', () => {
    assert.equal(hashContent('same'), hashContent('same'));
  });

  it('differs for different inputs', () => {
    assert.notEqual(hashContent('a'), hashContent('b'));
  });
});

// ── parseFrontMatter ──────────────────────────────────────────────────────────

describe('parseFrontMatter', () => {
  it('extracts YAML front matter and body', () => {
    const md = `---
document_key: test.md
title: Test
---
# Body heading

Some content.`;
    const { data, body } = parseFrontMatter(md);
    assert.equal(data['document_key'], 'test.md');
    assert.equal(data['title'], 'Test');
    assert.ok(body.includes('# Body heading'), 'body should include heading');
    assert.ok(!body.includes('document_key'), 'body should not include front matter fields');
  });

  it('returns empty data and original content when no front matter', () => {
    const md = '# No front matter here\n\nSome content.';
    const { data, body } = parseFrontMatter(md);
    assert.deepEqual(data, {});
    assert.ok(body.includes('No front matter here'));
  });

  it('handles front matter with quoted strings', () => {
    const md = `---
title: "Title with quotes"
evidence_class: published
---
Body text.`;
    const { data } = parseFrontMatter(md);
    assert.equal(data['title'], 'Title with quotes');
    assert.equal(data['evidence_class'], 'published');
  });
});

// ── chunkMarkdown ─────────────────────────────────────────────────────────────

describe('chunkMarkdown', () => {
  const sampleMarkdown = `---
document_key: test/sample.md
title: Sample Document
category: publication
evidence_class: published
---
# Introduction

This is the introduction paragraph. It contains enough text to form at least one chunk.
Research in machine learning has advanced significantly over the past decade, enabling
applications in computer vision, natural language processing, and healthcare.

## Methods

We used a convolutional neural network trained on a large dataset of annotated images.
The model architecture consists of multiple convolutional layers followed by pooling layers
and fully connected layers for classification.

## Results

Our experiments showed significant improvement over the baseline with an accuracy of 94.5%.
The model was evaluated on a held-out test set of 500 images collected from three hospitals.
`;

  it('produces at least one chunk', () => {
    const chunks = chunkMarkdown(sampleMarkdown, 'test/sample.md', DEFAULT_OPTS);
    assert.ok(chunks.length >= 1, 'Should produce at least one chunk');
  });

  it('assigns the correct document_key to each chunk', () => {
    const chunks = chunkMarkdown(sampleMarkdown, 'test/sample.md', DEFAULT_OPTS);
    for (const c of chunks) {
      assert.equal(c.document_key, 'test/sample.md');
    }
  });

  it('assigns sequential chunk_index starting from 0', () => {
    const chunks = chunkMarkdown(sampleMarkdown, 'test/sample.md', DEFAULT_OPTS);
    chunks.forEach((c, i) => {
      assert.equal(c.chunk_index, i, `Chunk ${i} has wrong chunk_index`);
    });
  });

  it('never produces empty content chunks', () => {
    const chunks = chunkMarkdown(sampleMarkdown, 'test/sample.md', DEFAULT_OPTS);
    for (const c of chunks) {
      assert.ok(c.content.trim().length > 0, 'Chunk content should not be empty');
    }
  });

  it('assigns content_hash to each chunk', () => {
    const chunks = chunkMarkdown(sampleMarkdown, 'test/sample.md', DEFAULT_OPTS);
    for (const c of chunks) {
      assert.ok(typeof c.content_hash === 'string' && c.content_hash.length === 64);
    }
  });

  it('propagates evidence_class from front matter', () => {
    const chunks = chunkMarkdown(sampleMarkdown, 'test/sample.md', DEFAULT_OPTS);
    for (const c of chunks) {
      assert.equal(c.evidence_class, 'published');
    }
  });

  it('propagates title from front matter', () => {
    const chunks = chunkMarkdown(sampleMarkdown, 'test/sample.md', DEFAULT_OPTS);
    for (const c of chunks) {
      assert.equal(c.title, 'Sample Document');
    }
  });

  it('no chunk exceeds the token hard limit when estimated', () => {
    const chunks = chunkMarkdown(sampleMarkdown, 'test/sample.md', DEFAULT_OPTS);
    for (const c of chunks) {
      const tokens = estimateTokens(c.content);
      assert.ok(
        tokens <= 2048,
        `Chunk ${c.chunk_index} estimated tokens ${tokens} exceeds hard limit 2048`
      );
    }
  });

  it('heading-only lines do not appear as standalone chunks', () => {
    const chunks = chunkMarkdown(sampleMarkdown, 'test/sample.md', DEFAULT_OPTS);
    for (const c of chunks) {
      const lines = c.content.trim().split('\n');
      const isHeadingOnly = lines.length === 1 && /^#{1,6}\s/.test(lines[0]);
      assert.ok(!isHeadingOnly, `Chunk ${c.chunk_index} is a heading-only chunk: "${c.content}"`);
    }
  });
});
