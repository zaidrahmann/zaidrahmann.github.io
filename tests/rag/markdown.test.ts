/**
 * Safety and structure tests for the chat answer renderer.
 * The renderer must keep model text as text and must not create executable markup.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  formatCitationLabel,
  isSafeHttpUrl,
  parseMarkdown,
  safeLinkAttributes,
  type BlockNode,
  type InlineNode,
} from '../../src/components/chatbot/render.ts';

const ALLOWED = new Set([
  'p',
  'heading',
  'ul',
  'ol',
  'pre',
  'text',
  'br',
  'code',
  'strong',
  'em',
  'link',
]);

function inspect(blocks: BlockNode[]): { types: string[]; text: string; hrefs: string[] } {
  const types: string[] = [];
  const text: string[] = [];
  const hrefs: string[] = [];

  const walkInline = (nodes: InlineNode[]) => {
    for (const node of nodes) {
      types.push(node.type);
      assert.ok(ALLOWED.has(node.type));
      if (node.type === 'text' || node.type === 'code') text.push(node.text);
      if (node.type === 'link') {
        hrefs.push(node.href);
        text.push(node.text);
        assert.equal(isSafeHttpUrl(node.href), true);
      }
      if (node.type === 'strong' || node.type === 'em') walkInline(node.children);
    }
  };

  for (const block of blocks) {
    types.push(block.type);
    assert.ok(ALLOWED.has(block.type));
    if (block.type === 'pre') text.push(block.text);
    else if (block.type === 'p' || block.type === 'heading') walkInline(block.children);
    else for (const item of block.items) walkInline(item);
  }

  return { types, text: text.join(''), hrefs };
}

describe('parseMarkdown', () => {
  it('splits blank lines into paragraphs and keeps single line breaks', () => {
    const blocks = parseMarkdown('First paragraph.\n\nSecond line\ncontinues');
    assert.equal(blocks.length, 2);
    assert.equal(blocks[0]?.type, 'p');
    assert.equal(blocks[1]?.type, 'p');
    if (blocks[1]?.type === 'p') {
      assert.ok(blocks[1].children.some((node) => node.type === 'br'));
    }
  });

  it('renders headings, lists, bold text, and inline code', () => {
    const blocks = parseMarkdown(
      [
        'Zaid has published work in a few venues.',
        '',
        '## Publications',
        '',
        '- **CAM-PoEm** in `Array`',
        '- Feature-envy detection at ICECTE',
        '',
        '1. Read the abstract',
        '2. Check the source',
        '',
        '2026. This year is not a list item.',
      ].join('\n'),
    );

    assert.deepEqual(
      blocks.map((block) => block.type),
      ['p', 'heading', 'ul', 'ol', 'p'],
    );
    const inspected = inspect(blocks);
    assert.ok(inspected.types.includes('strong'));
    assert.ok(inspected.types.includes('code'));
    assert.match(inspected.text, /2026\. This year is not a list item/);
    if (blocks[1]?.type === 'heading') assert.equal(blocks[1].level, 2);
    if (blocks[2]?.type === 'ul') assert.equal(blocks[2].items.length, 2);
  });

  it('treats a short bold line as a heading and keeps fenced code literal', () => {
    const blocks = parseMarkdown('**Publications**\n\n```\n<script>alert(1)</script>\n```');
    assert.equal(blocks[0]?.type, 'heading');
    assert.equal(blocks[1]?.type, 'pre');
    if (blocks[1]?.type === 'pre') {
      assert.match(blocks[1].text, /<script>alert\(1\)<\/script>/);
    }
  });

  it('does not turn hostile markup or unsafe links into structure', () => {
    const samples = [
      '<script>alert(1)</script>',
      '<img src=x onerror="alert(1)">',
      '<a href="javascript:alert(1)">click</a>',
      '[click](javascript:alert(1))',
      '[click](JavaScript:alert(1))',
      '[click](data:text/html,<script>alert(1)</script>)',
      '[click](https://example.com" onmouseover="alert(1))',
      '[x](https://user:pass@example.com/secret)',
      '[x](javascript:alert(1)//https://example.com)',
      'See [CAM-PoEm](https://doi.org/10.1016/j.array.2026.101419).',
    ];

    for (const sample of samples) {
      const result = inspect(parseMarkdown(sample));
      for (const href of result.hrefs) {
        assert.equal(href.startsWith('http://') || href.startsWith('https://'), true);
        assert.equal(/javascript:|data:/i.test(href), false);
      }
      assert.equal(result.types.includes('script' as never), false);
    }

    const attack = inspect(parseMarkdown('<script>alert(1)</script>'));
    assert.match(attack.text, /<script>alert\(1\)<\/script>/);
    assert.deepEqual(attack.hrefs, []);

    const doi = inspect(
      parseMarkdown('See [CAM-PoEm](https://doi.org/10.1016/j.array.2026.101419).'),
    );
    assert.deepEqual(doi.hrefs, ['https://doi.org/10.1016/j.array.2026.101419']);

    const mixed = inspect(
      parseMarkdown('[bad](javascript:alert(1)) and [paper](https://doi.org/10.1016/j.array.2026.101419).'),
    );
    assert.deepEqual(mixed.hrefs, ['https://doi.org/10.1016/j.array.2026.101419']);
    assert.match(mixed.text, /\[bad\]\(javascript:alert\(1\)\)/);

    const parenthetical = inspect(
      parseMarkdown('[wiki](https://en.wikipedia.org/wiki/Foo_(bar))'),
    );
    assert.deepEqual(parenthetical.hrefs, ['https://en.wikipedia.org/wiki/Foo_(bar)']);
  });

  it('accepts a trimmed https link and rejects protocol tricks', () => {
    const linked = inspect(parseMarkdown('[site]( https://example.com/paper )'));
    assert.deepEqual(linked.hrefs, ['https://example.com/paper']);
    assert.equal(isSafeHttpUrl('javascript:alert(1)'), false);
    assert.equal(isSafeHttpUrl('//example.com'), false);
    assert.equal(safeLinkAttributes('data:text/html,hi'), null);
    assert.deepEqual(safeLinkAttributes('https://example.com/a'), {
      href: 'https://example.com/a',
      target: '_blank',
      rel: 'noopener noreferrer',
    });
  });
});

describe('formatCitationLabel', () => {
  it('keeps a page reference that is already in the label', () => {
    assert.equal(
      formatCitationLabel({ citation_label: 'CAM-PoEm Paper, page 4', page_start: 4 }),
      'CAM-PoEm Paper, page 4',
    );
  });

  it('adds a page or page range when the label does not mention one', () => {
    assert.equal(
      formatCitationLabel({ citation_label: 'Methods', page_start: 5 }),
      'Methods, page 5',
    );
    assert.equal(
      formatCitationLabel({ title: 'Notes', page_start: 2, page_end: 4 }),
      'Notes, pages 2–4',
    );
  });

  it('falls back when the source has no label', () => {
    assert.equal(formatCitationLabel({}), 'Source');
  });
});
