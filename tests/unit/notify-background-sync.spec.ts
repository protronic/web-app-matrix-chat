import {afterEach, describe, expect, it, vi} from 'vitest';
import {AuthError} from '../../src/auth/errors';
import type {AccessTokenSource} from '../../src/matrix/authFetch';
import {
  backgroundSyncFilter,
  startBackgroundSync,
  type BackgroundSync,
  type BackgroundSyncOptions,
} from '../../src/notify/backgroundSync';

const homeserverUrl = 'https://matrix.example.org/';
const alice = '@alice:matrix.example.org';

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {promise, resolve, reject};
}

type PendingRequest = Deferred<Response> & {
  url: string;
  init?: RequestInit;
  startedAt: number;
};

function manualTimers() {
  let nextId = 0;
  let time = 0;
  const tasks = new Map<number, {callback: () => void; delay: number}>();
  return {
    now: () => time,
    advance(ms: number): void {
      time += ms;
    },
    setTimeout(callback: () => void, delay: number): number {
      const id = ++nextId;
      tasks.set(id, {callback, delay});
      return id;
    },
    clearTimeout(timer: unknown): void {
      tasks.delete(timer as number);
    },
    get delays(): number[] {
      return [...tasks.values()].map((task) => task.delay);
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
  vi.restoreAllMocks();
});

function setup(
  options: Partial<Pick<BackgroundSyncOptions, 'accessToken' | 'onNews'>> = {},
) {
  const timers = manualTimers();
  const requests: PendingRequest[] = [];
  const fetch = vi.fn((input: string, init?: RequestInit): Promise<Response> => {
    const pending = deferred<Response>();
    requests.push({url: input, init, startedAt: timers.now(), ...pending});
    return pending.promise;
  });
  const background = startBackgroundSync({
    fetch,
    homeserverUrl,
    accessToken: options.accessToken ?? (async () => 'token'),
    userId: alice,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    now: timers.now,
    random: () => 0.5,
    onNews: options.onNews,
  });
  running.push(background);
  return {requests, fetch, timers, background};
}

function answer(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json', ...headers},
  });
}

function ok(nextBatch = 's1', rooms: Record<string, unknown> = {}): Response {
  return answer({next_batch: nextBatch, rooms});
}

function unknownToken(): Response {
  return answer({errcode: 'M_UNKNOWN_TOKEN', error: 'unknown'}, 401);
}

async function waitForRequests(requests: PendingRequest[], count: number): Promise<void> {
  await vi.waitFor(() => expect(requests).toHaveLength(count));
}

async function continueAfterSuccess(
  requests: PendingRequest[],
  timers: ReturnType<typeof manualTimers>,
  count: number,
): Promise<void> {
  await vi.waitFor(() => expect(timers.size).toBe(1));
  timers.runNext();
  await waitForRequests(requests, count);
}

async function flush(): Promise<void> {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
}

describe('background sync requests', () => {
  it('sends the filter and presence, passes since and keeps one call open', async () => {
    const {requests, timers, background} = setup();
    await waitForRequests(requests, 1);
    const first = new URL(requests[0].url);
    expect(first.origin + first.pathname).toBe(
      'https://matrix.example.org/_matrix/client/v3/sync',
    );
    expect(first.searchParams.get('timeout')).toBe('0');
    expect(first.searchParams.has('since')).toBe(false);
    expect(first.searchParams.get('set_presence')).toBe('offline');
    expect(JSON.parse(first.searchParams.get('filter') ?? '')).toEqual(backgroundSyncFilter);
    expect(first.searchParams.has('access_token')).toBe(false);
    expect(first.href).not.toContain('token');
    expect(new Headers(requests[0].init?.headers).get('authorization')).toBe('Bearer token');

    requests[0].resolve(
      ok('s1', {join: {'!a:x': {unread_notifications: {notification_count: 2}}}}),
    );
    await continueAfterSuccess(requests, timers, 2);
    expect(background.state.getSnapshot()).toMatchObject({ready: true, total: 2});
    const second = new URL(requests[1].url);
    expect(second.searchParams.get('since')).toBe('s1');
    expect(second.searchParams.get('timeout')).toBe('30000');
    expect(JSON.parse(second.searchParams.get('filter') ?? '')).toEqual(backgroundSyncFilter);
    await flush();
    expect(requests).toHaveLength(2);
  });

  it('spaces immediate successful request starts and cancels the spacing timer on stop', async () => {
    const {requests, timers, background} = setup();
    await waitForRequests(requests, 1);
    expect(requests[0].startedAt).toBe(0);

    requests[0].resolve(ok('s1'));
    await vi.waitFor(() => expect(timers.delays).toEqual([1000]));
    await flush();
    expect(requests).toHaveLength(1);

    timers.runNext();
    await waitForRequests(requests, 2);
    expect(requests[1].startedAt - requests[0].startedAt).toBe(1000);
    requests[1].resolve(ok('s2'));
    await vi.waitFor(() => expect(timers.delays).toEqual([1000]));

    background.stop();
    expect(timers.size).toBe(0);
    await flush();
    expect(requests).toHaveLength(2);
  });

  it('does not add a delay after a successful request which already took one second', async () => {
    const {requests, timers} = setup();
    await waitForRequests(requests, 1);
    timers.advance(1500);

    requests[0].resolve(ok('s1'));
    await waitForRequests(requests, 2);
    expect(requests[1].startedAt - requests[0].startedAt).toBe(1500);
    expect(timers.size).toBe(0);
  });

  it('does not publish a new snapshot for an unchanged answer', async () => {
    const {requests, timers, background} = setup();
    await waitForRequests(requests, 1);
    requests[0].resolve(
      ok('s1', {join: {'!a:x': {unread_notifications: {notification_count: 1}}}}),
    );
    await continueAfterSuccess(requests, timers, 2);
    const listener = vi.fn();
    background.state.subscribe(listener);

    requests[1].resolve(
      ok('s1', {join: {'!a:x': {unread_notifications: {notification_count: 1}}}}),
    );
    await continueAfterSuccess(requests, timers, 3);
    expect(listener).not.toHaveBeenCalled();
  });

  it('emits news only after the baseline answer', async () => {
    const onNews = vi.fn();
    const {requests, timers} = setup({onNews});
    await waitForRequests(requests, 1);
    requests[0].resolve(ok('s1'));
    await continueAfterSuccess(requests, timers, 2);
    expect(onNews).not.toHaveBeenCalled();

    requests[1].resolve(
      ok('s2', {join: {'!a:x': {unread_notifications: {notification_count: 1}}}}),
    );
    await continueAfterSuccess(requests, timers, 3);
    expect(onNews).toHaveBeenCalledTimes(1);
    expect(onNews.mock.calls[0][0].rooms[0]).toMatchObject({
      roomId: '!a:x',
      previousUnreadCount: 0,
      unreadCount: 1,
    });
  });
});

describe('background sync retries', () => {
  it('backs off for network and 500 errors and resets the delay after success', async () => {
    const {requests, timers, background} = setup();
    await waitForRequests(requests, 1);
    requests[0].reject(new TypeError('offline'));
    await vi.waitFor(() => expect(timers.delays).toEqual([5000]));
    expect(background.state.getSnapshot().status).toBe('waiting');

    timers.runNext();
    await waitForRequests(requests, 2);
    requests[1].resolve(answer({errcode: 'M_UNKNOWN'}, 500));
    await vi.waitFor(() => expect(timers.delays).toEqual([10_000]));

    timers.runNext();
    await waitForRequests(requests, 3);
    requests[2].resolve(ok('s1'));
    await continueAfterSuccess(requests, timers, 4);
    expect(timers.size).toBe(0);
    expect(background.state.getSnapshot().ready).toBe(true);

    requests[3].reject(new TypeError('offline again'));
    await vi.waitFor(() => expect(timers.delays).toEqual([5000]));
    background.stop();
    expect(timers.size).toBe(0);
  });

  it.each([
    {
      name: 'Retry-After seconds',
      headers: {'Retry-After': '12'},
      body: {retry_after_ms: 2000},
      expected: 12_000,
    },
    {
      name: 'retry_after_ms',
      headers: {},
      body: {retry_after_ms: 15_000},
      expected: 15_000,
    },
  ])('honors $name at 429', async ({headers, body, expected}) => {
    const {requests, timers} = setup();
    await waitForRequests(requests, 1);
    requests[0].resolve(answer(body, 429, headers));
    await vi.waitFor(() => expect(timers.delays).toEqual([expected]));
  });

  it('retries broken JSON and answers without a usable next_batch', async () => {
    const {requests, timers} = setup();
    await waitForRequests(requests, 1);
    requests[0].resolve(new Response('{broken', {status: 200}));
    await vi.waitFor(() => expect(timers.delays).toEqual([5000]));

    timers.runNext();
    await waitForRequests(requests, 2);
    requests[1].resolve(answer({rooms: {}}));
    await vi.waitFor(() => expect(timers.delays).toEqual([10_000]));
  });

  it('treats an unavailable token source like a network error', async () => {
    const accessToken = vi.fn(async () => {
      throw new AuthError('unavailable', 'offline');
    });
    const {requests, timers} = setup({accessToken});
    await vi.waitFor(() => expect(timers.delays).toEqual([5000]));
    expect(requests).toHaveLength(0);
  });
});

describe('background sync authentication', () => {
  it('renews an unknown token exactly once and continues with the new token', async () => {
    let token = 'old-token';
    const accessToken = vi.fn(async (rejected?: string) => {
      if (rejected !== undefined) {
        expect(rejected).toBe(token);
        token = 'new-token';
      }
      return token;
    });
    const {requests, timers} = setup({accessToken});
    await waitForRequests(requests, 1);
    requests[0].resolve(unknownToken());
    await waitForRequests(requests, 2);
    expect(accessToken.mock.calls.slice(0, 2)).toEqual([[undefined], ['old-token']]);
    expect(new Headers(requests[0].init?.headers).get('authorization')).toBe('Bearer old-token');
    expect(new Headers(requests[1].init?.headers).get('authorization')).toBe('Bearer new-token');

    requests[1].resolve(ok('s1'));
    await continueAfterSuccess(requests, timers, 3);
    expect(accessToken.mock.calls.filter(([rejected]) => rejected !== undefined)).toEqual([
      ['old-token'],
    ]);
    expect(new Headers(requests[2].init?.headers).get('authorization')).toBe('Bearer new-token');
    for (const request of requests) {
      expect(request.url).not.toContain('old-token');
      expect(request.url).not.toContain('new-token');
      expect(new URL(request.url).searchParams.has('access_token')).toBe(false);
    }
  });

  it('signs out when the renewed request is refused again', async () => {
    let token = 'old-token';
    const accessToken: AccessTokenSource = vi.fn(async (rejected?: string) => {
      if (rejected !== undefined) token = 'new-token';
      return token;
    });
    const {requests, timers, background} = setup({accessToken});
    await waitForRequests(requests, 1);
    requests[0].resolve(unknownToken());
    await waitForRequests(requests, 2);
    requests[1].resolve(unknownToken());
    await vi.waitFor(() => expect(background.state.getSnapshot().status).toBe('signed-out'));
    await flush();

    expect(requests).toHaveLength(2);
    expect(timers.size).toBe(0);
    expect(background.state.getSnapshot()).toMatchObject({total: 0, singleUnreadRoomId: null});
    expect(background.state.getSnapshot().counts.since).toBeNull();
    expect(background.state.getSnapshot().counts.rooms.size).toBe(0);
    expect(background.state.getSnapshot().counts.invites.size).toBe(0);
  });

  it('signs out on a final 403 without another request', async () => {
    const {requests, timers, background} = setup();
    await waitForRequests(requests, 1);
    requests[0].resolve(answer({errcode: 'M_FORBIDDEN'}, 403));
    await vi.waitFor(() => expect(background.state.getSnapshot().status).toBe('signed-out'));
    await flush();
    expect(requests).toHaveLength(1);
    expect(timers.size).toBe(0);
  });

  it('stops without a fetch when the token source is signed out', async () => {
    const accessToken = vi.fn(async () => {
      throw new AuthError('signed-out', 'gone');
    });
    const {requests, timers, background} = setup({accessToken});
    await vi.waitFor(() => expect(background.state.getSnapshot().status).toBe('signed-out'));
    expect(requests).toHaveLength(0);
    expect(timers.size).toBe(0);
  });

  it('does not repeat the request when renewal reports signed-out', async () => {
    const accessToken = vi
      .fn<AccessTokenSource>()
      .mockResolvedValueOnce('old-token')
      .mockRejectedValueOnce(new AuthError('signed-out', 'gone'));
    const {requests, background} = setup({accessToken});
    await waitForRequests(requests, 1);
    requests[0].resolve(unknownToken());
    await vi.waitFor(() => expect(background.state.getSnapshot().status).toBe('signed-out'));
    await flush();
    expect(requests).toHaveLength(1);
    expect(accessToken).toHaveBeenCalledTimes(2);
  });
});

describe('stopping background sync', () => {
  it('aborts the open call and ignores its late answer', async () => {
    const {requests, timers, background} = setup();
    await waitForRequests(requests, 1);
    const signal = requests[0].init?.signal;
    expect(signal?.aborted).toBe(false);

    background.stop();
    expect(signal?.aborted).toBe(true);
    const stopped = background.state.getSnapshot();
    expect(stopped.status).toBe('stopped');
    background.stop();
    expect(background.state.getSnapshot()).toBe(stopped);

    requests[0].resolve(
      ok('late', {join: {'!a:x': {unread_notifications: {notification_count: 9}}}}),
    );
    await flush();
    expect(requests).toHaveLength(1);
    expect(timers.size).toBe(0);
    expect(background.state.getSnapshot()).toBe(stopped);
    expect(background.state.getSnapshot().total).toBe(0);
  });

  it('does not start a fetch when the token source resolves after stop', async () => {
    const token = deferred<string>();
    const accessToken = vi.fn(() => token.promise);
    const {requests, background} = setup({accessToken});
    await vi.waitFor(() => expect(accessToken).toHaveBeenCalledTimes(1));

    background.stop();
    token.resolve('late-token');
    await flush();
    expect(requests).toHaveLength(0);
    expect(background.state.getSnapshot().status).toBe('stopped');
  });
});
