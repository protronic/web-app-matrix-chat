import {describe, expect, it} from 'vitest';
import {MAX_CARDS_PER_MESSAGE, messageCards} from '../../src/files/cards';
import {permanentLink} from '../../src/files/permalink';
import type {FileReference} from '../../src/files/reference';
import type {Message, MessageKind} from '../../src/matrix/types';
import {MARKDOWN_MAX_LENGTH} from '../../src/ui/markdown';

const base = 'https://cloud.example.org';
const reference: FileReference = {
  id: 'storage$space!report',
  name: 'Report.pdf',
  kind: 'file',
};

function message(kind: MessageKind = 'text', extra: Partial<Message> = {}): Message {
  return {
    id: '$message',
    senderId: '@alice:example.org',
    senderName: 'Alice',
    timestamp: 0,
    own: false,
    kind,
    edited: false,
    status: 'sent',
    ...extra,
  };
}

describe('file cards from a checked message field', () => {
  it('builds one card and removes the name and link from the text', () => {
    const body = `${reference.name}\n${permanentLink(base, reference.id)}`;
    expect(messageCards(message('text', {text: body, file: reference}), base)).toEqual({
      text: '',
      cards: [reference],
    });
  });

  it('keeps only the user text before a matching name and link', () => {
    const suffix = `${reference.name}\n${permanentLink(base, reference.id)}`;
    const folder: FileReference = {id: 'storage$space', name: 'Documents', kind: 'folder'};
    expect(
      messageCards(message('text', {text: `Please review\n${suffix}`, file: reference}), base),
    ).toEqual({text: 'Please review', cards: [reference]});
    expect(
      messageCards(
        message('text', {
          text: `Open this\n${folder.name}\n${permanentLink(base, folder.id)}`,
          file: folder,
        }),
        base,
      ),
    ).toEqual({text: 'Open this', cards: [folder]});
  });

  it('does not trust a body that does not match the field or add its links as cards', () => {
    const otherId = 'storage$space!other';
    const body = `${reference.name}\n${permanentLink(base, otherId)}`;
    const result = messageCards(message('text', {text: body, file: reference}), base);
    expect(result).toEqual({text: body, cards: [reference]});
    expect(result.cards).toHaveLength(1);
    expect(result.cards[0]?.id).toBe(reference.id);

    const foreign = `Report.pdf\nhttps://evil.example.org/f/${otherId}`;
    expect(messageCards(message('text', {text: foreign, file: reference}), base)).toEqual({
      text: foreign,
      cards: [reference],
    });
  });
});

describe('file cards from permanent links', () => {
  it('builds id-only cards and leaves the text unchanged', () => {
    const first = 'storage$space!one';
    const second = 'storage$space!two';
    const text = `See ${permanentLink(base, first)} and ${permanentLink(base, second)}`;
    expect(messageCards(message('text', {text}), base)).toEqual({
      text,
      cards: [{id: first}, {id: second}],
    });
  });

  it('ignores foreign addresses and non-text messages', () => {
    const text = `See https://evil.example.org/f/${reference.id}`;
    expect(messageCards(message('text', {text}), base)).toEqual({text, cards: []});
    expect(messageCards(message('emote', {text: permanentLink(base, reference.id)}), base)).toEqual({
      text: permanentLink(base, reference.id),
      cards: [],
    });
  });

  it('deduplicates an id and enforces the card limit', () => {
    const link = permanentLink(base, reference.id);
    expect(messageCards(message('text', {text: `${link} ${link}?download=1`}), base).cards).toEqual([
      {id: reference.id},
    ]);

    const ids = Array.from({length: MAX_CARDS_PER_MESSAGE + 2}, (_, index) => `storage$space!${index}`);
    const text = ids.map((id) => permanentLink(base, id)).join(' ');
    expect(messageCards(message('text', {text}), base).cards).toEqual(
      ids.slice(0, MAX_CARDS_PER_MESSAGE).map((id) => ({id})),
    );
  });

  it('builds no cards without a base address and preserves the previous text', () => {
    const body = `Please review\n${reference.name}\n${permanentLink(base, reference.id)}`;
    for (const baseUrl of [undefined, '']) {
      expect(messageCards(message('text', {text: body, file: reference}), baseUrl)).toEqual({
        text: body,
        cards: [],
      });
      expect(messageCards(message('text', {text: permanentLink(base, reference.id)}), baseUrl)).toEqual({
        text: permanentLink(base, reference.id),
        cards: [],
      });
    }
  });

  it('uses Markdown links but not addresses in code blocks or raw HTML', () => {
    const first = 'storage$space!one';
    const second = 'storage$space!two';
    const firstLink = permanentLink(base, first);
    const secondLink = permanentLink(base, second);
    const text = [
      `[Report](${firstLink})`,
      '',
      '```text',
      secondLink,
      '```',
      '',
      secondLink,
      '',
      `<a href="${permanentLink(base, 'storage$space!raw')}">raw</a>`,
    ].join('\n');
    expect(messageCards(message('text', {text, formatted: true}), base)).toEqual({
      text,
      cards: [{id: first}, {id: second}],
    });
  });

  it('keeps the plain-text card fallback when Markdown exceeds its safety limit', () => {
    const id = 'storage$space!long';
    const text = `${'x'.repeat(MARKDOWN_MAX_LENGTH + 1)} ${permanentLink(base, id)}`;
    expect(messageCards(message('text', {text, formatted: true}), base)).toEqual({
      text,
      cards: [{id}],
    });
  });

  it('never throws for malformed runtime input', () => {
    expect(messageCards(null as unknown as Message, base)).toEqual({text: '', cards: []});
    expect(() => messageCards(message(), 'https://[invalid')).not.toThrow();
  });
});
