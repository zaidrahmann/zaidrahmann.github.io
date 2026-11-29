/**
 * vercel-build.ts
 *
 * Vercel build entry point. Replaces the plain `npm run build` command so
 * that production deployments also ingest changed Markdown knowledge.
 *
 * Order:
 *   1. Run `npm run build` (astro build). Any non-zero exit stops here — no
 *      embedding calls, no Supabase writes.
 *   2. When VERCEL_ENV=production: run `npm run rag:ingest -- --prune`.
 *      Any non-zero exit fails the deployment.
 *   3. Any other environment (preview, development, local): skip ingest and
 *      log a one-line notice.
 *
 * Security:
 *   - This script never prints environment variable values.
 *   - Credentials reach the ingest script via the inherited process environment
 *     exactly as Vercel sets them.
 *
 * Usage: set Vercel buildCommand to `npm run vercel-build`.
 */

import { spawnSync } from 'node:child_process';
import { isProductionDeploy } from '../src/lib/rag/deploy-ingest.ts';

function run(command: string, args: string[]): void {
  console.log(`\n[vercel-build] Running: ${command} ${args.join(' ')}`);
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    env: process.env,
    // shell: true so that `npm` resolves as `npm.cmd` on Windows and as
    // the npm executable on Linux (Vercel). Pure TypeScript wrappers should
    // not need shell features beyond this.
    shell: true,
  });

  if (result.error) {
    console.error(`[vercel-build] Failed to spawn process: ${result.error.message}`);
    process.exit(1);
  }

  const code = result.status ?? 1;
  if (code !== 0) {
    console.error(`[vercel-build] Command exited with code ${code}. Stopping.`);
    process.exit(code);
  }
}

// Step 1: Astro build — always.
run('npm', ['run', 'build']);

// Step 2: Ingest — production only.
if (isProductionDeploy()) {
  console.log('\n[vercel-build] VERCEL_ENV=production — running ingest with prune.');
  run('npm', ['run', 'rag:ingest', '--', '--prune']);
  console.log('\n[vercel-build] Ingest complete.');
} else {
  const env = process.env['VERCEL_ENV'] ?? '(not set)';
  console.log(
    `\n[vercel-build] Skipping ingest: VERCEL_ENV=${env} is not production.`
  );
}
