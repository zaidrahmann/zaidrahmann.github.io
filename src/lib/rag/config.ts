/**
 * Centralized RAG configuration.
 *
 * All model names, dimensions, and tuning parameters are read here from
 * environment variables. No other file may hardcode a model id.
 *
 * getRagConfig() reads process.env at call-time (inside request handlers
 * and scripts), not at module load. astro build therefore does not need
 * Gemini or Supabase credentials, and they are never bundled into client
 * scripts.
 */

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { resolveLocalSonnetEndpoints, type SonnetEndpoint } from './sonnet.ts';

let localEnvLoaded = false;

/**
 * Local scripts call process.loadEnvFile() themselves. The Astro dev server
 * does not copy .env.local into process.env for dynamic lookups, so the API
 * route loads it once here. On Vercel the file is absent and platform env
 * vars are already set.
 */
function loadLocalEnvFile(): void {
  if (localEnvLoaded) return;
  localEnvLoaded = true;

  const path = resolve(process.cwd(), '.env.local');
  if (!existsSync(path)) return;

  const loader = (process as NodeJS.Process & { loadEnvFile?: (filePath: string) => void })
    .loadEnvFile;
  if (typeof loader === 'function') {
    loader.call(process, path);
  }
}

export interface RagConfig {
  // ── Gemini ─────────────────────────────────────────────────────────────────
  geminiApiKey: string;
  /** e.g. 'gemini-embedding-001' */
  embeddingModel: string;
  /** e.g. 'gemini-3.5-flash-lite' */
  generationModel: string;
  /**
   * Azure Anthropic endpoints for answer generation. Empty unless the local
   * Sonnet variables are set and this process is not on Vercel. Embeddings
   * always stay on Gemini.
   */
  sonnetEndpoints: SonnetEndpoint[];
  /** Must be 768. Changing this requires a SQL migration and full re-embed. */
  embeddingDimensions: number;

  // ── Chunking ───────────────────────────────────────────────────────────────
  /** Target tokens per chunk (conservative chars/3 estimate). Default 400. */
  chunkTargetTokens: number;
  /** Overlap tokens for context continuity. Default 60. */
  chunkOverlapTokens: number;
  /**
   * Before calling embedContent, run countTokens. If the count is above
   * this value, re-split the chunk. Leaves a margin below the 2048 hard limit.
   */
  chunkCountTokensMax: number;
  /** Hard token limit for gemini-embedding-001. */
  chunkHardTokenLimit: number;

  // ── Retrieval ──────────────────────────────────────────────────────────────
  /** Number of chunks to include in the LLM context. Default 5. */
  topK: number;
  /**
   * Candidate pool size = topK * candidateMultiple.
   * Candidates are fetched from Postgres, then filtered + diversified in app.
   */
  candidateMultiple: number;
  /**
   * Minimum cosine similarity to include a chunk.
   * Default 0.30 — UNCALIBRATED. Run `npm run rag:eval` to tune this.
   */
  similarityThreshold: number;
  /**
   * Maximum chunks from a single document when other sources are available.
   */
  maxChunksPerDocument: number;
  /** Maximum combined character count of all chunk content in LLM context. */
  contextBudgetChars: number;

  // ── Supabase ───────────────────────────────────────────────────────────────
  supabaseUrl: string;
  /**
   * Secret key (sb_secret_... format). The legacy service_role JWT is also
   * accepted but deprecated in Supabase early 2027. Never set a PUBLIC_ prefix.
   */
  supabaseSecretKey: string;

  // ── Rate limiting (LLM / RAG) ──────────────────────────────────────────────
  rateLimitSecret: string;
  /** Per hashed visitor IP. Not shared with other visitors. */
  rateLimitMaxRequests: number;
  rateLimitWindowSeconds: number;
  /**
   * Emergency cost cap shared by every visitor. The window is fixed from
   * window_start for globalRateLimitWindowSeconds. It is not a calendar day
   * and not a sliding log of individual timestamps.
   */
  globalRateLimitMaxRequests: number;
  globalRateLimitWindowSeconds: number;
  // ── Rate limiting (deterministic directory) ────────────────────────────────
  directoryRateLimitMaxRequests: number;
  directoryRateLimitWindowSeconds: number;
  directoryBurstMaxRequests: number;
  directoryBurstWindowSeconds: number;

  // ── PDF ────────────────────────────────────────────────────────────────────
  pdfMaxBytes: number;

  // ── Optional Turnstile (off when keys are absent) ─────────────────────────
  turnstileSiteKey?: string;
  turnstileSecretKey?: string;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Shared LLM allowance. Override with GLOBAL_RATE_LIMIT_MAX_REQUESTS. */
export const DEFAULT_GLOBAL_RATE_LIMIT_MAX_REQUESTS = 100;
/** Fixed length of the shared LLM window, in seconds. */
export const DEFAULT_GLOBAL_RATE_LIMIT_WINDOW_SECONDS = 86_400;

function requireEnv(name: string): string {
  const val = process.env[name];
  if (!val) {
    throw new Error(
      `Missing required environment variable: ${name}\n` +
      'Copy .env.example to .env.local and fill in real values.'
    );
  }
  return val;
}

function intEnv(name: string, fallback: number): number {
  const val = process.env[name];
  if (!val) return fallback;
  const n = parseInt(val, 10);
  if (Number.isNaN(n)) {
    throw new Error(`Environment variable ${name} must be an integer, got: "${val}"`);
  }
  return n;
}

function floatEnv(name: string, fallback: number): number {
  const val = process.env[name];
  if (!val) return fallback;
  const n = parseFloat(val);
  if (Number.isNaN(n)) {
    throw new Error(`Environment variable ${name} must be a number, got: "${val}"`);
  }
  return n;
}

function optionalEnv(name: string): string | undefined {
  const val = process.env[name];
  return val || undefined;
}

// ── Main export ───────────────────────────────────────────────────────────────

export function getRagConfig(): RagConfig {
  loadLocalEnvFile();

  const embeddingDimensions = intEnv('GEMINI_EMBEDDING_DIMENSIONS', 768);
  if (embeddingDimensions !== 768) {
    throw new Error(
      `GEMINI_EMBEDDING_DIMENSIONS must be 768. Got ${embeddingDimensions}.\n` +
      'Changing dimensions requires a SQL migration (new vector column) and a full re-embed.\n' +
      'See README: Changing the embedding model.'
    );
  }

  const secretKey = requireEnv('SUPABASE_SECRET_KEY');
  if (!secretKey.startsWith('sb_secret_') && !secretKey.startsWith('eyJ')) {
    throw new Error(
      'SUPABASE_SECRET_KEY must start with sb_secret_ (new format) ' +
      'or eyJ (legacy service_role JWT).\n' +
      'Get the secret key from Supabase → Project Settings → API Keys.'
    );
  }

  return {
    geminiApiKey: requireEnv('GEMINI_API_KEY'),
    embeddingModel: process.env['GEMINI_EMBEDDING_MODEL'] ?? 'gemini-embedding-001',
    generationModel: process.env['GEMINI_GENERATION_MODEL'] ?? 'gemini-3.5-flash-lite',
    sonnetEndpoints: resolveLocalSonnetEndpoints(process.env),
    embeddingDimensions,

    chunkTargetTokens: intEnv('CHUNK_TARGET_TOKENS', 400),
    chunkOverlapTokens: intEnv('CHUNK_OVERLAP_TOKENS', 60),
    chunkCountTokensMax: 1800,
    chunkHardTokenLimit: 2048,

    topK: intEnv('RAG_TOP_K', 5),
    candidateMultiple: 4,
    similarityThreshold: floatEnv('RAG_SIMILARITY_THRESHOLD', 0.30),
    maxChunksPerDocument: intEnv('RAG_MAX_CHUNKS_PER_DOCUMENT', 3),
    contextBudgetChars: intEnv('RAG_CONTEXT_BUDGET_CHARS', 12000),

    supabaseUrl: requireEnv('SUPABASE_URL'),
    supabaseSecretKey: secretKey,

    rateLimitSecret: requireEnv('RATE_LIMIT_SECRET'),
    rateLimitMaxRequests: intEnv('RATE_LIMIT_MAX_REQUESTS', 10),
    rateLimitWindowSeconds: intEnv('RATE_LIMIT_WINDOW_SECONDS', 600),
    globalRateLimitMaxRequests: intEnv(
      'GLOBAL_RATE_LIMIT_MAX_REQUESTS',
      DEFAULT_GLOBAL_RATE_LIMIT_MAX_REQUESTS,
    ),
    globalRateLimitWindowSeconds: intEnv(
      'GLOBAL_RATE_LIMIT_WINDOW_SECONDS',
      DEFAULT_GLOBAL_RATE_LIMIT_WINDOW_SECONDS,
    ),
    directoryRateLimitMaxRequests: intEnv('DIRECTORY_RATE_LIMIT_MAX_REQUESTS', 100),
    directoryRateLimitWindowSeconds: intEnv('DIRECTORY_RATE_LIMIT_WINDOW_SECONDS', 86400),
    directoryBurstMaxRequests: intEnv('DIRECTORY_BURST_MAX_REQUESTS', 20),
    directoryBurstWindowSeconds: intEnv('DIRECTORY_BURST_WINDOW_SECONDS', 60),

    pdfMaxBytes: intEnv('PDF_MAX_BYTES', 10 * 1024 * 1024),

    turnstileSiteKey: optionalEnv('TURNSTILE_SITE_KEY'),
    turnstileSecretKey: optionalEnv('TURNSTILE_SECRET_KEY'),
  };
}
