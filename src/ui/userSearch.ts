import {createStore, type ReadableStore} from '../matrix/store';

/** A hit of the user search of OpenCloud. */
export type DirectoryUser = {id: string; displayName: string; username: string};

/** Asks the directory; rejects if the search failed. */
export type UserSearchFn = (query: string, signal: AbortSignal) => Promise<DirectoryUser[]>;

export type UserSearchStatus = 'idle' | 'too-short' | 'searching' | 'results' | 'empty' | 'error';

export type UserSearchState = {
  /** The text of the field as typed. */
  query: string;
  status: UserSearchStatus;
  /** Hits of the latest finished search; empty unless status is 'results'. */
  results: DirectoryUser[];
};

export type UserSearchOptions = {
  search: UserSearchFn;
  /** Id of the signed-in OpenCloud user; never among the hits. */
  ownUserId?: string;
  /** From the capabilities of OpenCloud; three characters if not given or not a positive integer. */
  minLength?: number;
  /** Delay after the last keystroke; default as in the share dialog of OpenCloud Web. */
  delayMs?: number;
  /** Timers, replaceable in tests. */
  setTimeout?: (callback: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
};

export type UserSearch = {
  state: ReadableStore<UserSearchState>;
  /** New text of the field: starts a search after the delay, or sets 'idle'/'too-short' at once. */
  setQuery(query: string): void;
  /** Runs the search for the current text again at once (after 'error'). */
  retry(): void;
  /** Ends timers and running searches; the state goes back to 'idle' with an empty query. */
  stop(): void;
};

export const defaultSearchMinLength = 3;
const defaultSearchDelayMs = 500;

type GraphOrderBy =
  | 'displayName'
  | 'displayName desc'
  | 'mail'
  | 'mail desc'
  | 'onPremisesSamAccountName'
  | 'onPremisesSamAccountName desc';

type GraphUser = {
  id?: string;
  displayName?: string;
  onPremisesSamAccountName?: string;
};

/** Compares names like the Graph endpoint, without depending on the host locale. */
function compareDisplayNames(left: DirectoryUser, right: DirectoryUser): number {
  const a = left.displayName.toLowerCase();
  const b = right.displayName.toLowerCase();
  return a < b ? -1 : a > b ? 1 : 0;
}

function finishedResults(users: DirectoryUser[], ownUserId: string | undefined): DirectoryUser[] {
  const unique = new Map<string, DirectoryUser>();
  for (const user of users) {
    if (user.id === ownUserId || unique.has(user.id)) continue;
    unique.set(user.id, user);
  }
  return [...unique.values()]
    .map((user, index) => ({user, index}))
    .sort((a, b) => compareDisplayNames(a.user, b.user) || a.index - b.index)
    .map(({user}) => user);
}

export function createUserSearch(options: UserSearchOptions): UserSearch {
  const minLength =
    options.minLength !== undefined &&
    Number.isInteger(options.minLength) &&
    options.minLength > 0
      ? options.minLength
      : defaultSearchMinLength;
  const delayMs = options.delayMs ?? defaultSearchDelayMs;
  const schedule =
    options.setTimeout ??
    ((callback: () => void, ms: number): unknown => globalThis.setTimeout(callback, ms));
  const cancelSchedule =
    options.clearTimeout ??
    ((handle: unknown) =>
      globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>));
  const store = createStore<UserSearchState>({query: '', status: 'idle', results: []});

  let generation = 0;
  let timer: unknown;
  let timerPending = false;
  let controller: AbortController | undefined;

  function cancelPending(): void {
    // Invalidate first: even a source that ignores abort must not publish its answer.
    generation += 1;
    if (timerPending) {
      cancelSchedule(timer);
      timerPending = false;
      timer = undefined;
    }
    controller?.abort();
    controller = undefined;
  }

  function update(query: string, status: UserSearchStatus, results: DirectoryUser[] = []): void {
    store.set({query, status, results});
  }

  async function perform(query: string, ownGeneration: number): Promise<void> {
    const ownController = new AbortController();
    controller = ownController;
    try {
      const users = await options.search(query, ownController.signal);
      if (ownGeneration !== generation || ownController.signal.aborted) return;
      controller = undefined;
      const results = finishedResults(users, options.ownUserId);
      update(query, results.length === 0 ? 'empty' : 'results', results);
    } catch {
      // Cancellation is a state change, not a failed search. The generation check
      // also covers sources that reject only after their abort was ignored.
      if (ownGeneration !== generation || ownController.signal.aborted) return;
      controller = undefined;
      update(query, 'error');
    }
  }

  function setQuery(query: string): void {
    cancelPending();
    const ownGeneration = generation;
    const trimmed = query.trim();
    if (trimmed.length === 0) {
      update(query, 'idle');
      return;
    }
    if (trimmed.length < minLength) {
      update(query, 'too-short');
      return;
    }

    update(query, 'searching');
    timerPending = true;
    timer = schedule(() => {
      // A timer whose cancellation was ignored must not touch a newer timer.
      if (ownGeneration !== generation) return;
      timerPending = false;
      timer = undefined;
      void perform(query, ownGeneration);
    }, delayMs);
  }

  function retry(): void {
    const current = store.getSnapshot();
    if (current.status !== 'error') return;
    cancelPending();
    update(current.query, 'searching');
    void perform(current.query, generation);
  }

  function stop(): void {
    cancelPending();
    update('', 'idle');
  }

  return {state: store, setQuery, retry, stop};
}

/**
 * Adapter for the Graph client of OpenCloud Web (`clientService.graphAuthenticated.users.listUsers`),
 * typed structurally so that this module needs no import of web-client.
 */
export function graphUserSearch(
  listUsers: (
    options: {search?: string; orderBy?: GraphOrderBy[]},
    requestOptions?: {signal?: AbortSignal},
  ) => Promise<GraphUser[]>,
): UserSearchFn {
  return async (query, signal) => {
    // OpenCloud 9.3's search tokenizer accepts one quoted literal, but has no
    // escape syntax for a quote inside it. Remove literal quotes rather than
    // producing a complex or malformed $search expression. The server escapes
    // the remaining term for its identity backend itself.
    const term = query.replaceAll('"', '').trim();
    if (term.length === 0) return [];
    const users = await listUsers(
      {search: `"${term}"`, orderBy: ['displayName']},
      {signal},
    );
    return users.flatMap((user) => {
      const username = user.onPremisesSamAccountName;
      if (!user.id || !username) return [];
      return [{id: user.id, displayName: user.displayName || username, username}];
    });
  };
}
