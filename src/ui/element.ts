/**
 * Addresses of Element Web, the complete client. `elementWebUrl` is the checked
 * base address from the configuration, without a trailing slash (`src/config.ts`).
 */

/** Element Web itself: the place for threads, calls, settings and new rooms. */
export function elementHomeUrl(elementWebUrl: string): string {
  return `${elementWebUrl}/`;
}

/**
 * A room in Element Web: `<base>/#/room/<room id>`, as Element builds its own
 * links (`ElementPermalinkConstructor.forRoom`). Element puts the room id there
 * as it is; only what would end the route or the address is encoded.
 */
export function elementRoomUrl(elementWebUrl: string, roomId: string): string {
  const id = encodeURI(roomId).replace(/[?#/]/g, (char) => encodeURIComponent(char));
  return `${elementWebUrl}/#/room/${id}`;
}
