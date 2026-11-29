/**
 * deploy-ingest.ts
 *
 * Pure policy helpers for Vercel production ingest.
 *
 * Rules (see docs/RAG_SYSTEM_GUIDE.md):
 *   - Ingest runs only when VERCEL_ENV === 'production'.
 *   - Prune runs only after a clean run:
 *       • At least one Markdown file was discovered.
 *       • Zero files failed (all were either skipped or completed).
 *
 * No I/O, no Supabase, no Gemini. Pure functions so they can be unit-tested.
 */

export type IngestStatus = 'skipped' | 'completed' | 'failed';

export interface IngestResultSummary {
  discovered: number;
  failed: number;
}

/**
 * Returns true when the current environment is a Vercel production deployment.
 * Uses the caller-supplied env map so tests can pass any value without
 * touching process.env.
 */
export function isProductionDeploy(
  env: Record<string, string | undefined> = process.env as Record<string, string | undefined>
): boolean {
  return env['VERCEL_ENV'] === 'production';
}

/**
 * Returns true when prune may safely run:
 *   - At least one Markdown file was discovered (non-empty knowledge base).
 *   - Every discovered file was either skipped or completed (zero failures).
 */
export function shouldPrune(summary: IngestResultSummary): boolean {
  return summary.discovered > 0 && summary.failed === 0;
}
