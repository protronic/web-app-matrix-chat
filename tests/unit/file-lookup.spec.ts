import {describe, expect, it, vi} from 'vitest';
import {
  cachedResourceLookup,
  graphResourceLookup,
  type ResourceLookup,
  type ResourceLookupResult,
} from '../../src/files/lookup';
import type {GraphGet} from '../../src/space/graphDirectory';
import {createMockDriveItems, type MockDriveItems} from '../mocks/driveItems';

const id = 'storage$space!report';
const rootId = 'storage$space';

function mockGraphGet(mock: MockDriveItems): GraphGet {
  return async (path, options) => {
    const signal = options?.signal;
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const response = mock.respond({
      method: 'GET',
      url: `https://directory.invalid/${path}`,
    });
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (response.status < 200 || response.status >= 300) {
      throw Object.assign(new Error('Graph request failed'), {
        response: {status: response.status},
      });
    }
    return JSON.parse(response.body) as unknown;
  };
}

function found(name: string): ResourceLookupResult {
  return {status: 'found', name, kind: 'file'};
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return {promise, resolve};
}

async function flush(): Promise<void> {
  for (let index = 0; index < 5; index++) await Promise.resolve();
}

describe('graphResourceLookup', () => {
  it('finds files and folders through the DriveItem mock', async () => {
    const mock = createMockDriveItems();
    mock.setItem(id, {name: 'Report.pdf', kind: 'file'});
    mock.setItem('storage$space!documents', {name: 'Documents', kind: 'folder'});
    const lookup = graphResourceLookup(mockGraphGet(mock));

    await expect(lookup(id)).resolves.toEqual({
      status: 'found',
      name: 'Report.pdf',
      kind: 'file',
    });
    await expect(lookup('storage$space!documents')).resolves.toEqual({
      status: 'found',
      name: 'Documents',
      kind: 'folder',
    });
  });

  it('uses the whole root id as drive and item id, and the part before ! otherwise', async () => {
    const mock = createMockDriveItems();
    mock.setItem(rootId, {name: 'Project', kind: 'folder'});
    mock.setItem(id, {name: 'Report.pdf', kind: 'file'});
    const lookup = graphResourceLookup(mockGraphGet(mock));

    await lookup(rootId);
    await lookup(id);
    expect(mock.requests).toEqual([
      `/graph/v1.0/drives/${encodeURIComponent(rootId)}/items/${encodeURIComponent(rootId)}`,
      `/graph/v1.0/drives/${encodeURIComponent('storage$space')}/items/${encodeURIComponent(id)}`,
    ]);
  });

  it('treats the root facet of a space root as a folder', async () => {
    const get = vi.fn<GraphGet>(async () => ({id: rootId, name: 'Project', root: {}}));
    await expect(graphResourceLookup(get)(rootId)).resolves.toEqual({
      status: 'found',
      name: 'Project',
      kind: 'folder',
    });
    expect(get).toHaveBeenCalledWith(
      `graph/v1.0/drives/${encodeURIComponent(rootId)}/items/${encodeURIComponent(rootId)}`,
      undefined,
    );
  });

  it('treats an item without a folder or root facet as a file', async () => {
    await expect(graphResourceLookup(async () => ({name: 'Plain.txt'}))(id)).resolves.toEqual({
      status: 'found',
      name: 'Plain.txt',
      kind: 'file',
    });
  });

  it('does not make a request for an invalid or already aborted lookup', async () => {
    const get = vi.fn<GraphGet>(async () => ({name: 'Report.pdf'}));
    const lookup = graphResourceLookup(get);
    await expect(lookup('not-a-resource-id')).resolves.toEqual({status: 'unknown'});
    const controller = new AbortController();
    controller.abort();
    await expect(lookup(id, {signal: controller.signal})).resolves.toEqual({status: 'unknown'});
    expect(get).not.toHaveBeenCalled();
  });

  it('maps an unknown item, 403 and 404 to no-access', async () => {
    const unknown = createMockDriveItems();
    await expect(graphResourceLookup(mockGraphGet(unknown))(id)).resolves.toEqual({
      status: 'no-access',
    });

    for (const status of [403, 404]) {
      const mock = createMockDriveItems();
      mock.setStatus(id, status);
      await expect(graphResourceLookup(mockGraphGet(mock))(id)).resolves.toEqual({
        status: 'no-access',
      });
    }
  });

  it('maps a 400 response to unknown instead of no-access', async () => {
    const mock = createMockDriveItems();
    mock.setStatus(id, 400);
    await expect(graphResourceLookup(mockGraphGet(mock))(id)).resolves.toEqual({
      status: 'unknown',
    });
  });

  it('maps 500, network failures and non-numeric error statuses to unknown', async () => {
    const mock = createMockDriveItems();
    mock.setStatus(id, 500);
    await expect(graphResourceLookup(mockGraphGet(mock))(id)).resolves.toEqual({
      status: 'unknown',
    });
    await expect(
      graphResourceLookup(async () => {
        throw new Error('network failed');
      })(id),
    ).resolves.toEqual({status: 'unknown'});
    await expect(
      graphResourceLookup(async () => {
        throw {response: {status: '403'}};
      })(id),
    ).resolves.toEqual({status: 'unknown'});
  });

  it('reads a numeric status directly from the error as a fallback', async () => {
    const lookup = graphResourceLookup(async () => {
      throw Object.assign(new Error('denied'), {status: 403});
    });
    await expect(lookup(id)).resolves.toEqual({status: 'no-access'});
  });

  it.each([
    ['null answer', null],
    ['array answer', []],
    ['missing name', {}],
    ['non-text name', {name: 42}],
    ['name with a slash', {name: 'bad/name'}],
    ['name with a backslash', {name: 'bad\\name'}],
    ['name with a line break', {name: 'bad\nname'}],
    ['malformed folder facet', {name: 'Name', folder: 'yes'}],
    ['malformed root facet', {name: 'Name', root: []}],
  ])('returns unknown for a malformed answer: %s', async (_label, answer) => {
    await expect(graphResourceLookup(async () => answer)(id)).resolves.toEqual({
      status: 'unknown',
    });
  });

  it('does not return ids, addresses, tokens or error texts', async () => {
    const secret = 'secret-token';
    const address = 'https://cloud.example.org/private';
    const failure = await graphResourceLookup(async () => {
      throw new Error(`${address} ${secret}`);
    })(id);
    expect(JSON.stringify(failure)).not.toContain(secret);
    expect(JSON.stringify(failure)).not.toContain(address);
    expect(JSON.stringify(failure)).not.toContain(id);

    const mock = createMockDriveItems();
    mock.setItem(id, {name: 'Report.pdf', kind: 'file'});
    const result = await graphResourceLookup(mockGraphGet(mock))(id);
    expect(JSON.stringify(result)).not.toContain(id);
    expect(JSON.stringify(result)).not.toContain(address);
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it('checks that the mock drive id belongs to the item id', () => {
    const mock = createMockDriveItems();
    mock.setItem(id, {name: 'Report.pdf', kind: 'file'});
    const response = mock.respond({
      method: 'GET',
      url: `https://directory.invalid/graph/v1.0/drives/${encodeURIComponent('storage$other')}/items/${encodeURIComponent(id)}`,
    });
    expect(response.status).toBe(404);
    expect(response.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(response.body)).toHaveProperty('error.code', 'itemNotFound');
  });

  it('answers the legacy v1beta1 item path like the real server', () => {
    const mock = createMockDriveItems();
    mock.setItem(id, {name: 'Report.pdf', kind: 'file'});
    const response = mock.respond({
      method: 'GET',
      url: `https://directory.invalid/graph/v1beta1/drives/${encodeURIComponent('storage$space')}/items/${encodeURIComponent(id)}`,
    });
    expect(response.status).toBe(400);
    expect(response.body).toBe(
      '{"error":{"code":"invalidRequest","message":"id does not belong to a share jail"}}',
    );
  });
});

describe('cachedResourceLookup', () => {
  it('serves a second call from the cache and expires entries at the TTL', async () => {
    let now = 0;
    let calls = 0;
    const lookup = vi.fn<ResourceLookup>(async () => found(`Name ${++calls}`));
    const cached = cachedResourceLookup(lookup, {
      ttlMs: 100,
      unknownTtlMs: 10,
      now: () => now,
    });

    await expect(cached(id)).resolves.toEqual(found('Name 1'));
    now = 99;
    await expect(cached(id)).resolves.toEqual(found('Name 1'));
    expect(lookup).toHaveBeenCalledTimes(1);
    now = 100;
    await expect(cached(id)).resolves.toEqual(found('Name 2'));
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it('keeps unknown for only the short TTL and no-access for the regular TTL', async () => {
    let now = 0;
    const unknown = vi.fn<ResourceLookup>(async () => ({status: 'unknown'}));
    const cachedUnknown = cachedResourceLookup(unknown, {
      ttlMs: 100,
      unknownTtlMs: 10,
      now: () => now,
    });
    await cachedUnknown(id);
    now = 9;
    await cachedUnknown(id);
    expect(unknown).toHaveBeenCalledTimes(1);
    now = 10;
    await cachedUnknown(id);
    expect(unknown).toHaveBeenCalledTimes(2);

    now = 0;
    const noAccess = vi.fn<ResourceLookup>(async () => ({status: 'no-access'}));
    const cachedNoAccess = cachedResourceLookup(noAccess, {
      ttlMs: 100,
      unknownTtlMs: 10,
      now: () => now,
    });
    await cachedNoAccess(id);
    now = 99;
    await cachedNoAccess(id);
    expect(noAccess).toHaveBeenCalledTimes(1);
    now = 100;
    await cachedNoAccess(id);
    expect(noAccess).toHaveBeenCalledTimes(2);
  });

  it('evicts the oldest entries when maxEntries is reached', async () => {
    const calls = new Map<string, number>();
    const lookup = vi.fn<ResourceLookup>(async (resourceId) => {
      calls.set(resourceId, (calls.get(resourceId) ?? 0) + 1);
      return found(resourceId);
    });
    const cached = cachedResourceLookup(lookup, {maxEntries: 2, now: () => 0});

    await cached('a');
    await cached('b');
    await cached('a');
    await cached('c');
    await cached('a');
    expect(calls).toEqual(new Map([['a', 2], ['b', 1], ['c', 1]]));
  });

  it('coalesces simultaneous requests for the same id', async () => {
    const pending = deferred<ResourceLookupResult>();
    const lookup = vi.fn<ResourceLookup>(() => pending.promise);
    const cached = cachedResourceLookup(lookup);

    const first = cached(id);
    const second = cached(id);
    expect(lookup).toHaveBeenCalledTimes(1);
    pending.resolve(found('Report.pdf'));
    await expect(first).resolves.toEqual(found('Report.pdf'));
    await expect(second).resolves.toEqual(found('Report.pdf'));
    await cached(id);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('runs at most maxConcurrent requests and starts queued work afterwards', async () => {
    const requests: Array<{
      id: string;
      pending: ReturnType<typeof deferred<ResourceLookupResult>>;
    }> = [];
    const lookup = vi.fn<ResourceLookup>((resourceId) => {
      const pending = deferred<ResourceLookupResult>();
      requests.push({id: resourceId, pending});
      return pending.promise;
    });
    const cached = cachedResourceLookup(lookup, {maxConcurrent: 2});

    const first = cached('one');
    const second = cached('two');
    const third = cached('three');
    expect(requests.map((request) => request.id)).toEqual(['one', 'two']);

    requests[0]!.pending.resolve(found('one'));
    await first;
    expect(requests.map((request) => request.id)).toEqual(['one', 'two', 'three']);
    requests[1]!.pending.resolve(found('two'));
    requests[2]!.pending.resolve(found('three'));
    await expect(second).resolves.toEqual(found('two'));
    await expect(third).resolves.toEqual(found('three'));
  });

  it('lets one waiter abort without cancelling the shared request or the other waiter', async () => {
    const pending = deferred<ResourceLookupResult>();
    let sharedSignal: AbortSignal | undefined;
    const lookup = vi.fn<ResourceLookup>((_resourceId, options) => {
      sharedSignal = options?.signal;
      return pending.promise;
    });
    const cached = cachedResourceLookup(lookup);
    const firstController = new AbortController();
    const secondController = new AbortController();

    const first = cached(id, {signal: firstController.signal});
    const second = cached(id, {signal: secondController.signal});
    firstController.abort();
    await expect(first).resolves.toEqual({status: 'unknown'});
    expect(sharedSignal?.aborted).toBe(false);

    pending.resolve(found('Report.pdf'));
    await expect(second).resolves.toEqual(found('Report.pdf'));
    await cached(id);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('aborts the shared request when all waiters abort and does not cache its result', async () => {
    const pending = deferred<ResourceLookupResult>();
    let sharedSignal: AbortSignal | undefined;
    const lookup = vi.fn<ResourceLookup>((_resourceId, options) => {
      sharedSignal = options?.signal;
      return pending.promise;
    });
    const cached = cachedResourceLookup(lookup);
    const firstController = new AbortController();
    const secondController = new AbortController();

    const first = cached(id, {signal: firstController.signal});
    const second = cached(id, {signal: secondController.signal});
    firstController.abort();
    secondController.abort();
    await expect(first).resolves.toEqual({status: 'unknown'});
    await expect(second).resolves.toEqual({status: 'unknown'});
    expect(sharedSignal?.aborted).toBe(true);

    // Even a lookup that ignores its signal cannot populate the cache after cancellation.
    pending.resolve(found('Late answer'));
    await flush();
    await expect(cached(id)).resolves.toEqual(found('Late answer'));
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it('removes a fully aborted request from the queue', async () => {
    const blocker = deferred<ResourceLookupResult>();
    const queued = deferred<ResourceLookupResult>();
    const calls: string[] = [];
    const lookup = vi.fn<ResourceLookup>((resourceId) => {
      calls.push(resourceId);
      return resourceId === 'blocker' ? blocker.promise : queued.promise;
    });
    const cached = cachedResourceLookup(lookup, {maxConcurrent: 1});

    const blocking = cached('blocker');
    const firstController = new AbortController();
    const secondController = new AbortController();
    const first = cached('queued', {signal: firstController.signal});
    const second = cached('queued', {signal: secondController.signal});
    expect(calls).toEqual(['blocker']);
    firstController.abort();
    secondController.abort();
    await expect(first).resolves.toEqual({status: 'unknown'});
    await expect(second).resolves.toEqual({status: 'unknown'});

    blocker.resolve(found('blocker'));
    await blocking;
    await flush();
    expect(calls).toEqual(['blocker']);

    const retry = cached('queued');
    expect(calls).toEqual(['blocker', 'queued']);
    queued.resolve(found('queued'));
    await expect(retry).resolves.toEqual(found('queued'));
  });

  it('returns unknown immediately for an already aborted signal without a request', async () => {
    const lookup = vi.fn<ResourceLookup>(async () => found('Report.pdf'));
    const cached = cachedResourceLookup(lookup);
    const controller = new AbortController();
    controller.abort();
    await expect(cached(id, {signal: controller.signal})).resolves.toEqual({status: 'unknown'});
    expect(lookup).not.toHaveBeenCalled();
  });
});
