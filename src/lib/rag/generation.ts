/**
 * Grounded answer generation.
 *
 * generate() accepts a RetrievalResult and returns a validated ModelAnswer.
 * It never calls a model when retrieval abstained.
 *
 * Local dev uses Azure Anthropic Sonnet when those endpoints are configured.
 * Otherwise, and on every Vercel runtime, answers come from Gemini.
 * The model is asked to return structured JSON. If JSON parsing fails,
 * the error is propagated to the API endpoint for safe error handling.
 */

import { GoogleGenAI, type GenerateContentConfig } from '@google/genai';
import type { RagConfig } from './config.ts';
import type { ModelAnswer, RetrievalResult } from './types.ts';
import { SYSTEM_PROMPT, buildUserPrompt } from './prompts.ts';
import { generateWithSonnet } from './sonnet.ts';
import { validateModelAnswer } from './validation.ts';

const MAX_OUTPUT_TOKENS = 1024;
const GENERATION_TIMEOUT_MS = 25_000;

// ── Generation ────────────────────────────────────────────────────────────────

export async function generate(
  client: GoogleGenAI,
  config: RagConfig,
  question: string,
  retrieval: RetrievalResult,
  externalSignal?: AbortSignal,
  authoritativeFacts?: string | null,
): Promise<ModelAnswer> {
  if (retrieval.abstained) {
    return {
      answer:
        "I don't have enough information in my knowledge base to answer that question. " +
        "You may find more details on Zaid's portfolio or by contacting him directly.",
      source_ids: [],
      insufficient_context: true,
      show_sources: null,
    };
  }

  const userPrompt = buildUserPrompt(question, retrieval.chunks, authoritativeFacts);

  const generationConfig: GenerateContentConfig = {
    maxOutputTokens: MAX_OUTPUT_TOKENS,
    responseMimeType: 'application/json',
    // Disable thinking tokens to maximize answer length within budget
    // thinkingConfig: { thinkingBudget: 0 }, // uncomment if model supports it
  };

  // Wrap in an AbortSignal for timeout; combine with caller's signal if present.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GENERATION_TIMEOUT_MS);

  // AbortSignal.any() propagates the first signal that fires.
  const combinedSignal = externalSignal
    ? AbortSignal.any([controller.signal, externalSignal])
    : controller.signal;

  const useSonnet = config.sonnetEndpoints.length > 0;
  let rawText: string;
  try {
    if (useSonnet) {
      rawText = await generateWithSonnet(
        config.sonnetEndpoints,
        SYSTEM_PROMPT,
        userPrompt,
        GENERATION_TIMEOUT_MS,
        combinedSignal,
      );
    } else {
      const response = await client.models.generateContent({
        model: config.generationModel,
        contents: [
          {
            role: 'user',
            parts: [{ text: userPrompt }],
          },
        ],
        config: {
          ...generationConfig,
          systemInstruction: SYSTEM_PROMPT,
          abortSignal: combinedSignal,
        } as GenerateContentConfig & { systemInstruction?: string; abortSignal?: AbortSignal },
      });

      rawText = (response as { text?: string }).text ?? '';
    }
  } finally {
    clearTimeout(timer);
  }

  if (!rawText || rawText.trim() === '') {
    throw new Error(useSonnet ? 'Sonnet returned an empty response.' : 'Gemini returned an empty response.');
  }

  // Strip markdown code fences if the model wrapped the JSON
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/, '')
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    throw new Error(
      `${useSonnet ? 'Sonnet' : 'Gemini'} response could not be parsed as JSON: ${(err as Error).message}. ` +
      `Raw response (first 200 chars): ${cleaned.slice(0, 200)}`
    );
  }

  return validateModelAnswer(parsed);
}
