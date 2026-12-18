import type {GraphGet} from '../space/graphDirectory';
import type {FileReferenceKind} from './reference';
import {checkedFileName, isResourceId} from './resourceId';

export type ResourceLookupResult =
  | {status: 'found'; name: string; kind: FileReferenceKind}
  | {status: 'no-access'}
  | {status: 'unknown'};

/** Never rejects. An aborted lookup resolves to {status: 'unknown'} and is not cached. */
export type ResourceLookup = (
  id: string,
  options?: {signal?: AbortSignal},
) => Promise<ResourceLookupResult>;

function unknownResult(): ResourceLookupResult {
  return {status: 'unknown'};
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function responseStatus(error: unknown): number | undefined {
  try {
    if (!isRecord(error)) return undefined;
    const response = error.response;
    if (isRecord(response) && typeof response.status === 'number') return response.status;
    return typeof error.status === 'number' ? error.status : undefined;
  } catch {
    return undefined;
  }
}

function driveItemResult(answer: unknown): ResourceLookupResult {
  try {
    if (!isRecord(answer) || typeof answer.name !== 'string') return unknownResult();
    // Resource names are single path segments, never paths supplied by Graph.
    if (answer.name.includes('/') || answer.name.includes('\\')) return unknownResult();
    const name = checkedFileName(answer.name);
    if (name === null) return unknownResult();

    const folder = answer.folder;
    const root = answer.root;
    if ((folder !== undefined && !isRecord(folder)) || (root !== undefined && !isRecord(root))) {
      return unknownResult();
    }
    // OpenCloud marks a space root with `root`, not with `folder`.
    const kind: FileReferenceKind = isRecord(folder) || isRecord(root) ? 'folder' : 'file';
    return {status: 'found', name, kind};
  } catch {
    return unknownResult();
  }
}

export function graphResourceLookup(get: GraphGet): ResourceLookup {
  return async (id, options) => {
    let signal: AbortSignal | undefined;
    try {
      signal = options?.signal;
      if (!isResourceId(id) || signal?.aborted) return unknownResult();
      const separator = id.indexOf('!');
      const driveId = separator === -1 ? id : id.slice(0, separator);
      const path = `graph/v1beta1/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(id)}`;
      const answer = await get(path, options);
      if (signal?.aborted) return unknownResult();
      return driveItemResult(answer);
    } catch (error) {
      if (signal?.aborted) return unknownResult();
      const status = responseStatus(error);
      return status === 404 || status === 403 ? {status: 'no-access'} : unknownResult();
    }
  };
}

export type LookupCacheOptions = {
  ttlMs?: number;
  unknownTtlMs?: number;
  maxConcurrent?: number;
  maxEntries?: number;
  now?: () => number;
};

type CacheEntry = {result: ResourceLookupResult; expiresAt: number};
type Waiter = {settle(result: ResourceLookupResult): void};
type SharedLookup = {
  id: string;
  controller: AbortController;
  waiters: Set<Waiter>;
  state: 'queued' | 'running' | 'finished';
  cancelled: boolean;
};

function nonNegativeOption(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

export function cachedResourceLookup(
  lookup: ResourceLookup,
  options: LookupCacheOptions = {},
): ResourceLookup {
  const ttlMs = nonNegativeOption(options.ttlMs, 5 * 60 * 1000);
  const unknownTtlMs = nonNegativeOption(options.unknownTtlMs, 30 * 1000);
  const maxConcurrent = Math.max(
    1,
    Math.floor(nonNegativeOption(options.maxConcurrent, 4)),
  );
  const maxEntries = Math.floor(nonNegativeOption(options.maxEntries, 100));
  const now = options.now ?? Date.now;
  const cache = new Map<string, CacheEntry>();
  const pending = new Map<string, SharedLookup>();
  const queue: SharedLookup[] = [];
  let active = 0;

  function store(id: string, result: ResourceLookupResult): void {
    const ttl = result.status === 'unknown' ? unknownTtlMs : ttlMs;
    if (maxEntries === 0 || ttl === 0) return;
    cache.delete(id);
    cache.set(id, {result, expiresAt: now() + ttl});
    while (cache.size > maxEntries) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }

  function cancelIfUnused(shared: SharedLookup): void {
    if (shared.waiters.size !== 0 || shared.cancelled || shared.state === 'finished') return;
    shared.cancelled = true;
    if (pending.get(shared.id) === shared) pending.delete(shared.id);
    if (shared.state === 'queued') {
      const index = queue.indexOf(shared);
      if (index !== -1) queue.splice(index, 1);
      shared.state = 'finished';
    }
    shared.controller.abort();
  }

  function waitFor(shared: SharedLookup, signal: AbortSignal | undefined): Promise<ResourceLookupResult> {
    return new Promise((resolve) => {
      let settled = false;
      const waiter: Waiter = {
        settle(result) {
          if (settled) return;
          settled = true;
          signal?.removeEventListener('abort', onAbort);
          shared.waiters.delete(waiter);
          resolve(result);
        },
      };
      function onAbort(): void {
        waiter.settle(unknownResult());
        cancelIfUnused(shared);
      }

      shared.waiters.add(waiter);
      signal?.addEventListener('abort', onAbort, {once: true});
      if (signal?.aborted) onAbort();
    });
  }

  async function run(shared: SharedLookup): Promise<void> {
    try {
      let result = unknownResult();
      try {
        result = await lookup(shared.id, {signal: shared.controller.signal});
      } catch {
        result = unknownResult();
      }

      const usable = !shared.cancelled && !shared.controller.signal.aborted;
      if (usable) {
        try {
          store(shared.id, result);
        } catch {
          // A broken clock must not prevent the callers from getting a result.
        }
      }
      for (const waiter of [...shared.waiters]) {
        waiter.settle(usable ? result : unknownResult());
      }
    } catch {
      for (const waiter of [...shared.waiters]) waiter.settle(unknownResult());
    } finally {
      if (pending.get(shared.id) === shared) pending.delete(shared.id);
      shared.state = 'finished';
      active--;
      pump();
    }
  }

  function pump(): void {
    while (active < maxConcurrent && queue.length > 0) {
      const shared = queue.shift();
      if (!shared) return;
      if (shared.cancelled || shared.waiters.size === 0 || shared.state !== 'queued') continue;
      shared.state = 'running';
      active++;
      void run(shared);
    }
  }

  return async (id, options) => {
    try {
      const signal = options?.signal;
      if (signal?.aborted) return unknownResult();

      const timestamp = now();
      const cached = cache.get(id);
      if (cached) {
        if (timestamp < cached.expiresAt) return cached.result;
        cache.delete(id);
      }

      const existing = pending.get(id);
      if (existing) return await waitFor(existing, signal);

      const shared: SharedLookup = {
        id,
        controller: new AbortController(),
        waiters: new Set(),
        state: 'queued',
        cancelled: false,
      };
      pending.set(id, shared);
      const waiting = waitFor(shared, signal);
      if (!shared.cancelled) {
        queue.push(shared);
        pump();
      }
      return await waiting;
    } catch {
      return unknownResult();
    }
  };
}
