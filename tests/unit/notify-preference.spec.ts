import {describe, expect, it} from 'vitest';
import type {KeyValueStorage} from '../../src/auth/session';
import {
  browserNotificationsKey,
  readBrowserNotificationsEnabled,
  writeBrowserNotificationsEnabled,
} from '../../src/notify/preference';

function memoryStorage(): KeyValueStorage & {values: Map<string, string>} {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
}

describe('browser notification preference', () => {
  it('is off by default and persists explicit boolean values', () => {
    const storage = memoryStorage();
    expect(readBrowserNotificationsEnabled(storage)).toBe(false);
    writeBrowserNotificationsEnabled(storage, true);
    expect(storage.values.get(browserNotificationsKey)).toBe('true');
    expect(readBrowserNotificationsEnabled(storage)).toBe(true);
    writeBrowserNotificationsEnabled(storage, false);
    expect(storage.values.get(browserNotificationsKey)).toBe('false');
    expect(readBrowserNotificationsEnabled(storage)).toBe(false);
  });

  it('treats foreign values as off', () => {
    const storage = memoryStorage();
    storage.values.set(browserNotificationsKey, 'yes');
    expect(readBrowserNotificationsEnabled(storage)).toBe(false);
  });

  it('catches read and write storage failures', () => {
    const storage: KeyValueStorage = {
      getItem() {
        throw new Error('blocked');
      },
      setItem() {
        throw new Error('full');
      },
      removeItem() {},
    };
    expect(readBrowserNotificationsEnabled(storage)).toBe(false);
    expect(() => writeBrowserNotificationsEnabled(storage, true)).not.toThrow();
  });
});
