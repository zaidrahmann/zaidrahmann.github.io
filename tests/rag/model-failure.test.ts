/**
 * Provider failures stay distinct from the application's own allowance.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  MODEL_NETWORK_MESSAGE,
  MODEL_QUOTA_MESSAGE,
  MODEL_TEMPORARY_MESSAGE,
  MODEL_TIMEOUT_MESSAGE,
  classifyModelFailure,
  modelFailureMessage,
} from '../../src/lib/rag/model-failure.ts';
import { LLM_ALLOWANCE_MESSAGE } from '../../src/lib/rag/rate-limit.ts';

describe('classifyModelFailure', () => {
  it('treats Gemini quota signals as quota', () => {
    assert.equal(classifyModelFailure(Object.assign(new Error('quota exceeded'), { status: 429 })), 'quota');
    assert.equal(classifyModelFailure(new Error('RESOURCE_EXHAUSTED')), 'quota');
    assert.equal(classifyModelFailure(new Error('Too Many Requests')), 'quota');
    assert.equal(modelFailureMessage('quota', 'generation'), MODEL_QUOTA_MESSAGE);
    assert.doesNotMatch(MODEL_QUOTA_MESSAGE, /google|tomorrow|allowance/i);
    assert.notEqual(MODEL_QUOTA_MESSAGE, LLM_ALLOWANCE_MESSAGE);
  });

  it('treats provider 5xx and UNAVAILABLE as temporary, without a reset sentence', () => {
    assert.equal(classifyModelFailure(Object.assign(new Error('upstream'), { status: 503 })), 'temporary');
    assert.equal(classifyModelFailure(new Error('UNAVAILABLE')), 'temporary');
    assert.equal(classifyModelFailure(Object.assign(new Error('bad gateway'), { status: 502 })), 'temporary');
    assert.equal(classifyModelFailure(new Error('DEADLINE_EXCEEDED')), 'temporary');
    assert.equal(modelFailureMessage('temporary', 'generation'), MODEL_TEMPORARY_MESSAGE);
    assert.notEqual(MODEL_TEMPORARY_MESSAGE, MODEL_QUOTA_MESSAGE);
  });

  it('treats socket failures as a connection problem', () => {
    assert.equal(classifyModelFailure(new Error('fetch failed')), 'network');
    assert.equal(classifyModelFailure(new Error('connect ECONNRESET')), 'network');
    assert.equal(classifyModelFailure(new Error('connect ETIMEDOUT')), 'network');
    assert.equal(modelFailureMessage('network', 'generation'), MODEL_NETWORK_MESSAGE);
  });

  it('treats the local abort timer as a timeout', () => {
    assert.equal(classifyModelFailure(new Error('This operation was aborted')), 'timeout');
    assert.equal(modelFailureMessage('timeout', 'generation'), MODEL_TIMEOUT_MESSAGE);
  });

  it('leaves an ordinary generation or retrieval failure on its own sentence', () => {
    assert.equal(classifyModelFailure(new Error('Gemini returned an empty response.')), 'other');
    assert.match(modelFailureMessage('other', 'generation'), /generate an answer/i);
    assert.match(modelFailureMessage('other', 'retrieval'), /search the knowledge base/i);
  });
});
