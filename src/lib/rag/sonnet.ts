/**
 * Local-only answer generation through Azure AI Foundry Anthropic Messages.
 *
 * Embeddings stay on Gemini. These endpoints are used only when the Sonnet
 * variables are set and the process is not running on Vercel (VERCEL=1),
 * which covers production, preview, and `vercel dev`.
 */

export interface SonnetEndpoint {
  endpoint: string;
  apiKey: string;
  deployment: string;
  label: string;
}

const ANTHROPIC_VERSION = '2023-06-01';

const SLOTS = [
  {
    endpoint: 'LLM_API_ENDPOINT_SONNET',
    key: 'LLM_API_KEY_SONNET',
    deployment: 'LLM_DEPLOYMENT_NAME_SONNET',
    label: 'sonnet',
  },
  {
    endpoint: 'LLM_API_ENDPOINT_SONNET_1',
    key: 'LLM_API_KEY_SONNET_1',
    deployment: 'LLM_DEPLOYMENT_NAME_SONNET_1',
    label: 'sonnet-1',
  },
] as const;

type Env = Record<string, string | undefined>;

export function resolveLocalSonnetEndpoints(env: Env): SonnetEndpoint[] {
  if (env['VERCEL'] === '1') return [];

  const endpoints: SonnetEndpoint[] = [];
  for (const slot of SLOTS) {
    const endpoint = env[slot.endpoint]?.trim() ?? '';
    const apiKey = env[slot.key]?.trim() ?? '';
    const deployment = env[slot.deployment]?.trim() ?? '';
    if (!endpoint && !apiKey && !deployment) continue;
    if (!endpoint || !apiKey || !deployment) {
      throw new Error(
        `Incomplete local Sonnet config for ${slot.label}. ` +
          `Set ${slot.endpoint}, ${slot.key}, and ${slot.deployment} together, or leave all three empty.`
      );
    }
    if (!endpoint.startsWith('https://') || !endpoint.endsWith('/anthropic/v1/messages')) {
      throw new Error(`${slot.endpoint} must be an https Azure Anthropic /anthropic/v1/messages URL.`);
    }
    endpoints.push({ endpoint, apiKey, deployment, label: slot.label });
  }
  return endpoints;
}

interface AnthropicContentBlock {
  type?: string;
  text?: string;
}

interface AnthropicMessage {
  content?: AnthropicContentBlock[];
  stop_reason?: string;
  error?: { message?: string; type?: string };
}

function redact(text: string, apiKey: string): string {
  return apiKey ? text.split(apiKey).join('[redacted]') : text;
}

function retryableStatus(status: number): boolean {
  return status === 401 || status === 403 || status === 404 || status === 408
    || status === 429 || status >= 500;
}

/**
 * Call Foundry Sonnet and return the assistant text. Tries each configured
 * endpoint until one succeeds. The deadline is shared, so a slow first
 * region does not start a second full timeout.
 */
export async function generateWithSonnet(
  endpoints: SonnetEndpoint[],
  system: string,
  user: string,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<string> {
  if (endpoints.length === 0) {
    throw new Error('No local Sonnet endpoints are configured.');
  }

  const deadline = Date.now() + timeoutMs;
  let lastError: Error | null = null;

  for (const target of endpoints) {
    if (externalSignal?.aborted) {
      throw new Error('Sonnet generation aborted.');
    }
    const remaining = deadline - Date.now();
    if (remaining < 1_000) break;

    try {
      return await callSonnet(target, system, user, remaining, externalSignal);
    } catch (err) {
      lastError = err as Error;
      const retryable = (err as Error & { retryable?: boolean }).retryable === true;
      if (!retryable) throw err;
    }
  }

  throw lastError ?? new Error('Sonnet generation failed.');
}

async function callSonnet(
  target: SonnetEndpoint,
  system: string,
  user: string,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const signal = externalSignal
    ? AbortSignal.any([controller.signal, externalSignal])
    : controller.signal;

  let response: Response;
  try {
    response = await fetch(target.endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': target.apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
      },
      body: JSON.stringify({
        model: target.deployment,
        max_tokens: 1024,
        temperature: 0,
        system,
        messages: [{ role: 'user', content: user }],
      }),
      signal,
    });
  } catch (err) {
    const aborted = signal.aborted;
    const error = new Error(
      aborted
        ? 'Sonnet generation timed out.'
        : `Sonnet request to ${target.label} failed: ${(err as Error).message}`
    ) as Error & { retryable?: boolean };
    error.retryable = !aborted;
    throw error;
  } finally {
    clearTimeout(timer);
  }

  const rawBody = await response.text();
  if (!response.ok) {
    const error = new Error(
      `Sonnet request to ${target.label} failed (${response.status}): ${redact(rawBody, target.apiKey).slice(0, 300)}`
    ) as Error & { retryable?: boolean };
    error.retryable = retryableStatus(response.status);
    throw error;
  }

  let parsed: AnthropicMessage;
  try {
    parsed = JSON.parse(rawBody) as AnthropicMessage;
  } catch (err) {
    throw new Error(
      `Sonnet response from ${target.label} was not JSON: ${(err as Error).message}`
    );
  }

  const text = (parsed.content ?? [])
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('')
    .trim();

  if (!text) {
    const reason = parsed.stop_reason ? ` stop_reason=${parsed.stop_reason}` : '';
    throw new Error(`Sonnet returned an empty response from ${target.label}.${reason}`);
  }

  return text;
}
