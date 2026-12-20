import {afterEach, describe, expect, it, vi} from 'vitest';
import {
  type ChatSession,
  createTokenSource,
  type KeyValueStorage,
  readSession,
  writeSession,
} from '../../src/auth/session';
import {
  FILE_REFERENCE_FIELD,
  fileReferenceContent,
  type FileReference,
} from '../../src/files/reference';
import {type ChatClient, type ChatClientOptions, startChatClient} from '../../src/matrix/client';
import {STOP_REACTION_KEY} from '../../src/matrix/messages';
import type {ChatState, NotificationCandidate} from '../../src/matrix/types';
import {createMockHomeserver, type MockHomeserver} from '../mocks/homeserver';

/**
 * The state of the chat with the real matrix-js-sdk against the mocked
 * homeserver: the SDK syncs with the mock (as `fetch`), the tests change what
 * the mock holds and look at the state.
 */

const homeserverUrl = 'https://matrix.example.org';
const openCloudUrl = 'https://cloud.example.org';
const reference: FileReference = {
  id: 'storage$ABC-123!file',
  name: 'report.pdf',
  kind: 'file',
};
const alice = '@alice:matrix.example.org';
const bob = '@bob:matrix.example.org';
const carol = '@carol:matrix.example.org';
const agent = '@mindroom:matrix.example.org';
const others = {[bob]: 'Bob', [carol]: 'Carol'};

function memoryStorage(): KeyValueStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
}

const running: ChatClient[] = [];
afterEach(() => {
  for (const client of running.splice(0)) client.stop();
});

type Setup = {
  homeserver: MockHomeserver;
  storage: KeyValueStorage;
  session: ChatSession;
  onSignedOut: ReturnType<typeof vi.fn<() => void>>;
  start(overrides?: Partial<ChatClientOptions>): ChatClient;
};

/** A homeserver with a signed-in device, and the session for it in a storage. */
function setup(sessionExtras: Partial<ChatSession> = {refreshToken: 'first-refresh'}): Setup {
  // Short long polls: a stopped client must not keep a test waiting.
  const homeserver = createMockHomeserver({baseUrl: homeserverUrl, userId: alice, syncHoldMs: 300});
  homeserver.devices.push({
    userId: alice,
    deviceId: 'DEVICE',
    accessToken: 'first-access',
    refreshToken: 'first-refresh',
  });
  const storage = memoryStorage();
  const session: ChatSession = {
    ownerId: 'alice-id',
    homeserverUrl,
    userId: alice,
    deviceId: 'DEVICE',
    accessToken: 'first-access',
    clientId: 'client',
    tokenEndpoint: `${homeserverUrl}/_tuwunel/oidc/token`,
    ...sessionExtras,
  };
  writeSession(storage, session);
  const onSignedOut = vi.fn<() => void>();
  return {
    homeserver,
    storage,
    session,
    onSignedOut,
    start(overrides = {}) {
      const client = startChatClient({
        homeserverUrl,
        openCloudUrl,
        userId: alice,
        deviceId: 'DEVICE',
        accessToken: createTokenSource({storage, fetch: homeserver.fetch}).accessToken,
        fetch: homeserver.fetch,
        onSignedOut,
        initialSyncLimit: 5,
        pageSize: 4,
        ...overrides,
      });
      running.push(client);
      return client;
    },
  };
}

/** Waits until the state fulfils `condition` and returns that state. */
function until(
  client: ChatClient,
  condition: (state: ChatState) => unknown,
  timeoutMs = 4000,
): Promise<ChatState> {
  return new Promise((resolve, reject) => {
    const check = (state: ChatState) => {
      if (!condition(state)) return false;
      clearTimeout(timer);
      unsubscribe();
      resolve(state);
      return true;
    };
    const timer = setTimeout(() => {
      unsubscribe();
      const state = JSON.stringify(client.state.getSnapshot(), null, 1);
      reject(new Error(`the state did not get there in time: ${state}`));
    }, timeoutMs);
    const unsubscribe = client.state.subscribe(check);
    check(client.state.getSnapshot());
  });
}

/**
 * Calls `markRead` after every state change, like the open history does. The
 * hard limit turns a microtask loop into a test failure instead of starving
 * the test runner's timers.
 */
function driveMarkRead(client: ChatClient, limit = 20) {
  let calls = 0;
  let updates = 0;
  let active = true;
  let exceed!: () => void;
  const exceeded = new Promise<'exceeded'>((resolve) => {
    exceed = () => resolve('exceeded');
  });
  const unsubscribe = client.state.subscribe(() => {
    if (!active) return;
    updates += 1;
    calls += 1;
    if (calls > limit) {
      active = false;
      unsubscribe();
      exceed();
      return;
    }
    client.markRead();
  });

  return async (waitMs = 100) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settled = new Promise<'settled'>((resolve) => {
      timer = setTimeout(() => resolve('settled'), waitMs);
    });
    const result = await Promise.race([settled, exceeded]);
    active = false;
    unsubscribe();
    if (timer) clearTimeout(timer);
    if (result === 'exceeded') {
      throw new Error(`markRead did not settle after ${limit} calls and ${updates} store updates`);
    }
    return {calls, updates};
  };
}

const ready = (client: ChatClient) => until(client, (state) => state.connection === 'ready');
const texts = (state: ChatState) => state.timeline?.messages.map((message) => message.text);
/** The latest message of the history has this text and the homeserver has taken it. */
const sent = (text: string) => (state: ChatState) => {
  const latest = state.timeline?.messages.at(-1);
  return latest?.text === text && latest.status === 'sent';
};
/** Resolves with null on success and with the rejection reason on failure. */
async function outcome(promise: Promise<void>): Promise<unknown> {
  try {
    await promise;
    return null;
  } catch (error) {
    return error;
  }
}
const sendRequests = (homeserver: MockHomeserver) =>
  homeserver.requests.filter((request) => request.method === 'PUT' && /\/send\//.test(request.url));
const reactionRequests = (homeserver: MockHomeserver) =>
  homeserver.requests.filter(
    (request) => request.method === 'PUT' && /\/send\/m\.reaction\//.test(request.url),
  );
const createRoomRequests = (homeserver: MockHomeserver) =>
  homeserver.requests.filter(
    (request) => request.method === 'POST' && /\/createRoom$/.test(request.url),
  );
const profileRequests = (homeserver: MockHomeserver, userId = bob) =>
  homeserver.requests.filter(
    (request) =>
      request.method === 'GET' &&
      decodeURIComponent(new URL(request.url).pathname).endsWith(`/profile/${userId}`),
  );
const historyRequests = (homeserver: MockHomeserver) =>
  homeserver.requests.filter(
    (request) => request.method === 'GET' && /\/messages\?/.test(request.url),
  );
const memberRequests = (homeserver: MockHomeserver, roomId?: string) =>
  homeserver.requests.filter((request) => {
    if (request.method !== 'GET') return false;
    const path = decodeURIComponent(new URL(request.url).pathname);
    return roomId
      ? path.endsWith(`/rooms/${roomId}/members`)
      : /\/rooms\/[^/]+\/members$/.test(path);
  });

function threadContent(rootId: string, replyTo = rootId, fallingBack = true, body = 'im Thread') {
  return {
    msgtype: 'm.text',
    body,
    'm.relates_to': {
      rel_type: 'm.thread',
      event_id: rootId,
      is_falling_back: fallingBack,
      'm.in_reply_to': {event_id: replyTo},
    },
  };
}

/** Read-marker and receipt requests, optionally only those acknowledging one event. */
const readRequests = (homeserver: MockHomeserver, eventId?: string) =>
  homeserver.requests.filter((request) => {
    if (request.method !== 'POST') return false;
    const path = decodeURIComponent(new URL(request.url).pathname);
    if (path.endsWith('/read_markers')) {
      if (!eventId) return true;
      const body = JSON.parse(request.body ?? '{}') as Record<string, unknown>;
      return [body['m.fully_read'], body['m.read'], body['m.read.private']].includes(eventId);
    }
    return /\/receipt\/[^/]+\//.test(path) && (!eventId || path.endsWith(`/${eventId}`));
  });

describe('connection', () => {
  it('starts as loading and becomes ready with the first answer of the homeserver', async () => {
    const {start} = setup();
    const client = start();
    expect(client.state.getSnapshot()).toEqual({
      connection: 'loading',
      rooms: [],
      invites: [],
      timeline: null,
    });
    const state = await ready(client);
    expect(state.rooms).toEqual([]);
  });

  it('never initialises encryption and keeps the tokens away from addresses', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!a:x',
      name: 'Alpha',
      members: others,
      events: [{sender: bob, body: 'Hi'}],
    });
    const client = start();
    await ready(client);
    client.selectRoom('!a:x');
    client.sendText('Hello');
    await until(client, sent('Hello'));
    for (const request of homeserver.requests) {
      expect(request.url).not.toContain('first-access');
      expect(request.url).not.toContain('access_token');
      // Nothing of key upload, key queries or other parts of encryption.
      expect(request.url).not.toMatch(/\/keys\/|room_keys|sendToDevice/);
    }
    expect(sendRequests(homeserver)[0].url).toContain('/send/m.room.message/');
  });

  it('reports a homeserver that can not be reached and recovers', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!a:x', name: 'Alpha'});
    homeserver.setUnreachable(true);
    const client = start();
    await until(client, (state) => state.connection === 'unreachable');
    expect(client.state.getSnapshot().rooms).toEqual([]);

    homeserver.setUnreachable(false);
    client.reconnect();
    const state = await ready(client);
    expect(state.rooms.map((room) => room.name)).toEqual(['Alpha']);
  });

  it('reports a lost connection after it was ready, keeps the rooms and recovers', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!a:x', name: 'Alpha'});
    const client = start();
    await ready(client);

    homeserver.setUnreachable(true);
    const lost = await until(client, (state) => state.connection === 'unreachable', 30_000);
    expect(lost.rooms.map((room) => room.name)).toEqual(['Alpha']);

    homeserver.setUnreachable(false);
    client.reconnect();
    await ready(client);
  }, 40_000);

  it('renews the access token when the homeserver refuses it, and goes on', async () => {
    const {homeserver, storage, onSignedOut, start} = setup();
    homeserver.addRoom({id: '!a:x', name: 'Alpha'});
    // The server has forgotten the access token, but knows the refresh token.
    homeserver.devices[0].accessToken = 'another-access';
    const client = start();
    const state = await ready(client);
    expect(state.rooms).toHaveLength(1);
    expect(readSession(storage)?.accessToken).toBe(homeserver.devices[0].accessToken);
    expect(readSession(storage)?.accessToken).not.toBe('first-access');
    expect(onSignedOut).not.toHaveBeenCalled();
  });

  it('ends as signed out when the session can not be renewed, with an empty state', async () => {
    const {homeserver, storage, onSignedOut, start} = setup();
    homeserver.addRoom({id: '!a:x', name: 'Alpha'});
    const client = start();
    await ready(client);
    expect(client.state.getSnapshot().rooms).toHaveLength(1);

    // The session was removed at the server, for example in Element Web.
    homeserver.devices.length = 0;
    homeserver.addEvent('!a:x', {sender: bob, body: 'wakes the sync'});
    const state = await until(client, (current) => current.connection === 'signed-out');
    expect(state).toEqual({connection: 'signed-out', rooms: [], invites: [], timeline: null});
    expect(onSignedOut).toHaveBeenCalledTimes(1);
    expect(readSession(storage)).toBeNull();
  });

  it('ends as signed out when a session without refresh token is refused', async () => {
    const {homeserver, onSignedOut, start} = setup({});
    homeserver.devices[0].accessToken = 'another-access';
    const client = start();
    await until(client, (state) => state.connection === 'signed-out');
    expect(onSignedOut).toHaveBeenCalledTimes(1);
  });
});

describe('rooms', () => {
  it('lists the rooms with name, last message and unread counter, latest activity first', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!old:x',
      name: 'Older',
      members: others,
      events: [{sender: bob, body: 'First'}],
    });
    homeserver.addRoom({
      id: '!new:x',
      name: 'Newer',
      members: others,
      events: [
        {sender: bob, body: 'Hello'},
        {sender: carol, body: 'Latest'},
      ],
      unread: 2,
    });
    const client = start();
    const state = await ready(client);

    expect(state.rooms.map((room) => room.id)).toEqual(['!new:x', '!old:x']);
    const [newer, older] = state.rooms;
    expect(newer).toMatchObject({name: 'Newer', unreadCount: 2});
    expect(newer.lastMessage).toMatchObject({
      kind: 'text',
      text: 'Latest',
      senderId: carol,
      senderName: 'Carol',
      own: false,
      status: 'sent',
    });
    expect(newer.lastActivity).toBe(newer.lastMessage.timestamp);
    expect(older).toMatchObject({name: 'Older', unreadCount: 0});
    expect(older.lastMessage).toMatchObject({text: 'First', senderName: 'Bob'});
  });

  it('moves a room to the top and counts when a message arrives', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!a:x',
      name: 'Alpha',
      members: others,
      events: [{sender: bob, body: 'One'}],
    });
    homeserver.addRoom({
      id: '!b:x',
      name: 'Beta',
      members: others,
      events: [{sender: bob, body: 'Two'}],
    });
    const client = start();
    const first = await ready(client);
    expect(first.rooms.map((room) => room.name)).toEqual(['Beta', 'Alpha']);

    homeserver.addEvent('!a:x', {sender: carol, body: 'Three'});
    const state = await until(client, (current) => current.rooms[0]?.id === '!a:x');
    expect(state.rooms[0]).toMatchObject({unreadCount: 1});
    expect(state.rooms[0].lastMessage).toMatchObject({text: 'Three', senderName: 'Carol'});
    expect(state.rooms[1]).toMatchObject({id: '!b:x', unreadCount: 0});
  });

  it('names a room without name after its members and follows a new name', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!dm:x', members: {[bob]: 'Bob'}});
    const client = start();
    const state = await ready(client);
    expect(state.rooms[0].name).toBe('Bob');

    homeserver.addEvent('!dm:x', {
      type: 'm.room.name',
      sender: bob,
      state_key: '',
      content: {name: 'Plans'},
    });
    const renamed = await until(client, (current) => current.rooms[0]?.name === 'Plans');
    expect(renamed.rooms[0].lastMessage).toMatchObject({kind: 'room-renamed', text: 'Plans'});
  });

  it('names an unnamed non-DM room after an invited member loaded after a fresh sync', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!unnamed:x',
      creator: alice,
      members: {[bob]: {membership: 'invite', displayName: 'Bob'}},
    });
    const client = start({emptyRoomName: 'Translated empty room'});
    const state = await until(client, (current) => current.rooms[0]?.name === 'Bob');
    expect(state.rooms[0].name).not.toBe('Empty room');
    expect(memberRequests(homeserver, '!unnamed:x')).toHaveLength(1);

    client.selectRoom('!unnamed:x');
    client.selectRoom(null);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(memberRequests(homeserver, '!unnamed:x')).toHaveLength(1);
  });

  it('uses the supplied text for an unnamed room without other members', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!empty:x'});
    const client = start({emptyRoomName: 'Translated empty room'});
    const state = await ready(client);
    expect(state.rooms[0].name).toBe('Translated empty room');
  });

  it('does not load members for a named or aliased non-DM or a room without invitees', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!named:x',
      name: 'Named room',
      members: {[bob]: {membership: 'invite', displayName: 'Bob'}},
    });
    homeserver.addRoom({
      id: '!alias:x',
      members: {[bob]: {membership: 'invite', displayName: 'Bob'}},
      events: [
        {
          type: 'm.room.canonical_alias',
          state_key: '',
          content: {alias: '#alias:matrix.example.org'},
        },
      ],
    });
    homeserver.addRoom({id: '!joined:x', members: {[bob]: 'Bob'}});
    const client = start();
    await ready(client);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(memberRequests(homeserver)).toEqual([]);
  });

  it('keeps the sync state and does not retry a failed invited-member load', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!unnamed:x',
      creator: alice,
      members: {[bob]: {membership: 'invite', displayName: 'Bob'}},
    });
    homeserver.failNextMatching(/\/members$/, 500, {
      errcode: 'M_UNKNOWN',
      error: 'Broken member list',
    });
    const client = start({emptyRoomName: 'Translated empty room'});
    await vi.waitFor(() => expect(memberRequests(homeserver, '!unnamed:x')).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(client.state.getSnapshot().rooms[0]?.name).toBe('Translated empty room');

    client.selectRoom('!unnamed:x');
    client.selectRoom(null);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(memberRequests(homeserver, '!unnamed:x')).toHaveLength(1);
  });

  it('joins several member names without English SDK words and keeps a stable order', async () => {
    const {homeserver, start} = setup();
    const dave = '@dave:matrix.example.org';
    const erin = '@erin:matrix.example.org';
    homeserver.addRoom({
      id: '!group:x',
      members: {
        [erin]: {membership: 'invite', displayName: 'Erin'},
        [dave]: {membership: 'join', displayName: 'Dave'},
        [carol]: {membership: 'invite', displayName: 'Carol'},
        [bob]: {membership: 'invite'},
      },
    });
    const client = start();
    const state = await until(
      client,
      (current) => current.rooms[0]?.name === 'bob, Carol, Dave +1',
    );
    expect(state.rooms[0].name).not.toMatch(/\band\b|\bothers\b|Inviting|Empty room/);
    expect(memberRequests(homeserver, '!group:x')).toHaveLength(1);
  });

  it('does not list spaces', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!space:x', name: 'Project space', space: true});
    homeserver.addRoom({id: '!room:x', name: 'Project chat'});
    const client = start();
    const state = await ready(client);
    expect(state.rooms.map((room) => room.name)).toEqual(['Project chat']);
  });

  it('drops a room the user has left', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!a:x', name: 'Alpha'});
    const client = start();
    await ready(client);
    client.selectRoom('!a:x');
    expect(client.state.getSnapshot().timeline?.roomId).toBe('!a:x');

    // Left in another client.
    await homeserver.fetch(`${homeserverUrl}/_matrix/client/v3/rooms/!a%3Ax/leave`, {
      method: 'POST',
      headers: {Authorization: 'Bearer first-access'},
    });
    const state = await until(client, (current) => current.rooms.length === 0);
    expect(state.timeline).toBeNull();
  });
});

describe('direct messages', () => {
  it('creates a DM, marks m.direct, names the invited peer and reuses the room', async () => {
    const {homeserver, start} = setup();
    homeserver.addAccount(bob, 'Bob');
    const client = start();
    await ready(client);

    const roomId = await client.openDirect(bob);
    if (!roomId) throw new Error('the DM was not created');
    const room = client.state.getSnapshot().rooms.find((candidate) => candidate.id === roomId);
    expect(room).toMatchObject({name: 'Bob', directUserId: bob});
    expect(room?.name).not.toBe('Empty room');
    expect(homeserver.direct[bob]).toEqual([roomId]);
    expect(homeserver.createdRooms).toEqual([roomId]);

    const requests = createRoomRequests(homeserver);
    expect(requests).toHaveLength(1);
    const body = JSON.parse(requests[0].body ?? '{}');
    expect(body).toMatchObject({
      is_direct: true,
      invite: [bob],
      preset: 'trusted_private_chat',
      initial_state: [],
    });
    expect(JSON.stringify(body)).not.toContain('m.room.encryption');
    const invite = homeserver.rooms
      .get(roomId)
      ?.events.find((event) => event.type === 'm.room.member' && event.state_key === bob);
    expect(invite).toMatchObject({
      sender: alice,
      content: {membership: 'invite', displayname: 'Bob', is_direct: true},
    });

    expect(await client.openDirect(bob)).toBe(roomId);
    expect(createRoomRequests(homeserver)).toHaveLength(1);
  });

  it('shared concurrent calls create only one room', async () => {
    const {homeserver, start} = setup();
    const client = start();
    await ready(client);

    const [first, second] = await Promise.all([client.openDirect(bob), client.openDirect(bob)]);
    expect(first).toBeTypeOf('string');
    expect(second).toBe(first);
    expect(createRoomRequests(homeserver)).toHaveLength(1);
  });

  it('reuses an existing joined DM from m.direct', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!dm:x', members: {[bob]: 'Bob'}});
    homeserver.setDirect(bob, ['!dm:x']);
    const client = start();
    await ready(client);

    expect(await client.openDirect(bob)).toBe('!dm:x');
    expect(createRoomRequests(homeserver)).toHaveLength(0);
    expect(client.state.getSnapshot().rooms[0]).toMatchObject({
      id: '!dm:x',
      name: 'Bob',
      directUserId: bob,
    });
  });

  it('does not reuse a DM whose peer left and preserves other account data', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!old:x',
      members: {[bob]: {membership: 'leave', displayName: 'Bob'}},
    });
    homeserver.addRoom({id: '!carol:x', members: {[carol]: 'Carol'}});
    homeserver.setDirect({[bob]: ['!old:x'], [carol]: ['!carol:x']});
    homeserver.addAccount(bob, 'Bob');
    const client = start();
    await ready(client);

    const roomId = await client.openDirect(bob);
    expect(roomId).toBeTypeOf('string');
    expect(roomId).not.toBe('!old:x');
    expect(createRoomRequests(homeserver)).toHaveLength(1);
    expect(homeserver.direct[bob]).toEqual(['!old:x', roomId]);
    expect(homeserver.direct[carol]).toEqual(['!carol:x']);
  });

  it('uses the localpart when the invited peer has no profile or display name', async () => {
    const {homeserver, start} = setup();
    const client = start();
    await ready(client);

    const roomId = await client.openDirect(bob);
    if (!roomId) throw new Error('the DM was not created');
    const room = client.state.getSnapshot().rooms.find((candidate) => candidate.id === roomId);
    expect(room).toMatchObject({name: 'bob', directUserId: bob});
    expect(room?.name).not.toBe('Empty room');
  });

  it('returns null when createRoom fails', async () => {
    const {homeserver, start} = setup();
    const client = start();
    await ready(client);
    homeserver.failNextMatching(/\/createRoom$/, 403, {
      errcode: 'M_FORBIDDEN',
      error: 'No new rooms',
    });

    expect(await client.openDirect(bob)).toBeNull();
    expect(homeserver.createdRooms).toEqual([]);
  });

  it('still returns the created room when only the m.direct write fails', async () => {
    const {homeserver, start} = setup();
    const client = start();
    await ready(client);
    homeserver.failNextMatching(/\/account_data\/m\.direct$/, 403, {
      errcode: 'M_FORBIDDEN',
      error: 'No account data',
    });

    const roomId = await client.openDirect(bob);
    expect(roomId).toBeTypeOf('string');
    expect(homeserver.createdRooms).toEqual([roomId]);
    expect(client.state.getSnapshot().rooms.some((room) => room.id === roomId)).toBe(true);
  });

  it('names an incoming direct invitation after its inviter', async () => {
    const {homeserver, start} = setup();
    homeserver.addInvite({id: '!incoming:x', inviter: bob, inviterName: 'Bob', direct: true});
    const client = start();
    const state = await ready(client);

    expect(state.invites[0]).toMatchObject({
      roomName: 'Bob',
      inviterId: bob,
      inviterName: 'Bob',
    });
    expect(state.invites[0].roomName).not.toBe('Empty room');
  });

  it('loads an invited DM peer after a fresh sync, checks the profile once and reports a missing account', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!dm:x',
      creator: alice,
      members: {[bob]: {membership: 'invite', displayName: 'Bob', isDirect: true}},
    });
    homeserver.setDirect(bob, ['!dm:x']);
    const client = start();
    await ready(client);
    await vi.waitFor(() => expect(profileRequests(homeserver)).toHaveLength(1));
    expect(memberRequests(homeserver, '!dm:x')).toHaveLength(1);

    client.selectRoom('!dm:x');
    const missing = await until(
      client,
      (state) => state.timeline?.peerWithoutAccount === true,
    );
    expect(missing.rooms[0]).toMatchObject({name: 'Bob', directUserId: bob});
    expect(profileRequests(homeserver)).toHaveLength(1);

    client.selectRoom(null);
    client.selectRoom('!dm:x');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(profileRequests(homeserver)).toHaveLength(1);
    expect(memberRequests(homeserver, '!dm:x')).toHaveLength(1);
    expect(client.state.getSnapshot().timeline?.peerWithoutAccount).toBe(true);
    for (const request of profileRequests(homeserver)) {
      expect(request.url).not.toContain('first-access');
      expect(request.url).not.toContain('access_token');
    }

    homeserver.addEvent('!dm:x', {
      type: 'm.room.member',
      sender: bob,
      state_key: bob,
      content: {membership: 'join', displayname: 'Bob'},
    });
    const joined = await until(
      client,
      (state) =>
        state.timeline?.messages.at(-1)?.kind === 'member-joined' &&
        state.timeline.peerWithoutAccount === false,
    );
    expect(joined.timeline.peerWithoutAccount).toBe(false);
    expect(profileRequests(homeserver)).toHaveLength(1);
    expect(memberRequests(homeserver, '!dm:x')).toHaveLength(1);
  });

  it('keeps peerWithoutAccount false when the invited peer has an account', async () => {
    const {homeserver, start} = setup();
    homeserver.addAccount(bob, 'Bob');
    homeserver.addRoom({
      id: '!dm:x',
      members: {[bob]: {membership: 'invite', displayName: 'Bob', isDirect: true}},
    });
    homeserver.setDirect(bob, ['!dm:x']);
    const client = start();
    await ready(client);

    client.selectRoom('!dm:x');
    await vi.waitFor(() => expect(profileRequests(homeserver)).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(client.state.getSnapshot().timeline?.peerWithoutAccount).toBe(false);

    client.selectRoom(null);
    client.selectRoom('!dm:x');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(profileRequests(homeserver)).toHaveLength(1);
    expect(client.state.getSnapshot().timeline?.peerWithoutAccount).toBe(false);
  });

  it('uses profile display names for invited DMs loaded after a fresh sync', async () => {
    const {homeserver, start} = setup();
    homeserver.addAccount(bob, 'Bob Example');
    homeserver.addAccount(carol, 'Carol Example');
    homeserver.addRoom({
      id: '!dm-bob:x',
      creator: alice,
      members: {[bob]: {membership: 'invite'}},
    });
    homeserver.addRoom({
      id: '!dm-carol:x',
      creator: alice,
      members: {[carol]: {membership: 'invite', displayName: 'Member Carol'}},
    });
    homeserver.setDirect({[bob]: ['!dm-bob:x'], [carol]: ['!dm-carol:x']});
    const client = start();

    const state = await until(
      client,
      (current) =>
        current.rooms.length === 2 &&
        current.rooms.some((room) => room.name === 'Bob Example') &&
        current.rooms.some((room) => room.name === 'Member Carol'),
    );
    expect(state.timeline).toBeNull();
    expect(state.rooms.find((room) => room.id === '!dm-bob:x')?.name).toBe('Bob Example');
    // The membership event wins over the profile, as it does for directName.
    expect(state.rooms.find((room) => room.id === '!dm-carol:x')?.name).toBe('Member Carol');
    expect(profileRequests(homeserver, bob)).toHaveLength(1);
    expect(profileRequests(homeserver, carol)).toHaveLength(1);
    expect(memberRequests(homeserver, '!dm-bob:x')).toHaveLength(1);
    expect(memberRequests(homeserver, '!dm-carol:x')).toHaveLength(1);

    client.selectRoom('!dm-bob:x');
    expect(client.state.getSnapshot().rooms.find((room) => room.id === '!dm-bob:x')?.name).toBe(
      'Bob Example',
    );
    client.selectRoom(null);
    client.selectRoom('!dm-bob:x');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(profileRequests(homeserver, bob)).toHaveLength(1);
    expect(profileRequests(homeserver, carol)).toHaveLength(1);
    expect(memberRequests(homeserver, '!dm-bob:x')).toHaveLength(1);
    expect(memberRequests(homeserver, '!dm-carol:x')).toHaveLength(1);
  });

  it('keeps the localpart when a profile has no display name', async () => {
    const {homeserver, start} = setup();
    homeserver.addAccount(bob, '   ');
    homeserver.addRoom({id: '!dm:x', members: {[bob]: {membership: 'invite'}}});
    homeserver.setDirect(bob, ['!dm:x']);
    const client = start();
    await vi.waitFor(() => expect(profileRequests(homeserver)).toHaveLength(1));
    await vi.waitFor(() => expect(client.state.getSnapshot().rooms[0]?.name).toBe('bob'));
    expect(profileRequests(homeserver)).toHaveLength(1);
  });
});

describe('invitations', () => {
  it('lists invitations with room and inviter', async () => {
    const {homeserver, start} = setup();
    homeserver.addInvite({id: '!inv:x', name: 'Planning', inviter: bob, inviterName: 'Bob'});
    homeserver.addInvite({
      id: '!space:x',
      name: 'Team',
      inviter: carol,
      inviterName: 'Carol',
      space: true,
    });
    const client = start();
    const state = await ready(client);
    expect(state.invites).toEqual([
      {roomId: '!inv:x', roomName: 'Planning', isSpace: false, inviterId: bob, inviterName: 'Bob'},
      {roomId: '!space:x', roomName: 'Team', isSpace: true, inviterId: carol, inviterName: 'Carol'},
    ]);
    expect(state.rooms).toEqual([]);
  });

  it('names an unnamed non-direct invitation after its inviter', async () => {
    const {homeserver, start} = setup();
    homeserver.addInvite({id: '!inv:x', inviter: bob, inviterName: 'Bob'});
    const client = start({emptyRoomName: 'Translated empty room'});
    const state = await ready(client);
    expect(state.invites[0].roomName).toBe('Bob');
    expect(state.invites[0].roomName).not.toBe('Empty room');
  });

  it('shows an invitation that arrives later', async () => {
    const {homeserver, start} = setup();
    const client = start();
    await ready(client);
    homeserver.addInvite({id: '!inv:x', name: 'Planning', inviter: bob, inviterName: 'Bob'});
    const state = await until(client, (current) => current.invites.length === 1);
    expect(state.invites[0]).toMatchObject({roomName: 'Planning', inviterName: 'Bob'});
  });

  it('accepts an invitation: the room moves to the rooms', async () => {
    const {homeserver, start} = setup();
    homeserver.addInvite({id: '!inv:x', name: 'Planning', inviter: bob, inviterName: 'Bob'});
    const client = start();
    await until(client, (state) => state.invites.length === 1);

    expect(await client.acceptInvite('!inv:x')).toBe(true);
    const state = await until(client, (current) => current.rooms.length === 1);
    expect(state.invites).toEqual([]);
    expect(state.rooms[0]).toMatchObject({id: '!inv:x', name: 'Planning'});
    expect(homeserver.rooms.get('!inv:x')?.membership).toBe('join');
  });

  it('loads the existing history automatically after accepting an invitation', async () => {
    const {homeserver, start} = setup();
    homeserver.addInvite({
      id: '!inv:x',
      inviter: bob,
      inviterName: 'Bob',
      events: Array.from({length: 70}, (_, index) => ({
        sender: bob,
        body: `Message ${index + 1}`,
      })),
    });
    const client = start();
    await until(client, (state) => state.invites.length === 1);
    client.selectRoom('!inv:x');

    expect(await client.acceptInvite('!inv:x')).toBe(true);
    const state = await until(
      client,
      (current) =>
        current.timeline?.roomId === '!inv:x' &&
        current.timeline.autoLoading === false &&
        current.timeline.messages.length >= 5 &&
        current.timeline.messages.some((message) => message.text === 'Message 70'),
    );
    expect(
      state.timeline?.messages.filter(({kind}) => kind === 'text').map(({text}) => text),
    ).toEqual(['Message 67', 'Message 68', 'Message 69', 'Message 70']);
    expect(state.timeline?.messages.at(-1)?.kind).toBe('member-joined');
    expect(historyRequests(homeserver)).toHaveLength(1);
    expect(new URL(historyRequests(homeserver)[0].url).searchParams.get('limit')).toBe('4');
  });

  it('shows every sender name as soon as history arrives after a lazy-loaded join', async () => {
    const {homeserver, start} = setup();
    homeserver.addInvite({
      id: '!inv:x',
      name: 'Planning',
      inviter: bob,
      inviterName: 'Bob',
      events: [
        {
          type: 'm.room.member',
          sender: carol,
          state_key: carol,
          content: {membership: 'join', displayname: 'Carol'},
        },
        {sender: bob, body: 'From Bob'},
        {sender: carol, body: 'From Carol'},
      ],
    });
    const client = start();
    await until(client, (state) => state.invites.length === 1);
    client.selectRoom('!inv:x');

    const appearances = new Map([
      ['From Bob', [] as string[]],
      ['From Carol', [] as string[]],
    ]);
    const unsubscribe = client.state.subscribe((state) => {
      for (const message of state.timeline?.messages ?? []) {
        const names = appearances.get(message.text ?? '');
        if (names && names.at(-1) !== message.senderName) names.push(message.senderName);
      }
    });
    try {
      expect(await client.acceptInvite('!inv:x')).toBe(true);
      const state = await until(client, (current) =>
        [...appearances.keys()].every((text) => texts(current)?.includes(text)),
      );
      for (const [text, senderName] of [
        ['From Bob', 'Bob'],
        ['From Carol', 'Carol'],
      ]) {
        expect(state.timeline?.messages.find((message) => message.text === text)).toMatchObject({
          senderName,
        });
      }
      // No intermediate state may show the address before the display name.
      expect([...appearances]).toEqual([
        ['From Bob', ['Bob']],
        ['From Carol', ['Carol']],
      ]);
      expect(historyRequests(homeserver)).toHaveLength(1);
      expect(memberRequests(homeserver, '!inv:x')).toHaveLength(0);
    } finally {
      unsubscribe();
    }
  });

  it('declines an invitation: it disappears', async () => {
    const {homeserver, start} = setup();
    homeserver.addInvite({id: '!inv:x', name: 'Planning', inviter: bob, inviterName: 'Bob'});
    const client = start();
    await until(client, (state) => state.invites.length === 1);

    expect(await client.declineInvite('!inv:x')).toBe(true);
    const state = await until(client, (current) => current.invites.length === 0);
    expect(state.rooms).toEqual([]);
    expect(
      homeserver.requests.some((request) => request.url.endsWith('/rooms/!inv%3Ax/leave')),
    ).toBe(true);
    expect(homeserver.rooms.has('!inv:x')).toBe(false);
  });

  it('tells when the homeserver refuses to accept or decline, and keeps the invitation', async () => {
    const {homeserver, start} = setup();
    homeserver.addInvite({id: '!inv:x', name: 'Planning', inviter: bob, inviterName: 'Bob'});
    const client = start();
    await until(client, (state) => state.invites.length === 1);

    homeserver.failNextMatching(/\/join\//, 403, {errcode: 'M_FORBIDDEN', error: 'No'});
    expect(await client.acceptInvite('!inv:x')).toBe(false);
    homeserver.failNextMatching(/\/leave$/, 403, {errcode: 'M_FORBIDDEN', error: 'No'});
    expect(await client.declineInvite('!inv:x')).toBe(false);
    expect(client.state.getSnapshot().invites).toHaveLength(1);
  });
});

describe('history', () => {
  const twelve = Array.from({length: 12}, (_, index) => ({
    sender: bob,
    body: `Message ${index + 1}`,
  }));

  it('shows the history of the selected room with sender, time and kind', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!a:x',
      name: 'Alpha',
      members: others,
      events: [
        {sender: bob, body: 'Hello', origin_server_ts: 1_760_000_000_000},
        {sender: alice, body: 'Hi Bob', origin_server_ts: 1_760_000_060_000},
      ],
    });
    homeserver.addRoom({
      id: '!b:x',
      name: 'Beta',
      members: others,
      events: [{sender: carol, body: 'Other'}],
    });
    const client = start();
    await ready(client);
    expect(client.state.getSnapshot().timeline).toBeNull();

    client.selectRoom('!a:x');
    const {timeline} = client.state.getSnapshot();
    expect(timeline.roomId).toBe('!a:x');
    expect(timeline.messages.slice(-2)).toEqual([
      {
        id: expect.stringMatching(/^\$/),
        senderId: bob,
        senderName: 'Bob',
        timestamp: 1_760_000_000_000,
        own: false,
        kind: 'text',
        text: 'Hello',
        edited: false,
        status: 'sent',
      },
      {
        id: expect.stringMatching(/^\$/),
        senderId: alice,
        senderName: 'alice',
        timestamp: 1_760_000_060_000,
        own: true,
        kind: 'text',
        text: 'Hi Bob',
        edited: false,
        status: 'sent',
      },
    ]);

    client.selectRoom('!b:x');
    expect(texts(client.state.getSnapshot()).at(-1)).toBe('Other');
    client.selectRoom(null);
    expect(client.state.getSnapshot().timeline).toBeNull();
  });

  it('adds a message that arrives to the open history', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!a:x',
      name: 'Alpha',
      members: others,
      events: [{sender: bob, body: 'One'}],
    });
    const client = start();
    await ready(client);
    client.selectRoom('!a:x');
    homeserver.addEvent('!a:x', {sender: carol, body: 'Two'});
    const state = await until(client, (current) => texts(current)?.at(-1) === 'Two');
    expect(state.timeline.messages.at(-1)).toMatchObject({senderName: 'Carol', own: false});
  });

  it('automatically fills an incomplete page on opening, once per selection', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!a:x',
      name: 'Alpha',
      members: {[bob]: 'Bob'},
      events: [
        ...Array.from({length: 10}, (_, index) => ({
          sender: bob,
          body: `Message ${index + 1}`,
        })),
        ...Array.from({length: 5}, () => ({
          type: 'm.reaction',
          sender: bob,
          content: {},
        })),
      ],
    });
    const client = start();
    await ready(client);
    client.selectRoom('!a:x');

    const state = await until(
      client,
      (current) =>
        historyRequests(homeserver).length === 2 &&
        current.timeline?.autoLoading === false &&
        current.timeline.messages.length >= 5,
    );
    expect(
      state.timeline.messages.filter(({kind}) => kind === 'text').map(({text}) => text),
    ).toEqual(Array.from({length: 8}, (_, index) => `Message ${index + 3}`));
    expect(state.timeline).toMatchObject({hasMore: true, loadingMore: false, autoLoading: false});
    expect(historyRequests(homeserver)).toHaveLength(2);
    for (const request of historyRequests(homeserver)) {
      expect(new URL(request.url).searchParams.get('limit')).toBe('4');
    }

    // Refreshes and selecting the already selected room do not start another opening.
    client.selectRoom('!a:x');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(historyRequests(homeserver)).toHaveLength(2);
  });

  it('does not request history when the beginning is already visible', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!begin:x',
      members: {[bob]: 'Bob'},
      events: [{sender: bob, body: 'Only message'}],
    });
    const client = start();
    await ready(client);
    client.selectRoom('!begin:x');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(client.state.getSnapshot().timeline).toMatchObject({hasMore: false});
    expect(
      client.state.getSnapshot().timeline?.messages.some(({kind}) => kind === 'room-created'),
    ).toBe(true);
    expect(historyRequests(homeserver)).toHaveLength(0);
  });

  it('automatically backfills until the beginning of the room', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!a:x',
      members: {[bob]: 'Bob'},
      events: [
        {sender: bob, body: 'First'},
        {sender: bob, body: 'Second'},
        {type: 'm.reaction', sender: bob, content: {}},
        {type: 'm.reaction', sender: bob, content: {}},
      ],
    });
    const client = start();
    await ready(client);
    client.selectRoom('!a:x');
    const state = await until(
      client,
      (current) =>
        historyRequests(homeserver).length === 1 &&
        current.timeline?.autoLoading === false &&
        current.timeline.hasMore === false,
    );
    expect(state.timeline?.messages[0]?.kind).toBe('room-created');
    expect(
      state.timeline?.messages.filter(({kind}) => kind === 'text').map(({text}) => text),
    ).toEqual(['First', 'Second']);
    expect(historyRequests(homeserver)).toHaveLength(1);
  });

  it('stops automatic backfill after an empty chunk even if the server sends a token', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!a:x',
      members: {[bob]: 'Bob'},
      events: [
        ...Array.from({length: 10}, (_, index) => ({sender: bob, body: `Message ${index + 1}`})),
        ...Array.from({length: 5}, () => ({type: 'm.reaction', sender: bob, content: {}})),
      ],
    });
    homeserver.failNextMatching(/\/messages$/, 200, {start: 't13', chunk: [], end: 't12'});
    const client = start();
    await ready(client);
    client.selectRoom('!a:x');
    await until(
      client,
      (current) =>
        historyRequests(homeserver).length === 1 && current.timeline?.autoLoading === false,
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(historyRequests(homeserver)).toHaveLength(1);
    expect(client.state.getSnapshot().timeline?.autoLoading).toBe(false);
  });

  it('loads older messages page by page until the start of the room', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!a:x', name: 'Alpha', members: {[bob]: 'Bob'}, events: twelve});
    const client = start();
    await ready(client);
    client.selectRoom('!a:x');

    // The first answer carries the latest five events.
    let state = client.state.getSnapshot();
    expect(texts(state)).toEqual([
      'Message 8',
      'Message 9',
      'Message 10',
      'Message 11',
      'Message 12',
    ]);
    expect(state.timeline).toMatchObject({hasMore: true, loadingMore: false});
    // A full normal page does not trigger automatic backfill.
    expect(historyRequests(homeserver)).toHaveLength(0);

    const loading = client.loadOlder();
    expect(client.state.getSnapshot().timeline).toMatchObject({hasMore: true, loadingMore: true});
    // A second call while loading does nothing.
    await client.loadOlder();
    await loading;
    state = client.state.getSnapshot();
    expect(texts(state).slice(0, 5)).toEqual([
      'Message 4',
      'Message 5',
      'Message 6',
      'Message 7',
      'Message 8',
    ]);
    expect(state.timeline).toMatchObject({hasMore: true, loadingMore: false});

    await client.loadOlder();
    await client.loadOlder();
    state = client.state.getSnapshot();
    expect(state.timeline).toMatchObject({hasMore: false, loadingMore: false});
    expect(state.timeline.messages.map((message) => message.kind).slice(0, 3)).toEqual([
      'room-created',
      'member-joined',
      'member-joined',
    ]);
    expect(
      state.timeline.messages.filter(({kind}) => kind === 'text').map(({text}) => text),
    ).toEqual(twelve.map((event) => event.body));

    const requests = homeserver.requests.filter((request) => request.url.includes('/messages?'));
    await client.loadOlder();
    expect(homeserver.requests.filter((request) => request.url.includes('/messages?'))).toEqual(
      requests,
    );
    expect(new URL(requests[0].url).searchParams.get('limit')).toBe('4');
  });

  it('stops loading and keeps the history when older messages can not be fetched', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!a:x', name: 'Alpha', members: {[bob]: 'Bob'}, events: twelve});
    const client = start();
    await ready(client);
    client.selectRoom('!a:x');
    homeserver.failNextMatching(/\/messages$/, 500, {errcode: 'M_UNKNOWN', error: 'Broken'});
    await client.loadOlder();
    const state = client.state.getSnapshot();
    expect(state.timeline).toMatchObject({hasMore: true, loadingMore: false});
    expect(texts(state)).toHaveLength(5);
  });

  it('shows other kinds of events as a hint without their content', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!a:x',
      name: 'Alpha',
      members: others,
      events: [
        {
          sender: bob,
          content: {
            msgtype: 'm.text',
            body: 'plain *text*',
            format: 'org.matrix.custom.html',
            formatted_body: '<img src=x onerror=alert(1)>plain <em>text</em>',
          },
        },
        {sender: bob, content: {msgtype: 'm.image', body: 'cat.png', url: 'mxc://x/abc'}},
        {sender: bob, content: {msgtype: 'm.file', body: 'plan.pdf', url: 'mxc://x/def'}},
        {type: 'm.room.encrypted', sender: bob, content: {algorithm: 'm.megolm.v1.aes-sha2'}},
        {type: 'm.reaction', sender: bob, content: {}},
        {type: 'm.room.power_levels', sender: bob, state_key: '', content: {}},
        {
          type: 'm.room.member',
          sender: bob,
          state_key: '@dave:matrix.example.org',
          content: {membership: 'invite', displayname: 'Dave'},
        },
      ],
    });
    const client = start();
    await ready(client);
    client.selectRoom('!a:x');
    // Opening now fills the incomplete page itself; wait for that round.
    await until(
      client,
      (state) =>
        state.timeline?.autoLoading === false &&
        state.timeline.messages.some((message) => message.text === 'plain *text*'),
    );
    const messages = client.state.getSnapshot().timeline.messages.slice(-5);
    expect(messages.map(({kind, text, subjectName}) => ({kind, text, subjectName}))).toEqual([
      {kind: 'text', text: 'plain *text*', subjectName: undefined},
      {kind: 'image', text: undefined, subjectName: undefined},
      {kind: 'file', text: undefined, subjectName: undefined},
      {kind: 'encrypted', text: undefined, subjectName: undefined},
      // This named non-DM does not load members; lazy state does not know Dave.
      {kind: 'member-invited', text: undefined, subjectName: '@dave:matrix.example.org'},
    ]);
    expect(memberRequests(homeserver, '!a:x')).toEqual([]);
    expect(JSON.stringify(client.state.getSnapshot())).not.toContain('onerror');
  });

  it('shows an edited message with its new text', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!a:x', name: 'Alpha', members: others});
    const original = homeserver.addEvent('!a:x', {sender: bob, body: 'Helo'});
    const client = start();
    await ready(client);
    client.selectRoom('!a:x');
    expect(texts(client.state.getSnapshot()).at(-1)).toBe('Helo');

    homeserver.addEvent('!a:x', {
      sender: bob,
      content: {
        msgtype: 'm.text',
        body: '* Hello',
        format: 'text/html',
        'm.new_content': {
          msgtype: 'm.text',
          body: 'Hello',
          format: 'org.matrix.custom.html',
          formatted_body: '<b>Hello</b>',
        },
        'm.relates_to': {rel_type: 'm.replace', event_id: original.event_id},
      },
    });
    const state = await until(client, (current) => current.timeline?.messages.at(-1)?.edited);
    expect(state.timeline.messages.at(-1)).toMatchObject({
      id: original.event_id,
      kind: 'text',
      text: 'Hello',
      formatted: true,
      edited: true,
    });
    // The edit itself is no entry of its own, in the history and in the list.
    expect(texts(state).filter((text) => text?.includes('Hel'))).toEqual(['Hello']);
    expect(state.rooms[0].lastMessage).toMatchObject({text: 'Hello', edited: true});
  });

  it('shows a MindRoom answer through pending, streaming and completed edits', async () => {
    const {homeserver, start} = setup();
    const base = 1_760_000_100_000;
    const run = {
      model: {display_name: '  Claude   Sonnet 5.5  ', id: 'claude-sonnet'},
      version: 1,
    };
    homeserver.addRoom({id: '!a:x', name: 'Alpha', members: {[agent]: 'MindRoom'}});
    const original = homeserver.addEvent('!a:x', {
      sender: agent,
      origin_server_ts: base,
      content: {
        msgtype: 'm.text',
        body: 'Thinking...',
        format: 'org.matrix.custom.html',
        'io.mindroom.stream_status': 'pending',
        'io.mindroom.ai_run': run,
        'm.relates_to': {'io.mindroom.in_reply_to': {event_id: '$question'}},
      },
    });
    const client = start();
    await ready(client);
    client.selectRoom('!a:x');
    const answer = (state: ChatState) =>
      state.timeline?.messages.find((message) => message.id === original.event_id);

    let state = await until(client, (current) => answer(current)?.stream?.status === 'pending');
    expect(answer(state)).toMatchObject({
      kind: 'text',
      text: 'Thinking...',
      formatted: true,
      model: 'Claude Sonnet 5.5',
      edited: false,
      stream: {status: 'pending', updatedAt: base},
    });

    const streaming = homeserver.addEdit(
      '!a:x',
      original.event_id,
      {
        msgtype: 'm.notice',
        body: 'Die Zahl war **4711**.',
        format: 'org.matrix.custom.html',
        'io.mindroom.stream_status': 'streaming',
        'io.mindroom.ai_run': run,
      },
      {origin_server_ts: base + 1000},
    );
    state = await until(
      client,
      (current) =>
        answer(current)?.text === 'Die Zahl war **4711**.' &&
        answer(current)?.stream?.status === 'streaming',
    );
    expect(answer(state)).toMatchObject({
      kind: 'text',
      text: 'Die Zahl war **4711**.',
      formatted: true,
      model: 'Claude Sonnet 5.5',
      edited: false,
      stream: {status: 'streaming', updatedAt: streaming.origin_server_ts},
    });

    const completed = homeserver.addEdit(
      '!a:x',
      original.event_id,
      {
        msgtype: 'm.text',
        body: 'Die Zahl ist 4711.',
        format: 'org.matrix.custom.html',
        'io.mindroom.stream_status': 'completed',
        'io.mindroom.ai_run': run,
      },
      {origin_server_ts: base + 2000},
    );
    state = await until(
      client,
      (current) =>
        answer(current)?.text === 'Die Zahl ist 4711.' &&
        answer(current)?.stream?.status === 'completed',
    );
    expect(answer(state)).toMatchObject({
      kind: 'text',
      text: 'Die Zahl ist 4711.',
      formatted: true,
      model: 'Claude Sonnet 5.5',
      edited: false,
      stream: {status: 'completed', updatedAt: completed.origin_server_ts},
    });
    expect(state.timeline?.messages.filter((message) => message.id === original.event_id)).toHaveLength(1);
  });

  it('uses the newest edit and its timestamp when several edits share one sync', async () => {
    const {homeserver, start} = setup();
    const base = 1_760_000_200_000;
    homeserver.addRoom({id: '!batch:x'});
    const original = homeserver.addEvent('!batch:x', {
      sender: agent,
      origin_server_ts: base,
      content: {msgtype: 'm.text', body: 'Thinking...', 'io.mindroom.stream_status': 'pending'},
    });
    // Arrival order and timestamp order differ: the SDK must compare the edits.
    homeserver.addEdit(
      '!batch:x',
      original.event_id,
      {msgtype: 'm.text', body: 'Newest', 'io.mindroom.stream_status': 'completed'},
      {origin_server_ts: base + 2000},
    );
    homeserver.addEdit(
      '!batch:x',
      original.event_id,
      {msgtype: 'm.notice', body: 'Older', 'io.mindroom.stream_status': 'streaming'},
      {origin_server_ts: base + 1000},
    );

    const client = start();
    await ready(client);
    client.selectRoom('!batch:x');
    const state = await until(client, (current) => {
      const message = current.timeline?.messages.find((entry) => entry.id === original.event_id);
      return message?.text === 'Newest' && message.stream?.status === 'completed';
    });
    expect(state.timeline?.messages.find((entry) => entry.id === original.event_id)).toMatchObject({
      text: 'Newest',
      edited: false,
      stream: {status: 'completed', updatedAt: base + 2000},
    });
  });

  it('applies a streamed edit when the answer is backfilled from history', async () => {
    const {homeserver, start} = setup();
    const base = 1_760_000_300_000;
    homeserver.addRoom({id: '!history:x'});
    const original = homeserver.addEvent('!history:x', {
      sender: agent,
      origin_server_ts: base,
      content: {msgtype: 'm.text', body: 'Thinking...', 'io.mindroom.stream_status': 'pending'},
    });
    const completed = homeserver.addEdit(
      '!history:x',
      original.event_id,
      {msgtype: 'm.text', body: 'Completed later', 'io.mindroom.stream_status': 'completed'},
      {origin_server_ts: base + 1000},
    );
    homeserver.addEvent('!history:x', {
      sender: bob,
      origin_server_ts: base + 2000,
      body: 'Newest live event',
    });
    const client = start({initialSyncLimit: 1, pageSize: 10});
    await ready(client);
    client.selectRoom('!history:x');
    expect(
      client.state.getSnapshot().timeline?.messages.some(
        (message) => message.id === original.event_id,
      ),
    ).toBe(false);

    await client.loadOlder();
    const state = await until(client, (current) => {
      const message = current.timeline?.messages.find((entry) => entry.id === original.event_id);
      return message?.text === 'Completed later' && message.stream?.status === 'completed';
    });
    expect(state.timeline?.messages.find((entry) => entry.id === original.event_id)).toMatchObject({
      text: 'Completed later',
      edited: false,
      stream: {status: 'completed', updatedAt: completed.origin_server_ts},
    });
  });

  it('shows a removed message as removed, without its text', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!a:x', name: 'Alpha', members: others});
    const secret = homeserver.addEvent('!a:x', {sender: bob, body: 'Not for everyone'});
    const client = start();
    await ready(client);
    client.selectRoom('!a:x');

    homeserver.addEvent('!a:x', {
      type: 'm.room.redaction',
      sender: bob,
      redacts: secret.event_id,
      content: {redacts: secret.event_id},
    });
    const state = await until(
      client,
      (current) => current.timeline?.messages.at(-1)?.kind === 'removed',
    );
    const removed = state.timeline.messages.at(-1);
    expect(removed).toMatchObject({id: secret.event_id, senderName: 'Bob', edited: false});
    expect(removed.text).toBeUndefined();
    expect(JSON.stringify(state)).not.toContain('Not for everyone');
  });
});

describe('reaction permission', () => {
  it('uses the reaction level, events_default and privileged creators on every refresh', async () => {
    const {homeserver, start} = setup();
    const add = (id: string, powerLevels: Record<string, unknown>) =>
      homeserver.addRoom({
        id,
        creator: bob,
        members: {[bob]: 'Bob', [alice]: {powerLevel: 0}},
        powerLevels,
      });
    add('!default-allowed:x', {events_default: 0});
    add('!default-denied:x', {events_default: 1});
    add('!specific-allowed:x', {events_default: 50, events: {'m.reaction': 0}});
    add('!specific-denied:x', {events_default: 0, events: {'m.reaction': 1}});
    homeserver.addRoom({
      id: '!creator:x',
      creator: alice,
      roomVersion: '12',
      members: {[bob]: 'Bob'},
      powerLevels: {events_default: 0, events: {'m.reaction': 100}},
    });
    const client = start();
    await ready(client);

    for (const [roomId, allowed] of [
      ['!default-allowed:x', true],
      ['!default-denied:x', false],
      ['!specific-allowed:x', true],
      ['!specific-denied:x', false],
      ['!creator:x', true],
    ] as const) {
      client.selectRoom(roomId);
      expect(client.state.getSnapshot().timeline?.canReact).toBe(allowed);
    }

    client.selectRoom('!default-denied:x');
    homeserver.addEvent('!default-denied:x', {
      type: 'm.room.power_levels',
      sender: bob,
      state_key: '',
      content: {events_default: 0, users: {[alice]: 0}},
    });
    await until(
      client,
      (state) => state.timeline?.roomId === '!default-denied:x' && state.timeline.canReact,
    );
  });
});

describe('sending', () => {
  it('shows a message at once and marks it as sent when the homeserver has it', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!a:x',
      name: 'Alpha',
      members: others,
      events: [{sender: bob, body: 'Hi'}],
    });
    const client = start();
    await ready(client);
    client.selectRoom('!a:x');

    client.sendText('Hello Bob');
    const echo = await until(client, (state) => texts(state)?.at(-1) === 'Hello Bob');
    expect(echo.timeline.messages.at(-1)).toMatchObject({
      kind: 'text',
      text: 'Hello Bob',
      senderId: alice,
      senderName: 'alice',
      own: true,
      status: 'sending',
    });
    // Shown before the homeserver answered.
    expect(homeserver.rooms.get('!a:x').events.at(-1).content.body).toBe('Hi');

    const done = await until(client, sent('Hello Bob'));
    const stored = homeserver.rooms.get('!a:x').events.at(-1);
    expect(stored).toMatchObject({sender: alice, content: {msgtype: 'm.text', body: 'Hello Bob'}});
    expect(done.timeline.messages.at(-1).id).toBe(stored.event_id);
    expect(done.rooms[0].lastMessage).toMatchObject({text: 'Hello Bob', own: true});

    // The message comes back with the next sync and is not shown twice.
    homeserver.addEvent('!a:x', {sender: bob, body: 'Got it'});
    const later = await until(client, (state) => texts(state)?.at(-1) === 'Got it');
    expect(texts(later).filter((text) => text === 'Hello Bob')).toHaveLength(1);
  });

  it('sends plain text only and ignores an empty text', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!a:x', name: 'Alpha'});
    const client = start();
    await ready(client);
    client.selectRoom('!a:x');
    client.sendText('   ');
    client.sendText('<b>bold</b>');
    await until(client, sent('<b>bold</b>'));
    expect(sendRequests(homeserver)).toHaveLength(1);
    expect(JSON.parse(sendRequests(homeserver)[0].body)).toEqual({
      msgtype: 'm.text',
      body: '<b>bold</b>',
    });
  });

  it('marks a message as failed, sends it again on retry and removes it on discard', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!a:x', name: 'Alpha', members: others});
    const client = start();
    await ready(client);
    client.selectRoom('!a:x');

    homeserver.failNextMatching(/\/send\//, 403, {errcode: 'M_FORBIDDEN', error: 'Not now'});
    client.sendText('First try');
    const failed = await until(
      client,
      (state) => state.timeline?.messages.at(-1)?.status === 'failed',
    );
    const message = failed.timeline.messages.at(-1);
    expect(message).toMatchObject({text: 'First try', own: true});
    expect(
      homeserver.rooms.get('!a:x').events.some((event) => event.content.body === 'First try'),
    ).toBe(false);

    client.retry(message.id);
    const done = await until(client, sent('First try'));
    expect(texts(done).filter((text) => text === 'First try')).toHaveLength(1);
    expect(homeserver.rooms.get('!a:x').events.at(-1).content.body).toBe('First try');

    homeserver.failNextMatching(/\/send\//, 403, {errcode: 'M_FORBIDDEN', error: 'Not now'});
    client.sendText('Never mind');
    const again = await until(
      client,
      (state) => state.timeline?.messages.at(-1)?.status === 'failed',
    );
    client.discard(again.timeline.messages.at(-1).id);
    const gone = await until(client, (state) => texts(state)?.at(-1) === 'First try');
    expect(texts(gone)).not.toContain('Never mind');
    expect(sendRequests(homeserver)).toHaveLength(3);
  });

  it('sends nothing without a selected room', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!a:x', name: 'Alpha'});
    const client = start();
    await ready(client);
    client.sendText('Nowhere');
    client.markRead();
    await client.loadOlder();
    expect(homeserver.requests.filter((request) => request.method !== 'GET')).toEqual([
      expect.objectContaining({url: expect.stringContaining('/filter')}),
    ]);
  });
});

describe('cancel response', () => {
  it('sends exactly one stop reaction with the annotation content and hides its echo', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!a:x', name: 'Alpha'});
    const original = homeserver.addEvent('!a:x', {
      sender: agent,
      content: {msgtype: 'm.text', body: 'Thinking...', 'io.mindroom.stream_status': 'pending'},
    });
    const client = start();
    await ready(client);
    client.selectRoom('!a:x');
    const before = client.state.getSnapshot().timeline?.messages.length;

    await client.cancelResponse(original.event_id);
    await client.cancelResponse(original.event_id);

    expect(reactionRequests(homeserver)).toHaveLength(1);
    expect(JSON.parse(reactionRequests(homeserver)[0].body ?? '{}')).toEqual({
      'm.relates_to': {
        rel_type: 'm.annotation',
        event_id: original.event_id,
        key: STOP_REACTION_KEY,
      },
    });
    expect(homeserver.reactions('!a:x')).toEqual([
      {
        eventId: expect.any(String),
        sender: alice,
        relatesTo: original.event_id,
        key: STOP_REACTION_KEY,
      },
    ]);
    expect(client.state.getSnapshot().timeline?.messages.length).toBe(before);
  });

  it('resolves a second call while the first request is still in flight', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!a:x'});
    const original = homeserver.addEvent('!a:x', {sender: agent, body: 'Thinking...'});
    let attempts = 0;
    let release!: () => void;
    let markStarted!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const started = new Promise<void>((resolve) => (markStarted = resolve));
    const client = start({
      fetch: async (input, init) => {
        if (init?.method === 'PUT' && /\/send\/m\.reaction\//.test(String(input))) {
          attempts += 1;
          markStarted();
          await held;
        }
        return homeserver.fetch(input, init);
      },
    });
    await ready(client);
    client.selectRoom('!a:x');

    const first = client.cancelResponse(original.event_id);
    await started;
    try {
      await expect(client.cancelResponse(original.event_id)).resolves.toBeUndefined();
      expect(attempts).toBe(1);
    } finally {
      release();
    }
    await first;
    expect(attempts).toBe(1);
    expect(homeserver.reactions('!a:x')).toHaveLength(1);
  });

  it('allows a retry after a safe failure and never sends a duplicate after success', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!a:x'});
    const original = homeserver.addEvent('!a:x', {sender: agent, body: 'Thinking...'});
    const client = start();
    await ready(client);
    client.selectRoom('!a:x');
    homeserver.failNextMatching(/\/send\/m\.reaction\//, 403, {
      errcode: 'M_FORBIDDEN',
      error: 'Not now; first-access',
    });

    const failure = await outcome(client.cancelResponse(original.event_id));
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe('The response could not be cancelled');
    expect(String(failure)).not.toContain('first-access');
    expect(JSON.stringify(failure)).not.toContain('first-access');
    expect(homeserver.reactions('!a:x')).toEqual([]);

    await client.cancelResponse(original.event_id);
    await client.cancelResponse(original.event_id);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(reactionRequests(homeserver)).toHaveLength(2);
    expect(homeserver.reactions('!a:x')).toHaveLength(1);
  });

  it('rejects an unknown message and a local echo without sending a reaction', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!a:x'});
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const client = start({
      fetch: async (input, init) => {
        if (init?.method === 'PUT' && /\/send\/m\.room\.message\//.test(String(input))) {
          await held;
        }
        return homeserver.fetch(input, init);
      },
    });
    await ready(client);
    client.selectRoom('!a:x');

    const missing = await outcome(client.cancelResponse('$missing'));
    expect(missing).toBeInstanceOf(Error);
    expect(String(missing)).not.toContain('first-access');
    client.sendText('Still sending');
    const echo = await until(
      client,
      (state) => state.timeline?.messages.at(-1)?.status === 'sending',
    );
    const localId = echo.timeline?.messages.at(-1)?.id ?? '';
    expect(localId.startsWith('~')).toBe(true);
    let localFailure: unknown;
    try {
      localFailure = await outcome(client.cancelResponse(localId));
      expect(reactionRequests(homeserver)).toHaveLength(0);
    } finally {
      release();
    }
    expect(localFailure).toBeInstanceOf(Error);
    expect(String(localFailure)).not.toContain('first-access');
    await until(client, sent('Still sending'));
    expect(reactionRequests(homeserver)).toHaveLength(0);
  });

  it('does not duplicate a stop reaction already loaded from another session', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!a:x'});
    const original = homeserver.addEvent('!a:x', {sender: agent, body: 'Thinking...'});
    homeserver.addEvent('!a:x', {
      type: 'm.reaction',
      sender: alice,
      content: {
        'm.relates_to': {
          rel_type: 'm.annotation',
          event_id: original.event_id,
          key: STOP_REACTION_KEY,
        },
      },
    });
    const client = start();
    await ready(client);
    client.selectRoom('!a:x');

    await client.cancelResponse(original.event_id);
    expect(reactionRequests(homeserver)).toHaveLength(0);
    expect(homeserver.reactions('!a:x')).toHaveLength(1);
  });

  it('changes neither notifications, unread counters nor the read marker when own reaction arrives', async () => {
    const {homeserver, start} = setup();
    const candidates: NotificationCandidate[] = [];
    homeserver.addRoom({
      id: '!a:x',
      name: 'Alpha',
      events: [{sender: bob, body: 'Question'}],
    });
    const original = homeserver.rooms.get('!a:x')?.events.findLast(
      (event) => event.content.body === 'Question',
    );
    expect(original).toBeDefined();
    const client = start({onNotification: (candidate) => candidates.push(candidate)});
    await ready(client);
    client.selectRoom('!a:x');
    client.markRead();
    await vi.waitFor(() =>
      expect(homeserver.rooms.get('!a:x')?.readUpTo?.eventId).toBe(original!.event_id),
    );

    // Model a counter which arrived after the visible question was read. Neither
    // that counter-only update nor the reaction may choose a new read marker.
    const settle = driveMarkRead(client);
    homeserver.setUnread('!a:x', 1);
    await until(client, (state) => state.rooms[0]?.unreadCount === 1);
    const readsBefore = readRequests(homeserver).length;
    await client.cancelResponse(original!.event_id);
    await settle(50);

    expect(candidates).toEqual([]);
    expect(homeserver.rooms.get('!a:x')?.unread).toBe(1);
    expect(client.state.getSnapshot().rooms.find((room) => room.id === '!a:x')?.unreadCount).toBe(1);
    expect(readRequests(homeserver)).toHaveLength(readsBefore);
    expect(homeserver.rooms.get('!a:x')?.readUpTo?.eventId).toBe(original!.event_id);
  });
});

describe('file references', () => {
  it('maps a received reference and ignores an invalid field', async () => {
    const {homeserver, start} = setup();
    const valid = fileReferenceContent(reference, openCloudUrl, 'Please review');
    const invalidBody = 'Invalid reference';
    homeserver.addRoom({
      id: '!a:x',
      events: [
        {sender: bob, content: valid},
        {
          sender: bob,
          content: {
            msgtype: 'm.text',
            body: invalidBody,
            [FILE_REFERENCE_FIELD]: {...reference, id: 'invalid'},
          },
        },
      ],
    });
    const client = start();
    await ready(client);
    client.selectRoom('!a:x');

    const state = await until(
      client,
      (current) =>
        current.timeline?.messages.some((message) => message.text === valid.body) &&
        current.timeline.messages.some((message) => message.text === invalidBody),
    );
    const validMessage = state.timeline?.messages.find((message) => message.text === valid.body);
    expect(validMessage).toMatchObject({
      kind: 'text',
      text: valid.body,
      file: reference,
      status: 'sent',
    });
    const invalidMessage = state.timeline?.messages.find(
      (message) => message.text === invalidBody,
    );
    expect(invalidMessage).toMatchObject({kind: 'text', text: invalidBody});
    expect(invalidMessage?.file).toBeUndefined();
  });

  it('drops the reference when an edit replaces the content without the field', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!a:x', name: 'Alpha'});
    const originalContent = fileReferenceContent(reference, openCloudUrl);
    const original = homeserver.addEvent('!a:x', {sender: bob, content: originalContent});
    const client = start();
    await ready(client);
    client.selectRoom('!a:x');
    expect(client.state.getSnapshot().timeline?.messages.at(-1)).toMatchObject({
      text: originalContent.body,
      file: reference,
    });

    homeserver.addEvent('!a:x', {
      sender: bob,
      content: {
        msgtype: 'm.text',
        body: '* Edited without reference',
        'm.new_content': {msgtype: 'm.text', body: 'Edited without reference'},
        'm.relates_to': {rel_type: 'm.replace', event_id: original.event_id},
      },
    });
    const state = await until(client, (current) => current.timeline?.messages.at(-1)?.edited);
    const edited = state.timeline?.messages.at(-1);
    expect(edited).toMatchObject({
      id: original.event_id,
      kind: 'text',
      text: 'Edited without reference',
      edited: true,
    });
    expect(edited?.file).toBeUndefined();
    expect(state.rooms[0].lastMessage?.file).toBeUndefined();
  });

  it('shows a selected-room local echo and sends the complete content', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!a:x', name: 'Alpha'});
    let release: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const client = start({
      fetch: async (input, init) => {
        if (init?.method === 'PUT' && /\/send\//.test(String(input))) await held;
        return homeserver.fetch(input, init);
      },
    });
    await ready(client);
    client.selectRoom('!a:x');
    const content = fileReferenceContent(reference, openCloudUrl, 'Please review');

    const pending = client.sendFileReference('!a:x', reference, 'Please review');
    try {
      const echo = await until(
        client,
        (state) =>
          state.timeline?.messages.at(-1)?.text === content.body &&
          state.timeline.messages.at(-1)?.status === 'sending',
      );
      expect(echo.timeline?.messages.at(-1)).toMatchObject({
        kind: 'text',
        text: content.body,
        file: reference,
        own: true,
        status: 'sending',
      });
      expect(
        homeserver.rooms
          .get('!a:x')
          ?.events.some((event) => event.content.body === content.body),
      ).toBe(false);
    } finally {
      release();
    }

    expect(await outcome(pending)).toBeNull();
    const done = await until(client, sent(content.body));
    expect(done.timeline?.messages.at(-1)).toMatchObject({file: reference, status: 'sent'});
    const stored = homeserver.rooms.get('!a:x')?.events.at(-1);
    expect(stored).toMatchObject({sender: alice, content});
    expect(JSON.parse(sendRequests(homeserver)[0].body ?? '{}')).toEqual(content);
  });

  it('sends into a joined room that is not selected', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!a:x', name: 'Alpha'});
    homeserver.addRoom({id: '!b:x', name: 'Beta'});
    const client = start();
    await ready(client);
    client.selectRoom('!a:x');
    const content = fileReferenceContent(reference, openCloudUrl, 'For Beta');

    expect(await outcome(client.sendFileReference('!b:x', reference, 'For Beta'))).toBeNull();
    const state = await until(client, (current) => {
      const room = current.rooms.find((candidate) => candidate.id === '!b:x');
      return room?.lastMessage?.text === content.body && room.lastMessage.status === 'sent';
    });
    expect(homeserver.rooms.get('!b:x')?.events.at(-1)?.content).toEqual(content);
    expect(state.rooms.find((room) => room.id === '!b:x')?.lastMessage).toMatchObject({
      text: content.body,
      file: reference,
      status: 'sent',
    });
    expect(state.timeline?.roomId).toBe('!a:x');
    expect(texts(state) ?? []).not.toContain(content.body);
  });

  it('rejects the first failure and keeps retry and discard working without leaking details', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!a:x', name: 'Alpha'});
    const client = start();
    await ready(client);
    client.selectRoom('!a:x');
    const content = fileReferenceContent(reference, openCloudUrl, 'First try');

    homeserver.failNextMatching(/\/send\//, 403, {
      errcode: 'M_FORBIDDEN',
      error: 'Not now; first-access',
    });
    const pending = client.sendFileReference('!a:x', reference, 'First try');
    const failure = await outcome(pending);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe('The file reference could not be sent');
    expect(String(failure)).not.toContain('first-access');
    expect(JSON.stringify(failure)).not.toContain('first-access');
    const failed = await until(
      client,
      (state) =>
        state.timeline?.messages.at(-1)?.text === content.body &&
        state.timeline.messages.at(-1)?.status === 'failed',
    );
    expect(failed.timeline?.messages.at(-1)).toMatchObject({file: reference, status: 'failed'});

    client.retry(failed.timeline?.messages.at(-1)?.id ?? '');
    const retried = await until(client, sent(content.body));
    expect(retried.timeline?.messages.at(-1)).toMatchObject({file: reference, status: 'sent'});
    expect(homeserver.rooms.get('!a:x')?.events.at(-1)?.content).toEqual(content);
    // Retry settles a new SDK attempt, not the promise of the failed first one.
    expect(await outcome(pending)).toBe(failure);

    const discardedContent = fileReferenceContent(reference, openCloudUrl, 'Discard this');
    homeserver.failNextMatching(/\/send\//, 403, {errcode: 'M_FORBIDDEN', error: 'Not now'});
    const discarded = client.sendFileReference('!a:x', reference, 'Discard this');
    expect(await outcome(discarded)).toBeInstanceOf(Error);
    const failedAgain = await until(
      client,
      (state) =>
        state.timeline?.messages.at(-1)?.text === discardedContent.body &&
        state.timeline.messages.at(-1)?.status === 'failed',
    );
    client.discard(failedAgain.timeline?.messages.at(-1)?.id ?? '');
    const gone = await until(client, sent(content.body));
    expect(texts(gone) ?? []).not.toContain(discardedContent.body);
    expect(sendRequests(homeserver)).toHaveLength(3);
  });

  it('rejects unknown and not-joined rooms and a stopped client without sending', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!a:x', name: 'Alpha'});
    homeserver.addInvite({id: '!inv:x', inviter: bob});
    const client = start();
    await ready(client);
    const before = sendRequests(homeserver).length;

    const unknown = await outcome(client.sendFileReference('!missing:x', reference));
    const invited = await outcome(client.sendFileReference('!inv:x', reference));
    client.stop();
    const stopped = await outcome(client.sendFileReference('!a:x', reference));
    for (const failure of [unknown, invited, stopped]) {
      expect(failure).toBeInstanceOf(Error);
      expect(String(failure)).not.toContain('first-access');
    }
    expect(sendRequests(homeserver)).toHaveLength(before);
  });
});

describe('read marker', () => {
  it('marks the selected room as read and resets its counter', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!a:x',
      name: 'Alpha',
      members: others,
      events: [
        {sender: bob, body: 'One'},
        {sender: bob, body: 'Two'},
      ],
      unread: 2,
    });
    homeserver.addRoom({
      id: '!b:x',
      name: 'Beta',
      members: others,
      events: [{sender: bob, body: 'x'}],
      unread: 1,
    });
    const client = start();
    const before = await ready(client);
    expect(before.rooms.map((room) => room.unreadCount)).toEqual([1, 2]);

    client.selectRoom('!a:x');
    client.markRead();
    // At once, without waiting for the homeserver.
    const state = await until(client, (current) => current.rooms[1].unreadCount === 0);
    expect(state.rooms.map((room) => room.unreadCount)).toEqual([1, 0]);

    await vi.waitFor(() => expect(homeserver.rooms.get('!a:x').unread).toBe(0));
    const latest = homeserver.rooms.get('!a:x').events.at(-1).event_id;
    const marker = homeserver.requests.find((request) => request.url.endsWith('/read_markers'));
    expect(JSON.parse(marker.body)).toEqual({'m.fully_read': latest, 'm.read': latest});
    expect(homeserver.rooms.get('!a:x').readUpTo.eventId).toBe(latest);

    // Nothing new: no second request.
    client.markRead();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      homeserver.requests.filter((request) => request.url.endsWith('/read_markers')),
    ).toHaveLength(1);
    expect(client.state.getSnapshot().rooms[1].unreadCount).toBe(0);
  });

  it('counts again when a message arrives after reading', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!a:x',
      name: 'Alpha',
      members: others,
      events: [{sender: bob, body: 'One'}],
      unread: 1,
    });
    const client = start();
    await ready(client);
    client.selectRoom('!a:x');
    client.markRead();
    await until(client, (state) => state.rooms[0].unreadCount === 0);
    await vi.waitFor(() => expect(homeserver.rooms.get('!a:x').unread).toBe(0));

    homeserver.addEvent('!a:x', {sender: bob, body: 'Two'});
    await until(client, (state) => state.rooms[0].unreadCount === 1);
    client.markRead();
    await until(client, (state) => state.rooms[0].unreadCount === 0);
    await vi.waitFor(() =>
      expect(
        homeserver.requests.filter((request) => request.url.endsWith('/read_markers')),
      ).toHaveLength(2),
    );
  });

  it('settles when another user sends a thread message to the open room', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!a:x',
      name: 'Alpha',
      members: others,
      events: [{sender: bob, body: 'Thread root'}],
      unread: 1,
    });
    const rootId = homeserver.rooms.get('!a:x').events.at(-1).event_id;
    const client = start();
    await ready(client);
    client.selectRoom('!a:x');
    client.markRead();
    await vi.waitFor(() =>
      expect(homeserver.rooms.get('!a:x').readUpTo?.eventId).toBe(rootId),
    );
    const settle = driveMarkRead(client);

    const thread = homeserver.addEvent('!a:x', {
      sender: bob,
      content: threadContent(rootId),
    });
    await until(client, (state) => texts(state)?.at(-1) === 'im Thread');
    const {calls} = await settle();

    expect(calls).toBeLessThanOrEqual(20);
    expect(client.state.getSnapshot().timeline?.messages.at(-1)).toMatchObject({
      id: thread.event_id,
      text: 'im Thread',
      kind: 'text',
      own: false,
    });
    expect(readRequests(homeserver, thread.event_id)).toHaveLength(1);
  });

  it('settles when opening a room whose latest message is a thread reply', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!a:x',
      name: 'Alpha',
      members: others,
      events: [{sender: bob, body: 'Thread root'}],
    });
    const rootId = homeserver.rooms.get('!a:x').events.at(-1).event_id;
    const thread = homeserver.addEvent('!a:x', {
      sender: bob,
      content: threadContent(rootId),
    });
    const client = start();
    const initial = await ready(client);
    expect(initial.rooms[0].unreadCount).toBe(1);
    const settle = driveMarkRead(client);
    client.selectRoom('!a:x');
    await until(client, (state) => texts(state)?.at(-1) === 'im Thread');
    const {calls} = await settle();

    expect(calls).toBeLessThanOrEqual(20);
    expect(client.state.getSnapshot().timeline?.messages.at(-1)).toMatchObject({
      id: thread.event_id,
      text: 'im Thread',
      kind: 'text',
    });
    expect(readRequests(homeserver, thread.event_id)).toHaveLength(1);
    expect(client.state.getSnapshot().rooms[0].unreadCount).toBe(0);
  });

  it('settles for a real thread reply arriving in the open room', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!a:x',
      name: 'Alpha',
      members: others,
      events: [{sender: bob, body: 'Thread root'}],
    });
    const rootId = homeserver.rooms.get('!a:x').events.at(-1).event_id;
    const first = homeserver.addEvent('!a:x', {
      sender: bob,
      content: threadContent(rootId, rootId, true, 'First thread reply'),
    });
    const client = start();
    await ready(client);
    client.selectRoom('!a:x');
    client.markRead();
    await vi.waitFor(() =>
      expect(homeserver.rooms.get('!a:x').readUpTo?.eventId).toBe(first.event_id),
    );
    const settle = driveMarkRead(client);

    const reply = homeserver.addEvent('!a:x', {
      sender: bob,
      content: threadContent(rootId, first.event_id, false, 'Real thread reply'),
    });
    await until(client, (state) => texts(state)?.at(-1) === 'Real thread reply');
    await settle();

    expect(client.state.getSnapshot().timeline?.messages.at(-1)).toMatchObject({
      id: reply.event_id,
      text: 'Real thread reply',
      kind: 'text',
      own: false,
    });
    expect(readRequests(homeserver, reply.event_id)).toHaveLength(1);
  });

  it('settles when a real thread reply is already in the opened history', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!a:x',
      name: 'Alpha',
      members: others,
      events: [{sender: bob, body: 'Thread root'}],
    });
    const rootId = homeserver.rooms.get('!a:x').events.at(-1).event_id;
    const first = homeserver.addEvent('!a:x', {
      sender: bob,
      content: threadContent(rootId, rootId, true, 'First thread reply'),
    });
    const reply = homeserver.addEvent('!a:x', {
      sender: bob,
      content: threadContent(rootId, first.event_id, false, 'Real thread reply'),
    });
    const client = start();
    await ready(client);
    const settle = driveMarkRead(client);
    client.selectRoom('!a:x');
    await until(client, (state) => texts(state)?.at(-1) === 'Real thread reply');
    await settle();

    expect(client.state.getSnapshot().timeline?.messages.at(-1)).toMatchObject({
      id: reply.event_id,
      text: 'Real thread reply',
      kind: 'text',
    });
    expect(readRequests(homeserver, reply.event_id)).toHaveLength(1);
  });

  it('sends once and does not refresh when the SDK always considers the event unread', async () => {
    const {Room} = await import('matrix-js-sdk/lib/models/room.js');
    const readSpy = vi.spyOn(Room.prototype, 'hasUserReadEvent').mockReturnValue(false);
    try {
      const {homeserver, start} = setup();
      homeserver.addRoom({
        id: '!a:x',
        name: 'Alpha',
        members: others,
        events: [{sender: bob, body: 'One'}],
      });
      homeserver.failNext('/read_markers', 500);
      const client = start();
      await ready(client);
      const settle = driveMarkRead(client, 8);
      client.selectRoom('!a:x');
      const {calls, updates} = await settle();
      await vi.waitFor(() => expect(readRequests(homeserver)).toHaveLength(1));

      expect(calls).toBeLessThanOrEqual(8);
      expect(updates).toBeLessThanOrEqual(8);
      expect(readSpy).toHaveBeenCalled();
      const snapshot = client.state.getSnapshot();
      client.markRead();
      await Promise.resolve();
      expect(client.state.getSnapshot()).toBe(snapshot);
      expect(readRequests(homeserver)).toHaveLength(1);
    } finally {
      readSpy.mockRestore();
    }
  });

  it('keeps the room counter at zero after reading and the next sync', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!a:x',
      name: 'Alpha',
      members: others,
      events: [{sender: bob, body: 'Thread root'}],
      unread: 1,
    });
    const rootId = homeserver.rooms.get('!a:x').events.at(-1).event_id;
    const client = start();
    await ready(client);
    client.selectRoom('!a:x');
    client.markRead();
    await vi.waitFor(() =>
      expect(homeserver.rooms.get('!a:x').readUpTo?.eventId).toBe(rootId),
    );

    const thread = homeserver.addEvent('!a:x', {
      sender: bob,
      content: threadContent(rootId),
    });
    await until(
      client,
      (state) =>
        state.rooms[0]?.unreadCount === 1 && texts(state)?.at(-1) === 'im Thread',
    );
    client.markRead();
    await until(client, (state) => state.rooms[0]?.unreadCount === 0);
    await vi.waitFor(() => {
      expect(homeserver.rooms.get('!a:x').readUpTo?.eventId).toBe(thread.event_id);
      expect(homeserver.rooms.get('!a:x').threadUnread.size).toBe(0);
    });

    // Publish one more answer without changing the already cleared thread rows.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const before = client.state.getSnapshot();
    const next = until(client, (state) => state !== before);
    homeserver.setUnread('!a:x', 0);
    const after = await next;
    expect(after.rooms[0].unreadCount).toBe(0);
    expect(readRequests(homeserver, thread.event_id)).toHaveLength(1);
  });
});

describe('notification candidates', () => {
  it('does not report messages or invitations from the first sync', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!a:x',
      name: 'Alpha',
      members: others,
      events: [{sender: bob, body: 'Already here'}],
    });
    homeserver.addInvite({id: '!inv:x', name: 'Planning', inviter: bob, inviterName: 'Bob'});
    const candidates: NotificationCandidate[] = [];
    const client = start({onNotification: (candidate) => candidates.push(candidate)});
    await ready(client);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(candidates).toEqual([]);
  });

  it('reports one new foreign message with its plain data and push result', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!a:x', name: 'Alpha', members: others});
    const candidates: NotificationCandidate[] = [];
    const client = start({onNotification: (candidate) => candidates.push(candidate)});
    await ready(client);

    const event = homeserver.addEvent('!a:x', {sender: bob, body: 'Hello'});
    await vi.waitFor(() => expect(candidates).toHaveLength(1));
    expect(candidates[0]).toEqual({
      kind: 'message',
      roomId: '!a:x',
      roomName: 'Alpha',
      eventId: event.event_id,
      senderId: bob,
      senderName: 'Bob',
      text: 'Hello',
      own: false,
      counted: true,
    });
  });

  it('reports a muted room with counted false', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!a:x', name: 'Alpha', members: others});
    homeserver.setRoomMuted('!a:x');
    const candidates: NotificationCandidate[] = [];
    const client = start({onNotification: (candidate) => candidates.push(candidate)});
    await ready(client);

    homeserver.addEvent('!a:x', {sender: bob, body: 'Quiet'});
    await vi.waitFor(() => expect(candidates).toHaveLength(1));
    expect(candidates[0]).toMatchObject({text: 'Quiet', counted: false, own: false});
  });

  it('never reports a local echo or an own message as foreign', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!a:x', name: 'Alpha', members: others});
    let release: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const candidates: NotificationCandidate[] = [];
    const client = start({
      fetch: async (input, init) => {
        if (init?.method === 'PUT' && /\/send\//.test(String(input))) await held;
        return homeserver.fetch(input, init);
      },
      onNotification: (candidate) => candidates.push(candidate),
    });
    await ready(client);
    client.selectRoom('!a:x');

    client.sendText('Own message');
    try {
      await until(
        client,
        (state) =>
          state.timeline?.messages.at(-1)?.text === 'Own message' &&
          state.timeline.messages.at(-1)?.status === 'sending',
      );
      expect(candidates).toEqual([]);
    } finally {
      release();
    }
    await until(client, sent('Own message'));
    homeserver.addEvent('!a:x', {sender: bob, body: 'After own'});
    await vi.waitFor(() =>
      expect(candidates.some((candidate) => candidate.text === 'After own')).toBe(true),
    );

    const stored = homeserver.rooms
      .get('!a:x')
      ?.events.find((event) => event.content.body === 'Own message');
    const own = candidates.filter((candidate) => candidate.text === 'Own message');
    expect(own.length).toBeLessThanOrEqual(1);
    for (const candidate of own) {
      expect(candidate).toMatchObject({own: true, eventId: stored?.event_id});
    }
  });

  it('does not report messages loaded by loadOlder', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!a:x',
      name: 'Alpha',
      members: {[bob]: 'Bob'},
      events: Array.from({length: 12}, (_, index) => ({
        sender: bob,
        body: `Message ${index + 1}`,
      })),
    });
    const candidates: NotificationCandidate[] = [];
    const client = start({onNotification: (candidate) => candidates.push(candidate)});
    await ready(client);
    client.selectRoom('!a:x');

    await client.loadOlder();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(candidates).toEqual([]);
  });

  it('includes a validated file reference', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!a:x', name: 'Alpha', members: others});
    const candidates: NotificationCandidate[] = [];
    const client = start({onNotification: (candidate) => candidates.push(candidate)});
    await ready(client);
    const content = fileReferenceContent(reference, openCloudUrl, 'Please review');

    const event = homeserver.addEvent('!a:x', {sender: bob, content});
    await vi.waitFor(() => expect(candidates).toHaveLength(1));
    expect(candidates[0]).toMatchObject({
      eventId: event.event_id,
      text: content.body,
      file: reference,
      counted: true,
    });
  });

  it('reports a new invitation once and none which was open at start', async () => {
    const {homeserver, start} = setup();
    homeserver.addInvite({id: '!old:x', name: 'Old', inviter: carol, inviterName: 'Carol'});
    const candidates: NotificationCandidate[] = [];
    const client = start({onNotification: (candidate) => candidates.push(candidate)});
    await ready(client);
    expect(candidates).toEqual([]);

    homeserver.addInvite({id: '!new:x', name: 'Planning', inviter: bob, inviterName: 'Bob'});
    await until(client, (state) => state.invites.length === 2);
    await vi.waitFor(() => expect(candidates).toHaveLength(1));
    expect(candidates[0]).toEqual({
      kind: 'invite',
      roomId: '!new:x',
      roomName: 'Planning',
      eventId: '',
      senderId: bob,
      senderName: 'Bob',
      own: false,
      counted: true,
    });

    client.selectRoom(null);
    client.selectRoom(null);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(candidates).toHaveLength(1);
  });

  it('isolates a throwing callback from sync and the chat state', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!a:x', name: 'Alpha', members: others});
    const onNotification = vi.fn(() => {
      throw new Error('consumer failed');
    });
    const client = start({onNotification});
    await ready(client);

    homeserver.addEvent('!a:x', {sender: bob, body: 'First'});
    await until(client, (state) => state.rooms[0]?.lastMessage?.text === 'First');
    expect(onNotification).toHaveBeenCalledTimes(1);
    homeserver.addEvent('!a:x', {sender: bob, body: 'Second'});
    await until(client, (state) => state.rooms[0]?.lastMessage?.text === 'Second');
    expect(onNotification).toHaveBeenCalledTimes(2);
  });

  it('does not report initial history of a room discovered later', async () => {
    const {homeserver, start} = setup();
    const candidates: NotificationCandidate[] = [];
    const client = start({onNotification: (candidate) => candidates.push(candidate)});
    await ready(client);

    homeserver.addRoom({
      id: '!new:x',
      name: 'New room',
      members: others,
      events: [{sender: bob, body: 'Old history'}],
    });
    await until(client, (state) => state.rooms.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(candidates).toEqual([]);
  });

  it('ignores space messages, edits and redactions', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!a:x',
      name: 'Alpha',
      members: others,
      events: [{sender: bob, body: 'Original'}],
    });
    homeserver.addRoom({id: '!space:x', name: 'Space', space: true, members: others});
    const candidates: NotificationCandidate[] = [];
    const client = start({onNotification: (candidate) => candidates.push(candidate)});
    await ready(client);
    const original = homeserver.rooms
      .get('!a:x')
      ?.events.find((event) => event.content.body === 'Original');
    if (!original) throw new Error('the original event is missing');

    homeserver.addEvent('!a:x', {
      sender: bob,
      content: {
        msgtype: 'm.text',
        body: '* Edited',
        'm.new_content': {msgtype: 'm.text', body: 'Edited'},
        'm.relates_to': {rel_type: 'm.replace', event_id: original.event_id},
      },
    });
    await until(client, (state) => state.rooms[0]?.lastMessage?.edited === true);
    homeserver.addEvent('!a:x', {
      type: 'm.room.redaction',
      sender: bob,
      redacts: original.event_id,
      content: {redacts: original.event_id},
    });
    await until(client, (state) => state.rooms[0]?.lastMessage?.kind === 'removed');
    homeserver.addEvent('!space:x', {sender: bob, body: 'Space news'});
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(candidates).toEqual([]);
  });

  it('suppresses a limited timeline and reports the next genuinely new message', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!a:x', name: 'Alpha', members: others});
    const candidates: NotificationCandidate[] = [];
    const client = start({onNotification: (candidate) => candidates.push(candidate)});
    await ready(client);

    for (let index = 0; index < 30; index++) {
      homeserver.addEvent('!a:x', {sender: bob, body: `Gap ${index}`});
    }
    await until(client, (state) => state.rooms[0]?.lastMessage?.text === 'Gap 29');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(candidates).toEqual([]);

    homeserver.addEvent('!a:x', {sender: bob, body: 'After gap'});
    await vi.waitFor(() => expect(candidates).toHaveLength(1));
    expect(candidates[0]).toMatchObject({text: 'After gap', counted: true});
  });

  it('reports nothing after stop', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!a:x', name: 'Alpha', members: others});
    const candidates: NotificationCandidate[] = [];
    const client = start({onNotification: (candidate) => candidates.push(candidate)});
    await ready(client);
    client.stop();

    homeserver.addEvent('!a:x', {sender: bob, body: 'After stop'});
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(candidates).toEqual([]);
  });
});

describe('stopping', () => {
  it('empties the state and ends the requests', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!a:x',
      name: 'Alpha',
      members: others,
      events: [{sender: bob, body: 'Private'}],
      unread: 1,
    });
    homeserver.addInvite({id: '!inv:x', name: 'Planning', inviter: bob});
    const client = start();
    await ready(client);
    client.selectRoom('!a:x');
    const seen: ChatState[] = [];
    client.state.subscribe((state) => seen.push(state));

    client.stop();
    const empty: ChatState = {connection: 'stopped', rooms: [], invites: [], timeline: null};
    expect(client.state.getSnapshot()).toEqual(empty);
    expect(seen).toEqual([empty]);

    // Nothing comes back, whatever happens at the homeserver or is called.
    const requests = homeserver.requests.length;
    homeserver.addEvent('!a:x', {sender: bob, body: 'After the stop'});
    client.selectRoom('!a:x');
    client.sendText('After the stop');
    client.markRead();
    client.reconnect();
    expect(await client.acceptInvite('!inv:x')).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(client.state.getSnapshot()).toEqual(empty);
    expect(seen).toEqual([empty]);
    expect(homeserver.requests.slice(requests).map((r) => `${r.method} ${r.url}`)).toEqual([]);
  });

  it('does not start when it is stopped before the SDK is loaded', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!a:x', name: 'Alpha'});
    const client = start();
    client.stop();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(client.state.getSnapshot().connection).toBe('stopped');
    expect(homeserver.requests).toEqual([]);
  });

  it('shows nothing of the previous user to the next one', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!a:x',
      name: 'Alpha',
      members: others,
      events: [{sender: bob, body: 'Private'}],
    });
    const first = start();
    await ready(first);
    first.stop();

    const other = setup();
    const second = other.start();
    expect(second.state.getSnapshot().rooms).toEqual([]);
    const state = await ready(second);
    expect(JSON.stringify(state)).not.toContain('Private');
    expect(state.rooms).toEqual([]);
  });

  it('reports as unreachable when the SDK can not be loaded', async () => {
    const {homeserver, session} = setup();
    const client = startChatClient({
      homeserverUrl,
      openCloudUrl,
      userId: session.userId,
      deviceId: session.deviceId,
      accessToken: async () => 'first-access',
      fetch: homeserver.fetch,
      loadSdk: () => Promise.reject(new Error('chunk not found')),
    });
    running.push(client);
    await until(client, (state) => state.connection === 'unreachable');
    expect(homeserver.requests).toEqual([]);
  });
});
