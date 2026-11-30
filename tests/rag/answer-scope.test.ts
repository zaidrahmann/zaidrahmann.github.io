/**
 * A general explanation may be given. It must not be attributed to Zaid,
 * and a Redis passage is not shown as its source. The visitor never sees
 * narration of retrieval.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { SYSTEM_PROMPT } from '../../src/lib/rag/prompts.ts';
import { composeVisitorChat } from '../../src/lib/rag/visitor-response.ts';
import type { ModelAnswer, RetrievedChunk, RetrievalResult } from '../../src/lib/rag/types.ts';

const NOW = new Date('2026-11-30T06:00:00.000Z');

function chunk(content: string, title = 'LLM Systems'): RetrievedChunk {
  return {
    id: 'llm-1',
    document_key: 'projects/llm-systems.md',
    title,
    category: 'project',
    source_kind: 'markdown',
    heading: 'Description',
    page_start: null,
    page_end: null,
    content,
    metadata: {},
    similarity: 0.61,
    chunk_index: 0,
  };
}

function ask(
  question: string,
  content: string,
  answer: string,
  title?: string,
): { answer: string; sources: unknown[]; insufficient_context: boolean } {
  const retrieval: RetrievalResult = {
    chunks: [chunk(content, title)],
    abstained: false,
    reason: null,
  };
  const model: ModelAnswer = {
    answer,
    source_ids: ['llm-1'],
    insufficient_context: false,
    show_sources: true,
  };
  return composeVisitorChat({ question, now: NOW, retrieval, model });
}

const KV_LECTURE = [
  'A KV cache (Key-Value cache) is a technique used in transformer-based large language models to speed up inference.',
  'For each token, the model computes Query (Q), Key (K), and Value (V).',
  'Note: This is a general ML/systems concept. The retrieved knowledge about Zaid\'s projects mentions Redis caching, but does not specifically document KV cache implementation details in his work.',
].join(' ');

describe('general concepts', () => {
  it('tells the model to explain a general topic without attributing it to Zaid', () => {
    assert.match(SYSTEM_PROMPT, /one or two sentences/);
    assert.match(SYSTEM_PROMPT, /You may answer a general educational/);
    assert.match(SYSTEM_PROMPT, /A shared keyword is not evidence/);
    assert.match(SYSTEM_PROMPT, /Never tell the visitor about retrieval/);
    assert.match(SYSTEM_PROMPT, /Earlier turns are not evidence/);
    assert.match(SYSTEM_PROMPT, /Could you clarify what you'd like to know about Zaid/);
  });

  it('keeps a KV-cache explanation and drops the Redis attribution', () => {
    const body = ask(
      'explain KV cache',
      'The systems use model routing, caching, FastAPI services, and Redis caching.',
      KV_LECTURE,
    );
    assert.match(body.answer, /KV cache/i);
    assert.match(body.answer, /deeper understanding/i);
    assert.equal(body.insufficient_context, false);
    assert.deepEqual(body.sources, []);
    assert.doesNotMatch(body.answer, /retrieved knowledge|Redis|Query \(Q\)|PagedAttention|vLLM/i);
  });

  it('keeps a textbook answer that never mentions retrieval', () => {
    const body = ask(
      'what is a KV cache?',
      'Industry work on risk applications uses Redis caching and model routing.',
      'A KV cache stores keys and values from earlier tokens so a transformer does not recompute them.',
    );
    assert.match(body.answer, /keys and values/i);
    assert.match(body.answer, /deeper understanding/i);
    assert.equal(body.insufficient_context, false);
    assert.deepEqual(body.sources, []);
  });

  it('keeps an explanation whose terms are actually in the passage', () => {
    const body = ask(
      'what is federated learning?',
      'Federated learning trains a model across sites without pooling raw data.',
      'Federated learning, in Zaid\'s work, trains a model across sites without pooling raw data.',
      'Federated Learning',
    );
    assert.match(body.answer, /without pooling raw data/);
    assert.equal(body.insufficient_context, false);
  });

  it('keeps a project answer that uses the words knowledge base as subject matter', () => {
    const body = ask(
      'what is DocuMind?',
      'DocuMind-RAG is a retrieval pipeline. It builds a knowledge base from PDFs and searches it with FAISS.',
      'DocuMind-RAG builds a knowledge base from PDFs and searches it with FAISS.',
      'DocuMind-RAG',
    );
    assert.match(body.answer, /FAISS/);
    assert.doesNotMatch(body.answer, /I only answer from Zaid/);
  });

  it('removes retrieval narration from an otherwise on-topic answer', () => {
    const body = ask(
      'what did he build for LLM systems?',
      'The systems use model routing, FastAPI, and Redis caching.',
      'He built LLM systems that use Redis caching. The retrieved passages do not contain deployment diagrams.',
    );
    assert.match(body.answer, /Redis caching/);
    assert.doesNotMatch(body.answer, /retrieved passages/);
    assert.doesNotMatch(body.answer, /deployment diagrams/);
  });
});
