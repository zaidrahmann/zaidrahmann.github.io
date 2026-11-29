/**
 * Load .env.local for local scripts.
 *
 * Uses Node 20.12+ process.loadEnvFile(). Earlier Node versions will log a
 * warning. Vercel and other environments populate process.env directly;
 * they never call this function.
 *
 * Usage: import and call loadEnv() as the very first statement in a script.
 */

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

export function loadEnv(filename = '.env.local'): void {
  const path = resolve(process.cwd(), filename);

  if (!existsSync(path)) {
    // Not an error — Vercel and CI use injected env vars, not .env.local.
    return;
  }

  if (typeof (process as unknown as Record<string, unknown>)['loadEnvFile'] === 'function') {
    // Node 20.12+
    (process as unknown as { loadEnvFile(p: string): void }).loadEnvFile(path);
    console.log(`[env] Loaded ${filename}`);
  } else {
    console.warn(
      `[env] process.loadEnvFile is not available (requires Node 20.12+). ` +
      `Upgrade Node.js or export the variables manually before running scripts.`
    );
  }
}
