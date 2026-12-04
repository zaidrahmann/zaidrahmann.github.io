/**
 * Unit tests for input/output validation.
 * Run with: npm test
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  validateQuestion,
  normalizeQuestion,
  validateModelAnswer,
  validateChatRequest,
} from '../../src/lib/rag/validation.ts';

// ── validateQuestion ──────────────────────────────────────────────────────────

describe('validateQuestion', () => {
  it('accepts a normal question', () => {
    const r = validateQuestion('What is Zaid researching?');
    assert.equal(r.valid, true);
  });

  it('rejects empty string', () => {
    const r = validateQuestion('');
    assert.equal(r.valid, false);
  });

  it('rejects whitespace-only string', () => {
    const r = validateQuestion('   ');
    assert.equal(r.valid, false);
    assert.equal(r.error, 'Question cannot be empty.');
  });

  it('rejects newline-only and mixed whitespace after trimming', () => {
    for (const value of ['\n', '\n\n', '\t', ' \t\r\n ']) {
      const r = validateQuestion(value);
      assert.equal(r.valid, false, JSON.stringify(value));
      assert.equal(r.error, 'Question cannot be empty.');
    }
  });

  it('rejects non-string', () => {
    assert.equal(validateQuestion(42).valid, false);
    assert.equal(validateQuestion(null).valid, false);
    assert.equal(validateQuestion(undefined).valid, false);
    assert.equal(validateQuestion({}).valid, false);
  });

  it('rejects string longer than 1000 chars', () => {
    const r = validateQuestion('a'.repeat(1001));
    assert.equal(r.valid, false);
  });

  it('accepts string of exactly 1000 chars', () => {
    const r = validateQuestion('a'.repeat(1000));
    assert.equal(r.valid, true);
  });
});

// ── normalizeQuestion ─────────────────────────────────────────────────────────

describe('normalizeQuestion', () => {
  it('trims leading/trailing whitespace', () => {
    assert.equal(normalizeQuestion('  hello  '), 'hello');
  });

  it('collapses internal whitespace', () => {
    assert.equal(normalizeQuestion('hello   world'), 'hello world');
  });

  it('preserves single spaces', () => {
    assert.equal(normalizeQuestion('what is this'), 'what is this');
  });
});

// ── validateModelAnswer ───────────────────────────────────────────────────────

describe('validateModelAnswer', () => {
  it('accepts a valid model answer', () => {
    const raw = {
      answer: 'Zaid researches medical image analysis.',
      source_ids: ['abc', 'def'],
      insufficient_context: false,
    };
    const result = validateModelAnswer(raw);
    assert.equal(result.answer, raw.answer);
    assert.deepEqual(result.source_ids, raw.source_ids);
    assert.equal(result.insufficient_context, false);
  });

  it('accepts empty source_ids', () => {
    const raw = { answer: 'Some answer', source_ids: [], insufficient_context: true };
    const result = validateModelAnswer(raw);
    assert.deepEqual(result.source_ids, []);
  });

  it('throws for missing answer field', () => {
    assert.throws(() => validateModelAnswer({ source_ids: [], insufficient_context: false }));
  });

  it('throws for missing source_ids', () => {
    assert.throws(() => validateModelAnswer({ answer: 'x', insufficient_context: false }));
  });

  it('throws for missing insufficient_context', () => {
    assert.throws(() => validateModelAnswer({ answer: 'x', source_ids: [] }));
  });

  it('throws for null input', () => {
    assert.throws(() => validateModelAnswer(null));
  });

  it('throws for array input', () => {
    assert.throws(() => validateModelAnswer([{ answer: 'x', source_ids: [], insufficient_context: false }]));
  });

  it('coerces source_ids entries to strings', () => {
    const raw = { answer: 'x', source_ids: [1, 2, 3], insufficient_context: false };
    const result = validateModelAnswer(raw);
    assert.deepEqual(result.source_ids, ['1', '2', '3']);
  });

  it('keeps a boolean show_sources hint and ignores anything else', () => {
    const shown = validateModelAnswer({
      answer: 'x',
      source_ids: [],
      insufficient_context: false,
      show_sources: true,
    });
    assert.equal(shown.show_sources, true);

    const omitted = validateModelAnswer({
      answer: 'x',
      source_ids: [],
      insufficient_context: false,
    });
    assert.equal(omitted.show_sources, null);

    const junk = validateModelAnswer({
      answer: 'x',
      source_ids: [],
      insufficient_context: false,
      show_sources: 'false',
    });
    assert.equal(junk.show_sources, null);
  });
});

// ── validateChatRequest ───────────────────────────────────────────────────────

describe('validateChatRequest', () => {
  it('accepts a valid request', () => {
    const r = validateChatRequest({ question: 'What is Zaid researching?' });
    assert.equal(r.valid, true);
    assert.equal(r.question, 'What is Zaid researching?');
  });

  it('normalizes the question', () => {
    const r = validateChatRequest({ question: '  hello   world  ' });
    assert.equal(r.valid, true);
    assert.equal(r.question, 'hello world');
  });

  it('extracts optional category', () => {
    const r = validateChatRequest({ question: 'test', category: 'publication' });
    assert.equal(r.valid, true);
    assert.equal(r.category, 'publication');
  });

  it('ignores non-string category', () => {
    const r = validateChatRequest({ question: 'test', category: 42 });
    assert.equal(r.valid, true);
    assert.equal(r.category, undefined);
  });

  it('accepts all seven knowledge-base categories', () => {
    for (const cat of ['profile', 'education', 'skills', 'research', 'project', 'publication', 'experience']) {
      const r = validateChatRequest({ question: 'test', category: cat });
      assert.equal(r.valid, true, cat);
      assert.equal(r.category, cat, cat);
    }
  });

  it('normalizes an uppercase category to lowercase', () => {
    const r = validateChatRequest({ question: 'test', category: 'PUBLICATION' });
    assert.equal(r.valid, true);
    assert.equal(r.category, 'publication');
  });

  it('normalizes a mixed-case category', () => {
    const r = validateChatRequest({ question: 'test', category: 'Research' });
    assert.equal(r.valid, true);
    assert.equal(r.category, 'research');
  });

  it('drops an unknown category value silently', () => {
    const r = validateChatRequest({ question: 'test', category: 'not-a-real-category' });
    assert.equal(r.valid, true);
    assert.equal(r.category, undefined);
  });

  it('drops a category with extra whitespace that is not in the allowlist', () => {
    const r = validateChatRequest({ question: 'test', category: '  bogus  ' });
    assert.equal(r.valid, true);
    assert.equal(r.category, undefined);
  });

  it('a category with surrounding whitespace that is a known value is kept after trimming', () => {
    const r = validateChatRequest({ question: 'test', category: '  project  ' });
    assert.equal(r.valid, true);
    assert.equal(r.category, 'project');
  });

  it('rejects non-object body', () => {
    assert.equal(validateChatRequest('string').valid, false);
    assert.equal(validateChatRequest(42).valid, false);
    assert.equal(validateChatRequest(null).valid, false);
  });

  it('rejects empty question', () => {
    const r = validateChatRequest({ question: '' });
    assert.equal(r.valid, false);
    assert.equal(r.error, 'Question cannot be empty.');
  });

  it('rejects whitespace-only and newline-only questions after trimming', () => {
    for (const question of ['   ', '\n', '\n\n', ' \t\r\n ']) {
      const r = validateChatRequest({ question });
      assert.equal(r.valid, false, JSON.stringify(question));
      assert.equal(r.error, 'Question cannot be empty.');
      assert.equal(r.question, undefined);
    }
  });
});
