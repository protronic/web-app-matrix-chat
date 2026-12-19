import {authErrorCode} from '../auth/errors';
import type {FetchLike} from '../auth/oidc';
import {createAuthorizedFetch, type AccessTokenSource} from '../matrix/authFetch';
import {createStore, type ReadableStore} from '../matrix/store';
import {
  applySync,
  createEmptySyncCountsState,
  summarizeSyncCounts,
  type SyncCountsState,
  type SyncNews,
} from './syncCounts';

/** Filter for the small background sync; it deliberately requests no message history page. */
export const backgroundSyncFilter = {
  room: {
    timeline: {limit: 5, types: ['m.room.message']},
    state: {
      lazy_load_members: true,
      types: ['m.room.create', 'm.room.name', 'm.room.member'],
    },
    ephemeral: {limit: 0, types: []},
    account_data: {limit: 0, types: []},
  },
  presence: {limit: 0, types: []},
  account_data: {limit: 0, types: []},
} as const;

export type BackgroundSyncStatus = 'syncing' | 'waiting' | 'signed-out' | 'stopped';

export type BackgroundSyncState = {
  status: BackgroundSyncStatus;
  /** True after the first readable sync answer, including after a later error. */
  ready: boolean;
  total: number;
  singleUnreadRoomId: string | null;
  counts: SyncCountsState;
};

/** Opaque timer handle; covers browser numbers, Node timers and injected fakes. */
export type BackgroundSyncTimer = number | ReturnType<typeof globalThis.setTimeout>;

export type BackgroundSyncOptions = {
  fetch: FetchLike;
  homeserverUrl: string;
  /** In the app this is `createTokenSource(...).accessToken`. */
  accessToken: AccessTokenSource;
  userId?: string;
  setTimeout?: (callback: () => void, delay: number) => BackgroundSyncTimer;
  clearTimeout?: (timer: BackgroundSyncTimer) => void;
  /** Current time in milliseconds; `Date.now` by default. */
  now?: () => number;
  /** Used only for ±20 % retry jitter; Math.random by default. */
  random?: () => number;
  /** Called only for non-empty news after the baseline answer. */
  onNews?: (news: SyncNews) => void;
};

export type BackgroundSync = {
  state: ReadableStore<BackgroundSyncState>;
  /** Aborts the open request, cancels timers and ignores every late answer. */
  stop(): void;
};

const initialBackoffMs = 5_000;
const maximumBackoffMs = 300_000;
const longPollTimeoutMs = 30_000;
const minimumRequestIntervalMs = 1_000;
const serializedFilter = JSON.stringify(backgroundSyncFilter);

function retryValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

/** Reads both rate-limit hints without exposing the response body to callers. */
async function retryAfterMs(response: Response): Promise<number> {
  let result = 0;
  const header = response.headers.get('retry-after');
  if (header?.trim()) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) result = seconds * 1000;
  }
  try {
    const body = (await response.clone().json()) as unknown;
    if (typeof body === 'object' && body !== null && !Array.isArray(body)) {
      result = Math.max(result, retryValue((body as Record<string, unknown>).retry_after_ms));
    }
  } catch {
    // A rate-limit answer need not contain JSON; the header and backoff still apply.
  }
  return result;
}

/**
 * Keeps unread counts current with one authenticated long poll at a time.
 * There is no Vue, SDK, window, storage, logging, or token-in-URL access here.
 */
export function startBackgroundSync(options: BackgroundSyncOptions): BackgroundSync {
  const setTimer = options.setTimeout ?? ((callback: () => void, delay: number) =>
    globalThis.setTimeout(callback, delay));
  const clearTimer = options.clearTimeout ?? ((timer: BackgroundSyncTimer) =>
    globalThis.clearTimeout(timer as Parameters<typeof globalThis.clearTimeout>[0]));
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const baseUrl = options.homeserverUrl.replace(/\/+$/, '');

  let status: BackgroundSyncStatus = 'syncing';
  let ready = false;
  let counts = createEmptySyncCountsState();
  let backoffMs = initialBackoffMs;
  let stopped = false;
  let signedOut = false;
  let generation = 0;
  let timerActive = false;
  let timer: BackgroundSyncTimer;
  let activeController: AbortController | null = null;
  let lastRequestStartedAt: number | null = null;
  let spacingAfterSuccess = false;

  const store = createStore<BackgroundSyncState>({
    status,
    ready,
    total: 0,
    singleUnreadRoomId: null,
    counts,
  });

  function publish(): void {
    const summary = summarizeSyncCounts(counts);
    const previous = store.getSnapshot();
    if (
      previous.status === status &&
      previous.ready === ready &&
      previous.total === summary.total &&
      previous.singleUnreadRoomId === summary.singleUnreadRoomId &&
      previous.counts === counts
    ) {
      return;
    }
    store.set({...summary, status, ready, counts});
  }

  function current(token: number): boolean {
    return !stopped && !signedOut && token === generation;
  }

  function cancelTimer(): void {
    if (!timerActive) return;
    timerActive = false;
    clearTimer(timer);
    timer = undefined;
  }

  function abortActive(): void {
    const controller = activeController;
    activeController = null;
    controller?.abort();
  }

  function signOut(): void {
    if (stopped || signedOut) return;
    signedOut = true;
    generation += 1;
    cancelTimer();
    abortActive();
    counts = createEmptySyncCountsState();
    status = 'signed-out';
    publish();
  }

  const authorizedFetch = createAuthorizedFetch({
    fetch: (input, init) => {
      // The token source can resolve after stop. In that case authFetch must not
      // turn the already aborted request into a new call to the injected fetch.
      if (stopped || signedOut || init?.signal?.aborted) {
        return Promise.reject(new DOMException('The request was aborted', 'AbortError'));
      }
      lastRequestStartedAt = now();
      return options.fetch(input, init);
    },
    homeserverUrl: options.homeserverUrl,
    accessToken: options.accessToken,
    onSignedOut: signOut,
  });

  function syncUrl(): string {
    const url = new URL(`${baseUrl}/_matrix/client/v3/sync`);
    const since = counts.since;
    url.searchParams.set('timeout', String(since === null ? 0 : longPollTimeoutMs));
    if (since !== null) url.searchParams.set('since', since);
    url.searchParams.set('set_presence', 'offline');
    url.searchParams.set('filter', serializedFilter);
    return url.href;
  }

  function schedulePoll(delay: number): void {
    if (stopped || signedOut || timerActive) return;
    const token = generation;
    timerActive = true;
    timer = setTimer(() => {
      timerActive = false;
      timer = undefined;
      if (!current(token)) return;
      void poll(token);
    }, delay);
  }

  function scheduleRetry(minimumDelayMs = 0): void {
    if (stopped || signedOut || timerActive) return;
    const sample = random();
    const normalized = Number.isFinite(sample) ? Math.min(1, Math.max(0, sample)) : 0.5;
    const jitter = 0.8 + normalized * 0.4;
    // Rate-limit hints win over the exponential delay, up to the same five-minute
    // ceiling so one broken answer cannot park this tab indefinitely.
    const delay = Math.min(
      maximumBackoffMs,
      Math.max(Math.round(backoffMs * jitter), retryValue(minimumDelayMs)),
    );
    backoffMs = Math.min(backoffMs * 2, maximumBackoffMs);
    status = 'waiting';
    schedulePoll(delay);
    publish();
  }

  async function poll(token: number): Promise<void> {
    while (current(token)) {
      if (spacingAfterSuccess && lastRequestStartedAt !== null) {
        const elapsed = Math.max(0, now() - lastRequestStartedAt);
        const remaining = minimumRequestIntervalMs - elapsed;
        if (remaining > 0) {
          schedulePoll(remaining);
          return;
        }
      }
      spacingAfterSuccess = false;
      const controller = new AbortController();
      activeController = controller;
      status = 'syncing';
      publish();
      try {
        const response = await authorizedFetch(syncUrl(), {
          method: 'GET',
          headers: {Authorization: 'Bearer placeholder'},
          signal: controller.signal,
        });
        if (!current(token)) return;
        if (response.status === 401 || response.status === 403) {
          signOut();
          return;
        }
        if (!response.ok) {
          const retryAfter = response.status === 429 ? await retryAfterMs(response) : 0;
          if (!current(token)) return;
          scheduleRetry(retryAfter);
          return;
        }

        let body: unknown;
        try {
          body = await response.json();
        } catch {
          if (current(token)) scheduleRetry();
          return;
        }
        if (!current(token)) return;
        const result = applySync(counts, body, {userId: options.userId});
        if (!current(token)) return;
        if (!result.ok) {
          scheduleRetry();
          return;
        }

        counts = result.state;
        ready = true;
        backoffMs = initialBackoffMs;
        spacingAfterSuccess = true;
        publish();
        if (result.news.rooms.length > 0 || result.news.invites.length > 0) {
          try {
            options.onNews?.(result.news);
          } catch {
            // A consumer of news must not interrupt synchronization.
          }
        }
        // The next loop iteration spaces request starts by at least one second.
        // A long poll which already took that long continues without a timer.
      } catch (error) {
        if (!current(token)) return;
        if (authErrorCode(error) === 'signed-out') signOut();
        else scheduleRetry();
        return;
      } finally {
        if (activeController === controller) activeController = null;
      }
    }
  }

  void poll(generation);

  return {
    state: store,
    stop(): void {
      if (stopped) return;
      stopped = true;
      generation += 1;
      cancelTimer();
      abortActive();
      status = 'stopped';
      publish();
    },
  };
}
