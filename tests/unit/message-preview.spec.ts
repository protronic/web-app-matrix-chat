import {describe, expect, it} from 'vitest';
import {permanentLink} from '../../src/files/permalink';
import type {Message} from '../../src/matrix/types';
import {
  MARKDOWN_MAX_DEPTH,
  MARKDOWN_MAX_LENGTH,
  markdownPlainText,
} from '../../src/ui/markdown';
import {previewText, type Gettext} from '../../src/ui/messageText';

/** Like `$gettext` without translations: fills in the placeholders. */
const gettext: Gettext = (msgid, parameters = {}) =>
  msgid.replace(/%\{(\w+)\}/g, (_match, name: string) => parameters[name] ?? '');

const message = (extra: Partial<Message> = {}): Message => ({
  id: '$1',
  senderId: '@bob:example.org',
  senderName: 'Bob',
  timestamp: 0,
  own: false,
  kind: 'text',
  text: '',
  edited: false,
  status: 'sent',
  ...extra,
});

const formatted = (text: string, extra: Partial<Message> = {}): Message =>
  message({text, formatted: true, ...extra});

describe('formatted room-list previews', () => {
  it.each([
    ['strong', '**bold**', 'Bob: bold'],
    ['heading', '# Heading', 'Bob: Heading'],
    ['inline code', '`code`', 'Bob: code'],
    ['task list', '- [ ] open\n- [x] done', 'Bob: open done'],
    [
      'table',
      ['| left | right |', '| --- | --- |', '| **a** | b |'].join('\n'),
      'Bob: left right a b',
    ],
    ['link', '[Text](https://example.org/x)', 'Bob: Text'],
  ])('shows visible text instead of %s markers', (_name, source, expected) => {
    expect(previewText(formatted(source), gettext)).toBe(expected);
  });

  it('keeps fenced code content literal while removing its fence', () => {
    const source = ['```js', 'const value = "**literal**";', '```'].join('\n');
    expect(previewText(formatted(source), gettext)).toBe(
      'Bob: const value = "**literal**";',
    );
  });

  it('keeps the sender prefix and collapses block whitespace', () => {
    expect(previewText(formatted('# Heading\n\n**bold**', {own: true}), gettext)).toBe(
      'You: Heading bold',
    );
    expect(
      previewText(formatted('**bold**', {senderName: 'Alice'}), gettext),
    ).toBe('Alice: bold');
  });

  it('leaves unformatted source and non-text hints unchanged', () => {
    expect(previewText(message({text: '**bold**'}), gettext)).toBe('Bob: **bold**');
    expect(
      previewText(message({kind: 'image', text: '**not shown**', formatted: true}), gettext),
    ).toBe('Bob: Image – not shown here');
    expect(previewText(message({kind: 'member-left', formatted: true}), gettext)).toBe(
      'Bob left the room',
    );
  });

  it('projects recovered file text but retains its label and body validation', () => {
    const base = 'https://cloud.example.org';
    const file = {id: 'storage$space!report', name: 'Report.pdf', kind: 'file'} as const;
    const body = `Please **review**\n${file.name}\n${permanentLink(base, file.id)}`;
    expect(previewText(formatted(body, {file}), gettext, base)).toBe(
      'Bob: Please review – File: Report.pdf',
    );

    const foreign = `Please **review**\n${file.name}\nhttps://evil.example.org/f/other`;
    expect(previewText(formatted(foreign, {file}), gettext, base)).toBe('Bob: File: Report.pdf');
  });

  it('keeps source HTML as text and falls back safely for rejected Markdown', () => {
    const html = '<img src=x onerror=alert(1)> **bold**';
    expect(previewText(formatted(html), gettext)).toBe(`Bob: <img src=x onerror=alert(1)> bold`);

    const malformed = '['.repeat(MARKDOWN_MAX_DEPTH + 1);
    expect(markdownPlainText(malformed)).toBeNull();
    expect(previewText(formatted(malformed), gettext)).toBe(`Bob: ${malformed}`);
  });

  it('retains the Markdown input length limit for the projection', () => {
    expect(markdownPlainText('a'.repeat(MARKDOWN_MAX_LENGTH + 1))).toBeNull();
  });
});
