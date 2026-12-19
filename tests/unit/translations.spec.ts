import {readdirSync, readFileSync} from 'node:fs';
import {join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {describe, expect, it} from 'vitest';
import ts from 'typescript';
import translations from '../../l10n/translations.json';

const srcDir = fileURLToPath(new URL('../../src', import.meta.url));

type Message = {id: string; pluralId?: string};
type Extraction = {messages: Message[]; errors: string[]};
type Literal = {value: string; end: number};

/** Reads string literals and their concatenation with the TypeScript scanner. */
function literal(source: string, start: number): Literal | null {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    true,
    ts.LanguageVariant.Standard,
    source,
  );
  scanner.setTextPos(start);
  let value = '';
  while (true) {
    const token = scanner.scan();
    if (
      (token !== ts.SyntaxKind.StringLiteral &&
        token !== ts.SyntaxKind.NoSubstitutionTemplateLiteral) ||
      scanner.isUnterminated()
    ) {
      return null;
    }
    value += scanner.getTokenValue();
    if (scanner.scan() !== ts.SyntaxKind.PlusToken) {
      // The next token starts where the caller expects a comma or a closing parenthesis.
      return {value, end: scanner.getTokenStart()};
    }
  }
}

function at(source: string, file: string, index: number, message: string): string {
  const line = source.slice(0, index).split('\n').length;
  return `${file}:${line}: ${message}`;
}

/** Extracts static ids and makes every unsupported or dynamic form visible. */
function extractMessages(source: string, file = 'example'): Extraction {
  const messages: Message[] = [];
  const errors: string[] = [];

  for (const match of source.matchAll(/\$(n?)gettext\s*\(/g)) {
    const index = match.index ?? 0;
    const isPlural = match[1] === 'n';
    const first = literal(source, index + match[0].length);
    if (!first) {
      errors.push(at(source, file, index, 'first argument is not a static string literal'));
      continue;
    }

    let end = first.end;
    if (!isPlural) {
      if (source[end] !== ',' && source[end] !== ')') {
        errors.push(at(source, file, index, 'first argument is not only a string literal'));
        continue;
      }
      messages.push({id: first.value});
      continue;
    }

    if (source[end] !== ',') {
      errors.push(at(source, file, index, 'plural argument is missing'));
      continue;
    }
    const second = literal(source, end + 1);
    if (!second) {
      errors.push(at(source, file, index, 'plural argument is not a static string literal'));
      continue;
    }
    end = second.end;
    if (source[end] !== ',') {
      errors.push(at(source, file, index, 'count argument is missing'));
      continue;
    }
    messages.push({id: first.value, pluralId: second.value});
  }

  // These APIs are not used yet. Fail loudly rather than silently losing their ids.
  for (const match of source.matchAll(/\$(?:np|p)gettext\s*\(|<translate\b|\sv-translate\b/g)) {
    errors.push(
      at(source, file, match.index ?? 0, `unsupported translation form ${match[0].trim()}`),
    );
  }
  for (const match of source.matchAll(
    /(?:const|let|var)\s*\{([^}]+)\}\s*=\s*useGettext\s*\(/g,
  )) {
    for (const property of match[1].split(',')) {
      const alias = property.match(
        /^\s*(\$(?:np|n|p)?gettext)\s*:\s*([A-Za-z_$][\w$]*)\s*$/,
      );
      if (alias && alias[1] !== alias[2]) {
        errors.push(
          at(source, file, match.index ?? 0, `aliased translation function ${alias[2]}`),
        );
      }
    }
  }

  return {messages, errors};
}

function messageIds(dir: string): Extraction {
  const messages: Message[] = [];
  const errors: string[] = [];
  for (const entry of readdirSync(dir, {withFileTypes: true, recursive: true})) {
    if (!entry.isFile() || !/\.(ts|vue)$/.test(entry.name)) continue;
    const path = join(entry.parentPath, entry.name);
    const result = extractMessages(readFileSync(path, 'utf8'), relative(dir, path));
    messages.push(...result.messages);
    errors.push(...result.errors);
  }
  return {messages, errors};
}

function placeholderNames(text: string): string {
  const names = [...text.matchAll(/%\{([^}]+)\}/g)].map((match) => match[1]);
  return [...new Set(names)].sort().join(', ');
}

describe('translation extraction', () => {
  it('reads quote styles, multiline calls, concatenation and both plural ids', () => {
    const result = extractMessages(
      [
        'const {$gettext, $ngettext} = useGettext();',
        "$gettext('single')",
        '$gettext("double")',
        '$gettext(`template`)',
        "$gettext('con' +",
        '  "catenated")',
        '$ngettext(',
        "  'one %{count}',",
        '  `many %{count}`,',
        '  count,',
        '  {count})',
      ].join('\n'),
    );
    expect(result.errors).toEqual([]);
    expect(result.messages).toEqual([
      {id: 'single'},
      {id: 'double'},
      {id: 'template'},
      {id: 'concatenated'},
      {id: 'one %{count}', pluralId: 'many %{count}'},
    ]);
  });

  it('reports dynamic and interpolated ids instead of ignoring them', () => {
    const result = extractMessages(
      [
        '$gettext(messageId)',
        '$gettext(`Hello ${name}`)',
        "$ngettext('one', pluralId, count)",
      ].join('\n'),
    );
    expect(result.messages).toEqual([]);
    expect(result.errors).toHaveLength(3);
    expect(result.errors[0]).toContain('example:1');
    expect(result.errors[1]).toContain('example:2');
    expect(result.errors[2]).toContain('example:3');
  });

  it('reports context, template and aliased forms which need explicit support', () => {
    const result = extractMessages(
      [
        '$pgettext("context", "id")',
        '$npgettext("context", "one", "many", count)',
        '<translate>Text</translate>',
        '<span v-translate>Text</span>',
        'const {$gettext: t} = useGettext();',
      ].join('\n'),
    );
    expect(result.messages).toEqual([]);
    expect(result.errors).toHaveLength(5);
  });
});

describe('translations', () => {
  const extracted = messageIds(srcDir);
  const single = new Set<string>();
  const plural = new Map<string, string>();
  for (const message of extracted.messages) {
    if (message.pluralId === undefined) single.add(message.id);
    else plural.set(message.id, message.pluralId);
  }
  const ids = new Set([...single, ...plural.keys()]);
  const german: Record<string, string | string[]> = translations.de;

  it('finds the texts of the interface with supported, static calls', () => {
    expect(extracted.errors).toEqual([]);
    expect(ids).toContain('Chat');
  });

  it('has a German text for every text of the interface', () => {
    const missing = [...single].filter((id) => {
      const translation = german[id];
      return typeof translation !== 'string' || translation.trim().length === 0;
    });
    for (const id of plural.keys()) {
      const translation = german[id];
      if (
        !Array.isArray(translation) ||
        translation.length !== 2 ||
        translation.some((text) => typeof text !== 'string' || text.trim().length === 0)
      ) {
        missing.push(id);
      }
    }
    expect(missing).toEqual([]);
  });

  it('has no German text that is not used any more', () => {
    const unused = Object.keys(german).filter((id) => !ids.has(id));
    expect(unused).toEqual([]);
  });

  it('uses the same placeholders in English and German, including both plural forms', () => {
    const mismatches: string[] = [];
    for (const id of single) {
      const translation = german[id];
      if (
        typeof translation === 'string' &&
        placeholderNames(id) !== placeholderNames(translation)
      ) {
        mismatches.push(id);
      }
    }
    for (const [id, pluralId] of plural) {
      const translation = german[id];
      if (!Array.isArray(translation) || translation.length !== 2) continue;
      // German has two forms as well, so compare singular and plural pairwise.
      for (const [index, sourceId] of [id, pluralId].entries()) {
        const translated = translation[index];
        if (
          typeof translated === 'string' &&
          placeholderNames(sourceId) !== placeholderNames(translated)
        ) {
          mismatches.push(`${sourceId} (German form ${index + 1})`);
        }
      }
    }
    expect(mismatches).toEqual([]);
  });
});
