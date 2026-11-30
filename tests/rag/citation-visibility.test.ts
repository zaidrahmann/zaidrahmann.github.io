/**
 * Visitor citation list for POST /api/chat.
 * composeVisitorChat is the response body, without request_id.
 * mountChatAnswer is the widget renderer.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { mountChatAnswer } from '../../src/components/chatbot/render.ts';
import { composeVisitorChat } from '../../src/lib/rag/visitor-response.ts';
import type { ModelAnswer, RetrievedChunk, RetrievalResult, VisitorResource } from '../../src/lib/rag/types.ts';

const NOW = new Date('2026-11-30T06:00:00.000Z');

class StubNode {
  tag: string;
  className = '';
  href = '';
  target = '';
  rel = '';
  dataset: Record<string, string> = {};
  children: StubNode[] = [];
  ownerDocument: StubDoc;
  private text = '';

  constructor(doc: StubDoc, tag: string) {
    this.ownerDocument = doc;
    this.tag = tag;
  }

  set textContent(value: string) {
    this.text = value;
    this.children = [];
  }

  get textContent(): string {
    if (this.children.length === 0) return this.text;
    return this.children.map((child) => child.textContent).join('');
  }

  setAttribute(): void {}

  get childElementCount(): number {
    return this.children.filter((child) => child.tag !== '#text').length;
  }

  appendChild(node: StubNode): StubNode {
    if (node.tag === '#fragment') {
      for (const child of [...node.children]) this.appendChild(child);
      node.children = [];
      return node;
    }
    this.children.push(node);
    return node;
  }

  append(...nodes: StubNode[]): void {
    for (const node of nodes) this.appendChild(node);
  }

  replaceChildren(...nodes: StubNode[]): void {
    this.children = [];
    this.text = '';
    for (const node of nodes) this.appendChild(node);
  }

  matches(selector: string): boolean {
    if (selector.startsWith('.')) {
      return this.className.split(/\s+/).includes(selector.slice(1));
    }
    return this.tag === selector;
  }

  querySelector(selector: string): StubNode | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): StubNode[] {
    const found: StubNode[] = [];
    for (const child of this.children) {
      if (child.matches(selector)) found.push(child);
      found.push(...child.querySelectorAll(selector));
    }
    return found;
  }
}

class StubDoc {
  createElement(tag: string): StubNode {
    return new StubNode(this, tag);
  }

  createTextNode(text: string): StubNode {
    const node = new StubNode(this, '#text');
    node.textContent = text;
    return node;
  }

  createDocumentFragment(): StubNode {
    return new StubNode(this, '#fragment');
  }
}

function chunk(partial: Partial<RetrievedChunk> & { id: string }): RetrievedChunk {
  return {
    document_key: partial.document_key ?? 'profile.md',
    title: partial.title ?? 'Profile',
    category: partial.category ?? 'profile',
    source_kind: partial.source_kind ?? 'markdown',
    heading: partial.heading ?? null,
    page_start: partial.page_start ?? null,
    page_end: partial.page_end ?? null,
    content: partial.content ?? 'Retrieved passage.',
    metadata: partial.metadata ?? {},
    similarity: partial.similarity ?? 0.9,
    chunk_index: partial.chunk_index ?? 0,
    ...partial,
  };
}

function found(chunks: RetrievedChunk[]): RetrievalResult {
  return { chunks, abstained: chunks.length === 0, reason: chunks.length === 0 ? 'none' : null };
}

function answered(answer: string, ids: string[], show: boolean | null = true): ModelAnswer {
  return {
    answer,
    source_ids: ids,
    insufficient_context: false,
    show_sources: show,
  };
}

const about = chunk({
  id: 'about-1',
  document_key: 'pdf/about-zaid.pdf',
  title: 'About Zaid',
  category: 'profile',
  source_kind: 'pdf',
  page_start: 1,
  page_end: 1,
  content: 'Zaid was born on 31 March 2001. He is 24 years old.',
});

const education = chunk({
  id: 'edu-1',
  document_key: 'education.md',
  title: 'Education — BRAC University',
  category: 'education',
  heading: 'Academic Record',
  content: 'Bachelor of Science in Computer Science at BRAC University. CGPA 3.53/4.00.',
});

const paper = chunk({
  id: 'paper-1',
  document_key: 'publications/cam-poem.md',
  title: 'CAM-PoEm',
  category: 'publication',
  heading: 'Results',
  content: 'Dice 0.9161 on Kvasir-SEG. Dice 0.8827 on PolypGen.',
});

const paperCopy = chunk({
  ...paper,
  id: 'paper-2',
  content: 'Dice 0.9161 on Kvasir-SEG, repeated chunk.',
});

function ask(
  question: string,
  chunks: RetrievedChunk[],
  model: ModelAnswer,
): { answer: string; sources: VisitorResource[] } {
  return composeVisitorChat({
    question,
    now: NOW,
    retrieval: found(chunks),
    model,
  });
}

function rendered(answer: string, sources: VisitorResource[]): StubNode {
  const doc = new StubDoc();
  const body = doc.createElement('div');
  mountChatAnswer(body as unknown as HTMLElement, answer, sources);
  return body;
}

describe('personal questions omit the Sources section', () => {
  const hidden = [
    'What is his birthdate?',
    'what is his age',
    'Where did he study?',
    'What degree does he have?',
    'What is his CGPA?',
    'When did he graduate?',
    'Where does he currently work?',
    'What are his research interests?',
    'What programming languages does he know?',
    'What projects has he worked on?',
  ];

  for (const question of hidden) {
    it(`hides sources for “${question}” even when the model asks to show them`, () => {
      const body = ask(question, [about, education], answered('Grounded personal answer.', [about.id, education.id], true));
      assert.equal(body.sources.length, 0);
      const view = rendered(body.answer, body.sources);
      assert.equal(view.querySelector('.chat-sources'), null);
      assert.doesNotMatch(view.textContent ?? '', /Sources/);
    });
  }

  it('answers the birthdate from the profile, not from a stale passage', () => {
    const body = ask(
      'What is his birthdate?',
      [about],
      answered('Zaid was born on 1 January 1999.', [about.id], true),
    );
    assert.equal(body.answer, 'Zaid was born on 31 March 2001.');
    assert.equal(body.sources.length, 0);
  });

  it('answers age from the clock and drops the cited profile page', () => {
    const body = ask(
      'what is his age',
      [about],
      answered('Zaid is 24 years old (as of early 2026).', [about.id], true),
    );
    assert.match(body.answer, /\b25 years old\b/);
    assert.match(body.answer, /30 November 2026/);
    assert.doesNotMatch(body.answer, /\b24\b/);
    assert.equal(body.sources.length, 0);
  });
});

describe('documentary questions keep real citations', () => {
  it('cites a publication even when the question is short and the model says to hide sources', () => {
    const body = ask(
      'What is his most significant publication?',
      [paper],
      answered('His most significant publication is CAM-PoEm.', [paper.id], false),
    );
    assert.equal(body.sources.length, 1);
    assert.equal(body.sources[0]?.href, 'https://doi.org/10.1016/j.array.2026.101419');
    assert.match(body.sources[0]?.title ?? '', /Read the CAM-PoEm paper/);
    const view = rendered(body.answer, body.sources);
    assert.equal(view.querySelector('.chat-sources-label')?.textContent, 'Related resources');
    assert.match(view.querySelector('.chat-source-list')?.textContent ?? '', /Read the CAM-PoEm paper/);
    assert.equal(view.querySelector('a')?.href, 'https://doi.org/10.1016/j.array.2026.101419');
  });

  it('cites research metrics', () => {
    const body = ask(
      'What were the Dice scores of CAM-PoEm on the different datasets?',
      [paper],
      answered('Dice 0.9161 on Kvasir-SEG and 0.8827 on PolypGen.', [paper.id], false),
    );
    assert.equal(body.sources.length, 1);
    assert.equal(body.sources[0]?.href, 'https://doi.org/10.1016/j.array.2026.101419');
    assert.doesNotMatch(body.sources[0]?.title ?? '', /Description|Results/);
  });

  it('cites a technical implementation question when a passage supports it', () => {
    const implemented = chunk({
      ...paper,
      content: 'It uses a contour-aware Mamba bottleneck.',
    });
    const body = ask(
      'How is the CAM-PoEm model implemented?',
      [implemented],
      answered('It uses a contour-aware Mamba bottleneck.', [paper.id], false),
    );
    assert.equal(body.sources.length, 1);
    const view = rendered(body.answer, body.sources);
    assert.ok(view.querySelector('.chat-sources'));
    assert.match(view.textContent ?? '', /Mamba/);
  });

  it('shows sources when the visitor asks for them, including on a personal question', () => {
    const body = ask(
      'What is his birthdate? Please include your sources.',
      [about],
      answered('Zaid was born on 31 March 2001.', [about.id], false),
    );
    assert.equal(body.sources.length, 0);
    assert.match(body.answer, /No public resource is currently available/);
    assert.doesNotMatch(JSON.stringify(body.sources), /About Zaid|page 1/);
    const view = rendered(body.answer, body.sources);
    assert.equal(view.querySelector('.chat-sources'), null);
  });

  it('keeps citations when an age question also asks for research metrics, and corrects the age', () => {
    const body = ask(
      'How old is he, and what were the Dice scores of CAM-PoEm?',
      [about, paper],
      answered('Zaid is 24 years old. Dice 0.9161 on Kvasir-SEG.', [about.id, paper.id], false),
    );
    assert.match(body.answer, /\b25 years old\b/);
    assert.match(body.answer, /0\.9161/);
    assert.doesNotMatch(body.answer, /\b24 years old\b/);
    assert.equal(body.sources.length, 1);
    assert.equal(body.sources[0]?.href, 'https://doi.org/10.1016/j.array.2026.101419');
    assert.doesNotMatch(JSON.stringify(body.sources), /About Zaid|Description/);
    const view = rendered(body.answer, body.sources);
    assert.equal(view.querySelector('.chat-sources-label')?.textContent, 'Related resources');
  });

  it('lists a duplicated passage once', () => {
    const body = ask(
      'What were the Dice scores of CAM-PoEm on the different datasets?',
      [paper, paperCopy],
      answered('Dice 0.9161 on Kvasir-SEG.', [paper.id, paperCopy.id], true),
    );
    assert.equal(body.sources.length, 1);
    const view = rendered(body.answer, body.sources);
    assert.equal(view.querySelectorAll('li').length, 1);
  });

  it('drops an invented source id', () => {
    const body = ask(
      'What were the Dice scores of CAM-PoEm on the different datasets?',
      [paper],
      answered('Dice 0.9161 on Kvasir-SEG.', ['not-a-retrieved-chunk'], true),
    );
    assert.deepEqual(body.sources, []);
    const view = rendered(body.answer, body.sources);
    assert.equal(view.querySelector('.chat-sources'), null);
  });
});

describe('empty source list', () => {
  it('does not render a Sources heading when nothing was retrieved', () => {
    const body = composeVisitorChat({
      question: 'What were the Dice scores of CAM-PoEm on the different datasets?',
      now: NOW,
      retrieval: { chunks: [], abstained: true, reason: 'No chunks met the similarity threshold.' },
      model: {
        answer: "I don't have enough information in my knowledge base to answer that question.",
        source_ids: [],
        insufficient_context: true,
        show_sources: true,
      },
    });
    assert.deepEqual(body.sources, []);
    const view = rendered(body.answer, body.sources);
    assert.equal(view.querySelector('.chat-sources'), null);
    assert.doesNotMatch(view.textContent ?? '', /Sources/);
  });

  it('does not render a Sources heading for an empty or non-array source list', () => {
    const doc = new StubDoc();
    const empty = doc.createElement('div');
    mountChatAnswer(empty as unknown as HTMLElement, 'Hello from the assistant.', []);
    assert.equal(empty.querySelector('.chat-sources'), null);
    assert.match(empty.textContent ?? '', /Hello from the assistant/);

    const missing = doc.createElement('div');
    mountChatAnswer(missing as unknown as HTMLElement, 'Still here.', null);
    assert.equal(missing.querySelector('.chat-sources'), null);
  });
});
