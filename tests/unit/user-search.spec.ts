import {describe, expect, it, vi} from 'vitest';
import {
  createMockUserDirectory,
  type MockDirectoryResponse,
  type MockDirectoryUser,
  type MockUserDirectory,
} from '../mocks/userDirectory';
import {
  createUserSearch,
  defaultSearchMinLength,
  graphUserSearch,
  type DirectoryUser,
  type UserSearchFn,
} from '../../src/ui/userSearch';

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {promise, resolve, reject};
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function manualTimers() {
  let nextHandle = 0;
  const pending = new Map<number, {callback: () => void; ms: number}>();
  return {
    setTimeout(callback: () => void, ms: number): number {
      const handle = ++nextHandle;
      pending.set(handle, {callback, ms});
      return handle;
    },
    clearTimeout(handle: unknown): void {
      pending.delete(handle as number);
    },
    runNext(): void {
      const next = pending.entries().next().value as
        | [number, {callback: () => void; ms: number}]
        | undefined;
      if (!next) throw new Error('No pending timer');
      pending.delete(next[0]);
      next[1].callback();
    },
    runAll(): void {
      while (pending.size > 0) this.runNext();
    },
    get size(): number {
      return pending.size;
    },
    get delays(): number[] {
      return [...pending.values()].map(({ms}) => ms);
    },
  };
}

const user = (id: string, displayName: string, username = id): DirectoryUser => ({
  id,
  displayName,
  username,
});

describe('createUserSearch', () => {
  it('starts idle and handles empty and too-short text without a request', () => {
    const search = vi.fn<UserSearchFn>(async () => []);
    const timers = manualTimers();
    const searchState = createUserSearch({
      search,
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
    });

    expect(searchState.state.getSnapshot()).toEqual({query: '', status: 'idle', results: []});
    searchState.setQuery('   ');
    expect(searchState.state.getSnapshot()).toEqual({query: '   ', status: 'idle', results: []});
    searchState.setQuery(' de ');
    expect(searchState.state.getSnapshot()).toEqual({
      query: ' de ',
      status: 'too-short',
      results: [],
    });
    expect(search).not.toHaveBeenCalled();
    expect(timers.size).toBe(0);
  });

  it('uses the 500 ms delay of the share dialog and searches only after it', async () => {
    const search = vi.fn<UserSearchFn>(async () => [user('1', 'Dennis', 'dennis')]);
    const timers = manualTimers();
    const searchState = createUserSearch({
      search,
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
    });

    searchState.setQuery('den');
    expect(searchState.state.getSnapshot().status).toBe('searching');
    expect(search).not.toHaveBeenCalled();
    expect(timers.delays).toEqual([500]);
    timers.runAll();
    expect(search).toHaveBeenCalledTimes(1);
    expect(search.mock.calls[0][0]).toBe('den');
    expect(search.mock.calls[0][1]).toBeInstanceOf(AbortSignal);
    expect(searchState.state.getSnapshot().status).toBe('searching');
    await flush();
    expect(searchState.state.getSnapshot()).toEqual({
      query: 'den',
      status: 'results',
      results: [user('1', 'Dennis', 'dennis')],
    });
  });

  it('cancels older timers when typing quickly and makes only one request', () => {
    const search = vi.fn<UserSearchFn>(async () => []);
    const timers = manualTimers();
    const searchState = createUserSearch({
      search,
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
    });

    searchState.setQuery('den');
    searchState.setQuery('dori');
    searchState.setQuery('doris');
    expect(timers.size).toBe(1);
    expect(timers.delays).toEqual([500]);
    timers.runAll();
    expect(search).toHaveBeenCalledTimes(1);
    expect(search.mock.calls[0][0]).toBe('doris');
  });

  it('distinguishes an empty result from results', async () => {
    const search = vi.fn<UserSearchFn>(async () => []);
    const timers = manualTimers();
    const searchState = createUserSearch({
      search,
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
    });
    searchState.setQuery('nobody');
    timers.runAll();
    await flush();
    expect(searchState.state.getSnapshot()).toEqual({
      query: 'nobody',
      status: 'empty',
      results: [],
    });
  });

  it('reports an error and retries the current text at once', async () => {
    const search = vi
      .fn<UserSearchFn>()
      .mockRejectedValueOnce(new Error('directory unavailable'))
      .mockResolvedValueOnce([user('1', 'Dennis', 'dennis')]);
    const timers = manualTimers();
    const searchState = createUserSearch({
      search,
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
    });

    searchState.setQuery('den');
    timers.runAll();
    await flush();
    expect(searchState.state.getSnapshot()).toEqual({query: 'den', status: 'error', results: []});

    searchState.retry();
    expect(searchState.state.getSnapshot().status).toBe('searching');
    expect(search).toHaveBeenCalledTimes(2);
    expect(timers.size).toBe(0);
    await flush();
    expect(searchState.state.getSnapshot().status).toBe('results');
    expect(searchState.state.getSnapshot().results).toEqual([user('1', 'Dennis', 'dennis')]);
  });

  it('discards an old answer even when its source ignores abort', async () => {
    const first = deferred<DirectoryUser[]>();
    const second = deferred<DirectoryUser[]>();
    const signals: AbortSignal[] = [];
    const search = vi.fn<UserSearchFn>((query, signal) => {
      signals.push(signal);
      return query === 'den' ? first.promise : second.promise;
    });
    const timers = manualTimers();
    const searchState = createUserSearch({
      search,
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
    });

    searchState.setQuery('den');
    timers.runNext();
    searchState.setQuery('dori');
    expect(signals[0].aborted).toBe(true);
    timers.runNext();
    second.resolve([user('2', 'Dora', 'dora')]);
    await flush();
    expect(searchState.state.getSnapshot().results).toEqual([user('2', 'Dora', 'dora')]);

    first.resolve([user('1', 'Dennis', 'dennis')]);
    await flush();
    expect(searchState.state.getSnapshot()).toEqual({
      query: 'dori',
      status: 'results',
      results: [user('2', 'Dora', 'dora')],
    });
  });

  it('does not turn the rejection of an aborted search into an error', async () => {
    const first = deferred<DirectoryUser[]>();
    const search = vi.fn<UserSearchFn>(() => first.promise);
    const timers = manualTimers();
    const searchState = createUserSearch({
      search,
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
    });

    searchState.setQuery('den');
    timers.runNext();
    searchState.setQuery('dori');
    first.reject(new DOMException('Aborted', 'AbortError'));
    await flush();
    expect(searchState.state.getSnapshot()).toEqual({
      query: 'dori',
      status: 'searching',
      results: [],
    });
  });

  it('leaves out the own user, removes duplicate ids and sorts stably by display name', async () => {
    const hits = [
      user('z', 'Zoe'),
      user('b', 'bob'),
      user('2', 'Alice', 'first-alice'),
      user('own', 'Own user'),
      user('a', 'alice', 'second-alice'),
      user('2', 'Duplicate', 'duplicate'),
    ];
    const search = vi.fn<UserSearchFn>(async () => hits);
    const timers = manualTimers();
    const searchState = createUserSearch({
      search,
      ownUserId: 'own',
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
    });

    searchState.setQuery('user');
    timers.runAll();
    await flush();
    expect(searchState.state.getSnapshot().results.map(({id}) => id)).toEqual(['2', 'a', 'b', 'z']);
    expect(searchState.state.getSnapshot().results[0]).toEqual(hits[2]);
  });

  it('uses a configured minimum length', () => {
    const search = vi.fn<UserSearchFn>(async () => []);
    const timers = manualTimers();
    const searchState = createUserSearch({
      search,
      minLength: 4,
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
    });
    searchState.setQuery('den');
    expect(searchState.state.getSnapshot().status).toBe('too-short');
    searchState.setQuery('deng');
    expect(searchState.state.getSnapshot().status).toBe('searching');
    expect(timers.size).toBe(1);
  });

  it.each([undefined, 0, -1, 2.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'falls back to three characters for invalid minimum length %s',
    (minLength) => {
      expect(defaultSearchMinLength).toBe(3);
      const search = vi.fn<UserSearchFn>(async () => []);
      const timers = manualTimers();
      const searchState = createUserSearch({
        search,
        minLength,
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout,
      });
      searchState.setQuery('de');
      expect(searchState.state.getSnapshot().status).toBe('too-short');
      searchState.setQuery('den');
      expect(searchState.state.getSnapshot().status).toBe('searching');
    },
  );

  it('stop cancels timers and running searches and resets the state', async () => {
    const pending = deferred<DirectoryUser[]>();
    const signals: AbortSignal[] = [];
    const search = vi.fn<UserSearchFn>((_query, signal) => {
      signals.push(signal);
      return pending.promise;
    });
    const timers = manualTimers();
    const searchState = createUserSearch({
      search,
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
    });

    searchState.setQuery('den');
    searchState.stop();
    expect(timers.size).toBe(0);
    expect(search).not.toHaveBeenCalled();
    expect(searchState.state.getSnapshot()).toEqual({query: '', status: 'idle', results: []});

    searchState.setQuery('den');
    timers.runNext();
    searchState.stop();
    expect(signals[0].aborted).toBe(true);
    pending.resolve([user('1', 'Dennis')]);
    await flush();
    expect(searchState.state.getSnapshot()).toEqual({query: '', status: 'idle', results: []});
  });
});

type GraphRecord = {
  id?: string;
  displayName?: string;
  onPremisesSamAccountName?: string;
};

function graphMock(users: GraphRecord[]) {
  return vi.fn(async (..._args: unknown[]) => users);
}

describe('graphUserSearch', () => {
  it('builds the share dialog request, passes the signal and maps valid users', async () => {
    const listUsers = graphMock([
      {id: '1', displayName: 'Alice', onPremisesSamAccountName: 'alice'},
      {id: '2', displayName: '', onPremisesSamAccountName: 'bob'},
      {displayName: 'Missing id', onPremisesSamAccountName: 'nobody'},
      {id: '3', displayName: 'Missing username'},
      {id: '4', displayName: 'Empty username', onPremisesSamAccountName: ''},
    ]);
    const controller = new AbortController();
    const search = graphUserSearch(listUsers);

    await expect(search('  Alice  ', controller.signal)).resolves.toEqual([
      {id: '1', displayName: 'Alice', username: 'alice'},
      {id: '2', displayName: 'bob', username: 'bob'},
    ]);
    expect(listUsers).toHaveBeenCalledWith(
      {search: '"Alice"', orderBy: ['displayName']},
      {signal: controller.signal},
    );
  });

  it('keeps quotes in the typed text from breaking the Graph search expression', async () => {
    const listUsers = graphMock([]);
    const search = graphUserSearch(listUsers);
    const controller = new AbortController();

    await search(' den "Dee" ', controller.signal);
    expect(listUsers).toHaveBeenCalledWith(
      {search: '"den Dee"', orderBy: ['displayName']},
      {signal: controller.signal},
    );
    await expect(search('"""', controller.signal)).resolves.toEqual([]);
    expect(listUsers).toHaveBeenCalledTimes(1);
  });

  it('propagates directory failures', async () => {
    const listUsers = vi.fn(async (..._args: unknown[]) => {
      throw new Error('failed');
    });
    const search = graphUserSearch(listUsers);
    await expect(search('den', new AbortController().signal)).rejects.toThrow('failed');
  });
});

function directoryUrl(search?: string, orderBy?: string): string {
  const params = new URLSearchParams();
  if (search !== undefined) params.set('$search', search);
  if (orderBy !== undefined) params.set('$orderby', orderBy);
  return `https://cloud.example/graph/v1.0/users?${params}`;
}

function respond(directory: MockUserDirectory, search?: string, orderBy?: string) {
  return directory.respond({method: 'GET', url: directoryUrl(search, orderBy)});
}

type DirectoryResponseBody = {
  value?: Array<{
    id: string;
    displayName: string;
    onPremisesSamAccountName: string;
    userType: string;
    mail?: string;
  }>;
  error?: {code: string; message: string};
};

function responseBody(response: MockDirectoryResponse): DirectoryResponseBody {
  return JSON.parse(response.body) as DirectoryResponseBody;
}

function filledDirectory(): MockUserDirectory {
  const directory = createMockUserDirectory();
  const users: MockDirectoryUser[] = [
    {id: '1', displayName: 'Alice Example', username: 'alice', mail: 'alice@sample.test'},
    {id: '2', displayName: 'Bob', username: 'robert', mail: 'bob@sample.test'},
  ];
  for (const entry of users) directory.addUser(entry);
  return directory;
}

describe('createMockUserDirectory', () => {
  it('answers 403 accessDenied without a search or below the minimum length', () => {
    const directory = filledDirectory();
    const missing = respond(directory);
    const short = respond(directory, '" de "');

    expect(missing.status).toBe(403);
    expect(responseBody(missing).error?.code).toBe('accessDenied');
    expect(short.status).toBe(403);
    expect(responseBody(short).error?.code).toBe('accessDenied');
    expect(directory.requests).toEqual(['de']);
  });

  it('accepts a configured lower minimum length', () => {
    const directory = createMockUserDirectory({minLength: 2});
    directory.addUser({id: '1', displayName: 'Dee', username: 'dee'});
    expect(respond(directory, '"de"').status).toBe(200);
  });

  it.each([
    ['display name', 'example', ['1']],
    ['username', 'ROBERT', ['2']],
    ['mail address', 'BOB@SAMPLE.TEST', ['2']],
  ])('finds a case-insensitive substring of the %s', (_field, query, expected) => {
    const directory = filledDirectory();
    const response = respond(directory, `"${query}"`);
    expect(response.status).toBe(200);
    expect(responseBody(response).value?.map(({id}) => id)).toEqual(expected);
    expect(directory.requests).toEqual([query]);
  });

  it('honors $orderby=displayName and returns the OpenCloud user shape', () => {
    const directory = createMockUserDirectory();
    directory.addUser({id: 'z', displayName: 'Zoe', username: 'zoe', mail: 'zoe@sample.test'});
    directory.addUser({
      id: 'a',
      displayName: 'alice',
      username: 'alice',
      mail: 'alice@sample.test',
    });

    const unordered = respond(directory, '"sample.test"');
    expect(responseBody(unordered).value?.map(({id}) => id)).toEqual(['z', 'a']);
    const ordered = respond(directory, '"sample.test"', 'displayName');
    expect(responseBody(ordered).value?.map(({id}) => id)).toEqual(['a', 'z']);
    expect(responseBody(ordered).value?.[0]).toEqual({
      id: 'a',
      displayName: 'alice',
      onPremisesSamAccountName: 'alice',
      userType: 'Member',
    });
    expect(responseBody(ordered).value?.[0]).not.toHaveProperty('mail');
    const descending = respond(directory, '"sample.test"', 'displayName desc');
    expect(responseBody(descending).value?.map(({id}) => id)).toEqual(['z', 'a']);
  });

  it('offers the same directory as a search function and can fail', async () => {
    const directory = filledDirectory();
    const signal = new AbortController().signal;
    await expect(directory.search('robert', signal)).resolves.toEqual([
      {id: '2', displayName: 'Bob', username: 'robert'},
    ]);

    directory.setFailing(true);
    expect(respond(directory, '"robert"').status).toBe(500);
    await expect(directory.search('robert', signal)).rejects.toThrow('500');
    directory.setFailing(false);
    await expect(directory.search('robert', signal)).resolves.toHaveLength(1);
  });

  it('does not record an already aborted direct search', async () => {
    const directory = filledDirectory();
    const controller = new AbortController();
    controller.abort();
    await expect(directory.search('alice', controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(directory.requests).toEqual([]);
  });
});
