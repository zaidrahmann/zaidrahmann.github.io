/**
 * reembed.ts
 *
 * Re-embeds all completed documents with the current configured model.
 * Use ONLY for intentional model migrations (e.g. gemini-embedding-001 → gemini-embedding-2).
 *
 * This command:
 *   1. Reads all completed documents.
 *   2. Embeds each into inactive (is_active=false) chunks.
 *   3. After ALL documents succeed, calls activate_new_space RPC.
 *   4. Only then does search use the new embeddings.
 *
 * IMPORTANT: Changing embedding models requires a SQL migration to update
 * the vector column type if the dimension changes. This script cannot change
 * the vector(768) column to vector(3072) — that is a breaking schema change.
 *
 * Usage:
 *   npm run rag:reembed -- --dry-run
 *   npm run rag:reembed
 */

import { loadEnv } from './_loadEnv.ts';
loadEnv();

console.error(
  '\n[reembed] WARNING: This command is for intentional embedding model migrations only.\n' +
  'The current implementation writes to the same vector(768) column.\n' +
  'Changing model dimensions requires a SQL migration first.\n' +
  '\nIf you are migrating from gemini-embedding-001 (768d) to a different model at\n' +
  'the same 768d, uncomment the code below and implement activate_new_space RPC.\n' +
  '\nCurrently only the standard ingest pipeline is supported.\n'
);

process.exit(0);
