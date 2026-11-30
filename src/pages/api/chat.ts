/**
 * POST /api/chat
 *
 * Server-rendered Astro API endpoint for the RAG chatbot.
 * This is the ONLY page that renders on-demand. All other portfolio pages
 * remain statically prerendered.
 *
 * Security:
 *   - API keys are read from process.env inside the request (never at build).
 *   - Supabase secret key never reaches the browser.
 *   - Visitor IP is taken from x-vercel-forwarded-for (Vercel's trusted header).
 *   - IP is hashed server-side before storage.
 *   - Internal errors are logged but never exposed in responses.
 */

export const prerender = false;

import type { APIRoute } from 'astro';
import { getRagConfig } from '../../lib/rag/config.ts';
import { getSupabaseClient } from '../../lib/supabase/client.ts';
import {
  chatSecurityHeaders,
  handleChatRequest,
} from '../../lib/rag/chat-request.ts';
import { createRequestId } from '../../lib/rag/logging.ts';

export const POST: APIRoute = async ({ request }) => {
  return handleChatRequest({
    request,
    requestId: createRequestId(),
    loadConfig: getRagConfig,
    getSupabase: getSupabaseClient,
  });
};

export const GET: APIRoute = () =>
  new Response(JSON.stringify({ error: 'Method not allowed.' }), {
    status: 405,
    headers: { ...chatSecurityHeaders(), Allow: 'POST' },
  });
