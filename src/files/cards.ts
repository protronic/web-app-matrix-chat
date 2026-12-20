import type {Message} from '../matrix/types';
import {splitLinks} from '../ui/links';
import {markdownLinks, parseMarkdown, type MarkdownBlock} from '../ui/markdown';
import {recognizePermanentLink} from './permalink';
import {fileReferenceText, type FileReferenceKind} from './reference';

export type FileCardSpec = {id: string; name?: string; kind?: FileReferenceKind};
export type MessageCards = {text: string; cards: FileCardSpec[]};

export const MAX_CARDS_PER_MESSAGE = 3;

/**
 * Extracts file cards without ever opening an address supplied by a message.
 * A caller which already parsed the body can pass that tree (null means that
 * parsing was rejected); undefined lets this function do the parsing itself.
 */
export function messageCards(
  message: Message,
  baseUrl: string | undefined,
  parsedMarkdown?: MarkdownBlock[] | null,
): MessageCards {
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

    // Markdown links are already checked HTTP(S) targets. Code blocks and raw
    // HTML deliberately contribute none; if parsing was rejected, the old plain
    // text behaviour is the safe fallback.
    let targets: string[];
    if (message.formatted === true) {
      const blocks = parsedMarkdown === undefined ? parseMarkdown(text) : parsedMarkdown;
      targets =
        blocks === null
          ? splitLinks(text).flatMap((part) => (part.type === 'link' ? [part.href] : []))
          : markdownLinks(blocks);
    } else {
      targets = splitLinks(text).flatMap((part) => (part.type === 'link' ? [part.href] : []));
    }

    const cards: FileCardSpec[] = [];
    const seen = new Set<string>();
    for (const href of targets) {
      const id = recognizePermanentLink(baseUrl, href);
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
