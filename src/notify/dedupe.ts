import type {KeyValueStorage} from '../auth/session';

export const notificationClaimsKey = 'matrix-chat:notified';

export type NotificationLockManager = {
  request<T>(name: string, callback: () => T | Promise<T>): Promise<T>;
};

export type NotificationClaims = {
  claim(key: string): Promise<boolean>;
};

type ClaimEntry = {key: string; at: number};

const maximumEntries = 50;
const expirationMs = 5 * 60 * 1000;

function defaultLocks(): NotificationLockManager | null {
  try {
    return (globalThis.navigator?.locks ?? null) as unknown as NotificationLockManager | null;
  } catch {
    return null;
  }
}

function storedEntries(raw: string | null, now: number): ClaimEntry[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw) as unknown;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return [];
    const entries = (value as Record<string, unknown>).entries;
    if (!Array.isArray(entries)) return [];
    const result: ClaimEntry[] = [];
    for (const value of entries) {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) continue;
      const entry = value as Record<string, unknown>;
      if (
        typeof entry.key !== 'string' ||
        typeof entry.at !== 'number' ||
        !Number.isFinite(entry.at) ||
        entry.at < 0 ||
        entry.at > now ||
        now - entry.at > expirationMs
      ) {
        continue;
      }
      result.push({key: entry.key, at: entry.at});
    }
    return result
      .sort((left, right) => right.at - left.at)
      .slice(0, maximumEntries);
  } catch {
    return [];
  }
}

/**
 * Claims each event once per origin. Web Locks make read/check/write atomic
 * across tabs; without them the storage entry is a best-effort fallback.
 * Storage and lock failures fail open rather than suppressing a notification.
 */
export function createNotificationClaims(options: {
  storage: KeyValueStorage;
  locks?: NotificationLockManager | null;
  now?: () => number;
}): NotificationClaims {
  const locks = options.locks === undefined ? defaultLocks() : options.locks;
  const now = options.now ?? Date.now;

  function claimInStorage(key: string): boolean {
    const current = now();
    const entries = storedEntries(options.storage.getItem(notificationClaimsKey), current);
    if (entries.some((entry) => entry.key === key)) return false;
    entries.push({key, at: current});
    entries.sort((left, right) => right.at - left.at);
    const retained = entries.slice(0, maximumEntries);
    options.storage.setItem(
      notificationClaimsKey,
      JSON.stringify({entries: retained}),
    );
    return true;
  }

  return {
    async claim(key: string): Promise<boolean> {
      try {
        if (locks) {
          return await locks.request(notificationClaimsKey, () => claimInStorage(key));
        }
        return claimInStorage(key);
      } catch {
        return true;
      }
    },
  };
}
