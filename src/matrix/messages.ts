import {readFileReference, type FileReference} from '../files/reference';
import type {MessageKind} from './types';

/** What the history needs of a Matrix event, without objects of the SDK. */
export type RawEvent = {
  type: string;
  /** Current content: of the latest edit if there is one, empty if redacted. */
  content: Record<string, unknown>;
  /** Content this state event replaced, if any. */
  prevContent?: Record<string, unknown>;
  sender: string;
  /** Set for state events. */
  stateKey?: string;
  redacted: boolean;
  /** `rel_type` of `m.relates_to`, for example `m.replace` for an edit. */
  relationType?: string;
};

export type EventDescription = {
  kind: MessageKind;
  /** Plain text; never taken from `formatted_body`. */
  text?: string;
  /** Valid OpenCloud file reference in an `m.text` or `m.notice`, if present. */
  file?: FileReference;
  /** Matrix id of the member a membership entry is about, if not the sender. */
  subjectId?: string;
};

const messageKinds: Record<string, MessageKind> = {
  'm.text': 'text',
  'm.notice': 'text',
  'm.emote': 'emote',
  'm.image': 'image',
  'm.file': 'file',
  'm.audio': 'audio',
  'm.video': 'video',
  'm.location': 'location',
};

/** Event types that show as a hint of this kind, whatever their content. */
const hintKinds: Record<string, MessageKind> = {
  'm.sticker': 'sticker',
  'm.room.encrypted': 'encrypted',
  'm.call.invite': 'call',
  // Ringing of a MatrixRTC call (Element Call), stable and unstable name.
  'm.rtc.notification': 'call',
  'org.matrix.msc4075.rtc.notification': 'call',
  'm.poll.start': 'poll',
  'org.matrix.msc3381.poll.start': 'poll',
  'm.room.create': 'room-created',
  'm.room.topic': 'topic-changed',
};

/** Types whose redacted events still show, as "message removed". */
const removable = new Set([
  'm.room.message',
  'm.sticker',
  'm.room.encrypted',
  'm.poll.start',
  'org.matrix.msc3381.poll.start',
]);

const text = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

function describeMembership(event: RawEvent): EventDescription | null {
  const membership = text(event.content.membership);
  const previous = text(event.prevContent?.membership);
  const subject = event.stateKey !== event.sender ? {subjectId: event.stateKey} : {};
  switch (membership) {
    case 'join':
      // Joined before: only the name or the picture changed.
      return previous === 'join' ? null : {kind: 'member-joined'};
    case 'invite':
      return {kind: 'member-invited', ...subject};
    case 'leave':
      if (event.stateKey === event.sender) return {kind: 'member-left'};
      return {kind: 'member-removed', ...subject};
    case 'ban':
      return {kind: 'member-banned', ...subject};
    default:
      return null;
  }
}

/**
 * How an event shows in the history, null if it does not show at all
 * (reactions, edits themselves, technical state events, …).
 */
export function describeEvent(event: RawEvent): EventDescription | null {
  // An edit shows through the message it replaces.
  if (event.relationType === 'm.replace') return null;
  if (event.redacted && removable.has(event.type)) return {kind: 'removed'};

  if (event.type === 'm.room.message') {
    const msgtype = text(event.content.msgtype);
    const kind = messageKinds[msgtype ?? ''] ?? 'unknown';
    if (kind !== 'text' && kind !== 'emote') return {kind};
    const body = text(event.content.body);
    if (body === undefined) return {kind: 'unknown'};
    const file =
      msgtype === 'm.text' || msgtype === 'm.notice'
        ? readFileReference(event.content)
        : null;
    return {kind, text: body, ...(file ? {file} : {})};
  }
  if (event.type === 'm.room.member' && event.stateKey !== undefined) {
    return describeMembership(event);
  }
  if (event.type === 'm.room.name' && event.stateKey !== undefined) {
    return {kind: 'room-renamed', text: text(event.content.name) ?? ''};
  }
  const kind = hintKinds[event.type];
  return kind ? {kind} : null;
}
