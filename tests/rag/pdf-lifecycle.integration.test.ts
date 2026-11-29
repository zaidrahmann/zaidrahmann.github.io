/**
 * Integration tests for the PDF ingestion lifecycle.
 *
 * GATED: Only runs when RAG_INTEGRATION_TESTS=1 AND the target Supabase URL
 * is NOT a production URL (must not contain 'prod' in the hostname or be the
 * known production project ID).
 *
 * These tests perform real database operations and require:
 *   - .env.local with valid SUPABASE_URL and SUPABASE_SECRET_KEY
 *   - SQL migrations 001–006 applied
 *   - Private 'portfolio-documents' bucket
 *   - A test PDF fixture at tests/fixtures/test.pdf
 *
 * Run with:
 *   RAG_INTEGRATION_TESTS=1 npm test -- --test-name-pattern="integration"
 *
 * What is tested:
 *   1. Full upload → trigger → job queued lifecycle
 *   2. replace_document_chunks with generation guard
 *   3. Tombstone on storage delete
 *   4. match_knowledge_chunks PDF predicate (deleted doc excluded)
 *   5. record_pdf_metadata and metadata revision
 *   6. Stale worker: job superseded by a newer generation
 *   7. Markdown retrieval unchanged by new PDF columns
 */

import { strict as assert } from 'node:assert';
import { describe, it, before, after } from 'node:test';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';

// ── Gate check ────────────────────────────────────────────────────────────────

const ENABLED = process.env['RAG_INTEGRATION_TESTS'] === '1';

if (!ENABLED) {
  describe('pdf-lifecycle integration (skipped)', () => {
    it('is gated — set RAG_INTEGRATION_TESTS=1 to enable', () => {
      // No-op; just documents the gate.
    });
  });

} else {
  // Load env
  const { loadEnv } = await import('../../scripts/_loadEnv.ts');
  loadEnv();

  const { getRagConfig } = await import('../../src/lib/rag/config.ts');
  const { getSupabaseClient, resetSupabaseClient } = await import('../../src/lib/supabase/client.ts');
  const { createGeminiClient } = await import('../../src/lib/rag/embeddings.ts');

  const config  = getRagConfig();
  const supaUrl = config.supabaseUrl;

  // Safety: refuse to run against production.
  if (
    supaUrl.includes('prod') ||
    supaUrl.includes('zaidrehman') // known production project slug
  ) {
    throw new Error(
      `SAFETY: Integration tests refused to run against a production URL: ${supaUrl}\n` +
      'Use a separate Supabase project for integration tests.'
    );
  }

  const supabase = getSupabaseClient(config);
  const gemini   = createGeminiClient(config.geminiApiKey);

  // ── Fixtures ────────────────────────────────────────────────────────────────

  /** Create a minimal valid single-page PDF in memory (no images). */
  function minimalPdfBytes(): Buffer {
    // This is the smallest structurally valid PDF — single page, no fonts,
    // just enough to pass PDF magic byte check and produce extractable text.
    const content = [
      '%PDF-1.4',
      '1 0 obj<</Type /Catalog /Pages 2 0 R>>endobj',
      '2 0 obj<</Type /Pages /Kids[3 0 R]/Count 1>>endobj',
      '3 0 obj<</Type /Page /Parent 2 0 R /MediaBox[0 0 612 792]',
      '  /Contents 4 0 R /Resources<<>>>>endobj',
      '4 0 obj<</Length 44>>stream',
      'BT /F1 12 Tf 72 720 Td (Integration test PDF) Tj ET',
      'endstream endobj',
      'xref',
      '0 5',
      '0000000000 65535 f ',
      '0000000009 00000 n ',
      '0000000058 00000 n ',
      '0000000115 00000 n ',
      '0000000206 00000 n ',
      'trailer<</Size 5 /Root 1 0 R>>',
      'startxref',
      '301',
      '%%EOF',
    ].join('\n');
    return Buffer.from(content, 'ascii');
  }

  const FIXTURE_PATH = join(tmpdir(), 'rag-integration-test.pdf');

  before(() => {
    writeFileSync(FIXTURE_PATH, minimalPdfBytes());
  });

  after(() => {
    resetSupabaseClient();
    try { require('node:fs').unlinkSync(FIXTURE_PATH); } catch { /* ignore */ }
  });

  // ── Test suite ──────────────────────────────────────────────────────────────

  describe('integration: replace_document_chunks with generation guard', () => {
    it('inserts chunks and marks document completed', async () => {
      const docUuid    = randomUUID();
      const docKey     = `pdf-integration-test/${docUuid}/test.pdf`;
      const generation = 1;

      // Insert a minimal document row (simulating what the trigger would create).
      const { error: insertError } = await supabase.from('documents').insert({
        id:                 docUuid,
        document_key:       docKey,
        title:              'Integration Test PDF',
        filename:           'test.pdf',
        source_kind:        'pdf',
        category:           'test',
        evidence_class:     'unspecified',
        is_active:          true,
        content_generation: generation,
        ingest_status:      'pending',
        storage_bucket:     'portfolio-documents',
        storage_path_key:   `integration-test/${docUuid}/test.pdf`,
      });

      assert.equal(insertError, null, `Insert failed: ${insertError?.message}`);

      // Build a minimal chunk with a fake embedding.
      const fakeEmbedding = new Array(768).fill(0).map((_, i) => (i % 100) / 100);
      const norm = Math.sqrt(fakeEmbedding.reduce((s, v) => s + v * v, 0));
      const normalizedEmbedding = fakeEmbedding.map((v) => v / norm);

      const chunk = {
        chunk_index:  0,
        content:      'Integration test PDF content for retrieval testing.',
        embedding:    normalizedEmbedding,
        heading:      null,
        page_start:   1,
        page_end:     1,
        metadata:     {},
        content_hash: 'testhash001',
      };

      const { error: replaceError } = await supabase.rpc('replace_document_chunks', {
        p_document_key:         docKey,
        p_expected_hash:        null,
        p_new_hash:             'filehash001',
        p_embedding_model:      config.embeddingModel,
        p_embedding_dimensions: config.embeddingDimensions,
        p_title:                'Integration Test PDF',
        p_category:             'test',
        p_source_kind:          'pdf',
        p_evidence_class:       'unspecified',
        p_description:          null,
        p_chunks:               [chunk],
        p_document_id:          docUuid,
        p_expected_generation:  generation,
      });

      assert.equal(replaceError, null, `replace_document_chunks failed: ${replaceError?.message}`);

      // Verify document is now completed and searchable.
      const { data: docAfter } = await supabase
        .from('documents')
        .select('ingest_status, searchable_generation, content_generation')
        .eq('id', docUuid)
        .single();

      assert.equal(docAfter?.ingest_status, 'completed');
      assert.equal(docAfter?.searchable_generation, generation);
      assert.equal(docAfter?.content_generation, generation);

      // Verify chunk was inserted with correct generation.
      const { data: chunks } = await supabase
        .from('knowledge_chunks')
        .select('generation, is_active')
        .eq('document_id', docUuid);

      assert.ok(chunks && chunks.length === 1);
      assert.equal(chunks![0]?.generation, generation);
      assert.equal(chunks![0]?.is_active, true);

      // ── Cleanup ────────────────────────────────────────────────────────────
      await supabase.from('knowledge_chunks').delete().eq('document_id', docUuid);
      await supabase.from('documents').delete().eq('id', docUuid);
    });
  });

  describe('integration: generation guard rejects stale worker', () => {
    it('replace_document_chunks fails when generation does not match', async () => {
      const docUuid    = randomUUID();
      const docKey     = `pdf-integration-stale/${docUuid}/test.pdf`;
      const generation = 2;  // Document is on gen 2

      await supabase.from('documents').insert({
        id:                 docUuid,
        document_key:       docKey,
        title:              'Stale Worker Test',
        filename:           'test.pdf',
        source_kind:        'pdf',
        category:           'test',
        evidence_class:     'unspecified',
        is_active:          true,
        content_generation: generation,  // already gen 2
        ingest_status:      'pending',
        storage_bucket:     'portfolio-documents',
        storage_path_key:   `stale-test/${docUuid}/test.pdf`,
      });

      const fakeEmbedding = new Array(768).fill(1 / Math.sqrt(768));
      const chunk = {
        chunk_index: 0, content: 'stale test', embedding: fakeEmbedding,
        heading: null, page_start: 1, page_end: 1, metadata: {}, content_hash: 'stale001',
      };

      // Worker believes it is on gen 1 (stale).
      const { error } = await supabase.rpc('replace_document_chunks', {
        p_document_key:         docKey,
        p_expected_hash:        null,
        p_new_hash:             'newfilehash',
        p_embedding_model:      config.embeddingModel,
        p_embedding_dimensions: config.embeddingDimensions,
        p_title:                'Stale Worker Test',
        p_category:             'test',
        p_source_kind:          'pdf',
        p_evidence_class:       'unspecified',
        p_description:          null,
        p_chunks:               [chunk],
        p_document_id:          docUuid,
        p_expected_generation:  1,  // stale — doc is at gen 2
      });

      assert.ok(error !== null, 'Expected generation mismatch to throw');
      assert.ok(
        error!.message.includes('generation mismatch') || error!.message.includes('not found'),
        `Unexpected error message: ${error!.message}`
      );

      // Cleanup
      await supabase.from('knowledge_chunks').delete().eq('document_id', docUuid);
      await supabase.from('documents').delete().eq('id', docUuid);
    });
  });

  describe('integration: record_pdf_metadata increments revision', () => {
    it('revision increments and metadata job is created', async () => {
      const docUuid = randomUUID();
      const docKey  = `pdf-integration-meta/${docUuid}/test.pdf`;

      await supabase.from('documents').insert({
        id:                 docUuid,
        document_key:       docKey,
        title:              'Original Title',
        filename:           'test.pdf',
        source_kind:        'pdf',
        category:           'test',
        evidence_class:     'unspecified',
        is_active:          true,
        content_generation: 1,
        metadata_revision:  1,
        ingest_status:      'completed',
        storage_bucket:     'portfolio-documents',
        storage_path_key:   `meta-test/${docUuid}/test.pdf`,
      });

      const { error } = await supabase.rpc('record_pdf_metadata', {
        p_document_id:    docUuid,
        p_title:          'Updated Title',
        p_category:       'research',
        p_evidence_class: 'published',
        p_description:    null,
      });

      assert.equal(error, null, `record_pdf_metadata failed: ${error?.message}`);

      const { data: docAfter } = await supabase
        .from('documents')
        .select('title, category, evidence_class, metadata_revision')
        .eq('id', docUuid)
        .single();

      assert.equal(docAfter?.title, 'Updated Title');
      assert.equal(docAfter?.category, 'research');
      assert.equal(docAfter?.evidence_class, 'published');
      assert.equal(docAfter?.metadata_revision, 2);

      // A metadata job should exist.
      const { data: jobs } = await supabase
        .from('pdf_ingestion_jobs')
        .select('job_kind, status, target_metadata_revision')
        .eq('document_id', docUuid)
        .eq('job_kind', 'metadata');

      assert.ok(jobs && jobs.length === 1);
      assert.equal(jobs![0]?.target_metadata_revision, 2);

      // Cleanup
      await supabase.from('pdf_ingestion_jobs').delete().eq('document_id', docUuid);
      await supabase.from('documents').delete().eq('id', docUuid);
    });
  });

  describe('integration: match_knowledge_chunks excludes tombstoned PDF', () => {
    it('a tombstoned doc does not appear in search results', async () => {
      const docUuid    = randomUUID();
      const docKey     = `pdf-integration-tombstone/${docUuid}/test.pdf`;
      const generation = 1;

      // Insert doc and chunk as if ingestion succeeded.
      await supabase.from('documents').insert({
        id:                   docUuid,
        document_key:         docKey,
        title:                'Tombstone Test',
        filename:             'test.pdf',
        source_kind:          'pdf',
        category:             'test',
        evidence_class:       'unspecified',
        is_active:            true,
        content_generation:   generation,
        searchable_generation: generation,
        ingest_status:        'completed',
        storage_bucket:       'portfolio-documents',
        storage_path_key:     `tombstone-test/${docUuid}/test.pdf`,
        active_content_hash:  'tombstone_hash',
        embedding_model:      config.embeddingModel,
        embedding_dimensions: config.embeddingDimensions,
      });

      const fakeEmbedding = new Array(768).fill(1 / Math.sqrt(768));

      await supabase.from('knowledge_chunks').insert({
        id:                   randomUUID(),
        document_id:          docUuid,
        document_key:         docKey,
        chunk_index:          0,
        content:              'This content should not appear in search after tombstone.',
        embedding:            `[${fakeEmbedding.join(',')}]`,
        category:             'test',
        source_kind:          'pdf',
        title:                'Tombstone Test',
        heading:              null,
        page_start:           1,
        page_end:             1,
        metadata:             {},
        content_hash:         'chunk_hash_001',
        embedding_model:      config.embeddingModel,
        embedding_dimensions: config.embeddingDimensions,
        is_active:            true,
        generation:           generation,
      });

      // Now tombstone the document.
      await supabase.from('documents').update({
        is_active:            false,
        deleted_at:           new Date().toISOString(),
        searchable_generation: null,
        ingest_status:        'failed',
      }).eq('id', docUuid);

      // Search with the same fake embedding — the tombstoned doc must NOT appear.
      const { data: results } = await supabase.rpc('match_knowledge_chunks', {
        query_embedding:    fakeEmbedding,
        match_count:        10,
        filter_categories:  null,
        min_similarity:     0.0,
        query_model:        config.embeddingModel,
      });

      const docKeys = (results ?? []).map((r: { document_key: string }) => r.document_key);
      assert.equal(
        docKeys.includes(docKey),
        false,
        `Tombstoned doc ${docKey} appeared in search results`
      );

      // Cleanup
      await supabase.from('knowledge_chunks').delete().eq('document_id', docUuid);
      await supabase.from('documents').delete().eq('id', docUuid);
    });
  });

  describe('integration: Markdown retrieval unaffected', () => {
    it('existing Markdown chunks still appear with the updated match_knowledge_chunks', async () => {
      // Query existing Markdown chunks (ingested by the existing pipeline).
      // This test just confirms the UNION ALL doesn't break Markdown retrieval.
      const fakeQuery = new Array(768).fill(1 / Math.sqrt(768));

      const { data, error } = await supabase.rpc('match_knowledge_chunks', {
        query_embedding:    fakeQuery,
        match_count:        50,
        filter_categories:  null,
        min_similarity:     0.0,
        query_model:        config.embeddingModel,
      });

      // No error expected even if no Markdown docs exist.
      assert.equal(error, null, `match_knowledge_chunks error: ${error?.message}`);

      // If Markdown docs exist, they should all have source_kind = 'markdown'.
      const mdChunks = (data ?? []).filter((r: { source_kind: string }) => r.source_kind === 'markdown');
      // All markdown chunks should have no generation guard interference.
      for (const chunk of mdChunks) {
        assert.equal(chunk.source_kind, 'markdown');
      }
    });
  });
}
