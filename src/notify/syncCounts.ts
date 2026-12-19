/**
 * Defensive, SDK-free reduction of Matrix `/sync` answers to the unread counts
 * shown by the app. Missing fields mean "unchanged", not zero.
 */

export type SyncInvite = {
  roomName?: string;
  /** Empty when the invitation did not contain a usable inviter event. */
  inviterId: string;
  inviterName?: string;
  isSpace: boolean;
};

/**
 * Immutable-by-convention snapshot. The additional sets and maps remember
 * membership, spaces and display names across incremental sync answers.
 * Callers must not mutate the maps, sets, or their nested maps.
 */
export type SyncCountsState = {
  /** Token for the next incremental request; null before the first valid answer. */
  since: string | null;
  /** Joined, non-space rooms and their notification counts. */
  rooms: ReadonlyMap<string, number>;
  /** Every open invitation, including invitations to spaces. */
  invites: ReadonlyMap<string, SyncInvite>;
  joinedRoomIds: ReadonlySet<string>;
  /** Remembered permanently: a room's create event does not change later. */
  spaceRoomIds: ReadonlySet<string>;
  roomNames: ReadonlyMap<string, string>;
  /** Display names by room id and Matrix user id. */
  memberNames: ReadonlyMap<string, ReadonlyMap<string, string>>;
};

export type SyncTimelineEvent = {
  event_id: string;
  type: string;
  sender: string;
  senderName?: string;
  origin_server_ts: number;
  /** Passed through without inspecting its fields; absent when it is not an object. */
  content?: Record<string, unknown>;
};

export type RoomSyncNews = {
  type: 'room';
  roomId: string;
  roomName?: string;
  previousUnreadCount: number;
  unreadCount: number;
  events: SyncTimelineEvent[];
};

export type InviteSyncNews = {
  type: 'invite';
  roomId: string;
  roomName?: string;
  inviterId: string;
  inviterName?: string;
  isSpace: boolean;
};

/** News is empty for the first valid answer, which only establishes a baseline. */
export type SyncNews = {
  rooms: RoomSyncNews[];
  invites: InviteSyncNews[];
};

export type ApplySyncResult = {
  /** False when the answer or its `next_batch` is unusable; state is then identical. */
  ok: boolean;
  state: SyncCountsState;
  news: SyncNews;
};

export type CountSummary = {
  total: number;
  /**
   * The only joined, non-space room with unread messages, but only when there
   * are no open invitations. Otherwise null. This is the header's direct-open case.
   */
  singleUnreadRoomId: string | null;
};

export type CountedRoom = {
  id: string;
  unreadCount: number;
};

type UnknownRecord = Record<string, unknown>;
type RoomEntry = {roomId: string; room: UnknownRecord};

type Draft = {
  rooms: Map<string, number>;
  invites: Map<string, SyncInvite>;
  joinedRoomIds: Set<string>;
  spaceRoomIds: Set<string>;
  roomNames: Map<string, string>;
  memberNames: Map<string, Map<string, string>>;
};

function record(value: unknown): UnknownRecord | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function eventArray(container: unknown): unknown[] {
  if (Array.isArray(container)) return container;
  return array(record(container)?.events);
}

function stateAndTimelineEvents(room: UnknownRecord): unknown[] {
  return [
    ...eventArray(room.state),
    ...eventArray(room.state_after),
    ...eventArray(room.timeline),
  ];
}

function roomEntries(value: unknown): RoomEntry[] {
  const rooms = record(value);
  if (!rooms) return [];
  const result: RoomEntry[] = [];
  for (const [roomId, value] of Object.entries(rooms)) {
    const room = record(value);
    if (roomId !== '' && room) result.push({roomId, room});
  }
  return result;
}

function validCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function emptyNews(): SyncNews {
  return {rooms: [], invites: []};
}

/** Returns a fresh empty baseline for a new background synchronization. */
export function createEmptySyncCountsState(): SyncCountsState {
  return {
    since: null,
    rooms: new Map(),
    invites: new Map(),
    joinedRoomIds: new Set(),
    spaceRoomIds: new Set(),
    roomNames: new Map(),
    memberNames: new Map(),
  };
}

function copyDraft(state: SyncCountsState): Draft {
  const memberNames = new Map<string, Map<string, string>>();
  for (const [roomId, names] of state.memberNames) {
    memberNames.set(roomId, new Map(names));
  }
  return {
    rooms: new Map(state.rooms),
    invites: new Map(state.invites),
    joinedRoomIds: new Set(state.joinedRoomIds),
    spaceRoomIds: new Set(state.spaceRoomIds),
    roomNames: new Map(state.roomNames),
    memberNames,
  };
}

function remembersSpace(events: unknown[]): boolean {
  return events.some((value) => {
    const event = record(value);
    const content = record(event?.content);
    return event?.type === 'm.room.create' && content?.type === 'm.space';
  });
}

/** Reads only the name and display-name fields needed by counts and news. */
function rememberMetadata(roomId: string, events: unknown[], draft: Draft): void {
  for (const value of events) {
    const event = record(value);
    if (!event) continue;
    const content = record(event.content);
    if (event.type === 'm.room.name' && typeof content?.name === 'string') {
      draft.roomNames.set(roomId, content.name);
    }
    if (event.type !== 'm.room.member' || typeof event.state_key !== 'string') continue;
    if (typeof content?.displayname !== 'string') continue;
    let names = draft.memberNames.get(roomId);
    if (!names) {
      names = new Map();
      draft.memberNames.set(roomId, names);
    }
    if (content.displayname === '') names.delete(event.state_key);
    else names.set(event.state_key, content.displayname);
  }
}

function ownInvite(events: unknown[], userId: string | undefined): UnknownRecord | null {
  const invitations = events
    .map(record)
    .filter((event): event is UnknownRecord => event !== null)
    .filter(
      (event) =>
        event.type === 'm.room.member' && record(event.content)?.membership === 'invite',
    );
  if (userId) {
    return invitations.findLast((event) => event.state_key === userId) ?? null;
  }
  return invitations.findLast(() => true) ?? null;
}

function displayName(events: unknown[], userId: string): string | undefined {
  if (!userId) return undefined;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = record(events[index]);
    if (event?.type !== 'm.room.member' || event.state_key !== userId) continue;
    const name = record(event.content)?.displayname;
    if (typeof name === 'string' && name !== '') return name;
  }
  return undefined;
}

function newsEvents(events: unknown[], names: ReadonlyMap<string, string> | undefined) {
  const result: SyncTimelineEvent[] = [];
  for (const value of events) {
    const event = record(value);
    if (
      !event ||
      typeof event.event_id !== 'string' ||
      event.event_id === '' ||
      typeof event.type !== 'string' ||
      typeof event.sender !== 'string' ||
      event.sender === '' ||
      typeof event.origin_server_ts !== 'number' ||
      !Number.isSafeInteger(event.origin_server_ts) ||
      event.origin_server_ts < 0
    ) {
      continue;
    }
    const content = record(event.content);
    const senderName = names?.get(event.sender);
    result.push({
      event_id: event.event_id,
      type: event.type,
      sender: event.sender,
      ...(senderName !== undefined ? {senderName} : {}),
      origin_server_ts: event.origin_server_ts,
      ...(content ? {content} : {}),
    });
  }
  return result;
}

function inviteNews(roomId: string, invite: SyncInvite): InviteSyncNews {
  return {
    type: 'invite',
    roomId,
    ...(invite.roomName !== undefined ? {roomName: invite.roomName} : {}),
    inviterId: invite.inviterId,
    ...(invite.inviterName !== undefined ? {inviterName: invite.inviterName} : {}),
    isSpace: invite.isSpace,
  };
}

function mapsEqual<V>(
  left: ReadonlyMap<string, V>,
  right: ReadonlyMap<string, V>,
  equal: (left: V, right: V) => boolean = (a, b) => a === b,
): boolean {
  if (left.size !== right.size) return false;
  for (const [key, value] of left) {
    if (!right.has(key) || !equal(value, right.get(key) as V)) return false;
  }
  return true;
}

function setsEqual(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false;
  for (const value of left) if (!right.has(value)) return false;
  return true;
}

function invitesEqual(left: SyncInvite, right: SyncInvite): boolean {
  return (
    left.roomName === right.roomName &&
    left.inviterId === right.inviterId &&
    left.inviterName === right.inviterName &&
    left.isSpace === right.isSpace
  );
}

function memberNamesEqual(
  left: ReadonlyMap<string, ReadonlyMap<string, string>>,
  right: ReadonlyMap<string, ReadonlyMap<string, string>>,
): boolean {
  return mapsEqual(left, right, (a, b) => mapsEqual(a, b));
}

function sameState(state: SyncCountsState, since: string, draft: Draft): boolean {
  return (
    state.since === since &&
    mapsEqual(state.rooms, draft.rooms) &&
    mapsEqual(state.invites, draft.invites, invitesEqual) &&
    setsEqual(state.joinedRoomIds, draft.joinedRoomIds) &&
    setsEqual(state.spaceRoomIds, draft.spaceRoomIds) &&
    mapsEqual(state.roomNames, draft.roomNames) &&
    memberNamesEqual(state.memberNames, draft.memberNames)
  );
}

function reduceSync(
  state: SyncCountsState,
  response: unknown,
  options: {userId?: string},
): ApplySyncResult {
  const body = record(response);
  const nextBatch = body?.next_batch;
  if (!body || typeof nextBatch !== 'string' || nextBatch.trim() === '') {
    return {ok: false, state, news: emptyNews()};
  }

  const rooms = record(body.rooms);
  const joins = roomEntries(rooms?.join);
  const invites = roomEntries(rooms?.invite);
  const leaves = roomEntries(rooms?.leave);
  const draft = copyDraft(state);
  const first = state.since === null;
  const roomNews: RoomSyncNews[] = [];
  const invitationNews: InviteSyncNews[] = [];
  const userId = typeof options.userId === 'string' && options.userId !== ''
    ? options.userId
    : undefined;

  // Invites first, joins second and leaves last gives deterministic membership
  // precedence even for a malformed answer containing the same room twice.
  for (const {roomId, room} of invites) {
    const invitedEvents = eventArray(room.invite_state);
    const events = [...invitedEvents, ...stateAndTimelineEvents(room)];
    rememberMetadata(roomId, events, draft);
    const own = ownInvite(invitedEvents, userId);
    const inviterId = typeof own?.sender === 'string' ? own.sender : '';
    const isSpace = draft.spaceRoomIds.has(roomId) || remembersSpace(events);
    if (isSpace) draft.spaceRoomIds.add(roomId);
    const inviterName =
      displayName(events, inviterId) ?? draft.memberNames.get(roomId)?.get(inviterId);
    const invite: SyncInvite = {
      ...(draft.roomNames.has(roomId) ? {roomName: draft.roomNames.get(roomId)} : {}),
      inviterId,
      ...(inviterName !== undefined ? {inviterName} : {}),
      isSpace,
    };
    draft.invites.set(roomId, invite);
    draft.joinedRoomIds.delete(roomId);
    draft.rooms.delete(roomId);
    if (!first && !state.invites.has(roomId)) invitationNews.push(inviteNews(roomId, invite));
  }

  for (const {roomId, room} of joins) {
    const events = stateAndTimelineEvents(room);
    rememberMetadata(roomId, events, draft);
    if (remembersSpace(events)) draft.spaceRoomIds.add(roomId);
    draft.joinedRoomIds.add(roomId);
    draft.invites.delete(roomId);

    const previousUnreadCount = state.rooms.get(roomId) ?? 0;
    if (draft.spaceRoomIds.has(roomId)) {
      draft.rooms.delete(roomId);
      continue;
    }

    const unread = record(room.unread_notifications);
    const reported = unread?.notification_count;
    let unreadCount = draft.rooms.get(roomId) ?? previousUnreadCount;
    if (validCount(reported)) unreadCount = reported;
    else if (!draft.rooms.has(roomId) && !state.rooms.has(roomId)) unreadCount = 0;
    draft.rooms.set(roomId, unreadCount);

    const timeline = newsEvents(
      eventArray(room.timeline),
      draft.memberNames.get(roomId),
    );
    if (!first && (timeline.length > 0 || previousUnreadCount !== unreadCount)) {
      const roomName = draft.roomNames.get(roomId);
      roomNews.push({
        type: 'room',
        roomId,
        ...(roomName !== undefined ? {roomName} : {}),
        previousUnreadCount,
        unreadCount,
        events: timeline,
      });
    }
  }

  for (const {roomId} of leaves) {
    draft.joinedRoomIds.delete(roomId);
    draft.rooms.delete(roomId);
    draft.invites.delete(roomId);
  }

  const next: SyncCountsState = {
    since: nextBatch,
    rooms: draft.rooms,
    invites: draft.invites,
    joinedRoomIds: draft.joinedRoomIds,
    spaceRoomIds: draft.spaceRoomIds,
    roomNames: draft.roomNames,
    memberNames: draft.memberNames,
  };
  const news = first
    ? emptyNews()
    : {
        rooms: roomNews.filter(
          (news) =>
            draft.joinedRoomIds.has(news.roomId) &&
            !draft.spaceRoomIds.has(news.roomId) &&
            draft.rooms.has(news.roomId),
        ),
        invites: invitationNews.filter(
          (news) => draft.invites.has(news.roomId) && !draft.joinedRoomIds.has(news.roomId),
        ),
      };
  return {ok: true, state: sameState(state, nextBatch, draft) ? state : next, news};
}

/**
 * Applies one untrusted sync answer without throwing. Invalid counters and
 * events are ignored; an invalid/missing `next_batch` rejects the whole answer.
 */
export function applySync(
  state: SyncCountsState,
  response: unknown,
  options: {userId?: string} = {},
): ApplySyncResult {
  try {
    return reduceSync(state, response, options);
  } catch {
    return {ok: false, state, news: emptyNews()};
  }
}

/**
 * Shared summation for background and live sources. Rooms must already exclude
 * spaces. Invalid counts count as zero and duplicate room ids are counted once.
 */
export function summarizeCounts(
  rooms: Iterable<CountedRoom>,
  inviteCount: number,
): CountSummary {
  const byId = new Map<string, number>();
  for (const room of rooms) {
    if (!room || typeof room.id !== 'string' || room.id === '') continue;
    byId.set(room.id, validCount(room.unreadCount) ? room.unreadCount : 0);
  }
  const invitations = validCount(inviteCount) ? inviteCount : 0;
  let total = invitations;
  const unread: string[] = [];
  for (const [roomId, count] of byId) {
    total += count;
    if (count > 0) unread.push(roomId);
  }
  return {
    total,
    singleUnreadRoomId: invitations === 0 && unread.length === 1 ? unread[0] : null,
  };
}

/** Sums the visible joined rooms and all open invitations of a sync snapshot. */
export function summarizeSyncCounts(state: SyncCountsState): CountSummary {
  return summarizeCounts(
    Array.from(state.rooms, ([id, unreadCount]) => ({id, unreadCount})),
    state.invites.size,
  );
}
