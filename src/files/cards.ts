import type {Message} from '../matrix/types';
import {splitLinks} from '../ui/links';
import {recognizePermanentLink} from './permalink';
import {fileReferenceText, type FileReferenceKind} from './reference';

export type FileCardSpec = {id: string; name?: string; kind?: FileReferenceKind};
export type MessageCards = {text: string; cards: FileCardSpec[]};

export const MAX_CARDS_PER_MESSAGE = 3;

/** Extracts file cards without ever opening an address supplied by a message. */
export function messageCards(message: Message, baseUrl: string | undefined): MessageCards {
  try {
    const text = message.text ?? '';
    if (message.kind !== 'text' || !baseUrl) return {text, cards: []};

    const reference = message.file;
    if (reference) {
      return {
        text: fileReferenceText(text, reference, baseUrl),
        cards: [{id: reference.id, name: reference.name, kind: reference.kind}],
      };
    }

    const cards: FileCardSpec[] = [];
    const seen = new Set<string>();
    for (const part of splitLinks(text)) {
      if (part.type !== 'link') continue;
      const id = recognizePermanentLink(baseUrl, part.href);
      if (id === null || seen.has(id)) continue;
      seen.add(id);
      cards.push({id});
      if (cards.length === MAX_CARDS_PER_MESSAGE) break;
    }
    return {text, cards};
  } catch {
    return {text: '', cards: []};
  }
}
