import {readFileReference} from '../files/reference';
import type {NotificationCandidate} from '../matrix/types';
import type {Gettext} from '../ui/messageText';
import type {SyncNews, SyncTimelineEvent} from './syncCounts';

export type {NotificationCandidate} from '../matrix/types';

export type NotificationPermissionState = 'unsupported' | 'default' | 'denied' | 'granted';

export type NotificationSituation = {
  enabled: boolean;
  permission: NotificationPermissionState;
  windowFocused: boolean;
  documentVisible: boolean;
  openRoomId: string | null;
};

export type NotificationContent = {
  title: string;
  body: string;
  tag: string;
  silent: true;
  /** Room to open on click; null opens the view without a room (invitation). */
  roomId: string | null;
};

const maximumBodyLength = 120;
const textMessageTypes = new Set(['m.text', 'm.notice', 'm.emote']);

/** A stable, collision-free key shared by background and live sources. */
export function notificationKey(candidate: NotificationCandidate): string {
  if (candidate.kind === 'invite') return `invite:${JSON.stringify(candidate.roomId)}`;
  return `message:${JSON.stringify([candidate.roomId, candidate.eventId])}`;
}

/** Collapses untrusted text to one plain-text line and limits it to 120 characters. */
function notificationText(value: string): string {
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maximumBodyLength) return normalized;
  let end = maximumBodyLength - 1;
  const last = normalized.charCodeAt(end - 1);
  const next = normalized.charCodeAt(end);
  if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
    end--;
  }
  return `${normalized.slice(0, end)}…`;
}

function present(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function messageBody(candidate: NotificationCandidate, $gettext: Gettext): string {
  const file = candidate.file;
  if (
    file &&
    present(file.name) &&
    (file.kind === 'file' || file.kind === 'folder')
  ) {
    const label =
      file.kind === 'folder'
        ? $gettext('Folder: %{name}', {name: file.name})
        : $gettext('File: %{name}', {name: file.name});
    const sender = present(candidate.senderName)
      ? candidate.senderName
      : candidate.senderId;
    return present(sender)
      ? $gettext('%{sender}: %{text}', {sender, text: label})
      : label;
  }

  if (!present(candidate.text)) return $gettext('New message');
  const sender = present(candidate.senderName) ? candidate.senderName : candidate.senderId;
  return present(sender)
    ? $gettext('%{sender}: %{text}', {sender, text: candidate.text})
    : candidate.text;
}

type NotificationSuppression = 'ineligible' | 'open-room' | null;

function suppressionReason(
  candidate: NotificationCandidate,
  situation: NotificationSituation,
): NotificationSuppression {
  if (
    !candidate ||
    !situation.enabled ||
    situation.permission !== 'granted' ||
    candidate.own ||
    !candidate.counted
  ) {
    return 'ineligible';
  }

  const foreground = situation.windowFocused && situation.documentVisible;
  const openRoom =
    candidate.kind === 'message' && situation.openRoomId === candidate.roomId;
  if (foreground && openRoom) return 'open-room';
  if (candidate.kind !== 'message' && candidate.kind !== 'invite') return 'ineligible';
  return null;
}

/**
 * True only when an otherwise eligible message is suppressed because this
 * foreground tab already shows its room. The caller claims its key without
 * displaying anything, so another tab does not announce the same event.
 */
export function shouldClaimOpenRoomSuppression(
  candidate: NotificationCandidate,
  situation: NotificationSituation,
): boolean {
  try {
    return suppressionReason(candidate, situation) === 'open-room';
  } catch {
    return false;
  }
}

/**
 * Decides whether one candidate merits a browser notification and builds only
 * plain-text content. Message contents are never interpreted as HTML.
 */
export function decideNotification(
  candidate: NotificationCandidate,
  situation: NotificationSituation,
  $gettext: Gettext,
): NotificationContent | null {
  try {
    if (suppressionReason(candidate, situation) !== null) return null;

    const title = present(candidate.roomName) ? candidate.roomName : $gettext('Chat');
    const tag = notificationKey(candidate);
    if (candidate.kind === 'invite') {
      const name = present(candidate.senderName) ? candidate.senderName : candidate.senderId;
      const body = present(name)
        ? $gettext('%{name} invited you to a conversation', {name})
        : $gettext('You were invited to a conversation');
      return {
        title,
        body: notificationText(body),
        tag,
        silent: true,
        roomId: null,
      };
    }

    return {
      title,
      body: notificationText(messageBody(candidate, $gettext)),
      tag,
      silent: true,
      roomId: candidate.roomId,
    };
  } catch {
    return null;
  }
}

function object(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function messageCandidate(
  room: {roomId: string; roomName?: string},
  event: SyncTimelineEvent,
): NotificationCandidate | null {
  if (
    event.type !== 'm.room.message' ||
    typeof event.event_id !== 'string' ||
    event.event_id === '' ||
    typeof event.sender !== 'string' ||
    event.sender === ''
  ) {
    return null;
  }

  const content = object(event.content);
  const msgtype = content?.msgtype;
  const body = content?.body;
  const file = readFileReference(content);
  return {
    kind: 'message',
    roomId: room.roomId,
    roomName: typeof room.roomName === 'string' ? room.roomName : '',
    eventId: event.event_id,
    senderId: event.sender,
    senderName: typeof event.senderName === 'string' ? event.senderName : '',
    ...(typeof msgtype === 'string' &&
    textMessageTypes.has(msgtype) &&
    typeof body === 'string'
      ? {text: body}
      : {}),
    ...(file ? {file} : {}),
    own: false,
    counted: true,
  };
}

/** Converts validated sync news into candidates, newest `n` foreign messages per room. */
export function candidatesFromNews(news: SyncNews, ownUserId: string): NotificationCandidate[] {
  const result: NotificationCandidate[] = [];
  try {
    for (const room of Array.isArray(news?.rooms) ? news.rooms : []) {
      if (
        !room ||
        room.type !== 'room' ||
        typeof room.roomId !== 'string' ||
        room.roomId === '' ||
        !Number.isSafeInteger(room.previousUnreadCount) ||
        room.previousUnreadCount < 0 ||
        !Number.isSafeInteger(room.unreadCount) ||
        room.unreadCount < 0
      ) {
        continue;
      }
      const increase = room.unreadCount - room.previousUnreadCount;
      if (!Number.isSafeInteger(increase) || increase <= 0) continue;

      const candidates = (Array.isArray(room.events) ? room.events : [])
        .filter(
          (event) =>
            event &&
            event.type === 'm.room.message' &&
            event.sender !== ownUserId,
        )
        .map((event) => messageCandidate(room, event))
        .filter((candidate) => candidate !== null);
      for (const candidate of candidates.slice(-increase)) result.push(candidate);
    }

    for (const invite of Array.isArray(news?.invites) ? news.invites : []) {
      if (
        !invite ||
        invite.type !== 'invite' ||
        typeof invite.roomId !== 'string' ||
        invite.roomId === '' ||
        typeof invite.inviterId !== 'string'
      ) {
        continue;
      }
      result.push({
        kind: 'invite',
        roomId: invite.roomId,
        roomName: typeof invite.roomName === 'string' ? invite.roomName : '',
        eventId: '',
        senderId: invite.inviterId,
        senderName: typeof invite.inviterName === 'string' ? invite.inviterName : '',
        own: false,
        counted: true,
      });
    }
  } catch {
    // Untrusted or hostile input must not escape into the notification caller.
  }
  return result;
}
