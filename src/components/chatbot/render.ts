/**
 * Safe presentation helpers for the portfolio chat widget.
 *
 * Markdown is parsed into a fixed set of nodes and mounted with
 * createElement / textContent. Model text is never assigned with innerHTML.
 * Links are created only for http(s) URLs with no embedded credentials,
 * and for a single mailto address. Other schemes are left as text.
 */

import { isSafeChatUrl, isSafeHttpUrl, isSafeMailtoUrl, isVisitorResourceUrl, safeLinkAttributes } from '../../lib/rag/safe-url.ts';

export type { SafeLink } from '../../lib/rag/safe-url.ts';
export { isSafeChatUrl, isSafeHttpUrl, isSafeMailtoUrl, isVisitorResourceUrl, safeLinkAttributes } from '../../lib/rag/safe-url.ts';

export type InlineNode =
  | { type: 'text'; text: string }
  | { type: 'br' }
  | { type: 'code'; text: string }
  | { type: 'strong'; children: InlineNode[] }
  | { type: 'em'; children: InlineNode[] }
  | { type: 'link'; text: string; href: string };

export type BlockNode =
  | { type: 'p'; children: InlineNode[] }
  | { type: 'heading'; level: 1 | 2 | 3; children: InlineNode[] }
  | { type: 'ul'; items: InlineNode[][] }
  | { type: 'ol'; items: InlineNode[][] }
  | { type: 'pre'; text: string };

export function formatCitationLabel(source: {
  citation_label?: unknown;
  title?: unknown;
  page_start?: unknown;
  page_end?: unknown;
}): string {
  const cited = typeof source.citation_label === 'string' ? source.citation_label.trim() : '';
  const title = typeof source.title === 'string' ? source.title.trim() : '';
  const base = cited || title || 'Source';
  const start = finitePage(source.page_start);
  const end = finitePage(source.page_end);
  if (start == null || /page\s+\d+/i.test(base)) return base;
  if (end != null && end !== start) return `${base}, pages ${start}–${end}`;
  return `${base}, page ${start}`;
}

function finitePage(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function parseMarkdown(source: string): BlockNode[] {
  const lines = source.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const blocks: BlockNode[] = [];
  let index = 0;

  while (index < lines.length) {
    const trimmed = lines[index].trim();
    if (!trimmed || isRule(trimmed)) {
      index += 1;
      continue;
    }

    if (trimmed.startsWith('```')) {
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index].trim().startsWith('```')) {
        code.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;
      blocks.push({ type: 'pre', text: code.join('\n') });
      continue;
    }

    const heading = /^(#{1,3})\s+(\S.*)$/.exec(trimmed);
    if (heading) {
      blocks.push({
        type: 'heading',
        level: heading[1].length as 1 | 2 | 3,
        children: parseInline(heading[2].trim(), true),
      });
      index += 1;
      continue;
    }

    const boldHeading = standaloneBold(trimmed);
    if (boldHeading) {
      blocks.push({
        type: 'heading',
        level: 3,
        children: parseInline(boldHeading, false),
      });
      index += 1;
      continue;
    }

    if (/^[-*]\s+\S/.test(trimmed)) {
      blocks.push({ type: 'ul', items: consumeList(lines, () => (index += 1), /^[-*]\s+\S/, /^[-*]\s+/) });
      continue;
    }

    if (/^\d{1,2}[.)]\s+\S/.test(trimmed)) {
      blocks.push({
        type: 'ol',
        items: consumeList(lines, () => (index += 1), /^\d{1,2}[.)]\s+\S/, /^\d{1,2}[.)]\s+/),
      });
      continue;
    }

    const paragraph = [trimmed];
    index += 1;
    while (index < lines.length && lines[index].trim() !== '' && !isBlockBoundary(lines[index].trim())) {
      paragraph.push(lines[index].trim());
      index += 1;
    }
    const children: InlineNode[] = [];
    paragraph.forEach((line, lineIndex) => {
      if (lineIndex > 0) children.push({ type: 'br' });
      children.push(...parseInline(line, true));
    });
    blocks.push({ type: 'p', children });
  }

  return blocks;

  function consumeList(
    sourceLines: string[],
    advance: () => number,
    test: RegExp,
    marker: RegExp,
  ): InlineNode[][] {
    const items: InlineNode[][] = [];
    while (index < sourceLines.length && test.test(sourceLines[index].trim())) {
      let item = sourceLines[index].trim().replace(marker, '');
      advance();
      while (
        index < sourceLines.length &&
        /^\s{2,}\S/.test(sourceLines[index]) &&
        !isBlockBoundary(sourceLines[index].trim())
      ) {
        item += ` ${sourceLines[index].trim()}`;
        advance();
      }
      items.push(parseInline(item, true));
    }
    return items;
  }
}

export function mountMarkdown(parent: HTMLElement, markdown: string): void {
  const doc = parent.ownerDocument;
  const blocks = parseMarkdown(markdown);
  const fragment = doc.createDocumentFragment();

  if (blocks.length === 0) {
    const paragraph = doc.createElement('p');
    paragraph.textContent = markdown;
    fragment.appendChild(paragraph);
  } else {
    for (const block of blocks) fragment.appendChild(renderBlock(block, doc));
  }

  parent.appendChild(fragment);
}

function renderBlock(block: BlockNode, doc: Document): HTMLElement {
  if (block.type === 'pre') {
    const pre = doc.createElement('pre');
    pre.className = 'chat-pre';
    const code = doc.createElement('code');
    code.textContent = block.text;
    pre.appendChild(code);
    return pre;
  }

  if (block.type === 'ul' || block.type === 'ol') {
    const list = doc.createElement(block.type);
    list.className = 'chat-list';
    for (const item of block.items) {
      const li = doc.createElement('li');
      appendInline(li, item, doc);
      list.appendChild(li);
    }
    return list;
  }

  if (block.type === 'heading') {
    const heading = doc.createElement('p');
    heading.className = 'chat-h';
    heading.dataset.level = String(block.level);
    heading.setAttribute('role', 'heading');
    heading.setAttribute('aria-level', String(block.level + 1));
    appendInline(heading, block.children, doc);
    return heading;
  }

  const paragraph = doc.createElement('p');
  appendInline(paragraph, block.children, doc);
  return paragraph;
}

function appendInline(parent: HTMLElement, nodes: InlineNode[], doc: Document): void {
  for (const node of nodes) {
    if (node.type === 'text') {
      parent.appendChild(doc.createTextNode(node.text));
      continue;
    }
    if (node.type === 'br') {
      parent.appendChild(doc.createElement('br'));
      continue;
    }
    if (node.type === 'code') {
      const code = doc.createElement('code');
      code.className = 'chat-code';
      code.textContent = node.text;
      parent.appendChild(code);
      continue;
    }
    if (node.type === 'strong' || node.type === 'em') {
      const el = doc.createElement(node.type === 'strong' ? 'strong' : 'em');
      appendInline(el, node.children, doc);
      parent.appendChild(el);
      continue;
    }

    const link = safeLinkAttributes(node.href);
    if (!link) {
      parent.appendChild(doc.createTextNode(node.text));
      continue;
    }
    const anchor = doc.createElement('a');
    anchor.className = 'chat-inline-link';
    anchor.href = link.href;
    anchor.target = link.target;
    anchor.rel = link.rel;
    anchor.textContent = node.text;
    parent.appendChild(anchor);
  }
}

/**
 * Mount an assistant answer. Related resources are created only for items
 * with a descriptive label and a verified HTTPS URL. An internal chunk title
 * with no destination is omitted, and an empty list leaves no heading.
 */
export function mountChatAnswer(body: HTMLElement, answer: string, sources: unknown): void {
  const doc = body.ownerDocument;
  const prose = doc.createElement('div');
  prose.className = 'chat-prose';
  mountMarkdown(prose, answer);
  const next: Node[] = [prose];
  const sourceList = createSourcesElement(doc, sources);
  if (sourceList) next.push(sourceList);
  body.replaceChildren(...next);
}

export function createSourcesElement(doc: Document, sources: unknown): HTMLElement | null {
  if (!Array.isArray(sources) || sources.length === 0) return null;

  const list = doc.createElement('ul');
  list.className = 'chat-source-list';
  const seen = new Set<string>();

  for (const source of sources) {
    if (!source || typeof source !== 'object') continue;
    const record = source as { href?: unknown; title?: unknown };
    const title = typeof record.title === 'string' ? record.title.trim() : '';
    if (!title || isVisitorResourceUrl(title)) continue;
    if (!isVisitorResourceUrl(record.href)) continue;
    const link = safeLinkAttributes(record.href);
    if (!link || seen.has(link.href)) continue;
    seen.add(link.href);

    const item = doc.createElement('li');
    const anchor = doc.createElement('a');
    anchor.className = 'chat-source-link';
    anchor.href = link.href;
    anchor.target = link.target;
    anchor.rel = link.rel;
    anchor.appendChild(doc.createTextNode(title));
    const hint = doc.createElement('span');
    hint.className = 'chat-sr';
    hint.textContent = ' (opens in a new tab)';
    anchor.appendChild(hint);
    item.appendChild(anchor);
    list.appendChild(item);
  }

  if (!list.childElementCount) return null;

  const wrap = doc.createElement('div');
  wrap.className = 'chat-sources';
  const label = doc.createElement('p');
  label.className = 'chat-sources-label';
  label.textContent = 'Related resources';
  wrap.append(label, list);
  return wrap;
}

function parseInline(text: string, allowLinks: boolean): InlineNode[] {
  const nodes: InlineNode[] = [];
  let index = 0;
  let plainStart = 0;

  const flush = (end: number) => {
    if (end > plainStart) nodes.push({ type: 'text', text: text.slice(plainStart, end) });
  };

  while (index < text.length) {
    if (text[index] === '`') {
      const end = text.indexOf('`', index + 1);
      if (end !== -1) {
        flush(index);
        nodes.push({ type: 'code', text: text.slice(index + 1, end) });
        index = end + 1;
        plainStart = index;
        continue;
      }
    }

    if (text.startsWith('**', index)) {
      const end = text.indexOf('**', index + 2);
      if (end !== -1) {
        flush(index);
        nodes.push({ type: 'strong', children: parseInline(text.slice(index + 2, end), allowLinks) });
        index = end + 2;
        plainStart = index;
        continue;
      }
    }

    if (allowLinks && text[index] === '[') {
      const labelEnd = text.indexOf(']', index + 1);
      if (labelEnd > index && text[labelEnd + 1] === '(') {
        const urlEnd = findClosingParen(text, labelEnd + 2);
        if (urlEnd !== -1) {
          const label = text.slice(index + 1, labelEnd);
          const href = text.slice(labelEnd + 2, urlEnd).trim();
          if (label && isSafeChatUrl(href)) {
            flush(index);
            nodes.push({ type: 'link', text: label, href });
            index = urlEnd + 1;
            plainStart = index;
            continue;
          }
        }
      }
    }

    if (allowLinks) {
      const autolink = readAutolink(text, index);
      if (autolink) {
        flush(index);
        nodes.push(autolink.node);
        index = autolink.next;
        plainStart = index;
        continue;
      }
    }

    if (text[index] === '*' && text[index + 1] !== '*') {
      const end = text.indexOf('*', index + 1);
      if (end > index + 1 && text[end + 1] !== '*') {
        flush(index);
        nodes.push({ type: 'em', children: parseInline(text.slice(index + 1, end), allowLinks) });
        index = end + 1;
        plainStart = index;
        continue;
      }
    }

    index += 1;
  }

  flush(text.length);
  return nodes;
}

/**
 * A bare email or http(s) URL becomes a link whose visible text is the
 * address itself. Unsafe schemes and credentialed URLs stay as text.
 */
function readAutolink(text: string, index: number): { node: InlineNode; next: number } | null {
  if (index > 0 && /[A-Za-z0-9@:/]/.test(text[index - 1])) return null;
  const rest = text.slice(index);
  const url = /^(https?:\/\/[^\s<>"'`\\]+)/i.exec(rest);
  if (url) {
    const href = url[1].replace(/[.,);:!?]+$/, '');
    if (href.length > 0 && isSafeHttpUrl(href)) {
      return { node: { type: 'link', text: href, href }, next: index + href.length };
    }
  }
  const email = /^([A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/.exec(rest);
  if (email) {
    const address = email[1];
    const href = `mailto:${address}`;
    if (isSafeMailtoUrl(href)) {
      return { node: { type: 'link', text: address, href }, next: index + address.length };
    }
  }
  return null;
}

function findClosingParen(text: string, start: number): number {
  let depth = 0;
  for (let cursor = start; cursor < text.length; cursor += 1) {
    if (text[cursor] === '(') depth += 1;
    else if (text[cursor] === ')') {
      if (depth === 0) return cursor;
      depth -= 1;
    }
  }
  return -1;
}

function isRule(trimmed: string): boolean {
  return /^([-*_])\1{2,}$/.test(trimmed);
}

function standaloneBold(trimmed: string): string | null {
  const match = /^\*\*(.+)\*\*$/.exec(trimmed);
  if (!match || match[1].includes('**')) return null;
  const inner = match[1].trim();
  if (!inner || inner.length > 80) return null;
  return inner;
}

function isBlockBoundary(trimmed: string): boolean {
  if (!trimmed || isRule(trimmed) || trimmed.startsWith('```')) return true;
  if (/^#{1,3}\s+\S/.test(trimmed)) return true;
  if (/^[-*]\s+\S/.test(trimmed)) return true;
  if (/^\d{1,2}[.)]\s+\S/.test(trimmed)) return true;
  return standaloneBold(trimmed) != null;
}

/**
 * Phone layout media query. Keep in sync with the @media rule in ChatWidget.astro.
 *
 * Portrait phones (320-430px wide) match the width clause.
 * Landscape phones (usually ≤ 520px tall, touch screen) match the height clause.
 * A short desktop window with a mouse never matches because `pointer: coarse` is false.
 */
export const PHONE_CHAT_QUERY =
  "(max-width: 640px), (max-height: 520px) and (pointer: coarse)";

/**
 * Minimum pixels of visual-viewport coverage (or pan) that count as a keyboard.
 *
 * Browser chrome (address bar collapse, URL bar resize) typically moves the
 * visual viewport by fewer than this many pixels. A phone keyboard covers far
 * more of the screen, including in landscape mode. Using the same threshold for
 * visualViewport.offsetTop separates scroll jitter from a real WebKit pan that
 * shifts the visible area up without resizing it.
 *
 * Focusing the composer alone does not trigger pinning. The panel already fills
 * the layout viewport. Writing an explicit height before the keyboard has
 * finished resizing that viewport would leave the composer underneath it.
 *
 * Phone Chrome with interactive-widget=resizes-content keeps window.innerHeight
 * in step with the visual viewport, so an innerHeight delta never reports the
 * keyboard. Compare against the closed height stored before the keyboard opened.
 * Never switch back to an innerHeight delta.
 */
export const KEYBOARD_COVER_THRESHOLD = 72;

export function shouldPinChatPanel(state: {
  narrow: boolean;
  open: boolean;
  baseline: number;
  viewportHeight: number;
  offsetTop: number;
  /** Kept for callers; does not affect the pin decision. */
  focused?: boolean;
}): boolean {
  if (!state.narrow || !state.open) return false;
  // A pan of at least KEYBOARD_COVER_THRESHOLD means the visible area is
  // offset upward — treat that as a keyboard regardless of stored baseline.
  if (state.offsetTop >= KEYBOARD_COVER_THRESHOLD) return true;
  if (state.baseline <= 0) return false;
  const covered = state.baseline - state.viewportHeight - state.offsetTop;
  return covered >= KEYBOARD_COVER_THRESHOLD;
}

export interface ComposerState {
  value: string;
  loading: boolean;
  confirming: boolean;
  paused: boolean;
}

/** True when the draft contains something other than whitespace. */
export function hasComposerQuestion(value: string): boolean {
  return value.trim().length > 0;
}

/**
 * Send stays muted during a request, a new-chat confirmation, or an allowance
 * hold, and whenever the draft has no meaningful text.
 */
export function isSendDisabled(state: ComposerState): boolean {
  return state.loading || state.confirming || state.paused || !hasComposerQuestion(state.value);
}

export type ComposerDecision =
  | { accept: true; question: string }
  | { accept: false; reason: "empty" | "busy" };

/**
 * Shared gate for Enter, the Send button, and any other submit path.
 * An empty or whitespace-only draft is refused before a bubble or a request.
 */
export function decideComposerSubmit(state: ComposerState): ComposerDecision {
  if (state.loading || state.confirming || state.paused) {
    return { accept: false, reason: "busy" };
  }
  const question = state.value.trim();
  if (!question) return { accept: false, reason: "empty" };
  return { accept: true, question };
}

/**
 * Enter submits only when the shared gate accepts the draft.
 * Shift+Enter inserts a newline and never submits.
 */
export function composerEnterSubmits(
  key: string,
  shiftKey: boolean,
  isComposing: boolean,
  state: ComposerState,
): boolean {
  if (key !== "Enter" || shiftKey || isComposing) return false;
  return decideComposerSubmit(state).accept;
}

export function chatPanelBox(
  offsetTop: number,
  viewportHeight: number,
  margin = 0,
): { top: number; height: number } {
  const visible = Math.max(0, Math.round(viewportHeight));
  // Clamp margin so height never goes negative and never exceeds viewportHeight.
  const inset = Math.min(Math.max(0, Math.round(margin)), Math.floor(visible / 2));
  return {
    top: Math.max(0, Math.round(offsetTop)) + inset,
    height: visible - inset * 2,
  };
}
