import {describe, expect, it, vi} from 'vitest';
import {createMockHomeserver, type MockHomeserver} from '../mocks/homeserver';

const homeserverUrl = 'https://matrix.example.org';
const alice = '@alice:matrix.example.org';
const bob = '@bob:matrix.example.org';
const roomId = '!room:matrix.example.org';
const authorization = {Authorization: 'Bearer test-access'};

type SyncEvent = {
  type: string;
  event_id: string;
  state_key?: string;
  content: Record<string, unknown>;
};
type JoinedRoom = {
  unread_notifications?: {notification_count?: number; highlight_count?: number};
  unread_thread_notifications?: Record<
    string,
    {notification_count?: number; highlight_count?: number}
  >;
  timeline: {events: SyncEvent[]; limited: boolean; prev_batch?: string};
  state: {events: SyncEvent[]};
  ephemeral: {events: Array<{type: string; content: Record<string, unknown>}>};
};
type SyncBody = {
  next_batch: string;
  rooms: {
    join: Record<string, JoinedRoom>;
    invite: Record<string, {invite_state: {events: SyncEvent[]}}>;
    leave: Record<string, unknown>;
  };
};

function setup(syncHoldMs = 40): MockHomeserver {
  const homeserver = createMockHomeserver({baseUrl: homeserverUrl, userId: alice, syncHoldMs});
  homeserver.devices.push({
    userId: alice,
    deviceId: 'DEVICE',
    accessToken: 'test-access',
    refreshToken: 'test-refresh',
  });
  return homeserver;
}

function request(
  homeserver: MockHomeserver,
  method: string,
  path: string,
  body?: Record<string, unknown>,
) {
  return homeserver.handle({
    method,
    url: `${homeserverUrl}${path}`,
    headers: authorization,
    body: body === undefined ? null : JSON.stringify(body),
  });
}

function sync(
  homeserver: MockHomeserver,
  since?: string,
  room?: Record<string, unknown>,
): SyncBody {
  const params = new URLSearchParams({timeout: '0'});
  if (since !== undefined) params.set('since', since);
  if (room !== undefined) params.set('filter', JSON.stringify({room}));
  const response = request(homeserver, 'GET', `/_matrix/client/v3/sync?${params}`);
  expect(response.status).toBe(200);
  return JSON.parse(response.body) as SyncBody;
}

function pendingSync(homeserver: MockHomeserver, since: string, signal?: AbortSignal) {
  const params = new URLSearchParams({since, timeout: '30000', set_presence: 'offline'});
  return homeserver.respond(
    {
      method: 'GET',
      url: `${homeserverUrl}/_matrix/client/v3/sync?${params}`,
      headers: authorization,
    },
    signal,
  );
}

const joined = (body: SyncBody, id = roomId) => body.rooms.join[id];
const roomPath = (id: string, action: string) =>
  `/_matrix/client/v3/rooms/${encodeURIComponent(id)}/${action}`;

const threadContent = (rootId: string) => ({
  msgtype: 'm.text',
  body: 'im Thread',
  'm.relates_to': {
    rel_type: 'm.thread',
    event_id: rootId,
    is_falling_back: true,
    'm.in_reply_to': {event_id: rootId},
  },
});

describe('mock homeserver sync notifications', () => {
  it('reports counters initially and omits a quiet room incrementally', () => {
    const homeserver = setup();
    homeserver.addRoom({id: roomId, unread: 2, highlight: 1});
    homeserver.addRoom({id: '!zero:matrix.example.org'});

    const first = sync(homeserver);
    expect(joined(first).unread_notifications).toEqual({
      notification_count: 2,
      highlight_count: 1,
    });
    expect(joined(first, '!zero:matrix.example.org').unread_notifications).toEqual({
      notification_count: 0,
      highlight_count: 0,
    });

    const quiet = sync(homeserver, first.next_batch);
    expect(quiet.rooms.join).toEqual({});
  });

  it('sends a counter with a new message and then treats it as unchanged', () => {
    const homeserver = setup();
    homeserver.addRoom({id: roomId});
    const first = sync(homeserver);

    homeserver.addEvent(roomId, {sender: bob, body: 'hello'});
    const next = sync(homeserver, first.next_batch);
    expect(joined(next).unread_notifications).toEqual({notification_count: 1});

    const quiet = sync(homeserver, next.next_batch);
    expect(quiet.rooms.join[roomId]).toBeUndefined();
  });

  it('separates opted-in thread counters and clears them with read markers', () => {
    const homeserver = setup();
    homeserver.addRoom({id: roomId, events: [{sender: bob, body: 'Thread root'}]});
    const rootId = homeserver.rooms.get(roomId)!.events.at(-1)!.event_id;
    const thread = homeserver.addEvent(roomId, {sender: bob, content: threadContent(rootId)});
    const filter = {timeline: {unread_thread_notifications: true}};

    const optedIn = sync(homeserver, undefined, filter);
    expect(joined(optedIn).unread_notifications).toEqual({
      notification_count: 0,
      highlight_count: 0,
    });
    expect(joined(optedIn).unread_thread_notifications).toEqual({
      [rootId]: {notification_count: 1, highlight_count: 0},
    });

    const combined = sync(homeserver, undefined, {
      timeline: {unread_thread_notifications: false},
    });
    expect(joined(combined).unread_notifications?.notification_count).toBe(1);
    expect(joined(combined).unread_thread_notifications).toBeUndefined();

    const response = request(homeserver, 'POST', roomPath(roomId, 'read_markers'), {
      'm.fully_read': thread.event_id,
      'm.read': thread.event_id,
    });
    expect(response.status).toBe(200);
    const read = sync(homeserver, optedIn.next_batch, filter);
    expect(joined(read).unread_notifications).toEqual({
      notification_count: 0,
      highlight_count: 0,
    });
    expect(joined(read).unread_thread_notifications ?? {}).toEqual({});
    expect(homeserver.rooms.get(roomId)!.threadUnread.size).toBe(0);
  });

  it('clears and echoes only the addressed thread for a threaded receipt', () => {
    const homeserver = setup();
    homeserver.addRoom({
      id: roomId,
      events: [
        {sender: bob, body: 'Root one'},
        {sender: bob, body: 'Root two'},
      ],
      unread: 1,
    });
    const events = homeserver.rooms.get(roomId)!.events;
    const firstRoot = events.find((event) => event.content.body === 'Root one')!.event_id;
    const secondRoot = events.find((event) => event.content.body === 'Root two')!.event_id;
    const firstThread = homeserver.addEvent(roomId, {
      sender: bob,
      content: threadContent(firstRoot),
    });
    homeserver.addEvent(roomId, {sender: bob, content: threadContent(secondRoot)});
    const filter = {timeline: {unread_thread_notifications: true}};
    const first = sync(homeserver, undefined, filter);

    const response = request(
      homeserver,
      'POST',
      roomPath(roomId, `receipt/m.read/${encodeURIComponent(firstThread.event_id)}`),
      {thread_id: firstRoot},
    );
    expect(response.status).toBe(200);
    const next = sync(homeserver, first.next_batch, filter);
    expect(joined(next).unread_notifications?.notification_count).toBe(1);
    expect(joined(next).unread_thread_notifications).toEqual({
      [firstRoot]: {notification_count: 0, highlight_count: 0},
      [secondRoot]: {notification_count: 1, highlight_count: 0},
    });
    expect(joined(next).ephemeral.events[0].content).toHaveProperty(firstThread.event_id, {
      'm.read': {[alice]: {ts: expect.any(Number), thread_id: firstRoot}},
    });
    expect(homeserver.rooms.get(roomId)!.unread).toBe(1);
  });

  it('keeps a zero-limit window quiet for notification counters', () => {
    const homeserver = setup();
    homeserver.addRoom({id: roomId});
    const filter = {timeline: {limit: 0}};
    const first = sync(homeserver, undefined, filter);
    expect(joined(first).unread_notifications).toBeUndefined();

    homeserver.addEvent(roomId, {sender: bob, body: 'hidden by the limit'});
    const next = sync(homeserver, first.next_batch, filter);
    expect(joined(next).timeline.events).toEqual([]);
    expect(joined(next).timeline.limited).toBe(true);
    expect(joined(next).unread_notifications).toBeUndefined();
  });

  it('wakes a waiting sync for a public read receipt and returns zero', async () => {
    const homeserver = setup(1000);
    homeserver.addRoom({id: roomId, unread: 2});
    const first = sync(homeserver);
    const pending = pendingSync(homeserver, first.next_batch);
    await vi.waitFor(() => expect(homeserver.openSyncs()).toBe(1));
    const eventId = homeserver.rooms.get(roomId)!.events.at(-1)!.event_id;

    const receipt = request(
      homeserver,
      'POST',
      roomPath(roomId, `receipt/m.read/${encodeURIComponent(eventId)}`),
      {},
    );
    expect(receipt.status).toBe(200);
    const body = JSON.parse((await pending).body) as SyncBody;
    expect(joined(body).unread_notifications).toEqual({
      notification_count: 0,
      highlight_count: 0,
    });
    expect(homeserver.openSyncs()).toBe(0);
  });

  it('does not reset or advance the stream for a repeated receipt', () => {
    const homeserver = setup();
    homeserver.addRoom({id: roomId, unread: 1});
    const first = sync(homeserver);
    const eventId = homeserver.rooms.get(roomId)!.events.at(-1)!.event_id;
    const path = roomPath(roomId, `receipt/m.read/${encodeURIComponent(eventId)}`);

    request(homeserver, 'POST', path, {});
    const read = sync(homeserver, first.next_batch);
    expect(joined(read).unread_notifications?.notification_count).toBe(0);
    const at = homeserver.rooms.get(roomId)!.readUpTo!.at;

    request(homeserver, 'POST', path, {});
    expect(homeserver.rooms.get(roomId)!.readUpTo!.at).toBe(at);
    expect(sync(homeserver, read.next_batch).rooms.join[roomId]).toBeUndefined();

    homeserver.setUnread(roomId, 2);
    homeserver.readElsewhere(roomId, eventId);
    expect(homeserver.rooms.get(roomId)!.unread).toBe(0);
  });

  it('models a read in another client without logging a request', async () => {
    const homeserver = setup(1000);
    homeserver.addRoom({id: roomId, unread: 1});
    const first = sync(homeserver);
    const pending = pendingSync(homeserver, first.next_batch);
    await vi.waitFor(() => expect(homeserver.openSyncs()).toBe(1));
    const before = homeserver.requests.length;
    const eventId = homeserver.rooms.get(roomId)!.events[0].event_id;

    homeserver.readElsewhere(roomId, eventId);
    expect(homeserver.requests).toHaveLength(before);
    expect(homeserver.rooms.get(roomId)!.readUpTo?.eventId).toBe(eventId);
    const body = JSON.parse((await pending).body) as SyncBody;
    expect(joined(body).unread_notifications?.notification_count).toBe(0);

    const latest = homeserver.rooms.get(roomId)!.events.at(-1)!.event_id;
    homeserver.readElsewhere(roomId);
    expect(homeserver.rooms.get(roomId)!.readUpTo?.eventId).toBe(latest);
    expect(homeserver.requests).toHaveLength(before);
  });

  it('supports private read receipts for the same counter reset', async () => {
    const homeserver = setup(1000);
    homeserver.addRoom({id: roomId, unread: 1});
    const first = sync(homeserver);
    const pending = pendingSync(homeserver, first.next_batch);
    await vi.waitFor(() => expect(homeserver.openSyncs()).toBe(1));
    const eventId = homeserver.rooms.get(roomId)!.events.at(-1)!.event_id;

    request(
      homeserver,
      'POST',
      roomPath(roomId, `receipt/m.read.private/${encodeURIComponent(eventId)}`),
      {},
    );
    const body = JSON.parse((await pending).body) as SyncBody;
    expect(joined(body).unread_notifications?.notification_count).toBe(0);
    expect(joined(body).ephemeral.events[0].content).toHaveProperty(eventId, {
      'm.read.private': {[alice]: {ts: expect.any(Number)}},
    });
  });

  it('publishes an explicit setUnread value even without a timeline event', () => {
    const homeserver = setup();
    homeserver.addRoom({id: roomId});
    const first = sync(homeserver);

    // This is the documented test-helper exception to the quiet-round gate.
    homeserver.setUnread(roomId, 4);
    const next = sync(homeserver, first.next_batch);
    expect(joined(next).unread_notifications).toEqual({
      notification_count: 4,
      highlight_count: 0,
    });
  });

  it('does not count own messages or notices', () => {
    const homeserver = setup();
    homeserver.addRoom({id: roomId});
    const first = sync(homeserver);

    homeserver.addEvent(roomId, {sender: alice, body: 'own'});
    homeserver.addEvent(roomId, {
      sender: bob,
      content: {msgtype: 'm.notice', body: 'notice'},
    });
    const next = sync(homeserver, first.next_batch);
    expect(joined(next).unread_notifications?.notification_count ?? 0).toBe(0);
  });
});

describe('mock homeserver sync filters and membership', () => {
  it('applies exact timeline types and not_types after choosing the counter window', () => {
    const homeserver = setup();
    homeserver.addRoom({id: roomId, name: 'Room'});
    const first = sync(homeserver);
    homeserver.addEvent(roomId, {sender: bob, body: 'filtered out'});

    const filtered = sync(homeserver, first.next_batch, {
      timeline: {not_types: ['m.room.message']},
    });
    expect(joined(filtered).timeline.events).toEqual([]);
    // Tuwunel decides this gate before applying the timeline type filter.
    expect(joined(filtered).unread_notifications?.notification_count).toBe(1);

    const exact = sync(homeserver, first.next_batch, {timeline: {types: ['m.room.*']}});
    expect(joined(exact).timeline.events).toEqual([]);

    homeserver.addEvent(roomId, {sender: bob, body: 'shown'});
    const typed = sync(homeserver, filtered.next_batch, {
      timeline: {types: ['m.room.message']},
    });
    expect(joined(typed).timeline.events.map((event) => event.type)).toEqual(['m.room.message']);
  });

  it('applies state types and keeps filtered state changes visible incrementally', () => {
    const homeserver = setup();
    homeserver.addRoom({id: roomId, name: 'Before'});
    const filter = {
      timeline: {types: ['m.room.message']},
      state: {types: ['m.room.name']},
    };
    const first = sync(homeserver, undefined, filter);
    expect(joined(first).state.events.map((event) => event.type)).toEqual(['m.room.name']);

    homeserver.addEvent(roomId, {
      type: 'm.room.name',
      sender: bob,
      state_key: '',
      content: {name: 'After'},
    });
    const next = sync(homeserver, first.next_batch, filter);
    expect(joined(next).timeline.events).toEqual([]);
    expect(joined(next).state.events.map((event) => event.type)).toEqual(['m.room.name']);
    expect(joined(next).state.events[0].content).toEqual({name: 'After'});
  });

  it('honours room.rooms and not_rooms', () => {
    const homeserver = setup();
    homeserver.addRoom({id: roomId});
    expect(sync(homeserver, undefined, {rooms: ['!other:matrix.example.org']}).rooms.join).toEqual({});
    expect(sync(homeserver, undefined, {not_rooms: [roomId]}).rooms.join).toEqual({});
    expect(sync(homeserver, undefined, {rooms: [roomId]}).rooms.join[roomId]).toBeDefined();
  });

  it('sends invites only when new, then join and leave transitions once', () => {
    const homeserver = setup();
    homeserver.addInvite({id: '!invite:matrix.example.org', name: 'Planning', inviter: bob, space: true});
    const first = sync(homeserver);
    const invite = first.rooms.invite['!invite:matrix.example.org'];
    expect(invite).toBeDefined();
    expect(invite.invite_state.events.at(-1)).toMatchObject({
      type: 'm.room.member',
      state_key: alice,
      content: {membership: 'invite'},
    });
    expect(invite.invite_state.events[0].content).toMatchObject({type: 'm.space'});
    expect(invite).not.toHaveProperty('unread_notifications');

    const quiet = sync(homeserver, first.next_batch);
    expect(quiet.rooms.invite).toEqual({});
    homeserver.addInvite({id: '!new:matrix.example.org', inviter: bob});
    const newInvite = sync(homeserver, quiet.next_batch);
    expect(newInvite.rooms.invite['!new:matrix.example.org']).toBeDefined();
    expect(newInvite.rooms.invite['!invite:matrix.example.org']).toBeUndefined();

    request(homeserver, 'POST', '/_matrix/client/v3/join/%21new%3Amatrix.example.org', {});
    const joinedBody = sync(homeserver, newInvite.next_batch);
    expect(joinedBody.rooms.join['!new:matrix.example.org']).toBeDefined();
    expect(joinedBody.rooms.invite['!new:matrix.example.org']).toBeUndefined();
    const afterJoin = sync(homeserver, joinedBody.next_batch);
    expect(afterJoin.rooms.join['!new:matrix.example.org']).toBeUndefined();

    request(
      homeserver,
      'POST',
      roomPath('!invite:matrix.example.org', 'leave'),
      {},
    );
    const left = sync(homeserver, afterJoin.next_batch);
    expect(left.rooms.leave['!invite:matrix.example.org']).toBeDefined();
    expect(left.rooms.invite['!invite:matrix.example.org']).toBeUndefined();
    const afterLeave = sync(homeserver, left.next_batch);
    expect(afterLeave.rooms.leave['!invite:matrix.example.org']).toBeUndefined();
  });

  it('sends a joined room leave once', () => {
    const homeserver = setup();
    homeserver.addRoom({id: roomId});
    const first = sync(homeserver);

    request(homeserver, 'POST', roomPath(roomId, 'leave'), {});
    const left = sync(homeserver, first.next_batch);
    expect(left.rooms.leave[roomId]).toBeDefined();
    expect(sync(homeserver, left.next_batch).rooms.leave[roomId]).toBeUndefined();
  });
});

describe('mock homeserver open sync counters', () => {
  it('tracks simultaneous requests and their high-water mark', async () => {
    const homeserver = setup(1000);
    homeserver.addRoom({id: roomId});
    const first = sync(homeserver);
    const one = pendingSync(homeserver, first.next_batch);
    const two = pendingSync(homeserver, first.next_batch);
    expect(homeserver.openSyncs()).toBe(2);
    expect(homeserver.maxOpenSyncs()).toBe(2);

    homeserver.addEvent(roomId, {sender: bob, body: 'wake both'});
    await Promise.all([one, two]);
    expect(homeserver.openSyncs()).toBe(0);
    expect(homeserver.maxOpenSyncs()).toBe(2);
  });

  it('decrements after timeout and abort', async () => {
    const homeserver = setup(10);
    homeserver.addRoom({id: roomId});
    const first = sync(homeserver);
    await pendingSync(homeserver, first.next_batch);
    expect(homeserver.openSyncs()).toBe(0);

    const controller = new AbortController();
    const params = new URLSearchParams({since: first.next_batch, timeout: '30000'});
    const pending = homeserver.fetch(`${homeserverUrl}/_matrix/client/v3/sync?${params}`, {
      headers: authorization,
      signal: controller.signal,
    });
    expect(homeserver.openSyncs()).toBe(1);
    const rejection = expect(pending).rejects.toMatchObject({name: 'AbortError'});
    controller.abort();
    await rejection;
    expect(homeserver.openSyncs()).toBe(0);
    expect(homeserver.maxOpenSyncs()).toBe(1);
  });
});

describe('mock homeserver agent answers and reactions', () => {
  it('builds MindRoom edits with explicit timestamps and exposes them in sync and history', () => {
    const homeserver = setup();
    homeserver.addRoom({id: roomId});
    const original = homeserver.addEvent(roomId, {
      sender: bob,
      origin_server_ts: 1000,
      content: {msgtype: 'm.text', body: 'Thinking...', 'io.mindroom.stream_status': 'pending'},
    });
    const first = sync(homeserver);
    const newContent = {
      msgtype: 'm.notice',
      body: 'Answer',
      'io.mindroom.stream_status': 'streaming',
      'io.mindroom.ai_run': {model: {display_name: 'Claude'}, version: 1},
    };

    const edit = homeserver.addEdit(roomId, original.event_id, newContent, {
      origin_server_ts: 2000,
    });
    expect(edit).toMatchObject({
      type: 'm.room.message',
      sender: bob,
      origin_server_ts: 2000,
      content: {
        ...newContent,
        'm.new_content': newContent,
        'm.relates_to': {rel_type: 'm.replace', event_id: original.event_id},
      },
    });
    const next = sync(homeserver, first.next_batch);
    expect(joined(next).timeline.events.map((event) => event.event_id)).toContain(edit.event_id);

    const from = homeserver.rooms.get(roomId)!.events.length;
    const history = request(
      homeserver,
      'GET',
      roomPath(roomId, `messages?dir=b&from=t${from}&limit=20`),
    );
    expect(history.status).toBe(200);
    const body = JSON.parse(history.body) as {chunk: Array<{event_id: string}>};
    expect(body.chunk.map((event) => event.event_id)).toContain(edit.event_id);
  });

  it('accepts permitted reactions, reports them and enforces their power level', () => {
    const homeserver = setup();
    homeserver.addRoom({
      id: roomId,
      creator: bob,
      members: {[bob]: 'Bob', [alice]: {powerLevel: 0}},
      powerLevels: {events_default: 0, events: {'m.reaction': 0}},
      events: [{sender: bob, body: 'Question'}],
      unread: 1,
    });
    homeserver.addRoom({
      id: '!denied:matrix.example.org',
      creator: bob,
      members: {[bob]: 'Bob', [alice]: {powerLevel: 0}},
      powerLevels: {events_default: 0, events: {'m.reaction': 1}},
    });
    const target = homeserver.rooms
      .get(roomId)!
      .events.find((event) => event.content.body === 'Question')!;
    const first = sync(homeserver);
    const content = {
      'm.relates_to': {rel_type: 'm.annotation', event_id: target.event_id, key: '🛑'},
    };

    const accepted = request(
      homeserver,
      'PUT',
      roomPath(roomId, 'send/m.reaction/txn-stop'),
      content,
    );
    expect(accepted.status).toBe(200);
    expect(homeserver.reactions(roomId)).toEqual([
      {
        eventId: expect.any(String),
        sender: alice,
        relatesTo: target.event_id,
        key: '🛑',
      },
    ]);
    expect(homeserver.rooms.get(roomId)!.unread).toBe(1);
    const next = sync(homeserver, first.next_batch);
    expect(joined(next).timeline.events.some((event) => event.type === 'm.reaction')).toBe(true);
    expect(joined(next).unread_notifications?.notification_count).toBe(1);

    const denied = request(
      homeserver,
      'PUT',
      roomPath('!denied:matrix.example.org', 'send/m.reaction/txn-denied'),
      content,
    );
    expect(denied.status).toBe(403);
    expect(JSON.parse(denied.body)).toMatchObject({errcode: 'M_FORBIDDEN'});
    expect(homeserver.reactions('!denied:matrix.example.org')).toEqual([]);
  });
});
