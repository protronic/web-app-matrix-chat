import {AuthError} from './errors';
import {type FetchLike, refreshTokens, revokeToken} from './oidc';

/** The part of `localStorage` the app uses. */
export type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Key of the session in the storage; one session per browser profile and OpenCloud. */
export const sessionStorageKey = 'matrix-chat:session';

/**
 * Session at the Matrix homeserver. It belongs to one OpenCloud user and
 * carries what is needed to renew and to revoke it without asking the
 * homeserver for its endpoints again.
 */
export type ChatSession = {
  /** Id of the OpenCloud user who signed in. */
  ownerId: string;
  homeserverUrl: string;
  /** Matrix user id, `@name:server`. */
  userId: string;
  deviceId: string;
  accessToken: string;
  refreshToken?: string;
  /** When the access token expires (milliseconds since the epoch); absent if it does not. */
  expiresAt?: number;
  clientId: string;
  tokenEndpoint: string;
  revocationEndpoint?: string;
};

export type SessionDeps = {
  storage: KeyValueStorage;
  fetch: FetchLike;
  /** Current time in milliseconds; `Date.now` by default. */
  now?: () => number;
  /**
   * Runs `task` while no other tab runs one (Web Locks). Refresh tokens are
   * rotated, so two tabs must not renew with the same one. Without it, only
   * calls of this tab are combined.
   */
  lock?: <T>(task: () => Promise<T>) => Promise<T>;
};

/** An access token is renewed this long before it expires. */
const refreshMarginMs = 60_000;

const requiredTexts = [
  'ownerId',
  'homeserverUrl',
  'userId',
  'deviceId',
  'accessToken',
  'clientId',
  'tokenEndpoint',
] as const;

/** The stored session, or null if there is none or it is unreadable. */
export function readSession(storage: KeyValueStorage): ChatSession | null {
  try {
    const raw = storage.getItem(sessionStorageKey);
    if (!raw) return null;
    const value = JSON.parse(raw) as Record<string, unknown>;
    if (typeof value !== 'object' || value === null) return null;
    if (requiredTexts.some((key) => typeof value[key] !== 'string' || value[key] === '')) {
      return null;
    }
    return value as ChatSession;
  } catch {
    return null;
  }
}

export function writeSession(storage: KeyValueStorage, session: ChatSession): void {
  storage.setItem(sessionStorageKey, JSON.stringify(session));
}

function removeSession(storage: KeyValueStorage): void {
  try {
    storage.removeItem(sessionStorageKey);
  } catch {
    // A storage that can't be written holds no session either.
  }
}

/**
 * Deletes the stored session and revokes it at the homeserver. The session is
 * gone from the storage before the first request; the request is sent at once
 * and, with `keepalive`, also completes while the page is being left. A failed
 * revocation is not reported: there is nothing the user could do about it.
 */
export async function discardSession(
  deps: Pick<SessionDeps, 'storage' | 'fetch'>,
  options: {keepalive?: boolean} = {},
): Promise<void> {
  const session = readSession(deps.storage);
  removeSession(deps.storage);
  if (!session?.revocationEndpoint) return;
  try {
    await revokeToken(deps.fetch, session.revocationEndpoint, session, options);
  } catch {
    // See above.
  }
}

/**
 * The stored session if it belongs to this OpenCloud user (and, if given, to
 * this homeserver). A session of somebody else is deleted and revoked.
 */
export async function claimSession(
  deps: Pick<SessionDeps, 'storage' | 'fetch'>,
  ownerId: string,
  homeserverUrl?: string,
): Promise<ChatSession | null> {
  const session = readSession(deps.storage);
  if (!session) return null;
  const sameHomeserver = homeserverUrl === undefined || session.homeserverUrl === homeserverUrl;
  if (session.ownerId === ownerId && sameHomeserver) return session;
  await discardSession(deps, {keepalive: true});
  return null;
}

/**
 * Hands out the access token of the stored session and renews it when it has
 * expired. Calls at the same time share one renewal.
 */
export function createTokenSource(deps: SessionDeps) {
  const now = deps.now ?? Date.now;
  const lock = deps.lock ?? ((task) => task());
  let renewal: Promise<ChatSession> | null = null;

  const isStale = (session: ChatSession, rejectedToken?: string) =>
    session.accessToken === rejectedToken ||
    (session.expiresAt !== undefined && session.expiresAt - refreshMarginMs <= now());

  async function renew(rejectedToken?: string): Promise<ChatSession> {
    // Read again: another tab may have renewed while this one waited for the lock.
    const session = readSession(deps.storage);
    if (!session) throw new AuthError('signed-out', 'there is no session');
    if (!isStale(session, rejectedToken)) return session;
    if (!session.refreshToken) {
      removeSession(deps.storage);
      throw new AuthError('signed-out', 'the session has expired and can not be renewed');
    }

    let tokens;
    try {
      tokens = await refreshTokens(deps.fetch, session.tokenEndpoint, {
        clientId: session.clientId,
        refreshToken: session.refreshToken,
      });
    } catch (error) {
      // Not reachable: the session may still be good, keep it.
      if (!(error instanceof AuthError) || error.code !== 'rejected') throw error;
      // Refused. If another tab renewed in the meantime (no Web Locks), its tokens count.
      const latest = readSession(deps.storage);
      if (latest && latest.refreshToken !== session.refreshToken) return latest;
      removeSession(deps.storage);
      throw new AuthError('signed-out', 'the homeserver did not renew the session');
    }

    // Signed out or replaced while waiting: don't bring the old session back.
    const latest = readSession(deps.storage);
    if (!latest || latest.refreshToken !== session.refreshToken) {
      throw new AuthError('signed-out', 'the session ended while it was renewed');
    }
    const renewed: ChatSession = {
      ...session,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken ?? session.refreshToken,
    };
    if (tokens.expiresIn === undefined) delete renewed.expiresAt;
    else renewed.expiresAt = now() + tokens.expiresIn * 1000;
    writeSession(deps.storage, renewed);
    return renewed;
  }

  return {
    /**
     * A usable access token. Pass the token a request was just refused with
     * (`M_UNKNOWN_TOKEN`) as `rejectedToken` to force one renewal of it.
     * Throws `signed-out` when the session is gone or can't be renewed (it is
     * then deleted), `unavailable` when the homeserver can't be reached.
     */
    async accessToken(rejectedToken?: string): Promise<string> {
      const session = readSession(deps.storage);
      if (!session) throw new AuthError('signed-out', 'there is no session');
      if (!isStale(session, rejectedToken)) return session.accessToken;
      renewal ??= lock(() => renew(rejectedToken)).finally(() => {
        renewal = null;
      });
      return (await renewal).accessToken;
    },
  };
}

/**
 * Keeps the stored session with the OpenCloud user. Call it whenever the
 * signed-in user changes: a session of another user is deleted and revoked,
 * and so is the session of a user who signs out (`ownerId` gone after
 * `previousOwnerId`). Without a user and without a previous one nothing
 * happens: OpenCloud Web has just not loaded the user yet.
 */
export async function followOwner(
  deps: Pick<SessionDeps, 'storage' | 'fetch'>,
  ownerId: string | undefined,
  previousOwnerId?: string,
): Promise<void> {
  if (ownerId) await claimSession(deps, ownerId);
  else if (previousOwnerId) await discardSession(deps, {keepalive: true});
}
