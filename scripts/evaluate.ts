/**
 * evaluate.ts
 *
 * Offline evaluation of the RAG pipeline against labeled questions.
 *
 * Usage:
 *   npm run rag:eval                     — full evaluation
 *   npm run rag:eval -- --threshold 0.4  — override similarity threshold
 *   npm run rag:eval -- --category publication  — only one category
 *
 * Output: a report table + JSON file in tests/evaluation/
 *
 * IMPORTANT: This script measures retrieval and generation separately.
 * A passing metric score does NOT prove factual correctness.
 * Always manually review model answers for invented facts.
 */

import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { loadEnv } from './_loadEnv.ts';

loadEnv();

import { getRagConfig } from '../src/lib/rag/config.ts';
import { getSupabaseClient, probeConnection } from '../src/lib/supabase/client.ts';
import { createGeminiClient } from '../src/lib/rag/embeddings.ts';
import { retrieve } from '../src/lib/rag/retrieval.ts';
import { generate } from '../src/lib/rag/generation.ts';
import { authoritativeFactsForPrompt, tryDirectPersonalAnswer } from '../src/lib/rag/personal-facts.ts';
import { composeVisitorChat } from '../src/lib/rag/visitor-response.ts';

// ── Types ─────────────────────────────────────────────────────────────────────

interface EvalQuestion {
  id: string;
  question: string;
  expected_document_keys?: string[];
  expected_contains?: string[];
  should_abstain?: boolean;
  category?: string;
  difficulty?: string;
  notes?: string;
}

interface QuestionResult {
  id: string;
  question: string;
  difficulty: string;
  category: string;
  retrieval_hit: boolean;
  retrieval_keys: string[];
  abstained: boolean;
  expected_abstain: boolean;
  answer_contains: boolean;
  answer_snippet: string;
  error: string | null;
  retrieval_ms: number;
  generation_ms: number;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

function computeRetrievalHit(result: QuestionResult, question: EvalQuestion): boolean {
  if (!question.expected_document_keys || question.expected_document_keys.length === 0) return true;
  return question.expected_document_keys.some((key) => result.retrieval_keys.includes(key));
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log('\n── RAG Evaluation ──────────────────────────────────────────\n');

  const config = getRagConfig();

  // Allow CLI override for threshold sweep
  const thresholdOverride = getArg('--threshold');
  if (thresholdOverride) {
    const v = parseFloat(thresholdOverride);
    if (!isNaN(v)) {
      (config as unknown as Record<string, unknown>)['similarityThreshold'] = v;
      console.log(`  Threshold override: ${v}`);
    }
  }

  const categoryFilter = getArg('--category');
  if (categoryFilter) console.log(`  Category filter: ${categoryFilter}`);

  await probeConnection(config);
  const supabase = getSupabaseClient(config);
  const client = createGeminiClient(config.geminiApiKey);

  // Load questions
  const questionsPath = join(process.cwd(), 'tests/evaluation/questions.json');
  const questions: EvalQuestion[] = JSON.parse(
    (await import('node:fs')).readFileSync(questionsPath, 'utf-8')
  );

  const filtered = categoryFilter
    ? questions.filter((q) => q.category === categoryFilter)
    : questions;

  console.log(`  Running ${filtered.length} question(s)...\n`);

  const results: QuestionResult[] = [];

  for (const q of filtered) {
    process.stdout.write(`  [${q.id}] ${q.question.slice(0, 60)}...`);

    const result: QuestionResult = {
      id: q.id,
      question: q.question,
      difficulty: q.difficulty ?? 'unknown',
      category: q.category ?? 'unknown',
      retrieval_hit: false,
      retrieval_keys: [],
      abstained: false,
      expected_abstain: q.should_abstain === true,
      answer_contains: false,
      answer_snippet: '',
      error: null,
      retrieval_ms: 0,
      generation_ms: 0,
    };

    try {
      // Retrieval
      const t0 = Date.now();
      const retrieval = await retrieve(supabase, client, config, q.question);
      result.retrieval_ms = Date.now() - t0;
      result.abstained = retrieval.abstained;
      result.retrieval_keys = retrieval.chunks.map((c) => c.document_key);
      result.retrieval_hit = computeRetrievalHit(result, q);

      // Same visitor answer as POST /api/chat. Direct age and birthdate
      // questions skip the model so a retrieved age cannot override the clock.
      const now = new Date();
      const direct = tryDirectPersonalAnswer(q.question, now);
      let visitorAnswer: string;
      if (direct) {
        visitorAnswer = direct.answer;
        result.abstained = direct.insufficient_context;
      } else {
        const t1 = Date.now();
        const answer = await generate(
          client,
          config,
          q.question,
          retrieval,
          undefined,
          authoritativeFactsForPrompt(q.question, now),
        );
        result.generation_ms = Date.now() - t1;
        const visitor = composeVisitorChat({
          question: q.question,
          now,
          retrieval,
          model: answer,
        });
        visitorAnswer = visitor.answer;
        result.abstained = visitor.insufficient_context;
      }
      result.answer_snippet = visitorAnswer.slice(0, 120);

      if (q.expected_contains && q.expected_contains.length > 0) {
        const lower = visitorAnswer.toLowerCase();
        result.answer_contains = q.expected_contains.every((s) => lower.includes(s.toLowerCase()));
      } else {
        result.answer_contains = true;
      }

      console.log(
        ` [${result.retrieval_hit ? '✓' : '✗'}R][${result.answer_contains ? '✓' : '✗'}A]` +
        ` ${result.retrieval_ms}ms+${result.generation_ms}ms`
      );
    } catch (err) {
      result.error = (err as Error).message;
      console.log(` ERROR: ${result.error.slice(0, 60)}`);
    }

    results.push(result);
  }

  // ── Summary ───────────────────────────────────────────────────────────────

  const withExpectedKeys = results.filter(
    (r) => !r.expected_abstain && filtered.find((q) => q.id === r.id)?.expected_document_keys?.length
  );

  const retrievalHits = withExpectedKeys.filter((r) => r.retrieval_hit).length;
  const retrievalRecall =
    withExpectedKeys.length > 0
      ? (retrievalHits / withExpectedKeys.length) * 100
      : 100;

  const withExpectedContains = results.filter(
    (r) => !r.expected_abstain && filtered.find((q) => q.id === r.id)?.expected_contains?.length
  );
  const answerHits = withExpectedContains.filter((r) => r.answer_contains).length;
  const answerPrecision =
    withExpectedContains.length > 0
      ? (answerHits / withExpectedContains.length) * 100
      : 100;

  const abstentionCorrect = results.filter(
    (r) => r.expected_abstain && r.abstained
  ).length;
  const abstentionTotal = results.filter((r) => r.expected_abstain).length;
  const abstentionRate =
    abstentionTotal > 0 ? (abstentionCorrect / abstentionTotal) * 100 : 100;

  const errors = results.filter((r) => r.error).length;
  const avgRetrievalMs =
    results.reduce((s, r) => s + r.retrieval_ms, 0) / results.length;
  const avgGenerationMs =
    results.reduce((s, r) => s + r.generation_ms, 0) / results.length;

  console.log('\n── Evaluation Report ───────────────────────────────────────');
  console.log(`  Similarity threshold    : ${config.similarityThreshold}`);
  console.log(`  Total questions         : ${results.length}`);
  console.log(`  Retrieval recall        : ${retrievalRecall.toFixed(1)}% (${retrievalHits}/${withExpectedKeys.length})`);
  console.log(`  Answer keyword match    : ${answerPrecision.toFixed(1)}% (${answerHits}/${withExpectedContains.length})`);
  console.log(`  Abstention accuracy     : ${abstentionRate.toFixed(1)}% (${abstentionCorrect}/${abstentionTotal})`);
  console.log(`  Errors                  : ${errors}`);
  console.log(`  Avg retrieval latency   : ${avgRetrievalMs.toFixed(0)}ms`);
  console.log(`  Avg generation latency  : ${avgGenerationMs.toFixed(0)}ms`);

  console.log('\n  ⚠️  IMPORTANT: These metrics do NOT prove factual correctness.');
  console.log('     Keyword matches may still contain hallucinated context.');
  console.log('     Always manually review answers for invented facts.\n');

  // Failures detail
  const failures = results.filter((r) => !r.retrieval_hit || !r.answer_contains || r.error);
  if (failures.length > 0) {
    console.log('── Failures ────────────────────────────────────────────────');
    for (const f of failures) {
      console.log(`  [${f.id}] R:${f.retrieval_hit ? '✓' : '✗'} A:${f.answer_contains ? '✓' : '✗'} ${f.error ? '(error)' : ''}`);
      if (f.error) console.log(`    Error: ${f.error}`);
      else console.log(`    Retrieved: ${f.retrieval_keys.join(', ')}`);
    }
  }

  // Write JSON report
  const reportPath = join(
    process.cwd(),
    `tests/evaluation/report-${new Date().toISOString().slice(0, 10)}.json`
  );
  writeFileSync(
    reportPath,
    JSON.stringify(
      {
        threshold: config.similarityThreshold,
        date: new Date().toISOString(),
        metrics: { retrievalRecall, answerPrecision, abstentionRate, errors },
        results,
      },
      null,
      2
    )
  );
  console.log(`\n  Report written to: ${reportPath}\n`);
}

main().catch((err) => {
  console.error('\nFatal:', (err as Error).message);
  process.exit(1);
});
