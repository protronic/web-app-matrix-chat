import {describe, expect, it} from 'vitest';
import type {KeyValueStorage} from '../../src/auth/session';
import {
  createNotificationClaims,
  notificationClaimsKey,
  type NotificationLockManager,
} from '../../src/notify/dedupe';

function memoryStorage(): KeyValueStorage & {values: Map<string, string>} {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
}

/** Serializes callbacks like Web Locks do for tabs of the same origin. */
function serialLocks(): NotificationLockManager {
  let tail: Promise<void> = Promise.resolve();
  return {
    request<T>(_name: string, callback: () => T | Promise<T>): Promise<T> {
      const result = tail.then(callback);
      tail = result.then(
        (): void => {},
        (): void => {},
      );
      return result;
    },
  };
}

describe('createNotificationClaims', () => {
  it('claims the same event exactly once in two instances with shared storage and locks', async () => {
    const storage = memoryStorage();
    const locks = serialLocks();
    const first = createNotificationClaims({storage, locks, now: () => 1_000});
    const second = createNotificationClaims({storage, locks, now: () => 1_000});
    const results = await Promise.all([first.claim('event-key'), second.claim('event-key')]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(results).toEqual([true, false]);
    expect(await first.claim('event-key')).toBe(false);
    expect(await second.claim('another-key')).toBe(true);
  });

  it('also deduplicates sequential calls without Web Locks', async () => {
    const claims = createNotificationClaims({
      storage: memoryStorage(),
      locks: null,
      now: () => 1_000,
    });
    expect(await claims.claim('key')).toBe(true);
    expect(await claims.claim('key')).toBe(false);
  });

  it('lets an old invitation key be claimed again after five minutes', async () => {
    let now = 1_000;
    const claims = createNotificationClaims({
      storage: memoryStorage(),
      locks: null,
      now: () => now,
    });
    expect(await claims.claim('invite-room')).toBe(true);
    now += 5 * 60 * 1000 + 1;
    expect(await claims.claim('invite-room')).toBe(true);
  });

  it('treats broken and foreign storage contents as empty', async () => {
    const storage = memoryStorage();
    const claims = createNotificationClaims({storage, locks: null, now: () => 1_000});
    storage.values.set(notificationClaimsKey, '{broken');
    expect(await claims.claim('key')).toBe(true);
    storage.values.set(notificationClaimsKey, JSON.stringify({foreign: true}));
    expect(await claims.claim('other')).toBe(true);
    storage.values.set(
      notificationClaimsKey,
      JSON.stringify({entries: [null, {key: 4, at: 'now'}, {key: 'valid', at: 1_000}]}),
    );
    expect(await claims.claim('valid')).toBe(false);
  });

  it('fails open and never rejects when storage or locks fail', async () => {
    const storage: KeyValueStorage = {
      getItem() {
        throw new Error('blocked');
      },
      setItem() {
        throw new Error('full');
      },
      removeItem() {},
    };
    const claims = createNotificationClaims({storage, locks: null});
    await expect(claims.claim('key')).resolves.toBe(true);

    const lockFailure = createNotificationClaims({
      storage: memoryStorage(),
      locks: {
        request: () => Promise.reject(new Error('denied')),
      },
    });
    await expect(lockFailure.claim('key')).resolves.toBe(true);
  });

  it('fails open when only the storage write fails', async () => {
    const storage: KeyValueStorage = {
      getItem: () => null,
      setItem() {
        throw new Error('full');
      },
      removeItem() {},
    };
    const claims = createNotificationClaims({storage, locks: null});
    await expect(claims.claim('key')).resolves.toBe(true);
  });

  it('retains at most the 50 newest entries', async () => {
    let now = 0;
    const storage = memoryStorage();
    const claims = createNotificationClaims({storage, locks: null, now: () => now});
    for (let index = 0; index < 55; index += 1) {
      now = index + 1;
      expect(await claims.claim(`key-${index}`)).toBe(true);
    }
    const stored = JSON.parse(storage.values.get(notificationClaimsKey) ?? '{}') as {
      entries: Array<{key: string; at: number}>;
    };
    expect(stored.entries).toHaveLength(50);
    expect(stored.entries.some((entry) => entry.key === 'key-0')).toBe(false);
    expect(stored.entries.some((entry) => entry.key === 'key-54')).toBe(true);
  });
});
