import {afterEach, describe, expect, it, vi} from 'vitest';
import {
  type ChatSession,
  createTokenSource,
  type KeyValueStorage,
  readSession,
  writeSession,
} from '../../src/auth/session';
import {
  startBackgroundSync,
  type BackgroundSync,
  type BackgroundSyncState,
} from '../../src/notify/backgroundSync';
import type {SyncNews} from '../../src/notify/syncCounts';
import {createMockHomeserver, type MockHomeserver, type MockRequest} from '../mocks/homeserver';

const homeserverUrl = 'https://matrix.example.org';
const alice = '@alice:matrix.example.org';
const bob = '@bob:matrix.example.org';
const alpha = '!alpha:matrix.example.org';
const beta = '!beta:matrix.example.org';
const space = '!space:matrix.example.org';
const initialInvite = '!initial-invite:matrix.example.org';
const acceptedInvite = '!accepted-invite:matrix.example.org';
const rejectedInvite = '!rejected-invite:matrix.example.org';

function memoryStorage(): KeyValueStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
}

/** A manual clock for the poller only; the mock keeps its own short real long poll. */
function manualClock() {
  let nextId = 0;
  let time = 0;
  const tasks = new Map<number, {callback: () => void; delay: number}>();
  return {
    now: () => time,
    setTimeout(callback: () => void, delay: number): number {
      const id = ++nextId;
      tasks.set(id, {callback, delay});
      return id;
    },
    clearTimeout(timer: unknown): void {
      tasks.delete(timer as number);
    },
    get size(): number {
      return tasks.size;
    },
    runNext(): void {
      const entry = tasks.entries().next().value as
        | [number, {callback: () => void; delay: number}]
        | undefined;
      if (!entry) throw new Error('no planned timer');
      tasks.delete(entry[0]);
      time += entry[1].delay;
      entry[1].callback();
    },
  };
}

const running: BackgroundSync[] = [];
afterEach(() => {
  for (const instance of running.splice(0)) instance.stop();
});

function setup(syncHoldMs = 200) {
  const homeserver = createMockHomeserver({baseUrl: homeserverUrl, userId: alice, syncHoldMs});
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
    refreshToken: 'first-refresh',
    clientId: 'client',
    tokenEndpoint: `${homeserverUrl}/_tuwunel/oidc/token`,
  };
  writeSession(storage, session);
  const clock = manualClock();
  const news: SyncNews[] = [];

  return {
    homeserver,
    storage,
    session,
    clock,
    news,
    start(): BackgroundSync {
      const background = startBackgroundSync({
        fetch: homeserver.fetch,
        homeserverUrl,
        accessToken: createTokenSource({storage, fetch: homeserver.fetch}).accessToken,
        userId: alice,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
        now: clock.now,
        random: () => 0.5,
        onNews: (update) => news.push(update),
      });
      running.push(background);
      return background;
    },
  };
}

type Context = ReturnType<typeof setup>;

function syncRequests(homeserver: MockHomeserver): MockRequest[] {
  return homeserver.requests.filter(
    (request) => request.method === 'GET' && new URL(request.url).pathname.endsWith('/sync'),
  );
}

function tokenRequests(homeserver: MockHomeserver): MockRequest[] {
  return homeserver.requests.filter((request) => new URL(request.url).pathname.endsWith('/token'));
}

async function waitForState(
  background: BackgroundSync,
  condition: (state: BackgroundSyncState) => boolean,
): Promise<BackgroundSyncState> {
  const current = background.state.getSnapshot();
  if (condition(current)) return current;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error('the background state did not get there in time'));
    }, 2000);
    const unsubscribe = background.state.subscribe((state) => {
      if (!condition(state)) return;
      clearTimeout(timer);
      unsubscribe();
      resolve(state);
    });
  });
}

async function flush(): Promise<void> {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
}

/** Starts the one planned post-success round and waits until the mock has logged it. */
async function nextRound(context: Context): Promise<void> {
  const before = syncRequests(context.homeserver).length;
  expect(context.clock.size).toBe(1);
  context.clock.runNext();
  await vi.waitFor(() => expect(syncRequests(context.homeserver)).toHaveLength(before + 1));
  expect(context.homeserver.maxOpenSyncs()).toBe(1);
}

async function membership(context: Context, roomId: string, action: 'join' | 'leave') {
  const accessToken = readSession(context.storage)?.accessToken;
  expect(accessToken).toBeDefined();
  const path =
    action === 'join'
      ? `/_matrix/client/v3/join/${encodeURIComponent(roomId)}`
      : `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/leave`;
  const response = await context.homeserver.fetch(`${homeserverUrl}${path}`, {
    method: 'POST',
    headers: {Authorization: `Bearer ${accessToken}`},
    body: '{}',
  });
  expect(response.status).toBe(200);
}

async function markRead(context: Context, roomId: string, eventId: string): Promise<void> {
  const accessToken = readSession(context.storage)?.accessToken;
  expect(accessToken).toBeDefined();
  const response = await context.homeserver.fetch(
    `${homeserverUrl}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/read_markers`,
    {
      method: 'POST',
      headers: {Authorization: `Bearer ${accessToken}`},
      body: JSON.stringify({'m.fully_read': eventId, 'm.read': eventId}),
    },
  );
  expect(response.status).toBe(200);
}

function authorization(request: MockRequest): string | undefined {
  const headers = request.headers ?? {};
  const name = Object.keys(headers).find((key) => key.toLowerCase() === 'authorization');
  return name ? headers[name] : undefined;
}

function expectTokensOutOfUrls(homeserver: MockHomeserver, secrets: Iterable<string | undefined>) {
  const present = [...secrets].filter((secret): secret is string => Boolean(secret));
  for (const request of homeserver.requests) {
    const url = new URL(request.url);
    expect(url.searchParams.has('access_token')).toBe(false);
    expect(url.searchParams.has('refresh_token')).toBe(false);
    for (const secret of present) expect(request.url).not.toContain(secret);
  }
}

describe('background sync against the mock homeserver', () => {
  it('counts baseline and incremental rooms, news, reads and invitations with one open sync', async () => {
    const context = setup();
    const {homeserver} = context;
    homeserver.addRoom({
      id: alpha,
      name: 'Alpha',
      members: {[bob]: 'Bob'},
      unread: 2,
    });
    homeserver.addRoom({id: beta, name: 'Beta', members: {[bob]: 'Bob'}, unread: 3});
    homeserver.addRoom({id: space, name: 'Joined space', space: true, unread: 20});
    homeserver.addInvite({
      id: initialInvite,
      name: 'Initial invite',
      inviter: bob,
      inviterName: 'Bob',
    });

    const background = context.start();
    const initial = await waitForState(background, (state) => state.ready);
    expect(initial.total).toBe(6);
    expect(initial.singleUnreadRoomId).toBeNull();
    expect(Object.fromEntries(initial.counts.rooms)).toEqual({[alpha]: 2, [beta]: 3});
    expect(initial.counts.rooms.has(space)).toBe(false);
    expect(initial.counts.invites.size).toBe(1);
    expect(context.news).toEqual([]);

    homeserver.addEvent(alpha, {sender: bob, body: 'hello'});
    await nextRound(context);
    const increased = await waitForState(
      background,
      (state) => state.total === 7 && state.counts.rooms.get(alpha) === 3,
    );
    expect(increased.counts.rooms.get(beta)).toBe(3);
    const messageNews = context.news
      .flatMap((update) => update.rooms)
      .find((update) => update.roomId === alpha && update.events.length > 0);
    expect(messageNews).toMatchObject({
      roomName: 'Alpha',
      previousUnreadCount: 2,
      unreadCount: 3,
    });
    expect(messageNews?.events).toHaveLength(1);
    expect(messageNews?.events[0]).toMatchObject({
      sender: bob,
      senderName: 'Bob',
      content: {msgtype: 'm.text', body: 'hello'},
    });

    homeserver.readElsewhere(alpha);
    await nextRound(context);
    const read = await waitForState(
      background,
      (state) => state.total === 4 && state.counts.rooms.get(alpha) === 0,
    );
    expect(read.counts.rooms.get(beta)).toBe(3);
    expect(read.counts.invites.size).toBe(1);

    homeserver.addInvite({id: acceptedInvite, name: 'Accepted', inviter: bob, inviterName: 'Bob'});
    homeserver.addInvite({id: rejectedInvite, name: 'Rejected', inviter: bob, inviterName: 'Bob'});
    const newsBeforeInvites = context.news.length;
    await nextRound(context);
    const invited = await waitForState(background, (state) => state.total === 6);
    expect(invited.counts.invites.size).toBe(3);
    const invitationNews = context.news
      .slice(newsBeforeInvites)
      .flatMap((update) => update.invites);
    expect(invitationNews.map((update) => update.roomId).sort()).toEqual(
      [acceptedInvite, rejectedInvite].sort(),
    );
    expect(invitationNews).toEqual(
      expect.arrayContaining([
        expect.objectContaining({roomName: 'Accepted', inviterName: 'Bob'}),
        expect.objectContaining({roomName: 'Rejected', inviterName: 'Bob'}),
      ]),
    );

    await membership(context, acceptedInvite, 'join');
    await nextRound(context);
    const accepted = await waitForState(background, (state) => state.total === 5);
    expect(accepted.counts.invites.has(acceptedInvite)).toBe(false);
    expect(accepted.counts.joinedRoomIds.has(acceptedInvite)).toBe(true);
    expect(accepted.counts.rooms.get(acceptedInvite)).toBe(0);

    await membership(context, rejectedInvite, 'leave');
    await nextRound(context);
    const rejected = await waitForState(background, (state) => state.total === 4);
    expect(rejected.counts.invites.has(rejectedInvite)).toBe(false);
    expect([...rejected.counts.invites.keys()]).toEqual([initialInvite]);

    // Stop a genuinely open long poll, not only a planned timer.
    const beforeStop = syncRequests(homeserver).length;
    expect(context.clock.size).toBe(1);
    context.clock.runNext();
    await vi.waitFor(() => expect(homeserver.openSyncs()).toBe(1), {interval: 5});
    expect(syncRequests(homeserver)).toHaveLength(beforeStop + 1);
    background.stop();
    await vi.waitFor(() => expect(homeserver.openSyncs()).toBe(0), {interval: 5});
    const stoppedRequests = syncRequests(homeserver).length;
    await flush();
    expect(context.clock.size).toBe(0);
    expect(syncRequests(homeserver)).toHaveLength(stoppedRequests);
    expect(homeserver.maxOpenSyncs()).toBe(1);

    expectTokensOutOfUrls(homeserver, [
      context.session.accessToken,
      context.session.refreshToken,
      readSession(context.storage)?.accessToken,
      readSession(context.storage)?.refreshToken,
    ]);
  });

  it('keeps the background counter at zero after reading a thread message', async () => {
    const context = setup();
    const {homeserver} = context;
    homeserver.addRoom({
      id: alpha,
      name: 'Alpha',
      members: {[bob]: 'Bob'},
      events: [{sender: bob, body: 'Thread root'}],
    });
    const rootId = homeserver.rooms.get(alpha)!.events.at(-1)!.event_id;
    const thread = homeserver.addEvent(alpha, {
      sender: bob,
      content: {
        msgtype: 'm.text',
        body: 'im Thread',
        'm.relates_to': {
          rel_type: 'm.thread',
          event_id: rootId,
          is_falling_back: true,
          'm.in_reply_to': {event_id: rootId},
        },
      },
    });
    const background = context.start();
    const initial = await waitForState(
      background,
      (state) => state.ready && state.total === 1,
    );
    expect(initial.counts.rooms.get(alpha)).toBe(1);
    expect(initial.singleUnreadRoomId).toBe(alpha);

    await markRead(context, alpha, thread.event_id);
    await nextRound(context);
    const read = await waitForState(
      background,
      (state) => state.ready && state.total === 0,
    );
    expect(read.counts.rooms.get(alpha)).toBe(0);
    expect(read.singleUnreadRoomId).toBeNull();

    // A quiet answer omits the counter and must leave the known zero unchanged.
    await nextRound(context);
    await vi.waitFor(() => expect(homeserver.openSyncs()).toBe(1), {interval: 5});
    await vi.waitFor(() => expect(homeserver.openSyncs()).toBe(0), {interval: 5});
    await flush();
    expect(background.state.getSnapshot().total).toBe(0);
  });

  it('renews an unknown access token once and continues with the renewed session', async () => {
    const context = setup();
    const {homeserver} = context;
    homeserver.addRoom({id: alpha, name: 'Alpha', unread: 1});
    homeserver.devices[0].accessToken = 'replacement-access';

    const background = context.start();
    await waitForState(background, (state) => state.ready && state.total === 1);
    const renewed = readSession(context.storage);
    expect(renewed?.accessToken).toBe(homeserver.devices[0].accessToken);
    expect(renewed?.accessToken).not.toBe(context.session.accessToken);
    expect(tokenRequests(homeserver)).toHaveLength(1);
    expect(syncRequests(homeserver)).toHaveLength(2);

    await nextRound(context);
    const latest = syncRequests(homeserver).at(-1)!;
    expect(authorization(latest)).toBe(`Bearer ${renewed?.accessToken}`);
    expect(tokenRequests(homeserver)).toHaveLength(1);
    background.stop();
    await vi.waitFor(() => expect(homeserver.openSyncs()).toBe(0), {interval: 5});

    expectTokensOutOfUrls(homeserver, [
      context.session.accessToken,
      context.session.refreshToken,
      'replacement-access',
      renewed?.accessToken,
      renewed?.refreshToken,
      homeserver.devices[0]?.accessToken,
      homeserver.devices[0]?.refreshToken,
    ]);
  });

  it('ends signed-out without another sync when the server session is gone', async () => {
    const context = setup();
    context.homeserver.addRoom({id: alpha, unread: 1});
    context.homeserver.devices.length = 0;

    const background = context.start();
    const state = await waitForState(background, (current) => current.status === 'signed-out');
    await flush();
    expect(state).toMatchObject({total: 0, singleUnreadRoomId: null, ready: false});
    expect(state.counts.since).toBeNull();
    expect(readSession(context.storage)).toBeNull();
    expect(syncRequests(context.homeserver)).toHaveLength(1);
    expect(tokenRequests(context.homeserver)).toHaveLength(1);
    expect(context.clock.size).toBe(0);
    expect(context.homeserver.openSyncs()).toBe(0);
    expect(context.homeserver.maxOpenSyncs()).toBe(1);

    const requestCount = context.homeserver.requests.length;
    await flush();
    expect(context.homeserver.requests).toHaveLength(requestCount);
    expectTokensOutOfUrls(context.homeserver, [
      context.session.accessToken,
      context.session.refreshToken,
    ]);
  });
});
