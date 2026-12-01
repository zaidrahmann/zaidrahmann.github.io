/**
 * Visitor JSON for POST /api/chat, without the request id.
 *
 * Direct age, birthdate, and public contact questions are answered from the
 * structured profile and never carry a Sources list. Every other question
 * keeps the model's prose, grounded source ids, and the citation-visibility
 * policy. Contact values in a mixed answer are still taken from the directory.
 */

import { groundVisitorAnswer } from './grounding.ts';
import {
  PORTFOLIO_TIME_ZONE,
  ageAtInstant,
  calendarDateInTimeZone,
  parseCalendarDate,
  type CalendarDate,
} from './age.ts';
import { applyAuthoritativeContact, analyzeContact, renderDeterministicContact } from './contact-intent.ts';
import {
  analyzePrivateLife,
  omitPrivateDisclosures,
  renderPrivacyPreface,
} from './private-life.ts';
import { explicitlyRequestsSources, selectVisibleSources } from './citation-policy.ts';
import { clarificationFor, unspecifiedPersonalAnswer } from './reply-style.ts';
import { ensurePublicCity, isDirectPublicCityQuestion, tryDirectPublicCity } from './public-location.ts';
import {
  applyAuthoritativeAge,
  asksForCurrentAge,
  isDirectPersonalQuestion,
  personalFactSentences,
  portfolioBirthDate,
  removeUngroundedAge,
  tryDirectPersonalAnswer,
} from './personal-facts.ts';
import { buildSourceReferences } from './retrieval.ts';
import type { ModelAnswer, RetrievalResult, VisitorResource } from './types.ts';
import { NO_PUBLIC_RESOURCE, resolveVisitorResources } from './visitor-resources.ts';

export interface VisitorChatBody {
  answer: string;
  sources: VisitorResource[];
  insufficient_context: boolean;
}

export interface ComposeVisitorInput {
  question: string;
  now?: Date;
  /**
   * Omit to use site.dateOfBirth. Pass null, or an invalid date, when the
   * structured birthdate is unavailable.
   */
  birthDate?: unknown;
  retrieval?: RetrievalResult | null;
  model?: ModelAnswer | null;
}

function birthFromInput(input: ComposeVisitorInput): CalendarDate | null {
  if (!Object.prototype.hasOwnProperty.call(input, 'birthDate')) return portfolioBirthDate();
  return parseCalendarDate(input.birthDate);
}

function withoutTrailingSourceList(answer: string): string {
  return answer.replace(/\n+(?:sources|references)\s*:\s*\n[\s\S]*$/i, '').trim();
}

function joinParts(...parts: Array<string | null | undefined>): string {
  return parts
    .map((part) => part?.trim())
    .filter((part): part is string => Boolean(part))
    .join('\n\n');
}

/**
 * True when the server can answer without retrieval or a model call.
 * An exclusive private-life question is included so retrieved passages are
 * never asked to supply marital status, family details, or similar facts.
 */
export function shouldBypassRetrieval(question: string): boolean {
  if (clarificationFor(question) || unspecifiedPersonalAnswer(question)) return true;
  const privacy = analyzePrivateLife(question);
  if (privacy.exclusive) return true;
  const asked = privacy.matched ? privacy.remainder : question;
  if (!asked.trim()) return true;
  if (isDirectPersonalQuestion(asked)) return true;
  if (isDirectPublicCityQuestion(asked)) return true;
  return analyzeContact(asked).deterministic;
}

export function composeVisitorChat(input: ComposeVisitorInput): VisitorChatBody {
  const now = input.now ?? new Date();
  const birth = birthFromInput(input);
  const clarification = clarificationFor(input.question);
  if (clarification) {
    return { answer: clarification, sources: [], insufficient_context: false };
  }
  const unspecified = unspecifiedPersonalAnswer(input.question);
  if (unspecified) {
    return { answer: unspecified, sources: [], insufficient_context: false };
  }
  const privacy = analyzePrivateLife(input.question);
  const asked = privacy.matched ? privacy.remainder : input.question;
  const preface = renderPrivacyPreface(input.question);

  if (privacy.exclusive) {
    return {
      answer: preface ?? '',
      sources: [],
      insufficient_context: false,
    };
  }

  const city = tryDirectPublicCity(asked);
  if (city) {
    return {
      answer: joinParts(preface, city),
      sources: [],
      insufficient_context: false,
    };
  }

  const contact = renderDeterministicContact(asked);

  if (contact) {
    const personal = personalFactSentences(asked, now, birth);
    return {
      answer: joinParts(preface, personal?.answer, contact.answer),
      sources: [],
      insufficient_context: (personal?.insufficient_context ?? false) || contact.insufficient_context,
    };
  }

  const direct = tryDirectPersonalAnswer(asked, now, birth);

  if (direct) {
    return {
      answer: joinParts(preface, direct.answer),
      sources: [],
      insufficient_context: direct.insufficient_context,
    };
  }

  const model = input.model;
  const chunks = input.retrieval?.chunks ?? [];
  const rawAnswer = model?.answer ?? '';
  const stripped = withoutTrailingSourceList(rawAnswer);
  let answer = stripped.length > 0 ? stripped : rawAnswer;

  if (privacy.matched) answer = omitPrivateDisclosures(answer);

  const grounded = groundVisitorAnswer(asked, chunks, answer, model?.source_ids ?? []);
  answer = grounded.answer;
  const modelIds = model?.source_ids ?? [];
  const citedIds = grounded.insufficient || grounded.withholdSources
    ? ['__ungrounded__']
    : grounded.sourceIds.length > 0
      ? [...grounded.sourceIds]
      : modelIds;
  const refs = buildSourceReferences(chunks, citedIds);

  if (asksForCurrentAge(asked)) {
    const today = calendarDateInTimeZone(now, PORTFOLIO_TIME_ZONE);
    const age = birth && today ? ageAtInstant(birth, now, PORTFOLIO_TIME_ZONE) : null;
    if (age != null && today) answer = applyAuthoritativeAge(answer, age, today, asked);
    else answer = removeUngroundedAge(answer);
  }

  answer = applyAuthoritativeContact(asked, answer);
  answer = ensurePublicCity(input.question, answer);
  if (preface) answer = joinParts(preface, answer);

  const eligible = selectVisibleSources({
    question: input.question,
    answer,
    modelShowSources: model?.show_sources ?? null,
    cited: refs,
  });
  const sources = resolveVisitorResources(eligible);
  if (
    explicitlyRequestsSources(input.question) &&
    sources.length === 0 &&
    answer.trim().length > 0 &&
    !answer.includes(NO_PUBLIC_RESOURCE)
  ) {
    answer = `${answer}\n\n${NO_PUBLIC_RESOURCE}`;
  }

  return {
    answer,
    sources,
    insufficient_context: grounded.insufficient || (model?.insufficient_context ?? false),
  };
}
