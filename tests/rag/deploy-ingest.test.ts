/**
 * Unit tests for deploy-ingest policy helpers.
 * Run with: npm test
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { isProductionDeploy, shouldPrune } from '../../src/lib/rag/deploy-ingest.ts';

// ── isProductionDeploy ────────────────────────────────────────────────────────

describe('isProductionDeploy', () => {
  it('returns true only for VERCEL_ENV=production', () => {
    assert.equal(isProductionDeploy({ VERCEL_ENV: 'production' }), true);
  });

  it('returns false for VERCEL_ENV=preview', () => {
    assert.equal(isProductionDeploy({ VERCEL_ENV: 'preview' }), false);
  });

  it('returns false for VERCEL_ENV=development', () => {
    assert.equal(isProductionDeploy({ VERCEL_ENV: 'development' }), false);
  });

  it('returns false when VERCEL_ENV is absent', () => {
    assert.equal(isProductionDeploy({}), false);
  });

  it('returns false for an empty string', () => {
    assert.equal(isProductionDeploy({ VERCEL_ENV: '' }), false);
  });
});

// ── shouldPrune ───────────────────────────────────────────────────────────────

describe('shouldPrune', () => {
  it('returns true when files discovered and zero failures', () => {
    assert.equal(shouldPrune({ discovered: 28, failed: 0 }), true);
  });

  it('returns false when any file failed', () => {
    assert.equal(shouldPrune({ discovered: 28, failed: 1 }), false);
  });

  it('returns false when all files failed', () => {
    assert.equal(shouldPrune({ discovered: 28, failed: 28 }), false);
  });

  it('returns false when knowledge base is empty (discovered=0)', () => {
    assert.equal(shouldPrune({ discovered: 0, failed: 0 }), false);
  });

  it('returns false when discovered=0 and failed=0 edge case', () => {
    // Empty knowledge base must not trigger prune even with no failures.
    assert.equal(shouldPrune({ discovered: 0, failed: 0 }), false);
  });

  it('returns true for a single file clean run', () => {
    assert.equal(shouldPrune({ discovered: 1, failed: 0 }), true);
  });
});
