import type {
  EventType,
  MatrixClient,
  MatrixEvent,
  Room,
  RoomNameState,
  StateEvents,
} from 'matrix-js-sdk/lib/matrix.js';
import type {RoomPowerLevelsEventContent} from 'matrix-js-sdk/lib/@types/state_events.js';
import type {FetchLike} from '../auth/oidc';
import {fileReferenceContent, type FileReference} from '../files/reference';
import {type AccessTokenSource, createAuthorizedFetch} from './authFetch';
import {findDirectRoom, localpart} from './direct';
import {
  replyModeContents,
  replyModeStateKey,
  roomSettingsEventType,
  type ReplyMode,
} from './mindroom';
import {describeEvent, STOP_REACTION_KEY} from './messages';
import {formatRoomMemberNames} from './roomName';
import {createStore, type ReadableStore} from './store';
import {
  type ChatState,
  type ConnectionState,
  emptyChatState,
  type Invite,
  type Message,
  type MessageStatus,
  type NotificationCandidate,
  type RoomSummary,
  type SpaceRoomMember,
  type SpaceRoomSnapshot,
  type Timeline,
} from './types';

export type MatrixSdk = typeof import('./sdk');

export type ChatClientOptions = {
  homeserverUrl: string;
  /** Base address of OpenCloud Web, used to build permanent file links. */
  openCloudUrl: string;
  /** Matrix user id and device id of the session. */
  userId: string;
  deviceId: string;
  /** Access token of the session, renewed when needed (`createTokenSource`). */
  accessToken: AccessTokenSource;
  fetch: FetchLike;
  /** Called once when the homeserver does not accept the session any more. */
  onSignedOut?: () => void;
  /** New live messages and invitations; callback failures are isolated from the client. */
  onNotification?: (candidate: NotificationCandidate) => void;
  /** Loads matrix-js-sdk; the dynamic import of `./sdk` by default. */
  loadSdk?: () => Promise<MatrixSdk>;
  /** Messages per room in the first answer of the homeserver. */
  initialSyncLimit?: number;
  /** Messages fetched by one `loadOlder` or automatic backfill round. */
  pageSize?: number;
  /** Name for a room without a name or other joined/invited members. */
  emptyRoomName?: string;
};

/**
 * The chat of one session. The interface reads `state` and calls the
 * functions; what they do shows up in the state.
 */
export type ChatClient = {
  state: ReadableStore<ChatState>;
  /** Selects the room whose history `state.timeline` holds; null for none. */
  selectRoom(roomId: string | null): void;
  /** Reuses or creates a DM and resolves with its room id once it is in `state.rooms`. */
  openDirect(userId: string): Promise<string | null>;
  /** Room id behind an alias; null only for a 404 M_NOT_FOUND answer. */
  resolveAlias(alias: string): Promise<string | null>;
  /** Membership of the signed-in user as the last sync reported it. */
  ownMembership(roomId: string): 'join' | 'invite' | null;
  /** Creates a space room and resolves with its id once it is in `state.rooms`. */
  createSpaceRoom(options: {
    aliasName: string;
    name: string;
    invite: string[];
    moderators: string[];
    /** Adds the corresponding MindRoom setting to `initial_state`. */
    replyMode?: ReplyMode | null;
  }): Promise<string>;
  /**
   * Members, levels and raw name of a joined room; null if the user has not joined it.
   * The MindRoom reply mode is read only when explicitly requested.
   */
  roomSnapshot(roomId: string, includeReplyMode?: boolean): Promise<SpaceRoomSnapshot | null>;
  inviteMember(roomId: string, userId: string): Promise<void>;
  /** Kicks a member or withdraws an invitation. */
  removeMember(roomId: string, userId: string): Promise<void>;
  /** Changes only these user entries; level 0 removes an entry. */
  setMemberLevels(roomId: string, levels: Record<string, number>): Promise<void>;
  setRoomName(roomId: string, name: string): Promise<void>;
  /** Sets MindRoom's room setting to the exact content of the requested mode. */
  setReplyMode(roomId: string, mode: ReplyMode): Promise<void>;
  /** Fetches older messages of the selected room. Never rejects. */
  loadOlder(): Promise<void>;
  /** Sends a text message to the selected room; it shows at once as `sending`. */
  sendText(text: string): void;
  /**
   * Sends a file reference to any joined room and resolves once the homeserver
   * has accepted it. The local echo supports `retry` and `discard` when its room
   * is selected. The promise settles with the first attempt only: a later
   * successful retry does not turn an earlier rejection into a resolution.
   */
  sendFileReference(roomId: string, reference: FileReference, text?: string): Promise<void>;
  /**
   * Asks the agent to stop the answer in this message of the selected room: sends one
   * 🛑 reaction (`m.reaction`, `m.annotation`). Resolves once the homeserver accepted it.
   * A second call for the same message while one is on its way or after it succeeded
   * sends nothing and resolves; after a failure it can be tried again.
   */
  cancelResponse(messageId: string): Promise<void>;
  /** Sends a `failed` message of the selected room again. */
  retry(messageId: string): void;
  /** Removes a `failed` message of the selected room. */
  discard(messageId: string): void;
  /** Marks the selected room as read up to its latest message. */
  markRead(): void;
  /**
   * Joins the room of an invitation and briefly waits for its synced state;
   * false if the homeserver refused or the client stopped.
   */
  acceptInvite(roomId: string): Promise<boolean>;
  /** Declines an invitation; false if the homeserver refused. */
  declineInvite(roomId: string): Promise<boolean>;
  /** Asks the homeserver again at once instead of waiting for the next attempt (`unreachable`). */
  reconnect(): void;
  /** Stops the client and empties the state. Nothing can be started again on this object. */
  stop(): void;
};

/** The SDK is created with this instead of the access token, see `createAuthorizedFetch`. */
const tokenPlaceholder = 'managed-by-the-session';

const loadSdk = (): Promise<MatrixSdk> => import('./sdk');
const directEventType = 'm.direct' as EventType.Direct;
const roomCreateEventType = 'm.room.create' as EventType.RoomCreate;
const roomNameEventType = 'm.room.name' as EventType.RoomName;
const roomPowerLevelsEventType = 'm.room.power_levels' as EventType.RoomPowerLevels;
/** Room versions before MSC4289 do not give their creators infinite power. */
const preHydraRoomVersions = new Set(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11']);
/**
 * Tuwunel replaces a complete top-level `events` map from the override. Keep
 * its protective defaults and set the levels space moderators need.
 */
const spaceRoomEventLevels: Record<string, number> = {
  'm.room.name': 50,
  'm.room.power_levels': 50,
  'm.room.server_acl': 100,
  'm.room.encryption': 100,
  'm.room.history_visibility': 100,
  'm.room.tombstone': 150,
  'org.matrix.msc3381.poll.response': 0,
  'm.poll.response': 0,
};
/** A broken or unexpectedly talkative server can not keep an opening busy forever. */
const maxAutoBackfillRounds = 50;

/** Filters untrusted account data to the shape specified for `m.direct`. */
function asDirectMap(content: unknown): Record<string, string[]> {
  if (typeof content !== 'object' || content === null || Array.isArray(content)) return {};
  const entries: Array<[string, string[]]> = [];
  for (const [userId, roomIds] of Object.entries(content)) {
    if (!Array.isArray(roomIds)) continue;
    entries.push([
      userId,
      roomIds.filter((roomId): roomId is string => typeof roomId === 'string'),
    ]);
  }
  return Object.fromEntries(entries);
}

function isMatrixUserId(userId: string): boolean {
  if (!/^@[^:\s]+:[^\s]+$/.test(userId)) return false;
  return new TextEncoder().encode(userId).length <= 255;
}

/** The SDK error is inspected structurally so this module needs no runtime SDK import. */
function matrixErrorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null;
  const candidate = error as {errcode?: unknown; data?: {errcode?: unknown}};
  if (typeof candidate.errcode === 'string') return candidate.errcode;
  return typeof candidate.data?.errcode === 'string' ? candidate.data.errcode : null;
}

function isMatrixError(error: unknown, httpStatus: number, errcode: string): boolean {
  if (typeof error !== 'object' || error === null) return false;
  return (
    (error as {httpStatus?: unknown}).httpStatus === httpStatus &&
    matrixErrorCode(error) === errcode
  );
}

function isMissingProfile(error: unknown): boolean {
  return isMatrixError(error, 404, 'M_NOT_FOUND');
}

/**
 * Keeps useful structured codes without retaining an SDK error's URL, headers,
 * event or server-provided message. None of those is needed by the interface.
 */
function safeMatrixError(error: unknown, message: string): Error {
  const safe = new Error(message) as Error & {errcode?: string; httpStatus?: number};
  const errcode = matrixErrorCode(error);
  if (errcode) safe.errcode = errcode;
  if (typeof error === 'object' && error !== null) {
    const status = (error as {httpStatus?: unknown}).httpStatus;
    if (typeof status === 'number') safe.httpStatus = status;
  }
  return safe;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function integerOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : fallback;
}

type SnapshotPowerLevels = {
  content: Record<string, unknown>;
  hasEvent: boolean;
  creators: Set<string>;
  privilegedCreators: boolean;
};

/** Reads creators and power levels from state, independently of SDK member caches. */
function snapshotPowerLevels(room: Room): SnapshotPowerLevels {
  const create = room.currentState.getStateEvents(roomCreateEventType, '');
  const createContent = asRecord(create?.getContent());
  const powerLevels = room.currentState.getStateEvents(roomPowerLevelsEventType, '');
  const privilegedCreators = !preHydraRoomVersions.has(room.getVersion());
  const creators = new Set<string>();
  const sender = create?.getSender();
  if (sender) creators.add(sender);
  if (!privilegedCreators && typeof createContent.creator === 'string') {
    creators.add(createContent.creator);
  }
  if (privilegedCreators && Array.isArray(createContent.additional_creators)) {
    for (const userId of createContent.additional_creators) {
      if (typeof userId === 'string') creators.add(userId);
    }
  }
  return {
    content: asRecord(powerLevels?.getContent()),
    hasEvent: powerLevels !== null,
    creators,
    privilegedCreators,
  };
}

function snapshotPowerLevel(powerLevels: SnapshotPowerLevels, userId: string): number {
  if (powerLevels.privilegedCreators && powerLevels.creators.has(userId)) return Infinity;
  // Before version 12, the creator has level 100 only while no power-levels
  // event exists. An existing event uses its users map and users_default.
  if (!powerLevels.hasEvent && powerLevels.creators.has(userId)) return 100;
  const users = asRecord(powerLevels.content.users);
  const own = users[userId];
  if (typeof own === 'number' && Number.isSafeInteger(own)) return own;
  return integerOr(powerLevels.content.users_default, 0);
}

/** Timeline events use events_default, not the higher state_default. */
function snapshotCanReact(room: Room, userId: string): boolean {
  const powerLevels = snapshotPowerLevels(room);
  const events = asRecord(powerLevels.content.events);
  const required = integerOr(
    events['m.reaction'],
    integerOr(powerLevels.content.events_default, 0),
  );
  return snapshotPowerLevel(powerLevels, userId) >= required;
}

type ProfileResult = {
  status: 'available' | 'missing' | 'unknown';
  displayName?: string;
};

type AutoBackfill = {
  selection: number;
  roomId: string;
  started: boolean;
  running: boolean;
};

/**
 * Starts the Matrix client for a session and keeps the state up to date until
 * `stop`. matrix-js-sdk is loaded here, on first use. Nothing is persisted:
 * the SDK keeps rooms and messages in memory only, so nothing of a previous
 * user can be left behind. There is no encryption (the server refuses it), the
 * crypto part of the SDK is never initialised.
 */
export function startChatClient(options: ChatClientOptions): ChatClient {
  const store = createStore<ChatState>({...emptyChatState, connection: 'loading'});
  const initialSyncLimit = options.initialSyncLimit ?? 20;
  const pageSize = options.pageSize ?? 30;

  let sdk: MatrixSdk | null = null;
  let client: MatrixClient | null = null;
  let stopped = false;
  let connection: ConnectionState = 'loading';
  let selectedRoomId: string | null = null;
  let selectionVersion = 0;
  let refreshQueued = false;
  /** The owner token prevents an old request from clearing a newer one. */
  const loadingOlder = new Map<string, symbol>();
  /** Room object and membership as they were after the last completed sync. */
  const syncedRooms = new Map<string, {room: Room; membership: string}>();
  /** Only join/invite memberships reported by the last completed sync. */
  const syncedMemberships = new Map<string, 'join' | 'invite'>();
  /** The one automatic backfill allowed for the current selection. */
  let autoBackfill: AutoBackfill | null = null;
  /** Normalized SDK names, used only when lazy loading left no member names. */
  const normalizedRoomNames = new WeakMap<Room, {name: string; fromSdkNames: boolean}>();
  /** At most one invited-member load for each SDK room object, including a failed one. */
  const invitedMemberLoads = new WeakSet<Room>();
  const directOpenings = new Map<string, Promise<string | null>>();
  const profileChecks = new Map<string, Promise<ProfileResult>>();
  const profileResults = new Map<string, ProfileResult>();
  /** Last event with a read request started in each room, including failed requests. */
  const readMarkersSent = new Map<string, string>();
  /** Stop reactions which are in flight or were accepted; failures are removed. */
  const stopReactions = new Set<string>();
  /**
   * False until the first complete answer, and while a reconnect or a limited
   * timeline makes it unsafe to distinguish new events from old ones.
   */
  let notificationsReady = false;
  /** Every timeline object is considered once, including initial/backfilled ones. */
  const seenTimelineEvents = new WeakSet<MatrixEvent>();
  /** Room ids with an invitation known after the first complete answer. */
  const knownInvites = new Set<string>();
  let invitesInitialized = false;

  /** Ends everything and leaves an empty state with this connection state. */
  function shutDown(finalState: 'stopped' | 'signed-out'): void {
    if (stopped) return;
    stopped = true;
    connection = finalState;
    notificationsReady = false;
    autoBackfill = null;
    syncedRooms.clear();
    syncedMemberships.clear();
    knownInvites.clear();
    loadingOlder.clear();
    readMarkersSent.clear();
    stopReactions.clear();
    const running = client;
    client = null;
    if (running) {
      running.stopClient();
      running.removeAllListeners();
      void running.store.deleteAllData();
    }
    store.set({...emptyChatState, connection});
  }

  function signedOut(): void {
    if (stopped) return;
    shutDown('signed-out');
    options.onSignedOut?.();
  }

  function runningClient(): MatrixClient {
    if (stopped) throw new Error('The Matrix client is stopped');
    if (!client) throw new Error('The Matrix client is not ready');
    return client;
  }

  function ensureCurrent(running: MatrixClient): void {
    if (stopped || client !== running) throw new Error('The Matrix client is stopped');
  }

  function emitNotification(candidate: NotificationCandidate): void {
    if (stopped || !notificationsReady || !options.onNotification) return;
    try {
      options.onNotification(candidate);
    } catch {
      // A notification consumer must never interrupt sync or the chat state.
    }
  }

  function ownMembership(roomId: string): 'join' | 'invite' | null {
    return syncedMemberships.get(roomId) ?? null;
  }

  function memberName(room: Room, userId: string): string {
    return room.getMember(userId)?.name || userId;
  }

  function currentDirect(): Record<string, string[]> {
    return asDirectMap(client?.getAccountData(directEventType)?.getContent());
  }

  /** The peer named by `m.direct`, not a guess from the room's members. */
  function directPeer(roomId: string, direct = currentDirect()): string | null {
    for (const [userId, roomIds] of Object.entries(direct)) {
      if (userId !== options.userId && roomIds.includes(roomId)) return userId;
    }
    return null;
  }

  /** A DM is named after its peer, including while that peer is only invited. */
  function directName(room: Room, userId: string): string {
    const displayName = room.getMember(userId)?.events.member?.getContent().displayname;
    if (typeof displayName === 'string' && displayName.trim() !== '' && displayName !== userId) {
      return displayName;
    }
    const profileName = profileResults.get(userId)?.displayName;
    if (profileName) return profileName;
    return localpart(userId) || userId;
  }

  /** Names of the other joined or invited members in stable address order. */
  function roomMemberNames(room: Room): string[] {
    return room
      .getMembers()
      .filter(
        (member) =>
          member.userId !== options.userId &&
          (member.membership === 'join' || member.membership === 'invite'),
      )
      .sort((a, b) => (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0))
      .map((member) => {
        const name = member.name.trim();
        return name !== '' && name !== member.userId
          ? name
          : localpart(member.userId) || member.userId;
      });
  }

  /** Names an unnamed room from its current members, not from SDK heroes. */
  function unnamedRoomName(room: Room, allowFallback = true): string {
    return (
      formatRoomMemberNames(roomMemberNames(room)) ||
      (allowFallback ? options.emptyRoomName || 'Unnamed room' : '')
    );
  }

  /** Normalizes generated SDK names, with a state-based fallback for empty ones. */
  function generateRoomName(room: Room, state: RoomNameState): string | null {
    if (!sdk) return null;
    if (state.type === sdk.RoomNameType.Actual) {
      normalizedRoomNames.delete(room);
      return null;
    }
    // Heroes are useful when lazy loading omitted every other member. If the
    // state has members, it remains authoritative and includes invitees too.
    if (
      state.type === sdk.RoomNameType.Generated &&
      state.names.length > 0 &&
      roomMemberNames(room).length === 0
    ) {
      const name = formatRoomMemberNames(state.names, state.count);
      normalizedRoomNames.set(room, {name, fromSdkNames: true});
      return name;
    }
    const name = unnamedRoomName(room);
    normalizedRoomNames.set(room, {name, fromSdkNames: false});
    return name;
  }

  /** The name or canonical alias explicitly given to the room, if it has one. */
  function explicitRoomName(room: Room): string | null {
    const name = room.currentState
      .getStateEvents(roomNameEventType, '')
      ?.getContent().name;
    if (typeof name === 'string' && name.trim() !== '') return name;
    return room.getCanonicalAlias() || null;
  }

  /** Keeps explicit names and aliases, and replaces every generated SDK name. */
  function roomDisplayName(room: Room, allowFallback = true): string {
    const explicit = explicitRoomName(room);
    if (explicit) return explicit;
    const normalized = normalizedRoomNames.get(room);
    if (normalized?.fromSdkNames && normalized.name === room.name) return normalized.name;
    return unnamedRoomName(room, allowFallback);
  }

  /** The room name used by the room list, or empty when no name is known. */
  function notificationRoomName(room: Room): string {
    const peerId = directPeer(room.roomId);
    return peerId ? directName(room, peerId) : roomDisplayName(room, false);
  }

  /** A real display name only; the SDK otherwise falls back to the Matrix id. */
  function notificationSenderName(room: Room, userId: string): string {
    const name = room.getMember(userId)?.name ?? '';
    return name !== userId ? name : '';
  }

  function toMessage(room: Room, event: MatrixEvent): Message | null {
    if (event.status === sdk.EventStatus.CANCELLED) return null;
    const senderId = event.getSender() ?? '';
    const description = describeEvent({
      type: event.getType(),
      // After an edit this is the new content (unencrypted rooms).
      content: event.getContent(),
      prevContent: event.getPrevContent(),
      sender: senderId,
      stateKey: event.getStateKey(),
      redacted: event.isRedacted(),
      relationType: event.getRelation()?.rel_type,
    });
    if (!description) return null;

    let status: MessageStatus = 'sending';
    if (event.status === null || event.status === sdk.EventStatus.SENT) status = 'sent';
    else if (event.status === sdk.EventStatus.NOT_SENT) status = 'failed';

    const replacement = event.replacingEvent();
    const stream =
      description.kind === 'text' &&
      !event.isRedacted() &&
      description.streamStatus !== undefined
        ? {
            status: description.streamStatus,
            updatedAt: replacement?.getTs() ?? event.getTs(),
          }
        : undefined;
    const message: Message = {
      id: event.getId() ?? '',
      senderId,
      senderName: event.sender?.name || memberName(room, senderId),
      timestamp: event.getTs(),
      own: senderId === options.userId,
      kind: description.kind,
      edited: !event.isRedacted() && replacement !== null && stream === undefined,
      status,
    };
    if (description.text !== undefined) message.text = description.text;
    if (description.formatted === true) message.formatted = true;
    if (stream !== undefined) message.stream = stream;
    if (description.model !== undefined) message.model = description.model;
    if (description.file !== undefined) message.file = description.file;
    if (description.subjectId !== undefined) {
      message.subjectName = event.target?.name || memberName(room, description.subjectId);
    }
    return message;
  }

  const liveEvents = (room: Room): MatrixEvent[] => room.getLiveTimeline().getEvents();

  function toSummary(room: Room): RoomSummary {
    const events = liveEvents(room);
    let lastMessage: Message | null = null;
    for (let index = events.length - 1; index >= 0 && !lastMessage; index--) {
      lastMessage = toMessage(room, events[index]);
    }
    const peerId = directPeer(room.roomId);
    return {
      id: room.roomId,
      name: peerId ? directName(room, peerId) : roomDisplayName(room),
      ...(peerId ? {directUserId: peerId} : {}),
      lastMessage,
      // Without anything to show, the latest event of any kind counts (0 if there is none).
      lastActivity: lastMessage?.timestamp ?? Math.max(room.getLastActiveTimestamp(), 0),
      unreadCount: room.getUnreadNotificationCount(sdk.NotificationCountType.Total) ?? 0,
    };
  }

  function toInvite(room: Room, allowFallback = true): Invite {
    const directInviter = room.getDMInviter();
    const inviterId =
      directInviter ?? room.getMember(options.userId)?.events.member?.getSender() ?? '';
    return {
      roomId: room.roomId,
      // An incoming DM carries `is_direct` on our own invite member event.
      roomName: directInviter
        ? directName(room, directInviter)
        : roomDisplayName(room, allowFallback),
      isSpace: room.isSpaceRoom(),
      inviterId,
      inviterName: directInviter ? directName(room, directInviter) : memberName(room, inviterId),
    };
  }

  function invitedDirectPeer(room: Room): string | null {
    const peerId = directPeer(room.roomId);
    return peerId && room.getMember(peerId)?.membership === 'invite' ? peerId : null;
  }

  /** Starts at most one profile request per address; every outcome is cached. */
  function checkPeerProfile(room: Room): void {
    const running = client;
    const peerId = invitedDirectPeer(room);
    if (!running || !peerId || profileChecks.has(peerId)) return;

    const check = running.getProfileInfo(peerId).then(
      (profile): ProfileResult => {
        const displayName = profile.displayname;
        return {
          status: 'available',
          ...(typeof displayName === 'string' && displayName.trim() !== '' ? {displayName} : {}),
        };
      },
      (error: unknown): ProfileResult => ({
        status: isMissingProfile(error) ? 'missing' : 'unknown',
      }),
    );
    profileChecks.set(peerId, check);
    void check.then((result) => {
      profileResults.set(peerId, result);
      // The name belongs to the room list too, not only to the selected title.
      queueRefresh();
    });
  }

  function toTimeline(room: Room): Timeline {
    const events = liveEvents(room);
    const peerId = invitedDirectPeer(room);
    return {
      roomId: room.roomId,
      messages: events.map((event) => toMessage(room, event)).filter((message) => message !== null),
      // The token alone does not tell: servers hand one out even at the start of a room.
      hasMore:
        typeof room.oldState.paginationToken === 'string' &&
        !events.some((event) => event.getType() === 'm.room.create'),
      loadingMore: loadingOlder.has(room.roomId),
      autoLoading:
        autoBackfill?.selection === selectionVersion &&
        autoBackfill.roomId === room.roomId &&
        autoBackfill.running,
      peerWithoutAccount: peerId !== null && profileResults.get(peerId)?.status === 'missing',
      canReact: snapshotCanReact(room, options.userId),
    };
  }

  /** The selected room, if the user is (still) in it. */
  function selectedRoom(): Room | null {
    const room = selectedRoomId ? client?.getRoom(selectedRoomId) : null;
    return room?.getMyMembership() === 'join' ? room : null;
  }

  /** Whether this exact room object has completed a sync as a joined room. */
  function isSyncedJoin(room: Room): boolean {
    const synced = syncedRooms.get(room.roomId);
    return (
      synced?.room === room && synced.membership === 'join' && room.getMyMembership() === 'join'
    );
  }

  /** Whether lazy loading can have hidden an invitee needed for this room's name or DM state. */
  function needsInvitedMembers(room: Room): boolean {
    const invitedCount = room.getInvitedMemberCount();
    if (!isSyncedJoin(room) || invitedCount === 0) return false;

    const peerId = directPeer(room.roomId);
    if (peerId) return !room.getMember(peerId);
    if (explicitRoomName(room)) return false;

    const members = room.getMembers();
    const hasOtherMembers = members.some(
      (member) =>
        member.userId !== options.userId &&
        (member.membership === 'join' || member.membership === 'invite'),
    );
    const knownInvites = members.filter((member) => member.membership === 'invite').length;
    return !hasOtherMembers || knownInvites < invitedCount;
  }

  /**
   * Repairs the one lazy-loading gap relevant here, once for this room object.
   * The SDK's out-of-band member path updates currentState itself and lets a
   * later sync supersede these events. `members()` alone would only fetch JSON.
   */
  function maybeLoadInvitedMembers(room: Room): void {
    const running = client;
    if (
      stopped ||
      !running ||
      invitedMemberLoads.has(room) ||
      !needsInvitedMembers(room)
    ) {
      return;
    }
    invitedMemberLoads.add(room);
    const finish = (): void => {
      if (!stopped && client === running && running.getRoom(room.roomId) === room) {
        queueRefresh();
      }
    };
    // The second callback consumes a failure; the WeakSet prevents a retry loop.
    void room.loadMembersIfNeeded().then(finish, finish);
  }

  /** Shares the request, loading state and error handling with manual pagination. */
  async function fetchOlder(room: Room): Promise<boolean> {
    const running = client;
    if (stopped || !running || loadingOlder.has(room.roomId) || !toTimeline(room).hasMore) {
      return false;
    }
    const before = [...liveEvents(room)];
    const beforeIds = new Set(
      before.map((event) => event.getId()).filter((id): id is string => typeof id === 'string'),
    );
    const beforeEvents = new Set(before);
    const owner = Symbol(room.roomId);
    loadingOlder.set(room.roomId, owner);
    refresh();
    let added = false;
    try {
      // This applies /messages state to the backwards RoomState before setting
      // event metadata. scrollback() uses currentState instead and leaves
      // lazy-loaded senders as address-only sentinels in oldState.
      await running.paginateEventTimeline(room.getLiveTimeline(), {
        backwards: true,
        limit: pageSize,
      });
      added = liveEvents(room).some((event) => {
        const id = event.getId();
        return typeof id === 'string' ? !beforeIds.has(id) : !beforeEvents.has(event);
      });
    } catch {
      // The connection state tells; manual pagination can try again later.
    } finally {
      if (loadingOlder.get(room.roomId) === owner) loadingOlder.delete(room.roomId);
      refresh();
    }
    return added && !stopped && client === running;
  }

  /** Fills one opening until a full page, the beginning, or a stopping condition. */
  async function fillOpening(opening: AutoBackfill, room: Room): Promise<void> {
    try {
      for (let round = 0; round < maxAutoBackfillRounds; round++) {
        if (
          stopped ||
          !client ||
          autoBackfill !== opening ||
          opening.selection !== selectionVersion ||
          selectedRoomId !== opening.roomId
        ) {
          return;
        }
        const current = selectedRoom();
        if (!current || current.roomId !== opening.roomId || !isSyncedJoin(current)) return;
        room = current;
        const timeline = toTimeline(room);
        if (!timeline.hasMore || timeline.messages.length >= initialSyncLimit) return;
        // No new events, an error, or a concurrent request ends this opening.
        if (!(await fetchOlder(room))) return;
      }
    } catch {
      // A failed round must not become an unhandled rejection or a retry loop.
    } finally {
      if (autoBackfill === opening) {
        opening.running = false;
        refresh();
      }
    }
  }

  /** Starts at most one automatic backfill after a selected room's first sync. */
  function maybeAutoBackfill(room: Room): void {
    if (
      stopped ||
      !client ||
      selectedRoomId !== room.roomId ||
      !isSyncedJoin(room) ||
      loadingOlder.has(room.roomId) ||
      (autoBackfill?.selection === selectionVersion && autoBackfill.started)
    ) {
      return;
    }

    // Only now is the timeline known: an invited room can look joined before
    // its first joined sync, with an empty timeline and no usable token yet.
    const opening: AutoBackfill = {
      selection: selectionVersion,
      roomId: room.roomId,
      started: true,
      running: false,
    };
    autoBackfill = opening;
    const timeline = toTimeline(room);
    if (!timeline.hasMore || timeline.messages.length >= initialSyncLimit) return;
    opening.running = true;
    void fillOpening(opening, room);
  }

  /** Reports one eligible live timeline event, at most once per SDK event object. */
  function timelineNotification(
    running: MatrixClient,
    room: Room,
    event: MatrixEvent,
    toStartOfTimeline: boolean | undefined,
    liveEvent: boolean | undefined,
  ): void {
    if (seenTimelineEvents.has(event)) return;
    seenTimelineEvents.add(event);
    if (stopped || !notificationsReady || toStartOfTimeline || liveEvent !== true) return;
    // A room which was not joined after the last completed sync may only be
    // showing its initial history, not messages which are new to this client.
    if (!isSyncedJoin(room)) return;
    if (event.getType() !== 'm.room.message' || room.isSpaceRoom()) return;
    // Any status marks a local echo, including one whose remote echo is on its way.
    if (event.status !== null || event.isRedacted()) return;
    // Edits only change an existing message. We do not notify for them even if
    // a custom push rule would count the replacing event itself.
    if (event.getRelation()?.rel_type === 'm.replace') return;
    const message = toMessage(room, event);
    if (!message) return;

    let counted = false;
    try {
      counted = running.getPushActionsForEvent(event)?.notify === true;
    } catch {
      // Missing or malformed rules must not break timeline processing.
    }
    const senderId = event.getSender() ?? '';
    emitNotification({
      kind: 'message',
      roomId: room.roomId,
      roomName: notificationRoomName(room),
      eventId: message.id,
      senderId,
      senderName: notificationSenderName(room, senderId),
      ...(message.text !== undefined ? {text: message.text} : {}),
      ...(message.file !== undefined ? {file: message.file} : {}),
      own: senderId === options.userId,
      counted,
    });
  }

  /** Compares invitations with the last completed refresh and reports new ones once. */
  function syncInviteNotifications(): void {
    const running = client;
    if (stopped || !notificationsReady || !running) return;
    const current = new Map<string, string>();
    for (const room of running.getRooms()) {
      if (room.getMyMembership() !== 'invite') continue;
      current.set(room.roomId, room.getMember(options.userId)?.events.member?.getId() ?? '');
    }
    const previous = new Set(knownInvites);
    knownInvites.clear();
    for (const roomId of current.keys()) knownInvites.add(roomId);
    if (!invitesInitialized) {
      // Invitations already open in the first answer are not new.
      invitesInitialized = true;
      return;
    }

    for (const [roomId, eventId] of current) {
      if (stopped) return;
      // A changed event id alone is not a new invitation while the room stays invited.
      if (previous.has(roomId)) continue;
      const room = running.getRoom(roomId);
      if (!room || room.getMyMembership() !== 'invite') continue;
      const invite = toInvite(room, false);
      emitNotification({
        kind: 'invite',
        roomId,
        roomName: invite.roomName,
        eventId,
        senderId: invite.inviterId,
        senderName: notificationSenderName(room, invite.inviterId),
        own: false,
        counted: true,
      });
    }
  }

  function refresh(): void {
    if (stopped) return;
    if (!client) {
      store.set({...emptyChatState, connection});
      return;
    }
    // A membership change before the next sync must not make an empty join
    // timeline look like a completed joined sync.
    for (const [roomId, synced] of syncedRooms) {
      if (
        client.getRoom(roomId) !== synced.room ||
        synced.room.getMyMembership() !== synced.membership
      ) {
        syncedRooms.delete(roomId);
      }
    }
    const rooms: RoomSummary[] = [];
    const invites: Invite[] = [];
    syncedMemberships.clear();
    for (const room of client.getRooms()) {
      const membership = room.getMyMembership();
      if (membership === 'join' || membership === 'invite') {
        syncedMemberships.set(room.roomId, membership);
      }
      if (membership === 'invite') invites.push(toInvite(room));
      // Spaces group rooms; they are no chat rooms themselves.
      else if (membership === 'join' && !room.isSpaceRoom()) {
        maybeLoadInvitedMembers(room);
        rooms.push(toSummary(room));
        // Every invited DM peer in the list gets one cached profile lookup.
        checkPeerProfile(room);
      }
    }
    rooms.sort((a, b) => b.lastActivity - a.lastActivity || a.name.localeCompare(b.name));
    invites.sort((a, b) => a.roomName.localeCompare(b.roomName));
    const room = selectedRoom();
    store.set({connection, rooms, invites, timeline: room ? toTimeline(room) : null});
    syncInviteNotifications();
    if (room) maybeAutoBackfill(room);
  }

  /** Many events of the SDK arrive in one go; the state is built once after them. */
  function queueRefresh(): void {
    if (refreshQueued || stopped) return;
    refreshQueued = true;
    queueMicrotask(() => {
      refreshQueued = false;
      refresh();
    });
  }

  /** Waits for a public state condition, but never beyond a missing sync echo. */
  async function waitForState(arrived: (state: ChatState) => boolean): Promise<boolean> {
    const terminal = (state: ChatState): boolean =>
      state.connection === 'stopped' || state.connection === 'signed-out';
    if (arrived(store.getSnapshot())) return true;
    if (terminal(store.getSnapshot())) return false;

    return new Promise<boolean>((resolve) => {
      let done = false;
      let unsubscribe = () => {};
      const finish = (result: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        unsubscribe();
        resolve(result);
      };
      // A missing sync echo must not leave the interface waiting forever.
      const timer = setTimeout(() => finish(false), 5000);
      unsubscribe = store.subscribe((state) => {
        if (arrived(state)) finish(true);
        else if (terminal(state)) finish(false);
      });
    });
  }

  /** Waits for the public state, not only for the SDK's internal room object. */
  function waitForRoom(roomId: string, peerId?: string): Promise<boolean> {
    return waitForState((state) => {
      const room = state.rooms.find((candidate) => candidate.id === roomId);
      return room !== undefined && (!peerId || room.directUserId === peerId);
    });
  }

  function existingDirect(
    running: MatrixClient,
    direct: Record<string, string[]>,
    userId: string,
  ): string | null {
    return findDirectRoom(direct, userId, (roomId) => {
      const room = running.getRoom(roomId);
      return {
        own: room?.getMyMembership() ?? null,
        peer: room?.getMember(userId)?.membership ?? null,
      };
    });
  }

  async function openDirectExclusive(userId: string): Promise<string | null> {
    const running = client;
    if (
      stopped ||
      !running ||
      !sdk ||
      userId === options.userId ||
      !isMatrixUserId(userId)
    ) {
      return null;
    }

    let direct: Record<string, string[]>;
    try {
      // Before the first sync this reads the server; afterwards it uses its echo.
      direct = asDirectMap(await running.getAccountDataFromServer(directEventType));
    } catch {
      // Without the current map, reusing a room and preserving entries is unsafe.
      return null;
    }

    const existing = existingDirect(running, direct, userId);
    if (existing) {
      queueRefresh();
      await waitForRoom(existing, userId);
      return stopped ? null : existing;
    }

    let roomId: string;
    try {
      const created = await running.createRoom({
        is_direct: true,
        invite: [userId],
        preset: sdk.Preset.TrustedPrivateChat,
        // This app has no encryption; in particular no encryption state event.
        initial_state: [],
      });
      roomId = created.room_id;
      if (!roomId) return null;
    } catch {
      return null;
    }

    let marked = false;
    try {
      // Re-read after the creation request so entries from other clients survive.
      const latest = asDirectMap(await running.getAccountDataFromServer(directEventType));
      const roomIds = latest[userId] ?? [];
      latest[userId] = roomIds.includes(roomId) ? roomIds : [...roomIds, roomId];
      await running.setAccountData(directEventType, latest);
      marked = true;
    } catch {
      // Creation and labeling are separate requests. The new room is usable even
      // if labeling fails, so navigation still gets its id; until another client
      // repairs m.direct it can appear as a normal room instead of a DM.
    }

    queueRefresh();
    await waitForRoom(roomId, marked ? userId : undefined);
    return stopped ? null : roomId;
  }

  /** Serializes calls for one peer so two clicks can not create two rooms. */
  function openDirect(userId: string): Promise<string | null> {
    const pending = directOpenings.get(userId);
    if (pending) return pending;
    const opening = openDirectExclusive(userId)
      .catch((): null => null)
      .finally((): void => {
        directOpenings.delete(userId);
      });
    directOpenings.set(userId, opening);
    return opening;
  }

  async function resolveAlias(alias: string): Promise<string | null> {
    const running = runningClient();
    try {
      const resolved = await running.getRoomIdForAlias(alias);
      ensureCurrent(running);
      if (typeof resolved.room_id !== 'string' || resolved.room_id === '') {
        throw new Error('The homeserver returned an invalid room id');
      }
      return resolved.room_id;
    } catch (error) {
      if (!stopped && isMatrixError(error, 404, 'M_NOT_FOUND')) return null;
      throw safeMatrixError(error, 'The room alias could not be resolved');
    }
  }

  async function createSpaceRoom(space: {
    aliasName: string;
    name: string;
    invite: string[];
    moderators: string[];
    replyMode?: ReplyMode | null;
  }): Promise<string> {
    const running = runningClient();
    const currentSdk = sdk;
    if (!currentSdk) throw new Error('The Matrix client is not ready');
    const users: Record<string, number> = {};
    for (const userId of space.moderators) {
      // Version 12 rejects every creator in `users`; the creator has Infinity.
      if (userId !== options.userId) users[userId] = 50;
    }

    let roomId = '';
    try {
      const created = await running.createRoom({
        room_alias_name: space.aliasName,
        name: space.name,
        invite: [...space.invite],
        preset: currentSdk.Preset.PrivateChat,
        room_version: '12',
        initial_state: [
          {
            type: 'm.room.history_visibility',
            state_key: '',
            content: {history_visibility: 'shared'},
          },
          ...(space.replyMode
            ? [
                {
                  type: roomSettingsEventType,
                  state_key: replyModeStateKey,
                  content: {...replyModeContents[space.replyMode]},
                },
              ]
            : []),
        ],
        power_level_content_override: {
          ban: 50,
          events: {...spaceRoomEventLevels},
          events_default: 0,
          invite: 0,
          kick: 50,
          redact: 50,
          state_default: 50,
          users,
          users_default: 0,
        },
      });
      ensureCurrent(running);
      roomId = created.room_id;
      if (!roomId) throw new Error('The homeserver returned no room id');
    } catch (error) {
      throw safeMatrixError(error, 'The space room could not be created');
    }

    queueRefresh();
    const arrived = await waitForRoom(roomId);
    ensureCurrent(running);
    if (!arrived) throw new Error('The created space room did not appear in the chat state');
    return roomId;
  }

  async function roomSnapshot(
    roomId: string,
    includeReplyMode = false,
  ): Promise<SpaceRoomSnapshot | null> {
    if (stopped) return null;
    const running = runningClient();
    if (ownMembership(roomId) !== 'join') return null;
    let room = running.getRoom(roomId);
    if (!room) return null;

    try {
      // Lazy loading can omit both joined and invited members from `/sync`.
      await room.loadMembersIfNeeded();
      if (stopped || client !== running || ownMembership(roomId) !== 'join') return null;
      const current = running.getRoom(roomId);
      if (!current) return null;
      if (current !== room) {
        room = current;
        await room.loadMembersIfNeeded();
        if (stopped || client !== running || ownMembership(roomId) !== 'join') return null;
      }
    } catch (error) {
      if (stopped) return null;
      throw safeMatrixError(error, 'The room members could not be loaded');
    }

    const powerLevels = snapshotPowerLevels(room);
    const members: SpaceRoomMember[] = [];
    for (const member of room.getMembers()) {
      if (member.userId === options.userId) continue;
      if (member.membership !== 'join' && member.membership !== 'invite') continue;
      members.push({
        userId: member.userId,
        membership: member.membership,
        powerLevel: snapshotPowerLevel(powerLevels, member.userId),
      });
    }
    // The joined membership is established by the last sync, even if a lazy
    // member response somehow omitted our own event.
    members.push({
      userId: options.userId,
      membership: 'join',
      powerLevel: snapshotPowerLevel(powerLevels, options.userId),
    });
    members.sort((a, b) => (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0));

    const events = asRecord(powerLevels.content.events);
    const stateDefault = integerOr(powerLevels.content.state_default, 50);
    const requiredFor = (eventType: string): number => integerOr(events[eventType], stateDefault);
    const replyMode = includeReplyMode
      ? room.currentState.getStateEvents(roomSettingsEventType, replyModeStateKey)
      : null;
    const nameContent = asRecord(
      room.currentState.getStateEvents(roomNameEventType, '')?.getContent(),
    );
    return {
      roomId: room.roomId,
      name: typeof nameContent.name === 'string' ? nameContent.name : '',
      ownUserId: options.userId,
      ownPowerLevel: snapshotPowerLevel(powerLevels, options.userId),
      members,
      required: {
        invite: integerOr(powerLevels.content.invite, 0),
        kick: integerOr(powerLevels.content.kick, 50),
        name: requiredFor('m.room.name'),
        powerLevels: requiredFor('m.room.power_levels'),
      },
      ...(includeReplyMode
        ? {
            replyMode: {
              exists: replyMode !== null,
              content: replyMode?.getContent(),
              required: requiredFor(roomSettingsEventType),
            },
          }
        : {}),
    };
  }

  async function inviteMember(roomId: string, userId: string): Promise<void> {
    const running = runningClient();
    try {
      await running.invite(roomId, userId);
      ensureCurrent(running);
    } catch (error) {
      throw safeMatrixError(error, 'The member could not be invited');
    } finally {
      queueRefresh();
    }
  }

  async function removeMember(roomId: string, userId: string): Promise<void> {
    const running = runningClient();
    try {
      await running.kick(roomId, userId);
      ensureCurrent(running);
    } catch (error) {
      throw safeMatrixError(error, 'The member could not be removed');
    } finally {
      queueRefresh();
    }
  }

  async function setMemberLevels(roomId: string, levels: Record<string, number>): Promise<void> {
    const running = runningClient();
    const entries = Object.entries(levels);
    for (const [, level] of entries) {
      if (!Number.isSafeInteger(level)) throw new Error('Power levels must be safe integers');
    }
    if (entries.length === 0) return;

    try {
      let current: RoomPowerLevelsEventContent = {};
      try {
        const fetched: unknown = await running.getStateEvent(
          roomId,
          roomPowerLevelsEventType,
          '',
        );
        if (typeof fetched !== 'object' || fetched === null || Array.isArray(fetched)) {
          throw new Error('The homeserver returned invalid power levels');
        }
        current = {...(fetched as Record<string, unknown>)} as RoomPowerLevelsEventContent;
      } catch (error) {
        if (!isMatrixError(error, 404, 'M_NOT_FOUND')) throw error;
      }
      ensureCurrent(running);

      const users = {...(asRecord(current.users) as Record<string, number>)};
      for (const [userId, level] of entries) {
        if (level === 0) delete users[userId];
        else users[userId] = level;
      }
      // Only `users` changes; all other current content survives the write.
      const content = {...current, users};
      await running.sendStateEvent(roomId, roomPowerLevelsEventType, content);
      ensureCurrent(running);
    } catch (error) {
      throw safeMatrixError(error, 'The member power levels could not be changed');
    } finally {
      queueRefresh();
    }
  }

  async function setRoomName(roomId: string, name: string): Promise<void> {
    const running = runningClient();
    try {
      await running.setRoomName(roomId, name);
      ensureCurrent(running);
    } catch (error) {
      throw safeMatrixError(error, 'The room name could not be changed');
    } finally {
      queueRefresh();
    }
  }

  async function setReplyMode(roomId: string, mode: ReplyMode): Promise<void> {
    const running = runningClient();
    try {
      // MindRoom's custom type is not part of the SDK's StateEvents map.
      await running.sendStateEvent(
        roomId,
        roomSettingsEventType as unknown as keyof StateEvents,
        {...replyModeContents[mode]} as unknown as StateEvents[keyof StateEvents],
        replyModeStateKey,
      );
      ensureCurrent(running);
    } catch (error) {
      throw safeMatrixError(error, 'The assistant reply mode could not be changed');
    } finally {
      queueRefresh();
    }
  }

  function findEvent(room: Room, messageId: string): MatrixEvent | undefined {
    return liveEvents(room).find((event) => event.getId() === messageId);
  }

  /** A remote echo from another session also makes a second annotation a duplicate. */
  function hasOwnStopReaction(room: Room, messageId: string): boolean {
    const currentSdk = sdk;
    if (!currentSdk) return false;
    // The SDK collection already drops redacted and cancelled relations.
    const relations = room.relations.getChildEventsForEvent(
      messageId,
      'm.annotation',
      'm.reaction',
    );
    return (
      relations?.getRelations().some((event) => {
        if (event.getSender() !== options.userId || event.isRedacted()) return false;
        if (event.status !== null && event.status !== currentSdk.EventStatus.SENT) return false;
        return event.getRelation()?.key === STOP_REACTION_KEY;
      }) ?? false
    );
  }

  async function cancelResponse(messageId: string): Promise<void> {
    // A concurrent caller does not wait for the first attempt: its contract is
    // to send nothing and resolve, even if that first attempt later fails.
    if (stopReactions.has(messageId)) return;
    try {
      const running = runningClient();
      const currentSdk = sdk;
      const room = selectedRoom();
      const event = room ? findEvent(room, messageId) : undefined;
      const message = room && event ? toMessage(room, event) : null;
      if (
        !currentSdk ||
        !room ||
        !message ||
        message.status !== 'sent' ||
        !message.id.startsWith('$')
      ) {
        throw new Error('The message is not sent in the selected room');
      }
      if (hasOwnStopReaction(room, message.id)) {
        stopReactions.add(message.id);
        return;
      }

      stopReactions.add(message.id);
      try {
        await currentSdk.sendReaction(running, room.roomId, message.id, STOP_REACTION_KEY);
        ensureCurrent(running);
      } catch (error) {
        stopReactions.delete(message.id);
        throw error;
      }
    } catch (error) {
      throw safeMatrixError(error, 'The response could not be cancelled');
    } finally {
      queueRefresh();
    }
  }

  async function sendFileReference(
    roomId: string,
    reference: FileReference,
    text?: string,
  ): Promise<void> {
    const running = runningClient();
    const currentSdk = sdk;
    if (!currentSdk) throw new Error('The Matrix client is not ready');
    try {
      if (running.getRoom(roomId)?.getMyMembership() !== 'join') {
        throw new Error('The room is not joined');
      }
      const content = fileReferenceContent(reference, options.openCloudUrl, text);
      const sending = currentSdk.sendRoomMessage(running, roomId, content);
      queueRefresh();
      await sending;
      ensureCurrent(running);
    } catch (error) {
      throw safeMatrixError(error, 'The file reference could not be sent');
    } finally {
      queueRefresh();
    }
  }

  async function start(): Promise<void> {
    try {
      sdk = await (options.loadSdk ?? loadSdk)();
    } catch {
      // The chunk could not be loaded.
      connection = 'unreachable';
      refresh();
      return;
    }
    if (stopped) return;

    const {
      ClientEvent,
      HttpApiEvent,
      MatrixEventEvent,
      RoomEvent,
      RoomMemberEvent,
      RoomStateEvent,
      SyncState,
    } = sdk;
    const created = sdk.createClient({
      baseUrl: options.homeserverUrl,
      userId: options.userId,
      deviceId: options.deviceId,
      accessToken: tokenPlaceholder,
      fetchFn: createAuthorizedFetch({
        fetch: options.fetch,
        homeserverUrl: options.homeserverUrl,
        accessToken: options.accessToken,
        onSignedOut: signedOut,
      }),
      // In memory and without `localStorage`: gone with the page and with `stop`.
      store: new sdk.MemoryStore(),
      logger: sdk.silentLogger,
      // A gap after a long pause starts a new live timeline instead of hiding the gap.
      timelineSupport: true,
      // Calls are left to Element Web.
      disableVoip: true,
      roomNameGenerator: (roomId, state) => {
        const room = client?.getRoom(roomId);
        return room ? generateRoomName(room, state) : null;
      },
    });
    client = created;

    created.on(ClientEvent.Sync, (state, _previous, data) => {
      // Timeline events are emitted while an answer is processed, before this
      // event. The first answer and recovery answers therefore stay silent.
      notificationsReady = state === SyncState.Prepared || state === SyncState.Syncing;
      if (state === SyncState.Prepared || state === SyncState.Syncing) {
        connection = 'ready';
        // Sync emits this only after the response has been injected into rooms.
        for (const room of created.getRooms()) {
          syncedRooms.set(room.roomId, {room, membership: room.getMyMembership()});
        }
      } else if (state === SyncState.Error) {
        const errcode = (data?.error as {errcode?: unknown} | undefined)?.errcode;
        if (errcode === 'M_UNKNOWN_TOKEN') return signedOut();
        connection = 'unreachable';
      } else if (state === SyncState.Reconnecting && connection === 'loading') {
        // Not even the first answer arrived.
        connection = 'unreachable';
      }
      queueRefresh();
    });
    created.on(HttpApiEvent.SessionLoggedOut, signedOut);
    created.on(RoomEvent.Timeline, (event, room, toStartOfTimeline, _removed, data) => {
      if (room) {
        timelineNotification(created, room, event, toStartOfTimeline, data?.liveEvent);
      }
    });
    created.on(RoomEvent.TimelineReset, () => {
      // The events following a reset can be old history from a limited answer.
      // The next Prepared/Syncing notification re-enables reporting afterwards.
      notificationsReady = false;
    });
    // Everything that can change what the state shows.
    const changes: string[] = [
      ClientEvent.Room,
      ClientEvent.DeleteRoom,
      ClientEvent.AccountData,
      RoomEvent.Timeline,
      RoomEvent.TimelineReset,
      RoomEvent.Name,
      RoomEvent.MyMembership,
      RoomEvent.Receipt,
      RoomEvent.Redaction,
      RoomEvent.LocalEchoUpdated,
      RoomMemberEvent.Name,
      RoomMemberEvent.Membership,
      RoomStateEvent.Members,
      RoomStateEvent.NewMember,
      MatrixEventEvent.Replaced,
    ];
    const emitter = created as unknown as {on(event: string, listener: () => void): void};
    for (const change of changes) emitter.on(change, queueRefresh);

    try {
      await created.startClient({
        initialSyncLimit,
        lazyLoadMembers: true,
      });
    } catch {
      if (stopped) return;
      connection = 'unreachable';
      refresh();
    }
  }

  void start();

  return {
    state: store,

    selectRoom(roomId) {
      if (stopped) return;
      if (selectedRoomId !== roomId) {
        selectedRoomId = roomId;
        selectionVersion += 1;
        // Selecting a room again is a new opening; refreshes are not.
        autoBackfill = null;
      }
      refresh();
    },

    openDirect,

    resolveAlias,
    ownMembership,
    createSpaceRoom,
    roomSnapshot,
    inviteMember,
    removeMember,
    setMemberLevels,
    setRoomName,
    setReplyMode,

    async loadOlder() {
      const room = selectedRoom();
      if (room) await fetchOlder(room);
    },

    sendText(text) {
      const room = selectedRoom();
      if (!client || !room || text.trim() === '') return;
      // A failure shows as the status of the message.
      client.sendTextMessage(room.roomId, text).catch(queueRefresh);
      queueRefresh();
    },

    sendFileReference,

    cancelResponse,

    retry(messageId) {
      const room = selectedRoom();
      const event = room && findEvent(room, messageId);
      if (!client || !event || event.status !== sdk.EventStatus.NOT_SENT) return;
      client.resendEvent(event, room).catch(queueRefresh);
      queueRefresh();
    },

    discard(messageId) {
      const room = selectedRoom();
      const event = room && findEvent(room, messageId);
      if (!client || !event || event.status !== sdk.EventStatus.NOT_SENT) return;
      client.cancelPendingEvent(event);
      queueRefresh();
    },

    markRead() {
      const room = selectedRoom();
      if (!client || !room) return;
      // The latest event the homeserver knows; one that is being sent has no id there yet.
      // Reactions are annotations, not history entries, and must not advance the read marker.
      const latest = liveEvents(room).findLast(
        (event) =>
          event.getType() !== 'm.reaction' &&
          (event.status === null || event.status === sdk.EventStatus.SENT),
      );
      const eventId = latest?.getId();
      if (!latest || !eventId) return;
      // A refresh caused by our own receipt must not send the same marker again.
      if (readMarkersSent.get(room.roomId) === eventId) return;
      const {Total, Highlight} = sdk.NotificationCountType;
      const unread = room.getUnreadNotificationCount(Total) > 0;
      if (!unread && room.hasUserReadEvent(options.userId, eventId)) return;
      // Keep failures recorded too: retrying from their refresh could recreate
      // the same microtask loop. A newer event has a different id and can be marked.
      readMarkersSent.set(room.roomId, eventId);
      // The counter does not wait for the homeserver; its next answer confirms it.
      room.setUnreadNotificationCount(Total, 0);
      room.setUnreadNotificationCount(Highlight, 0);
      // `/read_markers` is unthreaded and clears every server-side thread counter.
      // The SDK's aggregate getter includes them, so clear the local ones as well.
      room.resetThreadUnreadNotificationCountFromSync();
      // Read receipt and read marker in one request.
      client.setRoomReadMarkers(room.roomId, eventId, latest).catch(() => {});
      queueRefresh();
    },

    async acceptInvite(roomId) {
      const running = client;
      if (!running) return false;
      try {
        await running.joinRoom(roomId);
        queueRefresh();
        await waitForState((state) => {
          if (ownMembership(roomId) !== 'join') return false;
          if (state.rooms.some((room) => room.id === roomId)) return true;
          // Matrix spaces stay out of the chat room list by design.
          return (
            running.getRoom(roomId)?.isSpaceRoom() === true &&
            !state.invites.some((invite) => invite.roomId === roomId)
          );
        });
        return !stopped;
      } catch {
        return false;
      } finally {
        queueRefresh();
      }
    },

    async declineInvite(roomId) {
      const running = client;
      if (!running) return false;
      try {
        await running.leave(roomId);
      } catch {
        return false;
      } finally {
        queueRefresh();
      }
      // Drops the room from the account as well; an invitation leaves nothing worth keeping.
      await running.forget(roomId).catch(() => {});
      queueRefresh();
      return true;
    },

    reconnect() {
      client?.retryImmediately();
    },

    stop() {
      shutDown('stopped');
    },
  };
}
