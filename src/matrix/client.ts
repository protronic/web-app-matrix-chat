import type {
  EventType,
  MatrixClient,
  MatrixEvent,
  Room,
  RoomNameState,
} from 'matrix-js-sdk/lib/matrix.js';
import type {FetchLike} from '../auth/oidc';
import {type AccessTokenSource, createAuthorizedFetch} from './authFetch';
import {findDirectRoom, localpart} from './direct';
import {describeEvent} from './messages';
import {formatRoomMemberNames} from './roomName';
import {createStore, type ReadableStore} from './store';
import {
  type ChatState,
  type ConnectionState,
  emptyChatState,
  type Invite,
  type Message,
  type MessageStatus,
  type RoomSummary,
  type Timeline,
} from './types';

export type MatrixSdk = typeof import('./sdk');

export type ChatClientOptions = {
  homeserverUrl: string;
  /** Matrix user id and device id of the session. */
  userId: string;
  deviceId: string;
  /** Access token of the session, renewed when needed (`createTokenSource`). */
  accessToken: AccessTokenSource;
  fetch: FetchLike;
  /** Called once when the homeserver does not accept the session any more. */
  onSignedOut?: () => void;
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
  /** Fetches older messages of the selected room. Never rejects. */
  loadOlder(): Promise<void>;
  /** Sends a text message to the selected room; it shows at once as `sending`. */
  sendText(text: string): void;
  /** Sends a `failed` message of the selected room again. */
  retry(messageId: string): void;
  /** Removes a `failed` message of the selected room. */
  discard(messageId: string): void;
  /** Marks the selected room as read up to its latest message. */
  markRead(): void;
  /** Joins the room of an invitation; false if the homeserver refused. */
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
const roomNameEventType = 'm.room.name' as EventType.RoomName;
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
function isMissingProfile(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as {
    httpStatus?: unknown;
    errcode?: unknown;
    data?: {errcode?: unknown};
  };
  return (
    candidate.httpStatus === 404 &&
    (candidate.errcode === 'M_NOT_FOUND' || candidate.data?.errcode === 'M_NOT_FOUND')
  );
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
  /** The one automatic backfill allowed for the current selection. */
  let autoBackfill: AutoBackfill | null = null;
  /** Normalized SDK names, used only when lazy loading left no member names. */
  const normalizedRoomNames = new WeakMap<Room, {name: string; fromSdkNames: boolean}>();
  /** At most one invited-member load for each SDK room object, including a failed one. */
  const invitedMemberLoads = new WeakSet<Room>();
  const directOpenings = new Map<string, Promise<string | null>>();
  const profileChecks = new Map<string, Promise<ProfileResult>>();
  const profileResults = new Map<string, ProfileResult>();

  /** Ends everything and leaves an empty state with this connection state. */
  function shutDown(finalState: 'stopped' | 'signed-out'): void {
    if (stopped) return;
    stopped = true;
    connection = finalState;
    autoBackfill = null;
    syncedRooms.clear();
    loadingOlder.clear();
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
  function unnamedRoomName(room: Room): string {
    return (
      formatRoomMemberNames(roomMemberNames(room)) || options.emptyRoomName || 'Unnamed room'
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
  function roomDisplayName(room: Room): string {
    const explicit = explicitRoomName(room);
    if (explicit) return explicit;
    const normalized = normalizedRoomNames.get(room);
    if (normalized?.fromSdkNames && normalized.name === room.name) return normalized.name;
    return unnamedRoomName(room);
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

    const message: Message = {
      id: event.getId() ?? '',
      senderId,
      senderName: event.sender?.name || memberName(room, senderId),
      timestamp: event.getTs(),
      own: senderId === options.userId,
      kind: description.kind,
      edited: !event.isRedacted() && event.replacingEvent() !== null,
      status,
    };
    if (description.text !== undefined) message.text = description.text;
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

  function toInvite(room: Room): Invite {
    const directInviter = room.getDMInviter();
    const inviterId =
      directInviter ?? room.getMember(options.userId)?.events.member?.getSender() ?? '';
    return {
      roomId: room.roomId,
      // An incoming DM carries `is_direct` on our own invite member event.
      roomName: directInviter ? directName(room, directInviter) : roomDisplayName(room),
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
      await running.scrollback(room, pageSize);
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
    for (const room of client.getRooms()) {
      const membership = room.getMyMembership();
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

  /** Waits for the public state, not only for the SDK's internal room object. */
  async function waitForRoom(roomId: string, peerId?: string): Promise<void> {
    const arrived = (state: ChatState): boolean => {
      const room = state.rooms.find((candidate) => candidate.id === roomId);
      return room !== undefined && (!peerId || room.directUserId === peerId);
    };
    if (arrived(store.getSnapshot())) return;

    await new Promise<void>((resolve) => {
      let done = false;
      let unsubscribe = () => {};
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        unsubscribe();
        resolve();
      };
      // A missing sync echo must not leave the interface waiting forever.
      const timer = setTimeout(finish, 5000);
      unsubscribe = store.subscribe((state) => {
        if (
          arrived(state) ||
          state.connection === 'stopped' ||
          state.connection === 'signed-out'
        ) {
          finish();
        }
      });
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

  function findEvent(room: Room, messageId: string): MatrixEvent | undefined {
    return liveEvents(room).find((event) => event.getId() === messageId);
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
      const latest = liveEvents(room).findLast(
        (event) => event.status === null || event.status === sdk.EventStatus.SENT,
      );
      const eventId = latest?.getId();
      if (!latest || !eventId) return;
      const {Total, Highlight} = sdk.NotificationCountType;
      const unread = room.getUnreadNotificationCount(Total) > 0;
      if (!unread && room.hasUserReadEvent(options.userId, eventId)) return;
      // The counter does not wait for the homeserver; its next answer confirms it.
      room.setUnreadNotificationCount(Total, 0);
      room.setUnreadNotificationCount(Highlight, 0);
      // Read receipt and read marker in one request.
      client.setRoomReadMarkers(room.roomId, eventId, latest).catch(() => {});
      queueRefresh();
    },

    async acceptInvite(roomId) {
      if (!client) return false;
      try {
        await client.joinRoom(roomId);
        return true;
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
