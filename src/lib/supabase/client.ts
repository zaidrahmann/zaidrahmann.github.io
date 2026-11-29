/**
 * Supabase server-side client.
 *
 * Uses the secret key (sb_secret_... or legacy service_role JWT) which
 * bypasses Row Level Security. This module must NEVER be imported from
 * browser-side code or chatbot components.
 *
 * Session persistence, auto-refresh, and URL session detection are all
 * disabled because this client is used only in serverless request handlers
 * and local ingestion scripts.
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { RagConfig } from '../rag/config.ts';

let _client: SupabaseClient | null = null;

export function getSupabaseClient(config: RagConfig): SupabaseClient {
  if (_client) return _client;

  _client = createClient(config.supabaseUrl, config.supabaseSecretKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  return _client;
}

/** Reset the singleton (useful for tests). */
export function resetSupabaseClient(): void {
  _client = null;
}

/**
 * Probe the database to confirm the secret key grants service_role.
 * Throws if the connection fails or the role is unexpected.
 *
 * Run this before marking ingestion as successful.
 */
export async function probeConnection(config: RagConfig): Promise<void> {
  const client = getSupabaseClient(config);
  const { data, error } = await client.rpc('rag_db_role');

  if (error) {
    throw new Error(
      `Database connectivity probe failed: ${error.message}\n` +
      'Check SUPABASE_URL and SUPABASE_SECRET_KEY. Run SQL migration 002 first.'
    );
  }

  const role = data as string | null;
  if (role !== 'service_role') {
    throw new Error(
      `Database role check failed. Expected service_role, got: ${JSON.stringify(role)}\n` +
      'The SUPABASE_SECRET_KEY must run requests as the service_role database role.\n' +
      'See README: Supabase setup.'
    );
  }
}
