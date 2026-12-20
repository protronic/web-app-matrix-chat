import {lexer} from 'marked';
import {httpAddress, splitLinks} from './links';

export type MarkdownInline =
  | {type: 'text'; text: string}
  | {type: 'strong' | 'emphasis' | 'strikethrough'; children: MarkdownInline[]}
  | {type: 'code'; text: string}
  /** `href` is a checked http/https address; the component uses it as tooltip. */
  | {type: 'link'; href: string; children: MarkdownInline[]}
  | {type: 'break'};

export type MarkdownListItem = {
  /** Set for task list items. */
  checked?: boolean;
  children: MarkdownBlock[];
};

export type MarkdownBlock =
  | {type: 'paragraph'; children: MarkdownInline[]}
  | {type: 'heading'; level: number; children: MarkdownInline[]}
  | {type: 'code'; text: string; language?: string}
  | {type: 'list'; ordered: boolean; start?: number; items: MarkdownListItem[]}
  | {type: 'quote'; children: MarkdownBlock[]}
  | {type: 'rule'}
  | {
      type: 'table';
      align: Array<'left' | 'center' | 'right' | null>;
      header: MarkdownInline[][];
      rows: MarkdownInline[][][];
    };

/** Long enough for a chat answer, while keeping untrusted parsing bounded. */
export const MARKDOWN_MAX_LENGTH = 20_000;
/** Block and inline nesting are limited independently. */
export const MARKDOWN_MAX_DEPTH = 8;

const MAX_INDENT = 40;
const MAX_CHARACTER_RUN = 64;
const MAX_DELIMITER_RUN = MARKDOWN_MAX_DEPTH * 2;
const MAX_PARENTHESES_DEPTH = MARKDOWN_MAX_DEPTH * 4;
const MAX_STRUCTURAL_CHARACTERS_PER_LINE = 512;
const markerCharacters = new Set(['`', '*', '_', '~', '[', '<']);

/** The small structural subset of marked tokens used below. */
type MarkedToken = {
  type: string;
  raw?: string;
  text?: string;
  tokens?: MarkedToken[];
  href?: string;
  depth?: number;
  lang?: string;
  ordered?: boolean;
  start?: number | '';
  items?: MarkedListItem[];
  align?: Array<'left' | 'center' | 'right' | null>;
  header?: MarkedCell[];
  rows?: MarkedCell[][];
  task?: boolean;
  checked?: boolean;
  autolink?: boolean;
  escaped?: boolean;
  inRawBlock?: boolean;
};

type MarkedListItem = {
  raw?: string;
  text?: string;
  tokens?: MarkedToken[];
  task?: boolean;
  checked?: boolean;
};

type MarkedCell = {
  text?: string;
  tokens?: MarkedToken[];
};

type InlineState = {
  rawHtml: boolean;
};

class RejectedMarkdown extends Error {}

function reject(): never {
  throw new RejectedMarkdown();
}

function isSpace(character: string | undefined): boolean {
  return character === ' ' || character === '\t';
}

/** Return the end of a list marker at `position`, or -1 if there is none. */
function listMarkerEnd(line: string, position: number): number {
  const first = line[position];
  if ((first === '-' || first === '+' || first === '*') && isSpace(line[position + 1])) {
    return position + 1;
  }
  if ((first === '-' || first === '+' || first === '*') && position + 1 === line.length) {
    return position + 1;
  }
  if (first === undefined || first < '0' || first > '9') return -1;
  let cursor = position;
  while (cursor < line.length && cursor - position < 9 && line[cursor] >= '0' && line[cursor] <= '9') {
    cursor++;
  }
  if (cursor === position || (line[cursor] !== '.' && line[cursor] !== ')')) return -1;
  return isSpace(line[cursor + 1]) || cursor + 1 === line.length ? cursor + 1 : -1;
}

/**
 * Reject container stacks which would make marked recurse before our own
 * depth check can run. This is deliberately a small prefix scan, not a second
 * Markdown parser.
 */
function pathologicalLine(line: string): boolean {
  let position = 0;
  let columns = 0;
  let containers = 0;
  while (position < line.length) {
    while (isSpace(line[position])) {
      columns += line[position] === '\t' ? 4 - (columns % 4) : 1;
      position++;
      if (columns > MAX_INDENT) return true;
    }
    if (position >= line.length) break;
    if (line[position] === '>') {
      containers++;
      position++;
    } else {
      const end = listMarkerEnd(line, position);
      if (end < 0) break;
      containers++;
      position = end;
    }
    if (containers > MARKDOWN_MAX_DEPTH) return true;
  }
  return false;
}

/** Cheap linear preflight for inputs which are pathological for a recursive lexer. */
function preflight(text: string): boolean {
  let squareDepth = 0;
  let parenthesesDepth = 0;
  let runCharacter = '';
  let runLength = 0;
  let delimiterRun = 0;
  let structuralCharacters = 0;
  let escaped = false;
  let lineStart = 0;

  for (let index = 0; index <= text.length; index++) {
    const character = text[index];
    if (index === text.length || character === '\n' || character === '\r') {
      if (pathologicalLine(text.slice(lineStart, index))) return false;
      lineStart = index + 1;
      runCharacter = '';
      runLength = 0;
      delimiterRun = 0;
      structuralCharacters = 0;
      escaped = false;
      continue;
    }

    if (markerCharacters.has(character)) {
      structuralCharacters++;
      if (structuralCharacters > MAX_STRUCTURAL_CHARACTERS_PER_LINE) return false;
    }

    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === '\\') {
      escaped = true;
      runCharacter = '';
      runLength = 0;
      delimiterRun = 0;
      continue;
    }

    if (character === '[') {
      squareDepth++;
      if (squareDepth > MARKDOWN_MAX_DEPTH) return false;
    } else if (character === ']' && squareDepth > 0) {
      squareDepth--;
    }
    if (character === '(') {
      parenthesesDepth++;
      if (parenthesesDepth > MAX_PARENTHESES_DEPTH) return false;
    } else if (character === ')' && parenthesesDepth > 0) {
      parenthesesDepth--;
    }

    if (markerCharacters.has(character)) {
      if (character === runCharacter) runLength++;
      else {
        runCharacter = character;
        runLength = 1;
      }
      if (runLength > MAX_CHARACTER_RUN) return false;
    } else {
      runCharacter = '';
      runLength = 0;
    }

    if (character === '*' || character === '_' || character === '~') {
      delimiterRun++;
      if (delimiterRun > MAX_DELIMITER_RUN) return false;
    } else {
      delimiterRun = 0;
    }
  }
  return true;
}

function rawOf(token: MarkedToken): string {
  return typeof token.raw === 'string' ? token.raw : textOf(token);
}

function textOf(token: MarkedToken): string {
  if (typeof token.text === 'string') return token.text;
  return typeof token.raw === 'string' ? token.raw : '';
}

function literal(text: string): MarkdownInline[] {
  return text === '' ? [] : [{type: 'text', text}];
}

/** Text from the source is data; only checked bare addresses become links. */
function plainText(text: string, insideLink: boolean): MarkdownInline[] {
  if (text === '') return [];
  if (insideLink) return literal(text);
  const result: MarkdownInline[] = [];
  for (const part of splitLinks(text)) {
    if (part.type === 'text') result.push({type: 'text', text: part.text});
    else {
      result.push({
        type: 'link',
        href: part.href,
        children: [{type: 'text', text: part.text}],
      });
    }
  }
  return result;
}

function pushAll(target: MarkdownInline[], source: MarkdownInline[]): void {
  for (const child of source) target.push(child);
}

function cellInline(cell: MarkedCell | undefined): MarkdownInline[] {
  if (!cell) return [];
  return Array.isArray(cell.tokens)
    ? convertInline(cell.tokens, 0, false, false)
    : plainText(typeof cell.text === 'string' ? cell.text : '', false);
}

function taskChecked(tokens: MarkedToken[] | undefined): boolean | undefined {
  if (!tokens) return undefined;
  for (const token of tokens) {
    if (token.type === 'checkbox' && typeof token.checked === 'boolean') return token.checked;
    if ((token.type === 'paragraph' || token.type === 'text') && Array.isArray(token.tokens)) {
      for (const child of token.tokens) {
        if (child.type === 'checkbox' && typeof child.checked === 'boolean') return child.checked;
      }
    }
  }
  return undefined;
}

function convertLink(
  token: MarkedToken,
  depth: number,
  insideLink: boolean,
  skipCheckbox: boolean,
  state: InlineState,
): MarkdownInline[] {
  const raw = rawOf(token);
  // Never create nested anchors, including anchors synthesized from bare text.
  if (insideLink) return literal(raw);

  if (token.autolink === true) {
    const angleAddress = raw.startsWith('<') && raw.endsWith('>');
    if (angleAddress) {
      // In particular, do not turn www. or email autolinks into addresses.
      const href = httpAddress(textOf(token));
      if (href === null) return literal(raw);
      return [{type: 'link', href, children: literal(textOf(token))}];
    }
    // Re-run marked's GFM autolink result through our own plain-text splitter.
    // A www. or email token stays wholly literal, even if it contains a
    // http-looking substring later on.
    const value = textOf(token) || raw;
    if (!/^https?:\/\//i.test(value)) return literal(raw);
    return plainText(value, false);
  }

  const href = typeof token.href === 'string' ? httpAddress(token.href) : null;
  if (href === null) return literal(raw);
  const children = Array.isArray(token.tokens)
    ? convertInline(token.tokens, depth + 1, true, skipCheckbox, state)
    : plainText(textOf(token), true);
  return [{type: 'link', href, children}];
}

function convertImage(token: MarkedToken, insideLink: boolean): MarkdownInline[] {
  const raw = rawOf(token);
  const href = typeof token.href === 'string' ? httpAddress(token.href) : null;
  if (href === null) return literal(raw);
  const alt = textOf(token);
  const label = alt.trim() === '' ? href : alt;
  // An image is represented by a link, never by a resource load. Avoid an
  // anchor inside an already existing anchor as well.
  if (insideLink) return literal(label);
  return [{type: 'link', href, children: literal(label)}];
}

function convertInline(
  tokens: MarkedToken[],
  depth: number,
  insideLink: boolean,
  skipCheckbox: boolean,
  state: InlineState = {rawHtml: false},
): MarkdownInline[] {
  if (depth > MARKDOWN_MAX_DEPTH) reject();
  const result: MarkdownInline[] = [];
  for (const token of tokens) {
    if (token.type === 'html') {
      // Raw HTML is always literal text, including addresses in attributes.
      pushAll(result, literal(rawOf(token)));
      if (typeof token.inRawBlock === 'boolean') state.rawHtml = token.inRawBlock;
      continue;
    }
    if (state.rawHtml) {
      // Keep the contents of raw HTML elements literal as well. This is a
      // deliberate fallback: no formatting or links are inferred in there.
      pushAll(result, literal(rawOf(token)));
      continue;
    }
    switch (token.type) {
      case 'text': {
        if (token.escaped === true) {
          pushAll(result, literal(textOf(token)));
        } else if (Array.isArray(token.tokens) && token.tokens.length > 0) {
          pushAll(result, convertInline(token.tokens, depth, insideLink, skipCheckbox, state));
        } else {
          pushAll(result, plainText(textOf(token), insideLink));
        }
        break;
      }
      case 'escape':
        pushAll(result, plainText(textOf(token), insideLink));
        break;
      case 'strong':
      case 'em':
      case 'del': {
        const children = Array.isArray(token.tokens)
          ? convertInline(token.tokens, depth + 1, insideLink, skipCheckbox, state)
          : plainText(textOf(token), insideLink);
        result.push({
          type: token.type === 'strong' ? 'strong' : token.type === 'em' ? 'emphasis' : 'strikethrough',
          children,
        });
        break;
      }
      case 'codespan':
        result.push({type: 'code', text: textOf(token)});
        break;
      case 'link':
        pushAll(result, convertLink(token, depth, insideLink, skipCheckbox, state));
        break;
      case 'image':
        pushAll(result, convertImage(token, insideLink));
        break;
      case 'br':
        result.push({type: 'break'});
        break;
      case 'checkbox':
        if (!skipCheckbox) pushAll(result, literal(rawOf(token)));
        break;
      default:
        // Unknown extensions must not smuggle children or targets into the tree.
        pushAll(result, literal(rawOf(token)));
        break;
    }
  }
  return result;
}

function blockInline(token: MarkedToken, skipCheckbox: boolean): MarkdownInline[] {
  return Array.isArray(token.tokens)
    ? convertInline(token.tokens, 0, false, skipCheckbox)
    : plainText(textOf(token), false);
}

function convertBlocks(
  tokens: MarkedToken[],
  depth = 0,
  skipCheckbox = false,
): MarkdownBlock[] {
  if (depth > MARKDOWN_MAX_DEPTH) reject();
  const result: MarkdownBlock[] = [];
  for (const token of tokens) {
    switch (token.type) {
      case 'space':
        break;
      case 'checkbox':
        if (!skipCheckbox) {
          result.push({type: 'paragraph', children: literal(rawOf(token))});
        }
        break;
      case 'paragraph':
      case 'text':
        result.push({type: 'paragraph', children: blockInline(token, skipCheckbox)});
        break;
      case 'heading':
        result.push({
          type: 'heading',
          level: typeof token.depth === 'number' ? token.depth : 1,
          children: blockInline(token, skipCheckbox),
        });
        break;
      case 'code': {
        const language = typeof token.lang === 'string' && token.lang !== '' ? token.lang : undefined;
        result.push({
          type: 'code',
          text: textOf(token),
          ...(language === undefined ? {} : {language}),
        });
        break;
      }
      case 'list': {
        const ordered = token.ordered === true;
        const items: MarkdownListItem[] = [];
        for (const item of Array.isArray(token.items) ? token.items : []) {
          const task = item.task === true || typeof item.checked === 'boolean';
          const checked = task
            ? typeof item.checked === 'boolean'
              ? item.checked
              : (taskChecked(item.tokens) ?? false)
            : undefined;
          items.push({
            ...(checked === undefined ? {} : {checked}),
            children: convertBlocks(Array.isArray(item.tokens) ? item.tokens : [], depth + 1, task),
          });
        }
        const start = ordered && typeof token.start === 'number' ? token.start : undefined;
        result.push({
          type: 'list',
          ordered,
          ...(start === undefined ? {} : {start}),
          items,
        });
        break;
      }
      case 'blockquote':
        result.push({
          type: 'quote',
          children: convertBlocks(Array.isArray(token.tokens) ? token.tokens : [], depth + 1),
        });
        break;
      case 'hr':
        result.push({type: 'rule'});
        break;
      case 'table': {
        const header = Array.isArray(token.header) ? token.header.map(cellInline) : [];
        const rows = Array.isArray(token.rows)
          ? token.rows.map((row) => (Array.isArray(row) ? row.map(cellInline) : []))
          : [];
        const align = header.map((_, index) => {
          const value = Array.isArray(token.align) ? token.align[index] : null;
          return value === 'left' || value === 'center' || value === 'right' ? value : null;
        });
        result.push({type: 'table', align, header, rows});
        break;
      }
      case 'html':
        result.push({type: 'paragraph', children: literal(rawOf(token))});
        break;
      case 'def': {
        // Safe definitions are metadata. Keep an unsafe definition visible so
        // its target cannot disappear while its reference becomes plain text.
        const href = typeof token.href === 'string' ? httpAddress(token.href) : null;
        if (href === null) result.push({type: 'paragraph', children: literal(rawOf(token))});
        break;
      }
      default:
        result.push({type: 'paragraph', children: literal(rawOf(token))});
        break;
    }
  }
  return result;
}

/**
 * Parse Markdown into JSON-like nodes. Null means that the source exceeds a
 * safety limit or could not be tokenized; the caller can show it as plain text.
 */
export function parseMarkdown(text: string): MarkdownBlock[] | null {
  if (typeof text !== 'string' || text.length > MARKDOWN_MAX_LENGTH) return null;
  try {
    if (!preflight(text)) return null;
    // Only the tokenizer is used. In particular, no renderer or HTML parser is
    // involved; all source HTML is handled as literal text below.
    const tokens = lexer(text, {gfm: true, breaks: false}) as unknown as MarkedToken[];
    return convertBlocks(tokens);
  } catch {
    return null;
  }
}

function plainInline(children: MarkdownInline[]): string {
  return children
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
          return plainInline(part.children);
      }
    })
    .join('');
}

function plainBlocks(blocks: MarkdownBlock[]): string {
  return blocks
    .map((block) => {
      switch (block.type) {
        case 'paragraph':
        case 'heading':
          return plainInline(block.children);
        case 'code':
          return block.text;
        case 'list':
          return block.items.map((item) => plainBlocks(item.children)).join('\n');
        case 'quote':
          return plainBlocks(block.children);
        case 'rule':
          return '';
        case 'table':
          return [block.header, ...block.rows]
            .map((row) => row.map((cell) => plainInline(cell)).join(' '))
            .join('\n');
      }
    })
    .join('\n');
}

/**
 * Project the safe node tree to visible plain text, without Markdown markers or
 * link targets. Source HTML stays literal text. Null means that parsing was
 * rejected and the caller should use its plain-text fallback.
 */
export function markdownPlainText(text: string): string | null {
  const blocks = parseMarkdown(text);
  return blocks === null ? null : plainBlocks(blocks);
}

/** All checked link targets in document order, including bare addresses. */
export function markdownLinks(blocks: MarkdownBlock[]): string[] {
  const links: string[] = [];

  const visitInline = (inline: MarkdownInline): void => {
    switch (inline.type) {
      case 'link': {
        const href = httpAddress(inline.href);
        if (href !== null) links.push(href);
        for (const child of inline.children) visitInline(child);
        break;
      }
      case 'strong':
      case 'emphasis':
      case 'strikethrough':
        for (const child of inline.children) visitInline(child);
        break;
      default:
        break;
    }
  };

  const visitBlocks = (children: MarkdownBlock[]): void => {
    for (const block of children) {
      switch (block.type) {
        case 'paragraph':
        case 'heading':
          for (const child of block.children) visitInline(child);
          break;
        case 'list':
          for (const item of block.items) visitBlocks(item.children);
          break;
        case 'quote':
          visitBlocks(block.children);
          break;
        case 'table':
          for (const cell of block.header) for (const child of cell) visitInline(child);
          for (const row of block.rows) {
            for (const cell of row) for (const child of cell) visitInline(child);
          }
          break;
        default:
          break;
      }
    }
  };

  visitBlocks(blocks);
  return links;
}
