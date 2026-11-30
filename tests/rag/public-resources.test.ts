/**
 * Visitor-facing resources are verified public links.
 * Internal chunk titles stay in buildSourceReferences and are not rendered.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { mountChatAnswer } from '../../src/components/chatbot/render.ts';
import { resourcesForDocumentKey } from '../../src/data/public-resources.ts';
import { buildSourceReferences } from '../../src/lib/rag/retrieval.ts';
import { isVisitorResourceUrl } from '../../src/lib/rag/safe-url.ts';
import { composeVisitorChat } from '../../src/lib/rag/visitor-response.ts';
import { NO_PUBLIC_RESOURCE } from '../../src/lib/rag/visitor-resources.ts';
import type { ModelAnswer, RetrievedChunk, RetrievalResult } from '../../src/lib/rag/types.ts';

const NOW = new Date('2026-11-30T06:00:00.000Z');
const CAM_DOI = 'https://doi.org/10.1016/j.array.2026.101419';
const FEATURE_DOI = 'https://doi.org/10.1109/icecte69292.2026.11429407';

class StubNode {
  tag: string;
  className = '';
  href = '';
  target = '';
  rel = '';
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
    if (selector.startsWith('.')) return this.className.split(/\s+/).includes(selector.slice(1));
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
    document_key: 'projects/cloud-xr.md',
    title: 'Internal note',
    category: 'project',
    source_kind: 'markdown',
    heading: 'Description',
    page_start: null,
    page_end: null,
    content: 'Grounded passage used to write the answer.',
    metadata: {},
    similarity: 0.9,
    chunk_index: 0,
    ...partial,
  };
}

function found(chunks: RetrievedChunk[]): RetrievalResult {
  return { chunks, abstained: false, reason: null };
}

function drafted(answer: string, ids: string[], show: boolean | null = true): ModelAnswer {
  return { answer, source_ids: ids, insufficient_context: false, show_sources: show };
}

function ask(question: string, chunks: RetrievedChunk[], model: ModelAnswer) {
  return composeVisitorChat({ question, now: NOW, retrieval: found(chunks), model });
}

function rendered(answer: string, sources: unknown): StubNode {
  const doc = new StubDoc();
  const body = doc.createElement('div');
  mountChatAnswer(body as unknown as HTMLElement, answer, sources);
  return body;
}

const thesis = chunk({
  id: 'thesis-1',
  document_key: 'projects/cam-poem-project.md',
  title: 'CAM-PoEm Project',
  heading: 'Description',
  content: 'Undergraduate thesis on polyp segmentation, later published as CAM-PoEm.',
});

const camPaper = chunk({
  id: 'cam-paper',
  document_key: 'publications/cam-poem.md',
  title: 'CAM-PoEm',
  category: 'publication',
  heading: 'Results',
  content: 'Dice 0.9161 on Kvasir-SEG.',
});

const feature = chunk({
  id: 'envy-1',
  document_key: 'publications/feature-envy.md',
  title: 'Privacy-Aware Feature Envy Detection — Federated Learning',
  category: 'publication',
  heading: 'Summary',
  content: 'Federated MLP and hybrid models for feature-envy detection.',
});

const underReview = chunk({
  id: 'spark-1',
  document_key: 'publications/spark-xgboost.md',
  title: 'SparkXGBoost Intrusion Detection — Under Review — Summary',
  category: 'publication',
  heading: 'Summary',
  content: 'A manuscript under review. No public DOI is available.',
});

const documind = chunk({
  id: 'docu-1',
  document_key: 'projects/documind-rag.md',
  title: 'DocuMind-RAG',
  heading: 'Description',
  content: 'A retrieval pipeline with FAISS and FastAPI.',
});

const fithoba = chunk({
  id: 'fit-1',
  document_key: 'projects/fithoba.md',
  title: 'FitHoba',
  heading: 'Description',
  content: 'A diet and workout application.',
});

const chatbot = chunk({
  id: 'bot-1',
  document_key: 'projects/portfolio-chatbot.md',
  title: 'Portfolio chatbot — Implementation',
  heading: 'Description',
  content: 'The portfolio assistant retrieves Markdown and answers from those passages.',
});

describe('public resource links', () => {
  it('keeps the internal chunk label for grounding and does not send it to the visitor', () => {
    const internal = buildSourceReferences([thesis], [thesis.id]);
    assert.match(internal[0]?.citation_label ?? '', /CAM-PoEm Project — Description/);

    const body = ask(
      'Give me details on his undergraduate thesis',
      [thesis],
      drafted('The thesis studies gastrointestinal polyp segmentation and was published as CAM-PoEm.', [thesis.id], false),
    );
    assert.match(body.answer, /polyp segmentation/);
    assert.equal(body.sources.length, 1);
    assert.equal(body.sources[0]?.href, CAM_DOI);
    assert.equal(body.sources[0]?.title, 'Read the CAM-PoEm paper (Elsevier)');
    assert.equal(body.sources[0]?.type, 'doi');
    assert.doesNotMatch(JSON.stringify(body.sources), /Description|projects\/|document_key|\.md/);

    const view = rendered(body.answer, body.sources);
    assert.equal(view.querySelector('.chat-sources-label')?.textContent, 'Related resources');
    assert.equal(view.querySelector('a')?.href, CAM_DOI);
    assert.match(view.querySelector('a')?.textContent ?? '', /Read the CAM-PoEm paper \(Elsevier\)/);
    assert.equal(view.querySelector('.chat-source-plain'), null);
  });

  it('does not invent a thesis PDF when none is verified', () => {
    const linked = resourcesForDocumentKey('projects/cam-poem-project.md');
    assert.equal(linked.some((item) => item.type === 'thesis' || item.type === 'pdf'), false);
    assert.equal(linked.some((item) => item.url === CAM_DOI), true);
  });

  it('renders a thesis PDF when a verified public URL is supplied', () => {
    const view = rendered('The thesis is available as a PDF.', [
      {
        title: 'View the undergraduate thesis (PDF)',
        href: 'https://example.edu/thesis/cam-poem.pdf',
        type: 'thesis',
        description: 'Public thesis PDF.',
      },
    ]);
    assert.equal(view.querySelector('.chat-sources-label')?.textContent, 'Related resources');
    assert.equal(view.querySelector('a')?.textContent?.replace(/\s*\(opens in a new tab\)/, ''), 'View the undergraduate thesis (PDF)');
    assert.equal(view.querySelector('a')?.href, 'https://example.edu/thesis/cam-poem.pdf');
  });

  it('links a verified DOI for a publication and hides the internal title', () => {
    const body = ask(
      'Tell me about his Feature Envy research.',
      [feature],
      drafted('The work trains federated models for feature-envy detection.', [feature.id], true),
    );
    assert.match(body.answer, /federated models/);
    assert.equal(body.sources.length, 1);
    assert.equal(body.sources[0]?.href, FEATURE_DOI);
    assert.match(body.sources[0]?.title ?? '', /feature-envy paper \(IEEE\)/);
    assert.doesNotMatch(body.sources[0]?.title ?? '', /Summary|—/);
  });

  it('omits the section when the only retrieved document has no public URL', () => {
    const body = ask(
      'What is the SparkXGBoost intrusion-detection manuscript about?',
      [underReview],
      drafted('It is a manuscript under review on rare-attack detection.', [underReview.id], true),
    );
    assert.match(body.answer, /under review/);
    assert.deepEqual(body.sources, []);
    assert.equal(rendered(body.answer, body.sources).querySelector('.chat-sources'), null);
  });

  it('shows one link when the project note and the paper share a DOI', () => {
    const body = ask(
      'What were the Dice scores of his CAM-PoEm model?',
      [thesis, camPaper],
      drafted('Dice 0.9161 on Kvasir-SEG.', [thesis.id, camPaper.id], false),
    );
    assert.match(body.answer, /0\.9161/);
    assert.equal(body.sources.length, 1);
    assert.equal(body.sources[0]?.href, CAM_DOI);
  });

  it('shows each distinct public project link and skips a project with none', () => {
    const hidden = chunk({
      id: 'xr-1',
      document_key: 'projects/cloud-xr.md',
      title: 'Predictive Resource Adaptation — Description',
    });
    const body = ask(
      'Tell me about his DocuMind and FitHoba projects.',
      [documind, fithoba, hidden],
      drafted('DocuMind is a retrieval pipeline. FitHoba suggests workouts. Cloud XR is still being scoped.', [
        documind.id,
        fithoba.id,
        hidden.id,
      ]),
    );
    assert.deepEqual(
      body.sources.map((item) => item.href),
      ['https://github.com/zaidrahmann/DocuMind-RAG', 'https://github.com/zaidrahmann/FitHoba'],
    );
    assert.deepEqual(
      body.sources.map((item) => item.type),
      ['github', 'github'],
    );
    assert.doesNotMatch(JSON.stringify(body.sources), /Cloud XR|Description/);
  });

  it('omits sources for the portfolio chatbot when no public repository is on file', () => {
    const body = ask(
      'How did he implement his RAG portfolio chatbot?',
      [chatbot],
      drafted('The assistant retrieves portfolio Markdown and answers from those passages.', [chatbot.id], true),
    );
    assert.match(body.answer, /retrieves portfolio Markdown/);
    assert.deepEqual(body.sources, []);
    assert.equal(rendered(body.answer, body.sources).querySelector('.chat-sources'), null);
  });

  it('keeps a personal answer free of a sources section', () => {
    const education = chunk({
      id: 'edu-1',
      document_key: 'education.md',
      title: 'Education — BRAC University',
      category: 'education',
      heading: 'Academic Record',
    });
    const body = ask(
      'Where did he graduate from?',
      [education],
      drafted('He graduated from BRAC University.', [education.id], true),
    );
    assert.match(body.answer, /BRAC University/);
    assert.deepEqual(body.sources, []);
  });

  it('returns the verified institution link when sources are explicitly requested', () => {
    const education = chunk({
      id: 'edu-1',
      document_key: 'education.md',
      title: 'Education — BRAC University',
      category: 'education',
    });
    const body = ask(
      'Where did he graduate from? Please cite your sources.',
      [education],
      drafted('He graduated from BRAC University.', [education.id], false),
    );
    assert.equal(body.sources.length, 1);
    assert.equal(body.sources[0]?.href, 'https://www.bracu.ac.bd/');
    assert.equal(body.sources[0]?.title, 'BRAC University');
    assert.doesNotMatch(body.answer, /No public resource/);
  });

  it('says when an explicit source request has no public resource and renders no heading', () => {
    const body = ask(
      'What does the SparkXGBoost manuscript claim? Include your sources.',
      [underReview],
      drafted('The manuscript is under review and has no public DOI yet.', [underReview.id], true),
    );
    assert.deepEqual(body.sources, []);
    assert.match(body.answer, new RegExp(NO_PUBLIC_RESOURCE.replace(/[.]/g, '\\.')));
    const view = rendered(body.answer, body.sources);
    assert.equal(view.querySelector('.chat-sources'), null);
    assert.doesNotMatch(view.textContent ?? '', /SparkXGBoost Intrusion Detection — Under Review/);
  });

  it('rejects unsafe, private, and internal destinations', () => {
    assert.equal(isVisitorResourceUrl('javascript:alert(1)'), false);
    assert.equal(isVisitorResourceUrl('http://doi.org/10.1000/example'), false);
    assert.equal(isVisitorResourceUrl('https://abc.supabase.co/storage/v1/object/sign/portfolio-documents/secret.pdf?token=1'), false);
    assert.equal(isVisitorResourceUrl('projects/cam-poem-project.md'), false);
    assert.equal(isVisitorResourceUrl('mailto:zaidrehman3103@gmail.com'), false);

    const poisoned = chunk({
      id: 'poison-1',
      document_key: 'publications/spark-xgboost.md',
      title: 'SparkXGBoost Intrusion Detection — Under Review — Summary',
      metadata: { href: 'https://abc.supabase.co/storage/v1/object/sign/portfolio-documents/secret.pdf?token=1' },
    });
    const body = ask(
      'Tell me about the SparkXGBoost manuscript.',
      [poisoned],
      drafted('It is under review.', [poisoned.id], true),
    );
    assert.doesNotMatch(JSON.stringify(body), /supabase|storage\/v1|javascript:|secret\.pdf/);
    const view = rendered('Answer.', [
      { title: 'CAM-PoEm Project — Description', href: null },
      { title: 'Secret PDF', href: 'javascript:alert(1)' },
      { title: 'https://doi.org/10.1016/j.array.2026.101419', href: CAM_DOI },
      { citation_label: 'About Zaid, page 1' },
    ]);
    assert.equal(view.querySelector('.chat-sources'), null);
  });
});
