/**
 * Tests for answer JSON parsing edge cases.
 * The model sometimes wraps JSON in markdown code fences.
 * Run with: npm test
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

// We test the parsing logic directly — no Gemini API call required.

function stripCodeFences(text: string): string {
  return text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/, '')
    .trim();
}

function parseModelOutput(raw: string): unknown {
  const cleaned = stripCodeFences(raw);
  return JSON.parse(cleaned);
}

describe('Model JSON answer parsing', () => {
  it('parses bare JSON', () => {
    const raw = JSON.stringify({
      answer: 'Zaid researches medical image analysis.',
      source_ids: ['abc'],
      insufficient_context: false,
    });
    const parsed = parseModelOutput(raw);
    assert.ok(typeof parsed === 'object' && parsed !== null);
    assert.equal((parsed as Record<string, unknown>)['answer'], 'Zaid researches medical image analysis.');
  });

  it('parses JSON wrapped in ```json code fence', () => {
    const raw = `\`\`\`json
{
  "answer": "Some answer.",
  "source_ids": [],
  "insufficient_context": true
}
\`\`\``;
    const parsed = parseModelOutput(raw) as Record<string, unknown>;
    assert.equal(parsed['insufficient_context'], true);
  });

  it('parses JSON wrapped in ``` code fence', () => {
    const raw = `\`\`\`
{"answer":"Hi","source_ids":[],"insufficient_context":false}
\`\`\``;
    const parsed = parseModelOutput(raw) as Record<string, unknown>;
    assert.equal(parsed['answer'], 'Hi');
  });

  it('throws on truly invalid JSON', () => {
    assert.throws(() => parseModelOutput('not json at all'), SyntaxError);
  });

  it('handles Unicode correctly', () => {
    const answer = 'Zaid studies মেশিন লার্নিং (machine learning).';
    const raw = JSON.stringify({ answer, source_ids: [], insufficient_context: false });
    const parsed = parseModelOutput(raw) as Record<string, unknown>;
    assert.equal(parsed['answer'], answer);
  });

  it('handles newlines in answer', () => {
    const raw = JSON.stringify({
      answer: 'First line.\nSecond line.',
      source_ids: [],
      insufficient_context: false,
    });
    const parsed = parseModelOutput(raw) as Record<string, unknown>;
    assert.ok(typeof parsed['answer'] === 'string' && parsed['answer'].includes('\n'));
  });
});
