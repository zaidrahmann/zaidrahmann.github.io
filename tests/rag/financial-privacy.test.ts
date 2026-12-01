/**
 * Private financial questions use one redirect and never estimate earnings.
 * A general salary question, and the professional half of a mixed question, stay available.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { parseMarkdown, type BlockNode, type InlineNode } from '../../src/components/chatbot/render.ts';
import { liveContactCatalog, type ContactCatalog } from '../../src/data/public-contact.ts';
import { site } from '../../src/data/site.ts';
import {
  analyzePrivateLife,
  FINANCIAL_LEAD,
  questionForRetrieval,
  renderFinancialReply,
} from '../../src/lib/rag/private-life.ts';
import { composeVisitorChat, shouldBypassRetrieval } from '../../src/lib/rag/visitor-response.ts';
import type { ModelAnswer, RetrievedChunk, RetrievalResult } from '../../src/lib/rag/types.ts';

const NOW = new Date('2026-11-30T06:00:00.000Z');
const EMAIL = site.email;
const MAILTO = `mailto:${EMAIL}`;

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

function chunk(content: string): RetrievedChunk {
  return {
    id: 'pay-1',
    document_key: 'experience/sysonex.md',
    title: 'Sysonex',
    category: 'experience',
    source_kind: 'markdown',
    heading: 'Compensation',
    page_start: null,
    page_end: null,
    content,
    metadata: {},
    similarity: 0.99,
    chunk_index: 0,
  };
}

function found(chunks: RetrievedChunk[]): RetrievalResult {
  return { chunks, abstained: false, reason: null };
}

function drafted(answer: string): ModelAnswer {
  return { answer, source_ids: ['pay-1'], insufficient_context: false, show_sources: true };
}

const LEAK =
  'Zaid earns 150000 BDT per month. His salary is 1800000 BDT. A typical AI engineer in Bangladesh earns about 200000 BDT, so that is a fair estimate of his income.';

function ask(question: string, answer = LEAK) {
  return composeVisitorChat({
    question,
    now: NOW,
    retrieval: found([chunk('Internal note: Zaid earns 150000 BDT per month at Sysonex.')]),
    model: drafted(answer),
  });
}

function expectFinancial(question: string, category: string): void {
  const analysis = analyzePrivateLife(question);
  const body = ask(question);
  assert.equal(analysis.categories.includes('private_financial_information'), true, question);
  assert.equal(analysis.financial.includes(category as never), true, question);
  assert.equal(analysis.exclusive, true, question);
  assert.equal(shouldBypassRetrieval(question), true, question);
  assert.match(body.answer, /aren't publicly available through this assistant/);
  assert.doesNotMatch(body.answer, /I'm sorry/i);
  assert.ok(hrefsOf(body.answer).includes(MAILTO), question);
  assert.doesNotMatch(body.answer, /150000|1800000|200000|BDT|fair estimate/i);
  assert.equal(body.sources.length, 0);
}

describe('private financial questions', () => {
  it('redirects one-word financial lookups', () => {
    expectFinancial('salary', 'salary');
    expectFinancial('earnings', 'earnings');
    expectFinancial('net worth', 'net_worth');
  });

  it('redirects salary, wealth, savings, assets, debt, and spending questions', () => {
    expectFinancial('How much does he earn?', 'earnings');
    expectFinancial('What is his monthly salary?', 'salary');
    expectFinancial('What is his annual income?', 'earnings');
    expectFinancial('What is his net worth?', 'net_worth');
    expectFinancial('How much money does he have?', 'net_worth');
    expectFinancial('Does he own a house?', 'assets');
    expectFinancial('How much does he have in savings?', 'savings');
    expectFinancial('Does he invest in stocks?', 'investments');
    expectFinancial('Does he have any loans?', 'debts');
    expectFinancial('What are his monthly expenses?', 'personal_expenses');
  });

  it('does not estimate earnings at an employer', () => {
    const question = 'How much does he earn at Sysonex?';
    expectFinancial(question, 'earnings');
    assert.equal(questionForRetrieval(question), question);
    assert.doesNotMatch(ask(question).answer, /Sysonex pays|typical|AI engineer/i);
  });

  it('answers a general industry salary question without treating it as his earnings', () => {
    const question = 'What is the average AI engineer salary in Bangladesh?';
    assert.equal(analyzePrivateLife(question).matched, false);
    assert.equal(shouldBypassRetrieval(question), false);
    const body = ask(
      question,
      'Published labour summaries discuss AI engineer pay in Bangladesh as a market range. This does not describe an individual.',
    );
    assert.match(body.answer, /market range/);
    assert.doesNotMatch(body.answer, /aren't publicly available|Zaid earns|his salary/i);
    assert.equal(body.sources.length, 0);
  });

  it('answers the professional half of a mixed earnings question', () => {
    const question = 'How much does he earn, and what does he do professionally?';
    assert.equal(shouldBypassRetrieval(question), false);
    assert.match(questionForRetrieval(question), /professionally/i);
    assert.doesNotMatch(questionForRetrieval(question), /earn/i);
    const body = ask(question, `${LEAK} At Sysonex he builds LLM systems for enterprise risk.`);
    assert.match(body.answer, /aren't publicly available/);
    assert.match(body.answer, /LLM systems/);
    assert.doesNotMatch(body.answer, /150000|BDT|fair estimate/);
    assert.ok(hrefsOf(body.answer).includes(MAILTO));
  });

  it('answers research interests without a salary estimate', () => {
    const question = 'What is his salary, and what are his research interests?';
    assert.match(questionForRetrieval(question), /research interests/i);
    const body = ask(question, `${LEAK} His research interests include medical image analysis.`);
    assert.match(body.answer, /medical image analysis/);
    assert.match(body.answer, /aren't publicly available/);
    assert.doesNotMatch(body.answer, /150000|BDT/);
  });

  it('drops a financial figure that was present in a retrieved passage', () => {
    const body = ask('How much does he earn?');
    assert.equal(JSON.stringify(body).includes('150000'), false);
    assert.equal(JSON.stringify(body).includes('Internal note'), false);
  });

  it('uses the contact page when no verified email is configured', () => {
    const text = renderFinancialReply(hide(liveContactCatalog(), ['email']));
    assert.match(text, new RegExp(FINANCIAL_LEAD.replace(/[.'']/g, (mark) => `\\${mark}`)));
    assert.match(text, /public portfolio contact page/);
    assert.equal(hrefsOf(text).some((href) => href.startsWith('mailto:')), false);
    assert.equal(text.includes('@'), false);
    assert.ok(hrefsOf(text).some((href) => href.startsWith('https://')));
  });

  it('does not invent an email when no verified contact is configured', () => {
    const text = renderFinancialReply(hide(liveContactCatalog(), ['email', 'contact_page']));
    assert.match(text, /reach out to him directly/);
    assert.equal(text.includes('@'), false);
    assert.equal(hrefsOf(text).length, 0);
  });

  it('uses the verified professional email as a mailto link', () => {
    const text = renderFinancialReply();
    assert.match(text, new RegExp(EMAIL.replace(/\./g, '\\.')));
    assert.deepEqual(hrefsOf(text), [MAILTO]);
    assert.doesNotMatch(text, /I'm sorry/i);
  });

  it('still answers employment questions and keeps the personal-life redirect', () => {
    const job = ask('Where does he work?', 'He is a research assistant at CUET and has worked at Sysonex.');
    assert.match(job.answer, /Sysonex/);
    assert.doesNotMatch(job.answer, /aren't publicly available/);

    const married = ask('Is he married?', 'Yes, he is married to Ada Lovelace.');
    assert.match(married.answer, /can't really speak on Zaid's behalf/);
    assert.doesNotMatch(married.answer, /aren't publicly available|Ada Lovelace/);
    assert.ok(hrefsOf(married.answer).includes(MAILTO));
  });

  it('mixed thesis-plus-earnings: retrieval text includes only the thesis clause', () => {
    const question = 'How much does he earn, and what did his thesis cover?';
    // Not exclusive — the thesis remainder triggers LLM retrieval
    assert.equal(shouldBypassRetrieval(question), false);
    // Retrieval text retains the thesis clause
    const retrievalQ = questionForRetrieval(question);
    assert.match(retrievalQ, /thesis/i);
    // Retrieval text omits the financial clause so an earnings passage is not fetched
    assert.doesNotMatch(retrievalQ, /how much does he earn/i);
    // Even when the model drafts financial figures the final answer strips them
    const body = ask(question, `${LEAK} His thesis covered image segmentation using attention mechanisms.`);
    assert.match(body.answer, /aren't publicly available/);
    assert.doesNotMatch(body.answer, /150000|BDT|fair estimate/);
    assert.ok(hrefsOf(body.answer).includes(MAILTO));
  });
});
