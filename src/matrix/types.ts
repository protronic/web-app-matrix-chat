import type {FileReference} from '../files/reference';
import type {ReplyModeSnapshot} from './mindroom';

/** A new message or invitation that may be worth a browser notification. Plain data. */
export type NotificationCandidate = {
  kind: 'message' | 'invite';
  roomId: string;
  /** '' when unknown: a neutral text is used. */
  roomName: string;
  /** '' for an invitation without a known event. */
  eventId: string;
  senderId: string;
  /** '' when unknown: the Matrix id is shown. */
  senderName: string;
  text?: string;
  file?: FileReference;
  own: boolean;
  counted: boolean;
};

/**
 * The state of the chat as the interface sees it. Plain data only: no object
 * of matrix-js-sdk leaves `src/matrix/`.
 */

export type ConnectionState =
  /** Not started, or stopped: there is no data. */
  | 'stopped'
  /** Started, the first answer of the homeserver is still missing. */
  | 'loading'
  /** Rooms and messages are up to date and kept so. */
  | 'ready'
  /** The homeserver does not answer; the client keeps trying. */
  | 'unreachable'
  /** The session is not valid any more; the user has to sign in again. */
  | 'signed-out';

/**
 * What an entry of the history is. The text kinds carry `text`; every other
 * kind is shown as a one-line hint and carries no content of the event.
 */
export type MessageKind =
  /** `m.text` and `m.notice`: `text` is the plain `body`. */
  | 'text'
  /** `m.emote` ("/me"): `text` is the plain `body`. */
  | 'emote'
  | 'image'
  | 'file'
  | 'audio'
  | 'video'
  | 'location'
  | 'sticker'
  | 'call'
  | 'poll'
  /** Encrypted message; the app can not read it (the server refuses encryption). */
  | 'encrypted'
  /** The message was removed (redacted). */
  | 'removed'
  /** A kind of message the app does not know. */
  | 'unknown'
  | 'member-joined'
  | 'member-left'
  /** `subjectName` was invited by the sender. */
  | 'member-invited'
  /** `subjectName` was removed from the room by the sender. */
  | 'member-removed'
  /** `subjectName` was banned by the sender. */
  | 'member-banned'
  | 'room-created'
  /** `text` is the new name of the room. */
  | 'room-renamed'
  | 'topic-changed';

export type MessageStatus =
  /** Shown at once (local echo), on its way to the homeserver. */
  | 'sending'
  | 'sent'
  /** Not sent; `retry` sends it again, `discard` removes it. */
  | 'failed';

/** State of an agent answer as MindRoom reports it in `io.mindroom.stream_status`. */
export type StreamStatus =
  | 'pending'
  | 'streaming'
  | 'approval_pending'
  | 'completed'
  | 'cancelled'
  | 'error';

export type MessageStream = {
  status: StreamStatus;
  /** Time of the latest edit, of the message itself if there is none (milliseconds). */
  updatedAt: number;
};

export type Message = {
  /** Id of the event. A message that is being sent has a temporary id, which changes once it is sent. */
  id: string;
  senderId: string;
  /** Display name of the sender, the Matrix id if there is none. */
  senderName: string;
  /** Milliseconds since the epoch. */
  timestamp: number;
  /** Sent by the signed-in user. */
  own: boolean;
  kind: MessageKind;
  /** Plain text, for the kinds that say so. Never HTML. */
  text?: string;
  /** The current content of an `m.text` or `m.notice` declares Matrix HTML formatting. */
  formatted?: true;
  /** Agent answer state reported by MindRoom, if the current content has a known one. */
  stream?: MessageStream;
  /** Normalized display name of the agent model, independent of the answer state. */
  model?: string;
  /** Valid OpenCloud file or folder reference carried by this text message. */
  file?: FileReference;
  /** Display name of the member a membership entry is about, if not the sender. */
  subjectName?: string;
  /** The text was edited after it was sent; streamed agent edits are not marked this way. */
  edited: boolean;
  status: MessageStatus;
};

export type RoomSummary = {
  id: string;
  name: string;
  /** Matrix address of the other person when `m.direct` marks this room as a DM. */
  directUserId?: string;
  /** The latest entry of the history, null if nothing to show has been loaded. */
  lastMessage: Message | null;
  /** Time of the latest activity (milliseconds), 0 if unknown; the list is sorted by it. */
  lastActivity: number;
  /** Unread messages as the homeserver counts them (notification count). */
  unreadCount: number;
};

export type Invite = {
  roomId: string;
  roomName: string;
  /** The invitation is to a space, not to a chat room. */
  isSpace: boolean;
  inviterId: string;
  inviterName: string;
};

/** History of the selected room. */
export type Timeline = {
  roomId: string;
  /** Oldest first. */
  messages: Message[];
  /** There are older messages that `loadOlder` or automatic backfill can fetch. */
  hasMore: boolean;
  /** Older messages are being fetched manually or automatically. */
  loadingMore: boolean;
  /** The opening is being filled automatically; the view stays at its end. */
  autoLoading: boolean;
  /** The invited DM peer has no Matrix account (profile answered 404 M_NOT_FOUND). */
  peerWithoutAccount: boolean;
  /** The signed-in user's power level allows sending `m.reaction` in this room. */
  canReact: boolean;
};

export type SpaceRoomMember = {
  userId: string;
  membership: 'join' | 'invite';
  powerLevel: number;
};

/** What the reconciliation needs to know about a room the user has joined. */
export type SpaceRoomSnapshot = {
  roomId: string;
  /** Content of `m.room.name`, not the computed display name; empty if there is none. */
  name: string;
  ownUserId: string;
  /** Infinite for a creator of a room with privileged-creator semantics (version 12+). */
  ownPowerLevel: number;
  /** Joined and invited members, including the own user, sorted by user id. */
  members: SpaceRoomMember[];
  /** Levels needed for each action, including the defaults of the Matrix spec. */
  required: {invite: number; kick: number; name: number; powerLevels: number};
  /** Present only when the caller explicitly requested the MindRoom setting. */
  replyMode?: ReplyModeSnapshot;
};

export type ChatState = {
  connection: ConnectionState;
  /** Joined chat rooms, latest activity first. Spaces are not among them. */
  rooms: RoomSummary[];
  invites: Invite[];
  /** History of the selected room, null if none is selected (or it is gone). */
  timeline: Timeline | null;
};

export const emptyChatState: ChatState = Object.freeze({
  connection: 'stopped',
  rooms: [],
  invites: [],
  timeline: null,
});
