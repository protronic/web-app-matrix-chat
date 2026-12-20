import {fileReferenceText} from '../files/reference';
import type {Message, MessageKind} from '../matrix/types';
import {markdownPlainText} from './markdown';

/** `$gettext` of vue3-gettext: translates and fills in `%{name}` placeholders. */
export type Gettext = (msgid: string, parameters?: Record<string, string>) => string;

/** Kinds that show their text. Every other kind shows as a one-line hint. */
export function isTextKind(kind: MessageKind): kind is 'text' | 'emote' {
  return kind === 'text' || kind === 'emote';
}

const elementKinds = new Set<MessageKind>([
  'image',
  'file',
  'audio',
  'video',
  'location',
  'sticker',
  'call',
  'poll',
  'encrypted',
  'unknown',
]);

/** Kinds with content the app does not show; Element Web does. */
export function isShownInElement(kind: MessageKind): boolean {
  return elementKinds.has(kind);
}

const eventKinds = new Set<MessageKind>([
  'member-joined',
  'member-left',
  'member-invited',
  'member-removed',
  'member-banned',
  'room-created',
  'room-renamed',
  'topic-changed',
]);

/** Kinds that tell what happened in the room (members, name, topic) and are no messages of somebody. */
export function isRoomEvent(kind: MessageKind): boolean {
  return eventKinds.has(kind);
}

const unchangedText = (text: string): string => text;

/** Text of a text message, optionally projecting only its user-authored part. */
function textMessageHint(
  message: Message,
  $gettext: Gettext,
  baseUrl?: string,
  project: (text: string) => string = unchangedText,
): string {
  const reference = message.file;
  if (!reference) return project(message.text ?? '');

  const name = reference.name;
  const label =
    reference.kind === 'folder'
      ? $gettext('Folder: %{name}', {name})
      : $gettext('File: %{name}', {name});
  if (!baseUrl) return label;

  const body = message.text ?? '';
  const userText = fileReferenceText(body, reference, baseUrl);
  // An unchanged body means that the name/link suffix did not match. Do not
  // repeat an untrusted body (and especially not a foreign link) in a preview.
  if (userText === '' || userText === body) return label;
  const projected = project(userText);
  return projected === '' ? label : `${projected} – ${label}`;
}

/**
 * The one line that stands for a message that is not shown as text. The result
 * is plain text and is put out as such; names are never HTML.
 */
export function hintText(message: Message, $gettext: Gettext, baseUrl?: string): string {
  const sender = message.senderName;
  const subject = message.subjectName ?? '';
  switch (message.kind) {
    case 'text':
      return textMessageHint(message, $gettext, baseUrl);
    case 'emote':
      return `* ${sender} ${message.text ?? ''}`;
    case 'image':
      return $gettext('Image – not shown here');
    case 'file':
      return $gettext('File – not shown here');
    case 'audio':
      return $gettext('Audio message – not shown here');
    case 'video':
      return $gettext('Video – not shown here');
    case 'location':
      return $gettext('Location – not shown here');
    case 'sticker':
      return $gettext('Sticker – not shown here');
    case 'call':
      return $gettext('Call – calls are possible in Element only');
    case 'poll':
      return $gettext('Poll – not shown here');
    case 'encrypted':
      return $gettext('Encrypted message – it can not be read here');
    case 'removed':
      return $gettext('Message removed');
    case 'member-joined':
      return $gettext('%{sender} joined the room', {sender});
    case 'member-left':
      return $gettext('%{sender} left the room', {sender});
    case 'member-invited':
      return $gettext('%{sender} invited %{subject}', {sender, subject});
    case 'member-removed':
      return $gettext('%{sender} removed %{subject} from the room', {sender, subject});
    case 'member-banned':
      return $gettext('%{sender} banned %{subject} from the room', {sender, subject});
    case 'room-created':
      return $gettext('%{sender} created the room', {sender});
    case 'room-renamed':
      return message.text
        ? $gettext('%{sender} named the room "%{name}"', {sender, name: message.text})
        : $gettext('%{sender} removed the name of the room', {sender});
    case 'topic-changed':
      return $gettext('%{sender} changed the topic of the room', {sender});
    default:
      return $gettext('Unsupported message');
  }
}

/** One line for the room list: who said what last. Line breaks become spaces. */
export function previewText(message: Message, $gettext: Gettext, baseUrl?: string): string {
  // Only declared formatted text opts in to Markdown. The helper retains the
  // checked file label and body validation, and projects only recovered user
  // text. A rejected tree deliberately falls back to the original plain text.
  const projected =
    message.kind === 'text' && message.formatted === true
      ? textMessageHint(message, $gettext, baseUrl, (text) => markdownPlainText(text) ?? text)
      : hintText(message, $gettext, baseUrl);
  const text = projected.replace(/\s+/g, ' ').trim();
  if (message.kind === 'emote' || isRoomEvent(message.kind)) return text;
  if (message.own) return $gettext('You: %{text}', {text});
  return $gettext('%{sender}: %{text}', {sender: message.senderName, text});
}
