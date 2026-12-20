import {performance} from 'node:perf_hooks';
import {describe, expect, it} from 'vitest';
import {httpAddress, splitLinks} from '../../src/ui/links';
import {
  MARKDOWN_MAX_DEPTH,
  MARKDOWN_MAX_LENGTH,
  markdownLinks,
  parseMarkdown,
  type MarkdownBlock,
  type MarkdownInline,
} from '../../src/ui/markdown';

function parsed(text: string): MarkdownBlock[] {
  const result = parseMarkdown(text);
  if (result === null) throw new Error('Expected Markdown to be accepted');
  return result;
}

function inlineText(inline: MarkdownInline[]): string {
  return inline
    .map((part) => {
      switch (part.type) {
        case 'text':
        case 'code':
          return part.text;
        case 'break':
          return '\n';
        case 'strong':
        case 'emphasis':
        case 'strikethrough':
        case 'link':
          return inlineText(part.children);
      }
    })
    .join('');
}

function blockText(blocks: MarkdownBlock[]): string {
  return blocks
    .map((block) => {
      switch (block.type) {
        case 'paragraph':
        case 'heading':
          return inlineText(block.children);
        case 'code':
          return block.text;
        case 'list':
          return block.items.map((item) => blockText(item.children)).join('\n');
        case 'quote':
          return blockText(block.children);
        case 'rule':
          return '';
        case 'table':
          return [...block.header, ...block.rows.flat()].map(inlineText).join(' | ');
      }
    })
    .join('\n');
}

function walkInline(inline: MarkdownInline[], callback: (part: MarkdownInline) => void): void {
  for (const part of inline) {
    callback(part);
    if (
      part.type === 'strong' ||
      part.type === 'emphasis' ||
      part.type === 'strikethrough' ||
      part.type === 'link'
    ) {
      walkInline(part.children, callback);
    }
  }
}

function walkBlocks(blocks: MarkdownBlock[], callback: (part: MarkdownInline) => void): void {
  for (const block of blocks) {
    switch (block.type) {
      case 'paragraph':
      case 'heading':
        walkInline(block.children, callback);
        break;
      case 'list':
        for (const item of block.items) walkBlocks(item.children, callback);
        break;
      case 'quote':
        walkBlocks(block.children, callback);
        break;
      case 'table':
        for (const cell of [...block.header, ...block.rows.flat()]) walkInline(cell, callback);
        break;
      default:
        break;
    }
  }
}

function allHrefs(blocks: MarkdownBlock[]): string[] {
  const result: string[] = [];
  walkBlocks(blocks, (part) => {
    if (part.type === 'link') result.push(part.href);
  });
  return result;
}

function expectSafeVisibleText(source: string, visible: string = source): void {
  const result = parsed(source);
  for (const href of allHrefs(result)) {
    expect(href).toMatch(/^https?:\/\//);
    expect(httpAddress(href)).not.toBeNull();
  }
  expect(blockText(result)).toContain(visible);
}

describe('Markdown blocks and inline elements', () => {
  it('parses paragraphs, emphasis, strong, strikethrough and inline code', () => {
    const result = parsed('Hello **bold** *em* ~~gone~~ `code`');
    expect(result).toHaveLength(1);
    expect(result[0].type).toBe('paragraph');
    if (result[0].type !== 'paragraph') return;
    expect(result[0].children.map((part) => part.type)).toEqual([
      'text',
      'strong',
      'text',
      'emphasis',
      'text',
      'strikethrough',
      'text',
      'code',
    ]);
    expect(inlineText(result[0].children)).toBe('Hello bold em gone code');
  });

  it('renders escaped punctuation as literal text', () => {
    const result = parsed('\\*literal\\*');
    expect(result[0].type).toBe('paragraph');
    if (result[0].type !== 'paragraph') return;
    expect(inlineText(result[0].children)).toBe('*literal*');
    expect(result[0].children.every((part) => part.type === 'text')).toBe(true);
  });

  it('parses headings without losing their level', () => {
    expect(parsed('### Heading')).toEqual([
      {type: 'heading', level: 3, children: [{type: 'text', text: 'Heading'}]},
    ]);
  });

  it('keeps fenced code and its language literal', () => {
    const source = ['```js', 'const value = "**bold** <tag>";', '```'].join('\n');
    const result = parsed(source);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({type: 'code', language: 'js'});
    if (result[0].type === 'code') {
      expect(result[0].text).toBe('const value = "**bold** <tag>";');
    }
  });

  it('keeps Markdown-looking HTML in a code block literal', () => {
    const source = ['```', '<script>alert(1)</script>', '**not bold**', '```'].join('\n');
    const result = parsed(source);
    expect(result[0].type).toBe('code');
    if (result[0].type === 'code') {
      expect(result[0].text).toContain('<script>alert(1)</script>');
      expect(result[0].text).toContain('**not bold**');
    }
    expect(allHrefs(result)).toEqual([]);
  });

  it('parses nested and ordered lists', () => {
    const result = parsed('- one\n  - nested\n- two');
    const outer = result[0];
    expect(outer.type).toBe('list');
    if (outer.type !== 'list') return;
    expect(outer.ordered).toBe(false);
    expect(outer.items).toHaveLength(2);
    const nested = outer.items[0].children.find((block) => block.type === 'list');
    expect(nested).toMatchObject({type: 'list', ordered: false});

    const ordered = parsed('3. three\n4. four')[0];
    expect(ordered).toMatchObject({type: 'list', ordered: true, start: 3});
    if (ordered.type === 'list') expect(ordered.items).toHaveLength(2);
  });

  it('parses task list items without exposing the checkbox source', () => {
    for (const source of ['- [ ] open\n- [x] done', '- [ ] open\n\n- [x] done']) {
      const result = parsed(source);
      const list = result[0];
      expect(list.type).toBe('list');
      if (list.type !== 'list') continue;
      expect(list.items.map((item) => item.checked)).toEqual([false, true]);
      expect(blockText(result)).not.toContain('[ ]');
      expect(blockText(result)).not.toContain('[x]');
    }
  });

  it('parses quotes and rules', () => {
    expect(parsed('> quoted')).toEqual([
      {
        type: 'quote',
        children: [{type: 'paragraph', children: [{type: 'text', text: 'quoted'}]}],
      },
    ]);
    expect(parsed('---')).toEqual([{type: 'rule'}]);
  });

  it('parses tables with alignment and inline cell content', () => {
    const source = [
      '| left | center | right | plain |',
      '| :--- | :----: | ----: | --- |',
      '| **a** | b | c | https://example.org |',
    ].join('\n');
    const result = parsed(source);
    const table = result[0];
    expect(table.type).toBe('table');
    if (table.type !== 'table') return;
    expect(table.align).toEqual(['left', 'center', 'right', null]);
    expect(table.header.map(inlineText)).toEqual(['left', 'center', 'right', 'plain']);
    expect(table.rows).toHaveLength(1);
    expect(table.rows[0].map(inlineText)).toEqual([
      'a',
      'b',
      'c',
      'https://example.org',
    ]);
    expect(markdownLinks(result)).toEqual(['https://example.org/']);
  });

  it('keeps simple line breaks and represents hard breaks explicitly', () => {
    const simple = parsed('first\nsecond');
    expect(simple[0].type).toBe('paragraph');
    if (simple[0].type === 'paragraph') {
      expect(inlineText(simple[0].children)).toBe('first\nsecond');
    }
    const hard = parsed('first  \nsecond');
    expect(hard[0].type).toBe('paragraph');
    if (hard[0].type === 'paragraph') {
      expect(hard[0].children.some((part) => part.type === 'break')).toBe(true);
      expect(inlineText(hard[0].children)).toBe('first\nsecond');
    }
  });
});

describe('Markdown links and images', () => {
  it('linkifies bare addresses with the shared address rules', () => {
    const result = parsed('See https://example.org/a.');
    expect(markdownLinks(result)).toEqual(['https://example.org/a']);
    expect(blockText(result)).toBe('See https://example.org/a.');
  });

  it('uses the shared punctuation trimming for bare addresses', () => {
    for (const source of ['https://example.org/a]', 'https://example.org:443]']) {
      const result = parsed(source);
      const expected = splitLinks(source).flatMap((part) =>
        part.type === 'link' ? [part.href] : [],
      );
      expect(markdownLinks(result)).toEqual(expected);
      expect(blockText(result)).toBe(source);
    }
  });

  it('uses visible Markdown link text and a checked destination', () => {
    const result = parsed('[site](https://example.org "tooltip")');
    expect(result[0].type).toBe('paragraph');
    if (result[0].type !== 'paragraph') return;
    expect(result[0].children).toEqual([
      {
        type: 'link',
        href: 'https://example.org/',
        children: [{type: 'text', text: 'site'}],
      },
    ]);
  });

  it('shows an image as a link with its alt text and never as a resource', () => {
    const result = parsed('![alt](https://example.org/image.png)');
    expect(result[0].type).toBe('paragraph');
    if (result[0].type !== 'paragraph') return;
    expect(result[0].children).toEqual([
      {
        type: 'link',
        href: 'https://example.org/image.png',
        children: [{type: 'text', text: 'alt'}],
      },
    ]);
    expect(markdownLinks(result)).toEqual(['https://example.org/image.png']);
  });

  it('uses the address as label for an image without alt text', () => {
    const result = parsed('![](https://example.org/image.png)');
    expect(blockText(result)).toBe('https://example.org/image.png');
    expect(markdownLinks(result)).toEqual(['https://example.org/image.png']);
  });

  it('supports safe reference links but never unsafe reference targets', () => {
    const safe = parsed('[x][id]\n\n[id]: https://example.org');
    expect(markdownLinks(safe)).toEqual(['https://example.org/']);
    expectSafeVisibleText('[x][id]\n\n[id]: javascript:alert(1)', 'javascript:alert(1)');
  });

  it('leaves www and email autolinks as text', () => {
    for (const source of [
      'www.example.org',
      'alice@example.org',
      'www.example.org/https://example.org',
    ]) {
      const result = parsed(source);
      expect(allHrefs(result)).toEqual([]);
      expect(blockText(result)).toBe(source);
    }
  });

  it('collects links in document order through nested blocks', () => {
    const result = parsed(
      'https://a.example\n\n[label](https://b.example)\n\n- https://c.example\n\n> [d](https://d.example)',
    );
    expect(markdownLinks(result)).toEqual([
      'https://a.example/',
      'https://b.example/',
      'https://c.example/',
      'https://d.example/',
    ]);
  });

  it('does not collect addresses from code', () => {
    const result = parsed('`https://a.example`\n\n```\nhttps://b.example\n```');
    expect(markdownLinks(result)).toEqual([]);
  });
});

describe('Markdown safety fallback', () => {
  it.each([
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '[x](javascript:alert(1))',
    '[x](JaVaScRiPt:alert(1))',
    '[x](data:text/html,<script>alert(1)</script>)',
    '![x](javascript:alert(1))',
    '<a href="javascript:alert(1)">x</a>',
    '<javascript:alert(1)>',
  ])('keeps malicious source visible without an unsafe link: %s', (source) => {
    expectSafeVisibleText(source);
  });

  it.each(['[x](mailto:a@example.org)', '[x](/relative)', '[x](https://)'])(
    'leaves an invalid destination as source text: %s',
    (source) => {
      expectSafeVisibleText(source);
      expect(allHrefs(parsed(source))).toEqual([]);
    },
  );

  it('keeps the contents of raw inline HTML literal', () => {
    const source = '<code>**x** https://example.org</code>';
    const result = parsed(source);
    expect(blockText(result)).toBe(source);
    expect(allHrefs(result)).toEqual([]);
  });

  it('returns JSON-like data without marked token metadata', () => {
    const result = parsed('**hello** [x](https://example.org)');
    expect(() => JSON.stringify(result)).not.toThrow();
    expect(JSON.stringify(result)).not.toContain('"raw"');
    expect(JSON.stringify(result)).not.toContain('"tokens"');
  });
});

describe('Markdown limits and pathological input', () => {
  it('rejects text over the length limit and accepts the boundary', () => {
    expect(parseMarkdown('a'.repeat(MARKDOWN_MAX_LENGTH + 1))).toBeNull();
    expect(parseMarkdown('a'.repeat(100_000))).toBeNull();
    expect(parseMarkdown('a'.repeat(MARKDOWN_MAX_LENGTH))).not.toBeNull();
  });

  it('rejects deep quotes, lists and inline delimiters quickly', () => {
    const inputs = [
      '> '.repeat(1000) + 'deep',
      '- '.repeat(1000) + 'deep',
      '['.repeat(1000),
      '*'.repeat(1000),
      Array.from({length: 100}, (_, index) => `${'  '.repeat(index)}- item`).join('\n'),
    ];
    for (const source of inputs) {
      const start = performance.now();
      expect(parseMarkdown(source)).toBeNull();
      expect(performance.now() - start).toBeLessThan(1000);
    }
  });

  it('handles pathological inputs below the length limit quickly', () => {
    const length = MARKDOWN_MAX_LENGTH - 1;
    const inputs = [
      '*'.repeat(length),
      '['.repeat(length),
      '> '.repeat(Math.ceil(length / 2)).slice(0, length),
      '- '.repeat(Math.ceil(length / 2)).slice(0, length),
      '|'.repeat(length),
      String.fromCharCode(96).repeat(length),
      '<'.repeat(length),
      'a_'.repeat(Math.ceil(length / 2)).slice(0, length),
      '\n'.repeat(length),
      '[a](b'.repeat(Math.ceil(length / 6)).slice(0, length),
    ];
    for (const source of inputs) {
      expect(source.length).toBeLessThanOrEqual(MARKDOWN_MAX_LENGTH);
      const start = performance.now();
      parseMarkdown(source);
      expect(performance.now() - start).toBeLessThan(1000);
    }
  });

  it('exports a small depth limit for callers', () => {
    expect(MARKDOWN_MAX_DEPTH).toBeGreaterThanOrEqual(8);
    expect(MARKDOWN_MAX_DEPTH).toBeLessThanOrEqual(10);
  });
});
