/**
 * The only module that imports matrix-js-sdk at run time. It is loaded with
 * `import()` when the chat starts, so the SDK lives in a chunk of its own and
 * not in the code OpenCloud loads with every page.
 *
 * The import goes to `lib/matrix.js`, not to the browser entry of the package:
 * that one registers itself globally, fails if a second copy is loaded on the
 * page and sets up an IndexedDB store for encryption keys.
 */
import type {RoomMessageEventContent} from 'matrix-js-sdk/lib/@types/events.js';
import type {ISendEventResponse, MatrixClient} from 'matrix-js-sdk/lib/matrix.js';
import {type Logger, logger} from 'matrix-js-sdk/lib/logger.js';

export {
  ClientEvent,
  createClient,
  EventStatus,
  HttpApiEvent,
  MatrixEventEvent,
  MemoryStore,
  NotificationCountType,
  Preset,
  RoomEvent,
  RoomMemberEvent,
  RoomNameType,
  RoomStateEvent,
  SyncState,
} from 'matrix-js-sdk/lib/matrix.js';

/**
 * Sends a room message with extension fields that the SDK's content union does
 * not declare. The type assertion stays at this SDK boundary.
 */
export function sendRoomMessage(
  client: MatrixClient,
  roomId: string,
  content: object,
): Promise<ISendEventResponse> {
  return client.sendMessage(roomId, content as RoomMessageEventContent);
}

const drop = (): void => {};

// Parts of the SDK write to the console through this global logger (loglevel)
// instead of the one of the client, among other things addresses and answers
// of requests. Nothing of that belongs in the console of OpenCloud. Loggers
// derived from it take over the method factory. Not persisted: the level would
// otherwise land in `localStorage`.
const globalLogger = logger as unknown as {
  methodFactory: () => () => void;
  setLevel(level: 'silent', persist: boolean): void;
};
globalLogger.methodFactory = () => drop;
globalLogger.setLevel('silent', false);

/** Logger for the client itself: the state of the app reports what matters. */
export const silentLogger: Logger = {
  trace: drop,
  debug: drop,
  info: drop,
  warn: drop,
  error: drop,
  getChild: () => silentLogger,
};
