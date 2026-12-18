const validSpaceUuid = /^[0-9a-zA-Z-]+$/;

/**
 * Extracts the space UUID from an OpenCloud resource id. Resource ids can carry
 * an opaque item id after `!`; that suffix is not part of the space UUID.
 */
export function spaceUuid(spaceId: string): string | null {
  const separator = spaceId.indexOf('$');
  if (separator === -1) return null;

  const opaqueStart = spaceId.indexOf('!');
  if (opaqueStart !== -1 && opaqueStart < separator) return null;

  const uuid = spaceId.slice(separator + 1, opaqueStart === -1 ? undefined : opaqueStart);
  return validSpaceUuid.test(uuid) ? uuid.toLowerCase() : null;
}

/** Returns the localpart to use as `room_alias_name` when creating the room. */
export function spaceRoomAliasName(spaceId: string): string | null {
  const uuid = spaceUuid(spaceId);
  return uuid === null ? null : `oc-space-${uuid}`;
}

/** Returns the complete canonical alias on the server of the signed-in user. */
export function spaceRoomAlias(spaceId: string, ownUserId: string): string | null {
  const name = spaceRoomAliasName(spaceId);
  if (name === null) return null;

  // Keep this validation and the server-name extraction in sync with
  // directUserId in src/matrix/direct.ts.
  const separator = ownUserId.indexOf(':');
  if (!ownUserId.startsWith('@') || separator <= 1 || separator === ownUserId.length - 1) {
    return null;
  }
  return `#${name}:${ownUserId.slice(separator + 1)}`;
}
