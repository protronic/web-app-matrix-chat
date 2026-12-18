const validLocalpart = /^[a-z0-9._=\-/+]+$/;
const encoder = new TextEncoder();

/**
 * Builds the Matrix address that Tuwunel derives from an OpenCloud username.
 * Tuwunel lowercases claim candidates with the full Unicode mapping, then
 * validates them strictly; it does not replace punctuation or whitespace.
 * Invalid candidates can fall back to another claim or an identity-derived
 * name, which can not be predicted from `username`, so this returns null.
 */
export function directUserId(username: string, ownUserId: string): string | null {
  const separator = ownUserId.indexOf(':');
  if (!ownUserId.startsWith('@') || separator <= 1 || separator === ownUserId.length - 1) {
    return null;
  }

  const local = username.toLowerCase();
  if (!validLocalpart.test(local)) return null;

  const userId = `@${local}:${ownUserId.slice(separator + 1)}`;
  // Matrix limits the complete user id, including `@` and `:`, to 255 bytes.
  return encoder.encode(userId).length <= 255 ? userId : null;
}

/** Best-effort localpart for a display-name fallback, without the leading `@`. */
export function localpart(userId: string): string {
  const start = userId.startsWith('@') ? 1 : 0;
  const separator = userId.indexOf(':', start);
  return userId.slice(start, separator === -1 ? undefined : separator);
}

export type DirectMembership = {
  own: string | null;
  peer: string | null;
};

/**
 * Finds the first usable room listed for `userId` in `m.direct`. Array order is
 * significant: when several rooms match, the first one wins consistently.
 */
export function findDirectRoom(
  direct: Record<string, string[]>,
  userId: string,
  membership: (roomId: string) => DirectMembership,
): string | null {
  const roomIds = direct[userId];
  if (!Array.isArray(roomIds)) return null;

  for (const roomId of roomIds) {
    if (typeof roomId !== 'string') continue;
    const current = membership(roomId);
    if (current.own === 'join' && (current.peer === 'join' || current.peer === 'invite')) {
      return roomId;
    }
  }
  return null;
}
