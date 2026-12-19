import {afterEach, describe, expect, it, vi} from 'vitest';
import {
  type ChatSession,
  type KeyValueStorage,
  readSession,
  sessionStorageKey,
  writeSession,
} from '../../src/auth/session';
import {
  createHeaderUnread,
  type HeaderUnread,
} from '../../src/notify/headerUnread';
import type {SyncNews} from '../../src/notify/syncCounts';
import {
  createMockHomeserver,
  type MockHomeserver,
  type MockRequest,
} from '../mocks/homeserver';

const homeserverUrl = 'https://matrix.example.org';
const ownerId = 'alice-id';
const alice = '@alice:matrix.example.org';
const bob = '@bob:matrix.example.org';
const alpha = '!alpha:matrix.example.org';
const beta = '!beta:matrix.example.org';
const space = '!space:matrix.example.org';
const invite = '!invite:matrix.example.org';

function memoryStorage(): KeyValueStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
}

function makeSession(patch: Partial<ChatSession> = {}): ChatSession {
  return {
    ownerId,
    homeserverUrl,
    userId: alice,
    deviceId: 'DEVICE',
    accessToken: 'first-access',
    refreshToken: 'first-refresh',
    clientId: 'client',
    tokenEndpoint: `${homeserverUrl}/_tuwunel/oidc/token`,
    ...patch,
  };
}

function manualTimers() {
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
    get delays(): number[] {
      return [...tasks.values()].map((task) => task.delay);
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

type SetupOptions = {
  session?: ChatSession | null;
  ownerId?: string;
  homeserverUrl?: string;
  onNews?: (news: SyncNews, ownUserId: string) => void;
};

const running: HeaderUnread[] = [];
afterEach(() => {
  for (const header of running.splice(0)) header.dispose();
  vi.restoreAllMocks();
});

function setup(options: SetupOptions = {}) {
  const homeserver = createMockHomeserver({
    baseUrl: homeserverUrl,
    userId: alice,
    syncHoldMs: 60_000,
  });
  homeserver.devices.push({
    userId: alice,
    deviceId: 'DEVICE',
    accessToken: 'first-access',
    refreshToken: 'first-refresh',
  });
  const storage = memoryStorage();
  const session = options.session === undefined ? makeSession() : options.session;
  if (session) writeSession(storage, session);
  const timers = manualTimers();
  let storageListener: ((event: {key: string | null}) => void) | undefined;
  const unsubscribeStorage = vi.fn();

  return {
    homeserver,
    storage,
    session,
    timers,
    unsubscribeStorage,
    start(): HeaderUnread {
      const header = createHeaderUnread({
        deps: {storage, fetch: homeserver.fetch},
        homeserverUrl: options.homeserverUrl ?? homeserverUrl,
        ownerId: options.ownerId ?? ownerId,
        onNews: options.onNews,
        onStorage(listener) {
          storageListener = listener;
          return unsubscribeStorage;
        },
        background: {
          setTimeout: timers.setTimeout,
          clearTimeout: timers.clearTimeout,
          now: timers.now,
          random: () => 0.5,
        },
      });
      running.push(header);
      return header;
    },
    emitStorage(key: string | null = sessionStorageKey): void {
      storageListener?.({key});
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

async function flush(): Promise<void> {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
}

async function waitForBaseline(context: Context): Promise<void> {
  await vi.waitFor(() => expect(context.timers.delays).toEqual([1000]));
}

async function openLongPoll(context: Context): Promise<void> {
  await waitForBaseline(context);
  const before = syncRequests(context.homeserver).length;
  context.timers.runNext();
  await vi.waitFor(() => expect(syncRequests(context.homeserver)).toHaveLength(before + 1));
  await vi.waitFor(() => expect(context.homeserver.openSyncs()).toBe(1));
}

describe('header unread session selection', () => {
  it('makes no homeserver call without a session', async () => {
    const context = setup({session: null});
    const header = context.start();
    await flush();

    expect(header.state.getSnapshot()).toEqual({
      visible: false,
      total: 0,
      singleUnreadRoomId: null,
    });
    expect(context.homeserver.requests).toHaveLength(0);
    expect(context.timers.size).toBe(0);
  });

  it('counts joined rooms and invitations but not joined spaces', async () => {
    const context = setup();
    context.homeserver.addRoom({id: alpha, name: 'Alpha', members: {[bob]: 'Bob'}, unread: 2});
    context.homeserver.addRoom({id: beta, name: 'Beta', members: {[bob]: 'Bob'}, unread: 3});
    context.homeserver.addRoom({id: space, name: 'Space', space: true, unread: 20});
    context.homeserver.addInvite({id: invite, name: 'Invite', inviter: bob});
    const header = context.start();

    await vi.waitFor(() =>
      expect(header.state.getSnapshot()).toEqual({
        visible: true,
        total: 6,
        singleUnreadRoomId: null,
      }),
    );
    expect(context.homeserver.maxOpenSyncs()).toBe(1);
  });

  it('forwards new background news with the user id of the matching session', async () => {
    const onNews = vi.fn();
    const context = setup({onNews});
    context.homeserver.addRoom({
      id: alpha,
      name: 'Alpha',
      members: {[bob]: 'Bob'},
    });
    context.start();
    await waitForBaseline(context);
    expect(onNews).not.toHaveBeenCalled();

    context.homeserver.addEvent(alpha, {sender: bob, body: 'New message'});
    context.timers.runNext();

    await vi.waitFor(() => expect(onNews).toHaveBeenCalledOnce());
    expect(onNews.mock.calls[0]?.[1]).toBe(alice);
    expect(onNews.mock.calls[0]?.[0]).toMatchObject({
      rooms: [
        {
          roomId: alpha,
          previousUnreadCount: 0,
          unreadCount: 1,
          events: [expect.objectContaining({sender: bob})],
        },
      ],
      invites: [],
    });
  });

  it('names the only unread room when there is no invitation', async () => {
    const context = setup();
    context.homeserver.addRoom({id: alpha, members: {[bob]: 'Bob'}, unread: 2});
    const header = context.start();

    await vi.waitFor(() =>
      expect(header.state.getSnapshot()).toMatchObject({
        visible: true,
        total: 2,
        singleUnreadRoomId: alpha,
      }),
    );
  });

  it('makes no call for another OpenCloud owner', async () => {
    const context = setup({ownerId: 'another-owner'});
    const header = context.start();
    await flush();

    expect(header.state.getSnapshot().visible).toBe(false);
    expect(context.homeserver.requests).toHaveLength(0);
  });

  it('makes no call for another homeserver', async () => {
    const context = setup({homeserverUrl: 'https://another.example.org'});
    const header = context.start();
    await flush();

    expect(header.state.getSnapshot().visible).toBe(false);
    expect(context.homeserver.requests).toHaveLength(0);
  });
});

describe('header unread live and session changes', () => {
  it('aborts background long polling for a live source and resumes after release', async () => {
    const context = setup();
    const header = context.start();
    await openLongPoll(context);
    expect(context.homeserver.maxOpenSyncs()).toBe(1);

    const live = header.registerLive();
    await vi.waitFor(() => expect(context.homeserver.openSyncs()).toBe(0));
    live.update({rooms: [{id: alpha, unreadCount: 2}], invites: []});
    expect(header.state.getSnapshot()).toEqual({
      visible: true,
      total: 2,
      singleUnreadRoomId: alpha,
    });

    const before = syncRequests(context.homeserver).length;
    live.release();
    live.release();
    await vi.waitFor(() => expect(syncRequests(context.homeserver)).toHaveLength(before + 1));
    expect(context.homeserver.maxOpenSyncs()).toBe(1);
    expect(header.state.getSnapshot().visible).toBe(true);
  });

  it('stops and hides immediately when sessionChanged follows logout', async () => {
    const context = setup();
    const header = context.start();
    await openLongPoll(context);
    const before = context.homeserver.requests.length;

    context.storage.removeItem(sessionStorageKey);
    header.sessionChanged();

    expect(header.state.getSnapshot()).toEqual({
      visible: false,
      total: 0,
      singleUnreadRoomId: null,
    });
    expect(context.timers.size).toBe(0);
    await vi.waitFor(() => expect(context.homeserver.openSyncs()).toBe(0));
    await flush();
    expect(context.homeserver.requests).toHaveLength(before);
  });

  it('does not restart for storage events or sessionChanged with the same session', async () => {
    const context = setup();
    const header = context.start();
    await waitForBaseline(context);
    const before = syncRequests(context.homeserver).length;

    context.emitStorage();
    header.sessionChanged();
    // A renewal changes token fields but not the identity of the session.
    writeSession(context.storage, {
      ...context.session!,
      accessToken: 'renewed-access',
      refreshToken: 'renewed-refresh',
    });
    context.emitStorage();
    header.sessionChanged();
    await flush();

    expect(syncRequests(context.homeserver)).toHaveLength(before);
    expect(context.timers.delays).toEqual([1000]);
  });

  it('stops when the owner is cleared and starts again for the matching owner', async () => {
    const context = setup();
    const header = context.start();
    await waitForBaseline(context);
    const before = syncRequests(context.homeserver).length;

    header.setOwner(undefined);
    expect(header.state.getSnapshot().visible).toBe(false);
    expect(context.timers.size).toBe(0);

    header.setOwner(ownerId);
    await vi.waitFor(() => expect(syncRequests(context.homeserver)).toHaveLength(before + 1));
    expect(header.state.getSnapshot().visible).toBe(true);
  });

  it('removes the storage listener and stops on dispose', async () => {
    const context = setup();
    const header = context.start();
    await waitForBaseline(context);

    header.dispose();

    expect(context.unsubscribeStorage).toHaveBeenCalledTimes(1);
    expect(header.state.getSnapshot().visible).toBe(false);
    expect(context.timers.size).toBe(0);
  });
});

describe('header unread rejected sessions', () => {
  it('hides after token and renewal are rejected and accepts a new session afterwards', async () => {
    const expired = makeSession({
      accessToken: 'expired-access',
      refreshToken: 'expired-refresh',
    });
    const context = setup({session: expired});
    const header = context.start();

    await vi.waitFor(() => expect(syncRequests(context.homeserver)).toHaveLength(1));
    await vi.waitFor(() => expect(tokenRequests(context.homeserver)).toHaveLength(1));
    await vi.waitFor(() => expect(readSession(context.storage)).toBeNull());
    await flush();
    expect(header.state.getSnapshot().visible).toBe(false);

    const refusedRequests = context.homeserver.requests.length;
    header.sessionChanged();
    context.emitStorage();
    await flush();
    expect(context.homeserver.requests).toHaveLength(refusedRequests);

    const replacement = makeSession({
      deviceId: 'DEVICE-2',
      accessToken: 'second-access',
      refreshToken: 'second-refresh',
    });
    context.homeserver.devices.push({
      userId: alice,
      deviceId: 'DEVICE-2',
      accessToken: 'second-access',
      refreshToken: 'second-refresh',
    });
    writeSession(context.storage, replacement);
    header.sessionChanged();

    await vi.waitFor(() => expect(syncRequests(context.homeserver)).toHaveLength(2));
    await vi.waitFor(() => expect(header.state.getSnapshot().visible).toBe(true));
  });

  it('does not retry the same stored session after a final signed-out answer', async () => {
    const context = setup();
    context.homeserver.failNext('/sync', 403, {errcode: 'M_FORBIDDEN'});
    const header = context.start();
    await vi.waitFor(() => expect(syncRequests(context.homeserver)).toHaveLength(1));
    await flush();

    expect(header.state.getSnapshot().visible).toBe(false);
    expect(readSession(context.storage)).not.toBeNull();
    const refusedRequests = context.homeserver.requests.length;
    header.sessionChanged();
    context.emitStorage();
    header.sessionChanged();
    await flush();

    expect(context.homeserver.requests).toHaveLength(refusedRequests);
    expect(context.timers.size).toBe(0);
  });
});
