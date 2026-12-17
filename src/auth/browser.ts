import type {FetchLike} from './oidc';
import type {CryptoLike} from './pkce';
import type {KeyValueStorage, SessionDeps} from './session';

/** Name of the Web Lock that keeps tabs from renewing the session at the same time. */
const refreshLockName = 'matrix-chat:refresh';

function memoryStorage(): KeyValueStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
}

let fallbackStorage: KeyValueStorage | undefined;

/**
 * `localStorage`, so that a session survives a reload and is shared by the
 * tabs. Where the browser refuses it, the session lives as long as the page.
 */
function browserStorage(): KeyValueStorage {
  try {
    const storage = globalThis.localStorage;
    if (storage) return storage;
  } catch {
    // Access denied, for example by the privacy settings of the browser.
  }
  fallbackStorage ??= memoryStorage();
  return fallbackStorage;
}

/** What the sign-in and the session use of the browser. */
export function browserDeps(): SessionDeps & {crypto: CryptoLike} {
  const fetchFn: FetchLike = (input, init) => globalThis.fetch(input, init);
  const deps: SessionDeps & {crypto: CryptoLike} = {
    storage: browserStorage(),
    fetch: fetchFn,
    crypto: globalThis.crypto,
  };
  const locks = globalThis.navigator?.locks;
  if (locks) {
    deps.lock = <T>(task: () => Promise<T>) =>
      locks.request(refreshLockName, () => task()) as Promise<T>;
  }
  return deps;
}
