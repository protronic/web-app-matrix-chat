import type {KeyValueStorage} from '../auth/session';

export const browserNotificationsKey = 'matrix-chat:browser-notifications';

/** Browser notifications are opt-in independently in each browser profile. */
export function readBrowserNotificationsEnabled(storage: KeyValueStorage): boolean {
  try {
    return storage.getItem(browserNotificationsKey) === 'true';
  } catch {
    return false;
  }
}

export function writeBrowserNotificationsEnabled(
  storage: KeyValueStorage,
  value: boolean,
): void {
  try {
    storage.setItem(browserNotificationsKey, value ? 'true' : 'false');
  } catch {
    // A blocked or full storage simply cannot retain the opt-in.
  }
}
