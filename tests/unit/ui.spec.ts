import {describe, expect, it} from 'vitest';
import {effectScope, nextTick, shallowRef} from 'vue';
import {permanentLink} from '../../src/files/permalink';
import {useStore} from '../../src/composables/useStore';
import {createStore, type Store} from '../../src/matrix/store';
import type {Message, MessageKind} from '../../src/matrix/types';
import {elementHomeUrl, elementRoomUrl} from '../../src/ui/element';
import {
  dayKey,
  formatDate,
  formatShortDate,
  formatTime,
  isoTime,
  relativeDay,
} from '../../src/ui/format';
import {splitLinks} from '../../src/ui/links';
import {
  type Gettext,
  hintText,
  isRoomEvent,
  isShownInElement,
  isTextKind,
  previewText,
} from '../../src/ui/messageText';

describe('splitLinks', () => {
  const links = (text: string) =>
    splitLinks(text).flatMap((part) => (part.type === 'link' ? [part.href] : []));

  it('leaves text without an address alone', () => {
    expect(splitLinks('Hello there')).toEqual([{type: 'text', text: 'Hello there'}]);
    expect(splitLinks('')).toEqual([]);
  });

  it('finds http and https addresses', () => {
    expect(splitLinks('See https://example.org/a?b=1#c and http://example.com now')).toEqual([
      {type: 'text', text: 'See '},
      {type: 'link', text: 'https://example.org/a?b=1#c', href: 'https://example.org/a?b=1#c'},
      {type: 'text', text: ' and '},
      {type: 'link', text: 'http://example.com', href: 'http://example.com/'},
      {type: 'text', text: ' now'},
    ]);
  });

  it('gives the whole text again when the parts are joined', () => {
    for (const text of [
      'a https://example.org. b',
      '(https://example.org/x_(y)), "https://example.org"',
      'https://example.org\nhttps://example.com/ä?q=ü',
      'javascript:alert(1) <a href="https://example.org">x</a>',
    ]) {
      expect(
        splitLinks(text)
          .map((part) => part.text)
          .join(''),
      ).toBe(text);
    }
  });

  it('leaves the punctuation of the sentence out of the address', () => {
    expect(links('Look at https://example.org/a.')).toEqual(['https://example.org/a']);
    expect(links('Is it https://example.org/a?')).toEqual(['https://example.org/a']);
    expect(links('(see https://example.org/a), then')).toEqual(['https://example.org/a']);
    expect(links('https://example.org/a!!! https://example.org/b;')).toEqual([
      'https://example.org/a',
      'https://example.org/b',
    ]);
    expect(links('„https://example.org/a“')).toEqual(['https://example.org/a']);
  });

  it('keeps brackets that belong to the address', () => {
    expect(links('https://en.wikipedia.org/wiki/Matrix_(protocol)')).toEqual([
      'https://en.wikipedia.org/wiki/Matrix_(protocol)',
    ]);
    expect(links('(https://en.wikipedia.org/wiki/Matrix_(protocol))')).toEqual([
      'https://en.wikipedia.org/wiki/Matrix_(protocol)',
    ]);
  });

  it('ends an address at white space, quotes and angle brackets', () => {
    expect(links('<https://example.org/a> "https://example.org/b" https://example.org/c\nd')).toEqual(
      ['https://example.org/a', 'https://example.org/b', 'https://example.org/c'],
    );
    expect(links('<img src="https://example.org/x.png" onerror="alert(1)">')).toEqual([
      'https://example.org/x.png',
    ]);
  });

  it('makes no link of other schemes', () => {
    for (const text of [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:x',
      'file:///etc/passwd',
      'ftp://example.org/file',
      'mailto:alice@example.org',
      'matrix:r/room:example.org',
      'www.example.org',
      'example.org/path',
    ]) {
      expect(links(text), text).toEqual([]);
    }
  });

  it('makes no link of an address inside another scheme or word', () => {
    expect(links('javascript:https://example.org')).toEqual([]);
    expect(links('view-source:https://example.org')).toEqual([]);
    expect(links('xhttps://example.org')).toEqual([]);
    expect(links('x-https://example.org')).toEqual([]);
  });

  it('makes no link of an incomplete address', () => {
    expect(links('https:// http:// https://. https://?x')).toEqual([]);
  });

  it('accepts upper case in the scheme', () => {
    expect(links('HTTPS://Example.org/A')).toEqual(['https://example.org/A']);
  });

  it('never yields an href that is not http or https', () => {
    const text = 'https://a.example javascript:x http://b.example data:x https://[bad https://c.example:99999';
    for (const href of links(text)) expect(href).toMatch(/^https?:\/\//);
    expect(links(text)).toEqual(['https://a.example/', 'http://b.example/']);
  });
});

describe('addresses of Element Web', () => {
  const base = 'https://element.example.org';

  it('builds the address of Element Web itself', () => {
    expect(elementHomeUrl(base)).toBe('https://element.example.org/');
    expect(elementHomeUrl('https://example.org/element')).toBe('https://example.org/element/');
  });

  it('builds the address of a room as Element does', () => {
    expect(elementRoomUrl(base, '!abc123:matrix.example.org')).toBe(
      'https://element.example.org/#/room/!abc123:matrix.example.org',
    );
    // Room version 12: no server in the id.
    expect(elementRoomUrl(base, '!31hneApxJ_1o-63DmFrpeqnkFfWppnzWso1JvH3ogLM')).toBe(
      'https://element.example.org/#/room/!31hneApxJ_1o-63DmFrpeqnkFfWppnzWso1JvH3ogLM',
    );
    expect(elementRoomUrl('https://example.org/element', '!a:x')).toBe(
      'https://example.org/element/#/room/!a:x',
    );
  });

  it('encodes what would break the address', () => {
    expect(elementRoomUrl(base, '!a b/c?d#e%:x')).toBe(
      'https://element.example.org/#/room/!a%20b%2Fc%3Fd%23e%25:x',
    );
    const url = new URL(elementRoomUrl(base, '!a"<>:x'));
    expect(url.origin).toBe(base);
    expect(url.hash.startsWith('#/room/!a')).toBe(true);
  });
});

describe('times and dates', () => {
  const utc = {locale: 'en-US', timeZone: 'UTC'};
  const berlin = {locale: 'de', timeZone: 'Europe/Berlin'};
  const afternoon = Date.UTC(2026, 11, 17, 14, 5);

  it('formats the time of day in the language of the interface', () => {
    expect(formatTime(afternoon, utc)).toBe('02:05 PM');
    expect(formatTime(afternoon, berlin)).toBe('15:05');
  });

  it('formats the date of a day divider', () => {
    expect(formatDate(afternoon, utc)).toBe('Thursday, December 17, 2026');
    expect(formatDate(afternoon, berlin)).toBe('Donnerstag, 17. Dezember 2026');
  });

  it('formats the short date with the year only if it is another one', () => {
    expect(formatShortDate(Date.UTC(2026, 2, 5), afternoon, berlin)).toBe('05.03.');
    expect(formatShortDate(Date.UTC(2025, 2, 5), afternoon, berlin)).toBe('05.03.2025');
    expect(formatShortDate(Date.UTC(2026, 2, 5), afternoon, utc)).toBe('03/05');
  });

  it('falls back to the language of the browser for an unknown language', () => {
    expect(formatTime(afternoon, {locale: 'not a language', timeZone: 'UTC'})).toMatch(/05/);
  });

  it('gives the day in the time zone', () => {
    const lateEvening = Date.UTC(2026, 11, 17, 23, 30);
    expect(dayKey(lateEvening, 'UTC')).toBe('2026-12-17');
    expect(dayKey(lateEvening, 'Europe/Berlin')).toBe('2026-12-18');
    expect(dayKey(lateEvening, 'America/New_York')).toBe('2026-12-17');
  });

  it('tells today and yesterday from other days', () => {
    expect(relativeDay(afternoon - 3 * 3_600_000, afternoon, 'UTC')).toBe('today');
    expect(relativeDay(Date.UTC(2026, 11, 16, 23, 59), afternoon, 'UTC')).toBe('yesterday');
    expect(relativeDay(Date.UTC(2026, 11, 15, 23, 59), afternoon, 'UTC')).toBeNull();
    expect(relativeDay(Date.UTC(2026, 11, 18, 0, 0), afternoon, 'UTC')).toBeNull();
    // 23:30 UTC is already the next day in Berlin.
    expect(relativeDay(Date.UTC(2026, 11, 16, 23, 30), afternoon, 'Europe/Berlin')).toBe('today');
  });

  it('knows yesterday across months, years and the change of the clocks', () => {
    expect(relativeDay(Date.UTC(2026, 11, 31, 12), Date.UTC(2027, 0, 1, 0, 5), 'UTC')).toBe(
      'yesterday',
    );
    expect(relativeDay(Date.UTC(2028, 1, 29, 12), Date.UTC(2028, 2, 1, 12), 'UTC')).toBe(
      'yesterday',
    );
    // 29 March 2026: the clocks go forward in Berlin, the day has 23 hours.
    const evening = Date.UTC(2026, 2, 29, 20, 30);
    expect(relativeDay(Date.UTC(2026, 2, 28, 12), evening, 'Europe/Berlin')).toBe('yesterday');
    expect(relativeDay(Date.UTC(2026, 2, 28, 23, 30), evening, 'Europe/Berlin')).toBe('today');
    expect(relativeDay(Date.UTC(2026, 2, 27, 23, 30), evening, 'Europe/Berlin')).toBe('yesterday');
    expect(relativeDay(Date.UTC(2026, 2, 27, 22, 30), evening, 'Europe/Berlin')).toBeNull();
  });

  it('gives the time for machines', () => {
    expect(isoTime(afternoon)).toBe('2026-12-17T14:05:00.000Z');
  });
});

describe('texts of messages', () => {
  /** Like `$gettext` without translations: fills in the placeholders. */
  const gettext: Gettext = (msgid, parameters = {}) =>
    msgid.replace(/%\{(\w+)\}/g, (_match, name: string) => parameters[name] ?? '');

  const message = (kind: MessageKind, extra: Partial<Message> = {}): Message => ({
    id: '$1',
    senderId: '@bob:example.org',
    senderName: 'Bob',
    timestamp: 0,
    own: false,
    kind,
    edited: false,
    status: 'sent',
    ...extra,
  });

  const allKinds: MessageKind[] = [
    'text',
    'emote',
    'image',
    'file',
    'audio',
    'video',
    'location',
    'sticker',
    'call',
    'poll',
    'encrypted',
    'removed',
    'unknown',
    'member-joined',
    'member-left',
    'member-invited',
    'member-removed',
    'member-banned',
    'room-created',
    'room-renamed',
    'topic-changed',
  ];

  it('has one line for every kind of message', () => {
    for (const kind of allKinds) {
      const text = hintText(message(kind, {text: 'words', subjectName: 'Carol'}), gettext);
      expect(text, kind).not.toBe('');
      expect(text, kind).not.toContain('%{');
      expect(text, kind).not.toContain('\n');
    }
  });

  it('describes the kinds that are not shown', () => {
    expect(hintText(message('image'), gettext)).toBe('Image – not shown here');
    expect(hintText(message('file'), gettext)).toBe('File – not shown here');
    expect(hintText(message('call'), gettext)).toBe('Call – calls are possible in Element only');
    expect(hintText(message('unknown'), gettext)).toBe('Unsupported message');
    expect(hintText(message('removed'), gettext)).toBe('Message removed');
  });

  it('describes what happened in the room with the names', () => {
    expect(hintText(message('member-joined'), gettext)).toBe('Bob joined the room');
    expect(hintText(message('member-invited', {subjectName: 'Carol'}), gettext)).toBe(
      'Bob invited Carol',
    );
    expect(hintText(message('member-removed', {subjectName: 'Carol'}), gettext)).toBe(
      'Bob removed Carol from the room',
    );
    expect(hintText(message('room-renamed', {text: 'Plans'}), gettext)).toBe(
      'Bob named the room "Plans"',
    );
    expect(hintText(message('room-renamed', {text: ''}), gettext)).toBe(
      'Bob removed the name of the room',
    );
  });

  it('gives the text of text messages and of "/me"', () => {
    expect(hintText(message('text', {text: 'Hello\nyou'}), gettext)).toBe('Hello\nyou');
    expect(hintText(message('emote', {text: 'waves'}), gettext)).toBe('* Bob waves');
  });

  it('labels file and folder references in hints and previews', () => {
    const base = 'https://cloud.example.org';
    const file = {id: 'storage$space!report', name: 'Report.pdf', kind: 'file'} as const;
    const folder = {id: 'storage$space', name: 'Documents', kind: 'folder'} as const;
    const fileBody = `${file.name}\n${permanentLink(base, file.id)}`;
    const folderBody = `${folder.name}\n${permanentLink(base, folder.id)}`;

    expect(hintText(message('text', {text: fileBody, file}), gettext, base)).toBe(
      'File: Report.pdf',
    );
    expect(previewText(message('text', {text: fileBody, file}), gettext, base)).toBe(
      'Bob: File: Report.pdf',
    );
    expect(hintText(message('text', {text: folderBody, file: folder}), gettext, base)).toBe(
      'Folder: Documents',
    );
    expect(previewText(message('text', {text: folderBody, file: folder}), gettext, base)).toBe(
      'Bob: Folder: Documents',
    );
  });

  it('puts only recovered user text before a file label in the preview', () => {
    const base = 'https://cloud.example.org';
    const file = {id: 'storage$space!report', name: 'Report.pdf', kind: 'file'} as const;
    const suffix = `${file.name}\n${permanentLink(base, file.id)}`;
    const text = `Please review\n${suffix}`;
    expect(hintText(message('text', {text, file}), gettext, base)).toBe(
      'Please review – File: Report.pdf',
    );
    expect(previewText(message('text', {text, file}), gettext, base)).toBe(
      'Bob: Please review – File: Report.pdf',
    );
    expect(previewText(message('text', {text, file, own: true}), gettext, base)).toBe(
      'You: Please review – File: Report.pdf',
    );
  });

  it('shows only the file label without a base or for a mismatched body', () => {
    const base = 'https://cloud.example.org';
    const file = {id: 'storage$space!report', name: 'Report.pdf', kind: 'file'} as const;
    const foreign = `${file.name}\nhttps://evil.example.org/f/storage$space!other`;
    expect(hintText(message('text', {text: foreign, file}), gettext)).toBe('File: Report.pdf');
    expect(hintText(message('text', {text: foreign, file}), gettext, base)).toBe(
      'File: Report.pdf',
    );
    expect(previewText(message('text', {text: foreign, file}), gettext, base)).toBe(
      'Bob: File: Report.pdf',
    );
    expect(previewText(message('text', {text: foreign, file}), gettext, base)).not.toContain(
      'evil.example.org',
    );
  });

  it('never turns names or texts into anything but text', () => {
    const html = '<img src=x onerror=alert(1)>';
    expect(hintText(message('member-joined', {senderName: html}), gettext)).toBe(
      `${html} joined the room`,
    );
    expect(previewText(message('text', {text: html}), gettext)).toBe(`Bob: ${html}`);
  });

  it('builds the preview of the room list', () => {
    expect(previewText(message('text', {text: 'Lunch\n\n  at twelve?'}), gettext)).toBe(
      'Bob: Lunch at twelve?',
    );
    expect(previewText(message('text', {text: 'On my way', own: true}), gettext)).toBe(
      'You: On my way',
    );
    expect(previewText(message('image'), gettext)).toBe('Bob: Image – not shown here');
    expect(previewText(message('emote', {text: 'waves'}), gettext)).toBe('* Bob waves');
    expect(previewText(message('member-left'), gettext)).toBe('Bob left the room');
  });

  it('sorts every kind into text, hint with a link to Element, or event of the room', () => {
    const groups = allKinds.map((kind) => [
      kind,
      isTextKind(kind) ? 'text' : isRoomEvent(kind) ? 'event' : 'hint',
      isShownInElement(kind),
    ]);
    expect(groups).toEqual([
      ['text', 'text', false],
      ['emote', 'text', false],
      ['image', 'hint', true],
      ['file', 'hint', true],
      ['audio', 'hint', true],
      ['video', 'hint', true],
      ['location', 'hint', true],
      ['sticker', 'hint', true],
      ['call', 'hint', true],
      ['poll', 'hint', true],
      ['encrypted', 'hint', true],
      ['removed', 'hint', false],
      ['unknown', 'hint', true],
      ['member-joined', 'event', false],
      ['member-left', 'event', false],
      ['member-invited', 'event', false],
      ['member-removed', 'event', false],
      ['member-banned', 'event', false],
      ['room-created', 'event', false],
      ['room-renamed', 'event', false],
      ['topic-changed', 'event', false],
    ]);
  });
});

describe('useStore', () => {
  it('follows the store and ends the subscription with the component', async () => {
    const first = createStore(1);
    const second = createStore(10);
    const source = shallowRef<Store<number> | null>(null);
    const scope = effectScope();
    const value = scope.run(() => useStore(() => source.value, 0));

    expect(value.value).toBe(0);
    source.value = first;
    expect(value.value).toBe(1);
    first.set(2);
    expect(value.value).toBe(2);

    // Another store: the first one is not listened to any more.
    source.value = second;
    expect(value.value).toBe(10);
    first.set(3);
    await nextTick();
    expect(value.value).toBe(10);
    second.set(11);
    expect(value.value).toBe(11);

    source.value = null;
    expect(value.value).toBe(0);
    source.value = second;
    scope.stop();
    second.set(12);
    expect(value.value).toBe(11);
  });
});
