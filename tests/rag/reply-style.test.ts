/**
 * Visitor wording for age, missing personal details, and unfinished questions.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { composeVisitorChat } from '../../src/lib/rag/visitor-response.ts';
import type { ModelAnswer, RetrievedChunk, RetrievalResult } from '../../src/lib/rag/types.ts';

const NOW = new Date('2026-11-30T06:00:00.000Z');

const THESIS =
  'CAM-PoEm is Zaid\'s undergraduate thesis on gastrointestinal polyp segmentation. It uses a contour-aware Mamba bottleneck to bring boundary cues into the state-space readout. The reported Dice is 0.9161 on Kvasir-SEG and 0.8827 on PolypGen. The model has 4.96 million parameters.';

function chunk(content: string, title: string, documentKey: string): RetrievedChunk {
  return {
    id: 'style-1',
    document_key: documentKey,
    title,
    category: 'publication',
    source_kind: 'markdown',
    heading: null,
    page_start: null,
    page_end: null,
    content,
    metadata: {},
    similarity: 0.8,
    chunk_index: 0,
  };
}

function ask(question: string, content: string, answer: string, title = 'Note', documentKey = 'projects/llm-systems.md') {
  const retrieval: RetrievalResult = {
    chunks: [chunk(content, title, documentKey)],
    abstained: false,
    reason: null,
  };
  const model: ModelAnswer = {
    answer,
    source_ids: ['style-1'],
    insufficient_context: false,
    show_sources: true,
  };
  return composeVisitorChat({ question, now: NOW, retrieval, model });
}

describe('reply style', () => {
  it('states a current age without the calendar date', () => {
    const howOld = composeVisitorChat({ question: 'How old is he?', now: NOW });
    const age = composeVisitorChat({ question: 'What is his age?', now: NOW });
    const again = composeVisitorChat({ question: 'Can you tell me his age?', now: NOW });
    assert.equal(howOld.answer, 'Zaid is 25 years old.');
    assert.equal(age.answer, 'He is 25.');
    assert.equal(again.answer, 'He is 25.');
    assert.deepEqual(howOld.sources, []);
  });

  it('says when a personal detail is not in the portfolio', () => {
    const body = composeVisitorChat({ question: 'How tall is he?', now: NOW });
    assert.equal(body.answer, "Zaid's height isn't specified in the available portfolio information.");
    assert.deepEqual(body.sources, []);
  });

  it('asks for clarification instead of guessing an unfinished question', () => {
    const body = composeVisitorChat({ question: 'Does he have a...', now: NOW });
    assert.equal(body.answer, "Could you clarify what you'd like to know about Zaid?");
    assert.deepEqual(body.sources, []);
  });

  it('answers How old is Zaid directly', () => {
    const body = composeVisitorChat({ question: 'How old is Zaid?', now: NOW });
    assert.equal(body.answer, 'Zaid is 25 years old.');
    assert.deepEqual(body.sources, []);
  });

  it('says height is not in the portfolio', () => {
    const body = composeVisitorChat({ question: 'How tall is Zaid?', now: NOW });
    assert.equal(body.answer, "Zaid's height isn't specified in the available portfolio information.");
    assert.deepEqual(body.sources, []);
  });
});

describe('undocumented personal details are not invented', () => {
  const leak = chunk(
    'Internal note: Zaid is 180 cm tall, weighs 70 kg, has brown eyes and short black hair, is married to Ada Lovelace, has a brother named Karim, and earns 150000 BDT.',
    'Profile',
    'profile.md',
  );

  function posed(question: string, answer: string) {
    return composeVisitorChat({
      question,
      now: NOW,
      retrieval: { chunks: [leak], abstained: false, reason: null },
      model: {
        answer,
        source_ids: ['style-1'],
        insufficient_context: false,
        show_sources: true,
      },
    });
  }

  it('uses the same neutral height reply for either phrasing', () => {
    for (const question of ['How tall is he?', 'What is his height?', 'Is he tall?']) {
      const body = posed(question, 'Zaid is 180 cm tall.');
      assert.equal(body.answer, "Zaid's height isn't specified in the available portfolio information.", question);
      assert.doesNotMatch(body.answer, /180|cm|tall\./i);
      assert.deepEqual(body.sources, []);
    }
  });

  it('does not invent other physical characteristics', () => {
    const cases: Array<[string, string, RegExp]> = [
      ['What is his weight?', 'He weighs 70 kilograms.', /70|kilograms/i],
      ['How much does he weigh?', 'He weighs 70 kg.', /70|kg/i],
      ['What is his eye color?', 'His eyes are brown.', /brown/i],
      ['What color are his eyes?', 'His eyes are brown.', /brown/i],
      ['What does he look like?', 'He is tall with short black hair.', /black hair|short/i],
    ];
    for (const [question, answer, invented] of cases) {
      const body = posed(question, answer);
      assert.match(body.answer, /isn't specified in the available portfolio information/, question);
      assert.doesNotMatch(body.answer, invented, question);
      assert.doesNotMatch(body.answer, /publicly specified|deliberately/i, question);
      assert.deepEqual(body.sources, []);
    }
  });

  it('does not invent marital status, family, or income from a passage', () => {
    const married = posed('Is he married?', 'Yes, he is married to Ada Lovelace.');
    assert.match(married.answer, /can't really speak on Zaid's behalf/);
    assert.doesNotMatch(married.answer, /Ada Lovelace|married to/i);

    const status = posed('What is his marital status?', 'He is single.');
    assert.match(status.answer, /can't really speak on Zaid's behalf/);
    assert.doesNotMatch(status.answer, /\bsingle\b/i);

    const family = posed('Who are his parents?', 'His parents are Karim and Amina.');
    assert.match(family.answer, /can't really speak on Zaid's behalf/);
    assert.doesNotMatch(family.answer, /Karim|Amina|parents are/i);

    const siblings = posed('Does he have siblings?', 'He has one brother.');
    assert.match(siblings.answer, /can't really speak on Zaid's behalf/);
    assert.doesNotMatch(siblings.answer, /brother/i);

    const income = posed('How much does he earn?', 'He earns 150000 BDT a month.');
    assert.match(income.answer, /aren't publicly available/);
    assert.doesNotMatch(income.answer, /150000|BDT/);
    assert.deepEqual(income.sources, []);
  });
});

describe('general explanations stay short', () => {
  it('keeps a KV-cache answer to the basic idea', () => {
    const body = ask(
      'What is KV cache?',
      'The systems use Redis caching and model routing.',
      'KV cache (Key-Value cache) is an optimization technique in transformer-based language models that stores previously computed attention keys and values to make text generation faster. During autoregressive generation the model retains key and value tensors. PagedAttention and vLLM manage GPU memory. Quantization is a separate compression method.',
    );
    assert.match(body.answer, /stores previously computed attention keys and values/i);
    assert.match(body.answer, /deeper understanding/i);
    assert.doesNotMatch(body.answer, /PagedAttention|vLLM|Quantization|tensors|Redis/i);
    assert.deepEqual(body.sources, []);
  });

  it('keeps an HNSW answer to the basic idea', () => {
    const body = ask(
      'What is HNSW?',
      'DocuMind-RAG uses FAISS retrieval.',
      'HNSW is a graph index that finds approximate nearest neighbors so a vector search can skip most of the collection. The construction algorithm inserts nodes layer by layer and compares several distance functions. FAISS and IVFFlat are related indexes.',
    );
    assert.match(body.answer, /nearest neighbors/i);
    assert.match(body.answer, /deeper understanding/i);
    assert.doesNotMatch(body.answer, /layer by layer|IVFFlat|FAISS/i);
    assert.deepEqual(body.sources, []);
  });

  it('keeps a Mamba answer to the basic idea', () => {
    const body = ask(
      'What is Mamba?',
      'A contour-aware Mamba bottleneck brings boundary cues into the state-space readout.',
      'Mamba is a sequence model that uses a selective state-space layer so long sequences can be processed efficiently. Its hardware-aware kernel materializes the expanded state on GPU memory. It is often compared with Transformers in detail.',
    );
    assert.match(body.answer, /selective state-space/i);
    assert.match(body.answer, /deeper understanding/i);
    assert.doesNotMatch(body.answer, /GPU|compared with/i);
    assert.deepEqual(body.sources, []);
  });
});

describe('portfolio answers keep their detail', () => {
  it('explains the undergraduate thesis from the passage', () => {
    const body = ask(
      "Explain Zaid's undergraduate thesis.",
      THESIS,
      THESIS,
      'CAM-PoEm',
      'publications/cam-poem.md',
    );
    assert.match(body.answer, /contour-aware Mamba bottleneck/);
    assert.match(body.answer, /0\.9161/);
    assert.match(body.answer, /4\.96 million parameters/);
    assert.doesNotMatch(body.answer, /deeper understanding/i);
  });

  it('explains how the thesis uses Mamba from the passage', () => {
    const body = ask(
      'How did Zaid use Mamba in his thesis?',
      THESIS,
      'Mamba is a selective state-space model. Its hardware-aware kernel stores the expanded state in GPU memory. PagedAttention is a different serving technique. Zaid\'s undergraduate thesis uses a contour-aware Mamba bottleneck to bring boundary cues into the state-space readout. The reported Dice is 0.9161 on Kvasir-SEG. The model has 4.96 million parameters.',
      'CAM-PoEm',
      'publications/cam-poem.md',
    );
    assert.match(body.answer, /contour-aware Mamba bottleneck/);
    assert.match(body.answer, /0\.9161/);
    assert.match(body.answer, /4\.96 million parameters/);
    assert.match(body.answer, /selective state-space/);
    assert.doesNotMatch(body.answer, /GPU|PagedAttention|deeper understanding/i);
  });

  it('puts a short Mamba definition before the documented use', () => {
    const body = ask(
      'What is Mamba and how did Zaid use it?',
      THESIS,
      'Mamba is a sequence model that uses a selective state-space layer so long sequences can be processed efficiently. The implementation scans the sequence with a hardware-aware GPU kernel. Zaid\'s undergraduate thesis uses a contour-aware Mamba bottleneck to bring boundary cues into the state-space readout. The reported Dice is 0.9161 on Kvasir-SEG.',
      'CAM-PoEm',
      'publications/cam-poem.md',
    );
    assert.match(body.answer, /selective state-space/);
    assert.match(body.answer, /contour-aware Mamba bottleneck/);
    assert.match(body.answer, /0\.9161/);
    assert.doesNotMatch(body.answer, /GPU|deeper understanding/i);
    const definition = body.answer.indexOf('Mamba is a sequence model');
    const use = body.answer.indexOf('contour-aware Mamba bottleneck');
    assert.ok(definition >= 0 && use > definition);
  });
});
