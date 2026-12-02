/**
 * Exact match and shuffle-bag selection for the predefined suggestion prompts.
 *
 * A question matches only when the whole normalized string equals a canonical
 * prompt. A client intent id is accepted only together with that same prompt.
 */

import { publicResourceCatalog } from '../../data/public-resources.ts';
import {
  predefinedIntents,
  type PredefinedIntent,
  type PredefinedVariant,
} from '../../data/predefined-answers.ts';
import { isVisitorResourceUrl } from './safe-url.ts';
import type { VisitorResource } from './types.ts';

export const PREDEFINED_VARIANTS_PER_INTENT = 5;

export function normalizePredefinedQuestion(question: string): string {
  return question
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/['’`]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function intentById(intentId: string | undefined): PredefinedIntent | null {
  if (!intentId) return null;
  return predefinedIntents.find((intent) => intent.id === intentId) ?? null;
}

function intentByQuestion(question: string): PredefinedIntent | null {
  const normalized = normalizePredefinedQuestion(question);
  if (!normalized) return null;
  return (
    predefinedIntents.find((intent) => normalizePredefinedQuestion(intent.question) === normalized) ??
    null
  );
}

/**
 * Returns the intent only when the question text is exactly one of the five
 * prompts. A supplied intent id must name that same prompt; otherwise it is
 * ignored. An id alone never selects an answer.
 */
export function resolvePredefinedIntent(
  question: string,
  intentId?: string | null,
): PredefinedIntent | null {
  const byText = intentByQuestion(question);
  if (!intentId) return byText;
  const byId = intentById(intentId);
  if (byId && byText && byId.id === byText.id) return byId;
  if (byId && !byText) return null;
  return byText;
}

/**
 * History to send with a predefined prompt, whether it was typed or clicked.
 * A button intent is used only when it names the same prompt. A longer
 * question returns null so the model path is unchanged.
 */
export function predefinedFollowUp(
  question: string,
  buttonIntent: string | null | undefined,
  seenFor: (intentId: string) => readonly string[] | undefined,
): { intentId: string; seen: string[] } | null {
  const supplied = typeof buttonIntent === 'string' ? buttonIntent.trim() : '';
  const intent = resolvePredefinedIntent(question, supplied || null);
  if (!intent) return null;
  const ids = intent.variants.map((variant) => variant.id);
  return { intentId: intent.id, seen: acceptedSeen(ids, seenFor(intent.id)) };
}

/** Drops unknown, duplicate, and foreign ids, preserving first-seen order. */
export function acceptedSeen(
  allIds: readonly string[],
  seen: readonly string[] | undefined,
): string[] {
  if (!seen) return [];
  const allowed = new Set(allIds);
  const unique: string[] = [];
  for (const id of seen) {
    if (typeof id !== 'string' || !allowed.has(id) || unique.includes(id)) continue;
    unique.push(id);
  }
  return unique;
}

/**
 * Ids still available in this cycle. A completed cycle reopens every id
 * except the one that closed the previous cycle.
 */
export function remainingVariantIds(
  allIds: readonly string[],
  seen: readonly string[] | undefined,
): string[] {
  const unique = acceptedSeen(allIds, seen);
  if (unique.length >= allIds.length && allIds.length > 0) {
    const last = unique[unique.length - 1];
    return allIds.filter((id) => id !== last);
  }
  const used = new Set(unique);
  return allIds.filter((id) => !used.has(id));
}

export function nextSeen(
  previous: readonly string[] | undefined,
  chosen: string,
  allIds: readonly string[],
): string[] {
  const unique = acceptedSeen(allIds, previous);
  if (unique.length >= allIds.length) return [chosen];
  if (unique.includes(chosen)) return unique;
  return [...unique, chosen];
}

export function nextSeenForIntent(
  intentId: string,
  previous: readonly string[] | undefined,
  chosen: string,
): string[] | null {
  const intent = intentById(intentId);
  if (!intent) return null;
  if (!intent.variants.some((variant) => variant.id === chosen)) return null;
  return nextSeen(
    previous,
    chosen,
    intent.variants.map((variant) => variant.id),
  );
}

function pickIndex(length: number, random: () => number): number {
  if (length <= 1) return 0;
  const raw = random();
  if (!Number.isFinite(raw)) return 0;
  const index = Math.floor(raw * length);
  if (index < 0 || index >= length) return 0;
  return index;
}

export function selectPredefinedVariant(
  intent: PredefinedIntent,
  seen: readonly string[] | undefined,
  random: () => number = Math.random,
): PredefinedVariant {
  const ids = intent.variants.map((variant) => variant.id);
  const pool = remainingVariantIds(ids, seen);
  const chosenId = pool[pickIndex(pool.length, random)] ?? ids[0];
  return intent.variants.find((variant) => variant.id === chosenId) ?? intent.variants[0];
}

export function predefinedSources(intent: PredefinedIntent): VisitorResource[] {
  const catalog = publicResourceCatalog();
  const sources: VisitorResource[] = [];
  const seen = new Set<string>();
  for (const id of intent.sourceIds) {
    const resource = catalog.find((item) => item.id === id);
    if (!resource || !resource.verified || resource.visibility !== 'public') continue;
    if (!isVisitorResourceUrl(resource.url) || seen.has(resource.url)) continue;
    seen.add(resource.url);
    sources.push({
      title: resource.title,
      href: resource.url,
      type: resource.type,
      description: resource.description,
    });
  }
  return sources;
}
