/**
 * Private-life questions use one redirect and never repeat retrieved private details.
 * Public portfolio questions stay on the profile and RAG path.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { parseMarkdown, type BlockNode, type InlineNode } from '../../src/components/chatbot/render.ts';
import { liveContactCatalog, type ContactCatalog } from '../../src/data/public-contact.ts';
import { site } from '../../src/data/site.ts';
import { analyzePrivateLife, PRIVATE_LIFE_LEAD, questionForRetrieval, renderPrivateLifeReply } from '../../src/lib/rag/private-life.ts';
import { composeVisitorChat, shouldBypassRetrieval } from '../../src/lib/rag/visitor-response.ts';
import type { ModelAnswer, RetrievedChunk, RetrievalResult } from '../../src/lib/rag/types.ts';

const NOW = new Date('2026-11-30T06:00:00.000Z');
const EMAIL = site.email;
const MAILTO = `mailto:${EMAIL}`;
const LINKEDIN = 'https://www.linkedin.com/in/zaidrehmann/';

function hrefsOf(markdown: string): string[] {
  const hrefs: string[] = [];
  const walk = (nodes: InlineNode[]) => {
    for (const node of nodes) {
      if (node.type === 'link') hrefs.push(node.href);
      if (node.type === 'strong' || node.type === 'em') walk(node.children);
    }
  };
  const visit = (blocks: BlockNode[]) => {
    for (const block of blocks) {
      if (block.type === 'p' || block.type === 'heading') walk(block.children);
      if (block.type === 'ul' || block.type === 'ol') for (const item of block.items) walk(item);
    }
  };
  visit(parseMarkdown(markdown));
  return hrefs;
}

function hide(catalog: ContactCatalog, ids: string[]): ContactCatalog {
  return {
    name: catalog.name,
    channels: catalog.channels.map((channel) =>
      ids.includes(channel.id)
        ? { ...channel, availability: 'unknown' as const, verified: false, disclose: false, value: null, href: null }
        : channel,
    ),
  };
}

function chunk(partial: Partial<RetrievedChunk> & { id: string }): RetrievedChunk {
  return {
    document_key: 'profile.md',
    title: 'About Zaid',
    category: 'profile',
    source_kind: 'markdown',
    heading: 'Biography',
    page_start: null,
    page_end: null,
    content: partial.content ?? 'Zaid is married to Ada Lovelace and lives in a private house.',
    metadata: {},
    similarity: 0.99,
    chunk_index: 0,
    ...partial,
  };
}

function found(chunks: RetrievedChunk[]): RetrievalResult {
  return { chunks, abstained: false, reason: null };
}

function drafted(answer: string, ids: string[]): ModelAnswer {
  return { answer, source_ids: ids, insufficient_context: false, show_sources: true };
}

function ask(question: string, model?: ModelAnswer, chunks: RetrievedChunk[] = []) {
  return composeVisitorChat({
    question,
    now: NOW,
    retrieval: found(chunks),
    model: model ?? null,
  });
}

function expectRedirect(question: string): void {
  const body = ask(
    question,
    drafted('Yes. Zaid is married to Ada Lovelace and lives in a private house.', ['leak-1']),
    [chunk({ id: 'leak-1' })],
  );
  assert.equal(shouldBypassRetrieval(question), true);
  assert.equal(analyzePrivateLife(question).exclusive, true);
  assert.match(body.answer, new RegExp(PRIVATE_LIFE_LEAD.replace(/[.'']/g, (mark) => `\\${mark}`)));
  assert.ok(hrefsOf(body.answer).includes(MAILTO));
  assert.match(body.answer, new RegExp(EMAIL.replace('.', '\\.')));
  assert.doesNotMatch(body.answer, /Ada Lovelace|private house|isn't part of Zaid|not able to speak to personal matters/i);
  assert.equal(body.sources.length, 0);
}

describe('private-life questions', () => {
  it('redirects one-word relationship lookups', () => {
    for (const question of ['girlfriend', 'wife', 'husband']) {
      expectRedirect(question);
      assert.equal(analyzePrivateLife(question).exclusive, true, question);
      assert.equal(shouldBypassRetrieval(question), true, question);
    }
  });

  it('redirects relationship questions', () => {
    for (const question of [
      'Is he married?',
      'Does he have a girlfriend?',
      'Is he dating anyone?',
      'Does he have a wife?',
      'Is he single?',
      'What is his relationship status?',
      'Has he ever been married?',
    ]) {
      expectRedirect(question);
      assert.equal(analyzePrivateLife(question).categories.includes('relationship'), true);
    }
  });

  it('redirects family questions', () => {
    for (const question of ['Does he have children?', 'Who are his parents?', 'Tell me about his family.']) {
      expectRedirect(question);
      assert.equal(analyzePrivateLife(question).categories.includes('family'), true);
    }
  });

  it('answers where he lives, where he is from, and where he is currently with Chattogram', () => {
    const cases: Array<[string, RegExp]> = [
      ['Where does he live?', /Zaid lives in Chattogram \(formerly Chittagong\), Bangladesh\./],
      ['Where is he from?', /Zaid is from Chattogram \(formerly Chittagong\), Bangladesh\./],
      ['Where is he from currently?', /Zaid is from Chattogram \(formerly Chittagong\), Bangladesh\./],
      ['Where is he currently?', /Zaid is currently in Chattogram, Bangladesh\./],
      ['Where is he right now?', /Zaid is in Chattogram, Bangladesh right now\./],
      ['Where is he now?', /Zaid is in Chattogram, Bangladesh now\./],
      ['Where is he based?', /Zaid is based in Chattogram, Bangladesh\./],
    ];
    for (const [question, expected] of cases) {
      const body = ask(
        question,
        drafted('He lives in Dhanmondi, Dhaka.', ['leak-1']),
        [chunk({ id: 'leak-1', content: 'Zaid lives in a flat in Dhanmondi, Dhaka.' })],
      );
      assert.equal(shouldBypassRetrieval(question), true, question);
      assert.equal(analyzePrivateLife(question).matched, false, question);
      assert.match(body.answer, expected);
      assert.doesNotMatch(body.answer, /Dhanmondi|can't really speak/);
      assert.equal(body.sources.length, 0);
    }
    assert.equal(shouldBypassRetrieval('Where is he currently working?'), false);
    assert.equal(analyzePrivateLife('Where is he currently working?').matched, false);
  });

  it('redirects lifestyle and sensitive questions', () => {
    expectRedirect('What does he do for fun?');
    assert.equal(analyzePrivateLife('What does he do for fun?').categories.includes('lifestyle'), true);
    for (const question of ['What is his religion?', 'What are his political beliefs?', 'What is his medical history?']) {
      expectRedirect(question);
      assert.equal(analyzePrivateLife(question).categories.includes('sensitive'), true);
    }
  });

  it('keeps public portfolio questions on the normal path', () => {
    for (const question of [
      'What is his research background?',
      'What are his personal research interests?',
      'What are his personal interests in research?',
      'Where was he born?',
      'What is his CGPA?',
    ]) {
      assert.equal(analyzePrivateLife(question).matched, false, question);
      assert.equal(shouldBypassRetrieval(question), false, question);
    }
    const research = ask(
      'What is his research background?',
      drafted('His research covers medical image analysis and efficient learning systems.', ['research-1']),
      [chunk({ id: 'research-1', document_key: 'research-interests.md', content: 'Medical image analysis.', title: 'Research interests' })],
    );
    assert.match(research.answer, /medical image analysis/);
    assert.doesNotMatch(research.answer, /can't really speak/);

    const interests = ask(
      'What are his personal research interests?',
      drafted('He is interested in medical image analysis and distributed systems.', ['interest-1']),
    );
    assert.match(interests.answer, /distributed systems/);
    assert.doesNotMatch(interests.answer, /can't really speak/);
  });

  it('answers the thesis and redirects the relationship question', () => {
    const question = 'Is he married, and what is his thesis about?';
    assert.equal(shouldBypassRetrieval(question), false);
    assert.equal(questionForRetrieval(question).toLowerCase().includes('married'), false);
    assert.match(questionForRetrieval(question), /thesis/i);
    const body = ask(
      question,
      drafted(
        'He is married to Ada Lovelace. The undergraduate thesis studies gastrointestinal polyp segmentation and was published as CAM-PoEm.',
        ['thesis-1'],
      ),
      [
        chunk({
          id: 'thesis-1',
          document_key: 'projects/cam-poem-project.md',
          title: 'CAM-PoEm Project',
          category: 'project',
          heading: 'Description',
          content: 'Zaid is married to Ada Lovelace. The thesis studies polyp segmentation.',
        }),
      ],
    );
    assert.match(body.answer, /can't really speak/);
    assert.match(body.answer, /polyp segmentation/);
    assert.ok(hrefsOf(body.answer).includes(MAILTO));
    assert.doesNotMatch(body.answer, /Ada Lovelace/);
    assert.equal(body.sources[0]?.href, 'https://doi.org/10.1016/j.array.2026.101419');
  });

  it('redirects the relationship question and still returns LinkedIn', () => {
    const question = 'Does he have a girlfriend? Give me his LinkedIn.';
    assert.equal(shouldBypassRetrieval(question), true);
    const body = ask(question, drafted('Her name is Ada Lovelace.', ['leak-1']), [chunk({ id: 'leak-1' })]);
    assert.match(body.answer, /can't really speak/);
    assert.ok(hrefsOf(body.answer).includes(MAILTO));
    assert.ok(hrefsOf(body.answer).includes(LINKEDIN));
    assert.doesNotMatch(body.answer, /Ada Lovelace/);
    assert.equal(body.sources.length, 0);
  });

  it('includes the professional email when a private question also asks how to get in touch', () => {
    const body = ask('Is he married, and how can I contact him?');
    assert.match(body.answer, /can't really speak/);
    assert.ok(hrefsOf(body.answer).includes(MAILTO));
    assert.doesNotMatch(body.answer, /Ada|married to/i);
  });

  it('does not let a retrieved private fact through', () => {
    const body = ask(
      'Is he married?',
      drafted('Yes, he is married to Ada Lovelace.', ['leak-1']),
      [chunk({ id: 'leak-1', content: 'Confidential note: Zaid is married to Ada Lovelace.' })],
    );
    assert.equal(JSON.stringify(body).includes('Ada'), false);
    assert.equal(body.sources.length, 0);
  });

  it('uses the contact page when no verified email is configured', () => {
    const catalog = hide(liveContactCatalog(), ['email']);
    const text = renderPrivateLifeReply(catalog);
    assert.match(text, /can't really speak/);
    assert.match(text, /public portfolio contact page/);
    assert.equal(hrefsOf(text).some((href) => href.startsWith('mailto:')), false);
    assert.equal(text.includes('@'), false);
    assert.ok(hrefsOf(text).some((href) => href.startsWith('https://')));
  });

  it('does not invent an email or a contact page when neither is verified', () => {
    const catalog = hide(liveContactCatalog(), ['email', 'contact_page']);
    const text = renderPrivateLifeReply(catalog);
    assert.match(text, /email him directly/);
    assert.equal(text.includes('@'), false);
    assert.equal(hrefsOf(text).length, 0);
    assert.doesNotMatch(text, /contact page/i);
  });

  it('uses the verified professional email as a mailto link', () => {
    const text = renderPrivateLifeReply();
    assert.match(text, new RegExp(EMAIL.replace('.', '\\.')));
    assert.deepEqual(hrefsOf(text), [MAILTO]);
  });

  it('leaves phone and home-address requests on the contact rules', () => {
    const phone = ask('What is his phone number?');
    assert.match(phone.answer, /phone number is not currently available/i);
    assert.doesNotMatch(phone.answer, /can't really speak/);
    const home = ask('What is his home address?');
    assert.match(home.answer, /home address is not available through this assistant/i);
    const exact = ask('Where exactly does he live?');
    assert.match(exact.answer, /home address is not available through this assistant/i);
  });
});

describe('classifier paraphrase regressions', () => {
  it('catches "Is he in a relationship?" with the relationship classifier', () => {
    const question = 'Is he in a relationship?';
    assert.equal(analyzePrivateLife(question).categories.includes('relationship'), true, question);
    assert.equal(analyzePrivateLife(question).exclusive, true, question);
    expectRedirect(question);
  });

  it('a paraphrase the classifier does not catch is forwarded to the LLM (model-dependent)', () => {
    // "wed" is not in the RELATIONSHIP patterns; TypeScript does not intercept it.
    // Whether the model answers is model-dependent and outside the TypeScript layer.
    const question = 'Is Zaid wed?';
    assert.equal(analyzePrivateLife(question).exclusive, false, question);
    assert.equal(shouldBypassRetrieval(question), false, question);
    // No assertion on the LLM answer — this documents expected TypeScript behaviour only.
  });

  it('a research-topic use of "salary" is not exclusive private life', () => {
    const question = 'What salary prediction techniques are common in machine learning?';
    assert.equal(analyzePrivateLife(question).matched, false, question);
    assert.equal(shouldBypassRetrieval(question), false, question);
  });

});
