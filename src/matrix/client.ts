import type {MatrixClient, MatrixEvent, Room} from 'matrix-js-sdk/lib/matrix.js';
import type {FetchLike} from '../auth/oidc';
import {type AccessTokenSource, createAuthorizedFetch} from './authFetch';
import {describeEvent} from './messages';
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
  /** Messages fetched by one `loadOlder`. */
  pageSize?: number;
};

/**
 * The chat of one session. The interface reads `state` and calls the
 * functions; what they do shows up in the state.
 */
export type ChatClient = {
  state: ReadableStore<ChatState>;
  /** Selects the room whose history `state.timeline` holds; null for none. */
  selectRoom(roomId: string | null): void;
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

/**
 * Starts the Matrix client for a session and keeps the state up to date until
 * `stop`. matrix-js-sdk is loaded here, on first use. Nothing is persisted:
 * the SDK keeps rooms and messages in memory only, so nothing of a previous
 * user can be left behind. There is no encryption (the server refuses it), the
 * crypto part of the SDK is never initialised.
 */
export function startChatClient(options: ChatClientOptions): ChatClient {
  const store = createStore<ChatState>({...emptyChatState, connection: 'loading'});
  const pageSize = options.pageSize ?? 30;

  let sdk: MatrixSdk | null = null;
  let client: MatrixClient | null = null;
  let stopped = false;
  let connection: ConnectionState = 'loading';
  let selectedRoomId: string | null = null;
  let refreshQueued = false;
  const loadingOlder = new Set<string>();

  /** Ends everything and leaves an empty state with this connection state. */
  function shutDown(finalState: 'stopped' | 'signed-out'): void {
    if (stopped) return;
    stopped = true;
    connection = finalState;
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
    return {
      id: room.roomId,
      name: room.name,
      lastMessage,
      // Without anything to show, the latest event of any kind counts (0 if there is none).
      lastActivity: lastMessage?.timestamp ?? Math.max(room.getLastActiveTimestamp(), 0),
      unreadCount: room.getUnreadNotificationCount(sdk.NotificationCountType.Total) ?? 0,
    };
  }

  function toInvite(room: Room): Invite {
    const inviterId = room.getMember(options.userId)?.events.member?.getSender() ?? '';
    return {
      roomId: room.roomId,
      roomName: room.name,
      isSpace: room.isSpaceRoom(),
      inviterId,
      inviterName: memberName(room, inviterId),
    };
  }

  function toTimeline(room: Room): Timeline {
    const events = liveEvents(room);
    return {
      roomId: room.roomId,
      messages: events.map((event) => toMessage(room, event)).filter((message) => message !== null),
      // The token alone does not tell: servers hand one out even at the start of a room.
      hasMore:
        room.oldState.paginationToken !== null &&
        !events.some((event) => event.getType() === 'm.room.create'),
      loadingMore: loadingOlder.has(room.roomId),
    };
  }

  /** The selected room, if the user is (still) in it. */
  function selectedRoom(): Room | null {
    const room = selectedRoomId ? client?.getRoom(selectedRoomId) : null;
    return room?.getMyMembership() === 'join' ? room : null;
  }

  function refresh(): void {
    if (stopped) return;
    if (!client) {
      store.set({...emptyChatState, connection});
      return;
    }
    const rooms: RoomSummary[] = [];
    const invites: Invite[] = [];
    for (const room of client.getRooms()) {
      const membership = room.getMyMembership();
      if (membership === 'invite') invites.push(toInvite(room));
      // Spaces group rooms; they are no chat rooms themselves.
      else if (membership === 'join' && !room.isSpaceRoom()) rooms.push(toSummary(room));
    }
    rooms.sort((a, b) => b.lastActivity - a.lastActivity || a.name.localeCompare(b.name));
    invites.sort((a, b) => a.roomName.localeCompare(b.roomName));
    const room = selectedRoom();
    store.set({connection, rooms, invites, timeline: room ? toTimeline(room) : null});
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

    const {ClientEvent, HttpApiEvent, MatrixEventEvent, RoomEvent, RoomMemberEvent, SyncState} =
      sdk;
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
    });
    client = created;

    created.on(ClientEvent.Sync, (state, _previous, data) => {
      if (state === SyncState.Prepared || state === SyncState.Syncing) {
        connection = 'ready';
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
      RoomEvent.Timeline,
      RoomEvent.TimelineReset,
      RoomEvent.Name,
      RoomEvent.MyMembership,
      RoomEvent.Receipt,
      RoomEvent.Redaction,
      RoomEvent.LocalEchoUpdated,
      RoomMemberEvent.Name,
      MatrixEventEvent.Replaced,
    ];
    const emitter = created as unknown as {on(event: string, listener: () => void): void};
    for (const change of changes) emitter.on(change, queueRefresh);

    try {
      await created.startClient({
        initialSyncLimit: options.initialSyncLimit ?? 20,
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
      selectedRoomId = roomId;
      refresh();
    },

    async loadOlder() {
      const room = selectedRoom();
      if (!client || !room || loadingOlder.has(room.roomId)) return;
      if (!toTimeline(room).hasMore) return;
      loadingOlder.add(room.roomId);
      refresh();
      try {
        await client.scrollback(room, pageSize);
      } catch {
        // Not reachable: the connection state tells; the next call tries again.
      } finally {
        loadingOlder.delete(room.roomId);
        refresh();
      }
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
