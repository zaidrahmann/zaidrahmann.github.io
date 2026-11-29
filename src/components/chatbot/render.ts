/**
 * Safe presentation helpers for the portfolio chat widget.
 *
 * Markdown is parsed into a fixed set of nodes and mounted with
 * createElement / textContent. Model text is never assigned with innerHTML.
 * Links are created only for http(s) URLs with no embedded credentials.
 */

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

export interface SafeLink {
  href: string;
  target: '_blank';
  rel: 'noopener noreferrer';
}

const SAFE_HTTP_URL = /^https?:\/\/[^\s<>"'`\\]+$/i;

export function isSafeHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const candidate = value.trim();
  if (candidate.length === 0 || candidate.length > 2000) return false;
  if (!SAFE_HTTP_URL.test(candidate)) return false;
  if (/[\u0000-\u001F\u007F]/.test(candidate)) return false;
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (url.username || url.password) return false;
    return true;
  } catch {
    return false;
  }
}

export function safeLinkAttributes(href: unknown): SafeLink | null {
  if (!isSafeHttpUrl(href)) return null;
  return {
    href: href.trim(),
    target: '_blank',
    rel: 'noopener noreferrer',
  };
}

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
  const blocks = parseMarkdown(markdown);
  const fragment = document.createDocumentFragment();

  if (blocks.length === 0) {
    const paragraph = document.createElement('p');
    paragraph.textContent = markdown;
    fragment.appendChild(paragraph);
  } else {
    for (const block of blocks) fragment.appendChild(renderBlock(block));
  }

  parent.appendChild(fragment);
}

function renderBlock(block: BlockNode): HTMLElement {
  if (block.type === 'pre') {
    const pre = document.createElement('pre');
    pre.className = 'chat-pre';
    const code = document.createElement('code');
    code.textContent = block.text;
    pre.appendChild(code);
    return pre;
  }

  if (block.type === 'ul' || block.type === 'ol') {
    const list = document.createElement(block.type);
    list.className = 'chat-list';
    for (const item of block.items) {
      const li = document.createElement('li');
      appendInline(li, item);
      list.appendChild(li);
    }
    return list;
  }

  if (block.type === 'heading') {
    const heading = document.createElement('p');
    heading.className = 'chat-h';
    heading.dataset.level = String(block.level);
    heading.setAttribute('role', 'heading');
    heading.setAttribute('aria-level', String(block.level + 1));
    appendInline(heading, block.children);
    return heading;
  }

  const paragraph = document.createElement('p');
  appendInline(paragraph, block.children);
  return paragraph;
}

function appendInline(parent: HTMLElement, nodes: InlineNode[]): void {
  for (const node of nodes) {
    if (node.type === 'text') {
      parent.appendChild(document.createTextNode(node.text));
      continue;
    }
    if (node.type === 'br') {
      parent.appendChild(document.createElement('br'));
      continue;
    }
    if (node.type === 'code') {
      const code = document.createElement('code');
      code.className = 'chat-code';
      code.textContent = node.text;
      parent.appendChild(code);
      continue;
    }
    if (node.type === 'strong' || node.type === 'em') {
      const el = document.createElement(node.type === 'strong' ? 'strong' : 'em');
      appendInline(el, node.children);
      parent.appendChild(el);
      continue;
    }

    const link = safeLinkAttributes(node.href);
    if (!link) {
      parent.appendChild(document.createTextNode(node.text));
      continue;
    }
    const anchor = document.createElement('a');
    anchor.className = 'chat-inline-link';
    anchor.href = link.href;
    anchor.target = link.target;
    anchor.rel = link.rel;
    anchor.textContent = node.text;
    parent.appendChild(anchor);
  }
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
          if (label && isSafeHttpUrl(href)) {
            flush(index);
            nodes.push({ type: 'link', text: label, href });
            index = urlEnd + 1;
            plainStart = index;
            continue;
          }
        }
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
 * Phone Chrome (WebKit) keeps window.innerHeight in step with the visual
 * viewport when the keyboard opens, so innerHeight - visualViewport.height
 * stays near zero. Compare against the height recorded while the keyboard
 * was closed instead. Never switch this back to an innerHeight delta.
 */
export function shouldPinChatPanel(state: {
  narrow: boolean;
  open: boolean;
  baseline: number;
  viewportHeight: number;
  offsetTop: number;
  focused: boolean;
}): boolean {
  if (!state.narrow || !state.open || state.baseline <= 0) return false;
  const covered = state.baseline - state.viewportHeight - state.offsetTop;
  if (covered >= 72) return true;
  if (state.focused && state.offsetTop > 8) return true;
  return state.focused && state.baseline - state.viewportHeight >= 72;
}

export function chatPanelBox(
  offsetTop: number,
  viewportHeight: number,
  margin = 8,
): { top: number; height: number } {
  return {
    top: Math.max(0, Math.round(offsetTop) + margin),
    height: Math.max(220, Math.round(viewportHeight) - margin * 2),
  };
}
