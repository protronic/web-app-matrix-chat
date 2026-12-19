import {createDeviceId, isDeviceId, type CryptoLike} from './pkce';
import type {KeyValueStorage} from './session';

/** Key of the remembered Matrix device ids, separate from the session. */
export const deviceIdsStorageKey = 'matrix-chat:devices';

const maximumEntries = 20;

type RememberedDevice = {
  ownerId: string;
  homeserverUrl: string;
  deviceId: string;
};

function pairKey(ownerId: string, homeserverUrl: string): string {
  return JSON.stringify([ownerId, homeserverUrl]);
}

function validEntry(value: unknown): RememberedDevice | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const entry = value as Record<string, unknown>;
  if (
    typeof entry.ownerId !== 'string' ||
    entry.ownerId === '' ||
    typeof entry.homeserverUrl !== 'string' ||
    entry.homeserverUrl === '' ||
    !isDeviceId(entry.deviceId)
  ) {
    return null;
  }
  return {
    ownerId: entry.ownerId,
    homeserverUrl: entry.homeserverUrl,
    deviceId: entry.deviceId,
  };
}

/** Reads valid entries, newest first. Storage errors are left to the caller. */
function readEntries(storage: KeyValueStorage): RememberedDevice[] {
  const raw = storage.getItem(deviceIdsStorageKey);
  if (!raw) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch {
    // Unreadable content is treated as empty and replaced on the next write.
    return [];
  }
  if (!Array.isArray(value)) return [];

  const entries: RememberedDevice[] = [];
  const seen = new Set<string>();
  for (const candidate of value) {
    const entry = validEntry(candidate);
    if (!entry) continue;
    const key = pairKey(entry.ownerId, entry.homeserverUrl);
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push(entry);
  }
  return entries;
}

/**
 * Returns the device id remembered for exactly this OpenCloud user and
 * homeserver, creating and remembering one when necessary. The id is an
 * identifier, not a secret; it deliberately survives removal of the session.
 * Storage failures only lose the reminder and never prevent sign-in.
 */
export function rememberedDeviceId(
  storage: KeyValueStorage,
  crypto: CryptoLike,
  ownerId: string,
  homeserverUrl: string,
): string {
  let entries: RememberedDevice[];
  try {
    entries = readEntries(storage);
  } catch {
    // A storage that cannot be read must not block the sign-in.
    return createDeviceId(crypto);
  }

  const existing = entries.find(
    (entry) => entry.ownerId === ownerId && entry.homeserverUrl === homeserverUrl,
  );
  const deviceId = existing?.deviceId ?? createDeviceId(crypto);
  const current: RememberedDevice = {ownerId, homeserverUrl, deviceId};
  const retained: RememberedDevice[] = [current];
  const seen = new Set([pairKey(ownerId, homeserverUrl)]);
  for (const entry of entries) {
    const key = pairKey(entry.ownerId, entry.homeserverUrl);
    if (seen.has(key)) continue;
    seen.add(key);
    retained.push(entry);
    if (retained.length === maximumEntries) break;
  }

  try {
    storage.setItem(deviceIdsStorageKey, JSON.stringify(retained));
  } catch {
    // A blocked or full storage simply cannot retain the id for next time.
  }
  return deviceId;
}
