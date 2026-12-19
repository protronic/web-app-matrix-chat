import {
  createTokenSource,
  readSession,
  sessionStorageKey,
  type ChatSession,
  type SessionDeps,
} from '../auth/session';
import {createStore, type ReadableStore} from '../matrix/store';
import {
  startBackgroundSync,
  type BackgroundSync,
  type BackgroundSyncOptions,
} from './backgroundSync';
import type {SyncNews} from './syncCounts';
import {createUnreadHub, type LiveSource} from './unreadHub';

export type HeaderUnreadState = {
  visible: boolean;
  total: number;
  singleUnreadRoomId: string | null;
};

/** What the view, panel and dialog get as optional prop `unread`. */
export type UnreadLink = {
  registerLive(): LiveSource;
  sessionChanged(): void;
};

export type HeaderUnread = UnreadLink & {
  state: ReadableStore<HeaderUnreadState>;
  /** The signed-in OpenCloud user changed (undefined = none). */
  setOwner(ownerId: string | undefined): void;
  /** Removes the storage listener and stops everything. */
  dispose(): void;
};

export type {LiveSource} from './unreadHub';

type RejectedSession = {
  identity: string;
  accessToken: string;
};

/**
 * Stable identity of a session. Access and refresh tokens and their expiry are
 * deliberately excluded: renewing them must not restart a running sync.
 */
function sessionIdentity(session: ChatSession): string {
  return JSON.stringify([
    session.ownerId,
    session.homeserverUrl,
    session.userId,
    session.deviceId,
    session.clientId,
    session.tokenEndpoint,
    session.revocationEndpoint ?? null,
  ]);
}

function onWindowStorage(listener: (event: {key: string | null}) => void): () => void {
  // Unit tests and other non-browser callers can inject `onStorage` instead.
  if (typeof window === 'undefined') return () => {};
  window.addEventListener('storage', listener);
  return () => window.removeEventListener('storage', listener);
}

/** Coordinates the one background/live unread source of this browser tab. */
export function createHeaderUnread(options: {
  deps: SessionDeps;
  homeserverUrl: string;
  ownerId?: string;
  /** New background news, tagged with the user of the session that produced it. */
  onNews?: (news: SyncNews, ownUserId: string) => void;
  /** Subscribes to `storage` events; default: window.addEventListener('storage', …). Returns unsubscribe. */
  onStorage?: (listener: (event: {key: string | null}) => void) => () => void;
  /** Optional timer/now/random overrides passed to startBackgroundSync, for tests. */
  background?: Partial<
    Pick<BackgroundSyncOptions, 'setTimeout' | 'clearTimeout' | 'now' | 'random'>
  >;
}): HeaderUnread {
  let ownerId = options.ownerId;
  let disposed = false;
  let activeIdentity: string | null = null;
  let rejected: RejectedSession | null = null;
  let backgroundGeneration = 0;

  const state = createStore<HeaderUnreadState>({
    visible: false,
    total: 0,
    singleUnreadRoomId: null,
  });

  function matchingSession(): ChatSession | null {
    const session = readSession(options.deps.storage);
    if (
      !session ||
      !ownerId ||
      session.ownerId !== ownerId ||
      session.homeserverUrl !== options.homeserverUrl
    ) {
      return null;
    }
    return session;
  }

  function isRejected(session: ChatSession): boolean {
    return (
      rejected?.identity === sessionIdentity(session) &&
      rejected.accessToken === session.accessToken
    );
  }

  function startBackground(): BackgroundSync | null {
    const session = matchingSession();
    // This check is also needed when the last live source releases the hub:
    // that path does not necessarily pass through `reevaluate` first.
    if (!session || isRejected(session)) return null;

    const identity = sessionIdentity(session);
    const generation = ++backgroundGeneration;
    const instance = startBackgroundSync({
      fetch: options.deps.fetch,
      homeserverUrl: options.homeserverUrl,
      accessToken: createTokenSource(options.deps).accessToken,
      userId: session.userId,
      onNews: (news) => options.onNews?.(news, session.userId),
      ...options.background,
    });

    let unsubscribe = () => {};
    unsubscribe = instance.state.subscribe((snapshot) => {
      if (snapshot.status === 'signed-out') {
        if (!disposed && generation === backgroundGeneration) {
          // Renewal may have replaced the token before the final refusal. Remember
          // the latest token of this identity so the same refusal is not retried.
          const latest = readSession(options.deps.storage);
          const refused =
            latest && sessionIdentity(latest) === identity ? latest : session;
          rejected = {identity, accessToken: refused.accessToken};
          if (activeIdentity === identity) activeIdentity = null;
        }
        unsubscribe();
      } else if (snapshot.status === 'stopped') {
        unsubscribe();
      }
    });
    return instance;
  }

  const hub = createUnreadHub({startBackground});
  const unsubscribeHub = hub.state.subscribe((snapshot) => {
    const next: HeaderUnreadState = {
      visible: snapshot.source !== 'none',
      total: snapshot.total,
      singleUnreadRoomId: snapshot.singleUnreadRoomId,
    };
    const previous = state.getSnapshot();
    if (
      previous.visible === next.visible &&
      previous.total === next.total &&
      previous.singleUnreadRoomId === next.singleUnreadRoomId
    ) {
      return;
    }
    state.set(next);
  });

  function stop(): void {
    activeIdentity = null;
    hub.stop();
  }

  function reevaluate(): void {
    if (disposed) return;
    const session = matchingSession();
    if (!session || isRejected(session)) {
      stop();
      return;
    }

    const identity = sessionIdentity(session);
    if (activeIdentity === identity && hub.state.getSnapshot().source !== 'none') {
      // In particular, a storage event caused only by token renewal arrives here.
      return;
    }

    activeIdentity = identity;
    rejected = null;
    // `refresh` also works after the hub reported signed-out: its own enabled
    // flag can still be set even though this coordinator considers it inactive.
    hub.refresh();
    if (hub.state.getSnapshot().source === 'none') activeIdentity = null;
  }

  const unsubscribeStorage = (options.onStorage ?? onWindowStorage)((event) => {
    if (event.key === null || event.key === sessionStorageKey) reevaluate();
  });
  reevaluate();

  return {
    state,
    registerLive: () => hub.registerLive(),
    sessionChanged: reevaluate,
    setOwner(id: string | undefined): void {
      if (disposed) return;
      ownerId = id;
      // setOwner is also called after followOwner, which may have removed a session.
      reevaluate();
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      backgroundGeneration += 1;
      unsubscribeStorage();
      hub.stop();
      unsubscribeHub();
      activeIdentity = null;
    },
  };
}
