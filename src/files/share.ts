import type {ChatClient} from '../matrix/client';
import {createStore, type ReadableStore} from '../matrix/store';
import type {ChatState} from '../matrix/types';
import {spaceRoomAlias} from '../space/alias';
import {referenceFromResource, type ResourceLike} from './permalink';
import type {FileReference} from './reference';

/** Narrow shape of the space the host passes to a file action. */
export type ShareSpaceLike = {id?: string; name?: string; driveType?: string};
/** Narrow shape of a selected resource (superset of ResourceLike from permalink.ts, all optional/unknown-tolerant). */
export type ShareResourceLike = {
  id?: string;
  name?: string;
  isFolder?: boolean;
  privateLink?: string;
  driveType?: string;
  [key: string]: unknown;
};

export type ShareActionContext = {
  space?: ShareSpaceLike | null;
  resources?: ShareResourceLike[] | null;
  /** An OpenCloud user is signed in. */
  hasUser: boolean;
  /** The app configuration is valid (parseChatConfig(...).ok). */
  configOk: boolean;
  /** OpenCloud runs embedded (configStore.options.embed?.enabled). */
  embedded: boolean;
  /** Base address of OpenCloud Web, for building the references. */
  baseUrl: string;
};

/** References of the selected resources, in selection order; invalid ones are dropped. */
export function shareReferences(
  baseUrl: string,
  resources: readonly ShareResourceLike[],
): FileReference[] {
  const references: FileReference[] = [];
  if (!Array.isArray(resources)) return references;

  for (const resource of resources) {
    try {
      // referenceFromResource performs all runtime checks. The assertion only
      // bridges the deliberately optional host shape to its required input type.
      const reference = referenceFromResource(baseUrl, resource as ResourceLike);
      if (reference !== null) references.push(reference);
    } catch {
      // Host objects are untrusted, including their properties and getters.
    }
  }
  return references;
}

/** Whether "Share in chat" is offered for this selection. */
export function shareActionVisible(context: ShareActionContext): boolean {
  try {
    if (!context.hasUser || !context.configOk || context.embedded) return false;
    const resources = context.resources;
    if (!Array.isArray(resources) || resources.length === 0) return false;

    const space = context.space;
    if (space !== null && space !== undefined) {
      if (typeof space !== 'object' || Array.isArray(space)) return false;
      // This is isPublicSpaceResource(space) from OpenCloud Web 9.0.0.
      if (space.driveType === 'public') return false;
    }

    for (const resource of resources) {
      if (typeof resource !== 'object' || resource === null || Array.isArray(resource)) {
        return false;
      }
      // OpenCloud uses an own `ddate` property, regardless of its value, for trash.
      if (Object.hasOwn(resource, 'ddate')) return false;
      // isProjectSpaceResource checks driveType, not whether the item is a file.
      if (resource.driveType === 'project') return false;
      // AppBar.vue optionally supplies `space`, although FileActionOptions types it
      // as required, and the upstream public-space helper optional-chains it. A
      // missing space therefore does not hide the action by itself. If the host
      // omitted that context, an explicitly public resource still fails closed.
      if ((space === null || space === undefined) && resource.driveType === 'public') {
        return false;
      }
    }

    // Unlike the single-selection upstream action, batch actions are allowed.
    // Every item must be eligible and produce a reference; none may be dropped.
    return shareReferences(context.baseUrl, resources).length === resources.length;
  } catch {
    return false;
  }
}

export type ShareSpace = {id: string; name: string; driveType: string};

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** Space as the dialog gets it; null if the host gave none usable. */
export function shareSpace(space: ShareSpaceLike | null | undefined): ShareSpace | null {
  try {
    if (typeof space !== 'object' || space === null || Array.isArray(space)) return null;
    if (!nonEmpty(space.id) || !nonEmpty(space.name) || !nonEmpty(space.driveType)) return null;
    return {id: space.id, name: space.name, driveType: space.driveType};
  } catch {
    return null;
  }
}

export type ShareStatus =
  | 'loading'
  | 'unreachable'
  | 'no-rooms'
  | 'choosing'
  | 'sending'
  | 'failed'
  | 'sent';

export type ShareState = {
  status: ShareStatus;
  /** The chosen target; null while nothing is chosen. */
  targetRoomId: string | null;
  /** Room of the project space if it exists and the user is joined; null otherwise. */
  spaceRoomId: string | null;
  /** How many references the homeserver has accepted so far. */
  sentCount: number;
  total: number;
};

export const emptyShareState: ShareState = Object.freeze({
  status: 'loading',
  targetRoomId: null,
  spaceRoomId: null,
  sentCount: 0,
  total: 0,
});

export type ShareOptions = {
  client: ChatClient;
  references: readonly FileReference[];
  space: ShareSpace | null;
  /** Matrix user id of the signed-in user (for the alias server name). */
  ownUserId: string;
};

export type Share = {
  state: ReadableStore<ShareState>;
  /** Chooses exactly one target; ignored unless it is a joined room of state.rooms and status is 'choosing' or 'failed'. */
  selectTarget(roomId: string): void;
  /** Sends one message per reference, in order; the optional text goes with the first. */
  send(text?: string): Promise<void>;
  /** After 'failed': sends only the references that are still missing (the text only if the first one is still missing). */
  retry(): Promise<void>;
  /** Invalidates all continuations and unsubscribes. The client is owned by the caller. */
  stop(): void;
};

type SendOperation = {ticket: number; cancelled: boolean};

function optionalText(text: string | undefined): string | undefined {
  return typeof text === 'string' && text.trim() !== '' ? text : undefined;
}

/**
 * Coordinates target selection and sequential file sharing. Alias resolution is
 * attempted once. Each new send invalidates older continuations, and `stop`
 * invalidates all of them without taking ownership of the client.
 */
export function createShare(options: ShareOptions): Share {
  const references = [...options.references];
  const store = createStore<ShareState>({...emptyShareState, total: references.length});
  let stopped = false;
  let generation = 0;
  let loaded = options.client.state.getSnapshot().connection === 'ready';
  let resolutionStarted = false;
  let resolutionPending = false;
  let resolvedSpaceRoomId: string | null = null;
  let userSelected = false;
  let lastText: string | undefined;
  let operation: SendOperation | null = null;

  const active = (ticket: number): boolean => !stopped && ticket === generation;

  function patch(ticket: number, next: Partial<ShareState>): void {
    if (!active(ticket)) return;
    store.set({...store.getSnapshot(), ...next});
  }

  function hasRoom(state: ChatState, roomId: string): boolean {
    return state.rooms.some((room) => room.id === roomId);
  }

  function joinedSpaceRoom(state: ChatState): string | null {
    const roomId = resolvedSpaceRoomId;
    if (roomId === null || !hasRoom(state, roomId)) return null;
    try {
      return options.client.ownMembership(roomId) === 'join' ? roomId : null;
    } catch {
      return null;
    }
  }

  function derivedStatus(state: ChatState, current: ShareState): ShareStatus {
    // Sending, a failed batch and the terminal sent state are not overwritten by
    // later sync updates. Room validity is still reconciled by `refresh`.
    if (
      current.status === 'sending' ||
      current.status === 'failed' ||
      current.status === 'sent'
    ) {
      return current.status;
    }
    if (!loaded) return state.connection === 'unreachable' ? 'unreachable' : 'loading';
    if (state.connection === 'unreachable' && state.rooms.length === 0) return 'unreachable';
    // Do not let the preselection jump after the dialog has appeared.
    if (resolutionPending) return 'loading';
    if (state.connection !== 'ready' && state.rooms.length === 0) return 'loading';
    return state.rooms.length === 0 ? 'no-rooms' : 'choosing';
  }

  function refresh(ticket = generation): void {
    if (!active(ticket)) return;
    const chat = options.client.state.getSnapshot();
    const current = store.getSnapshot();
    const spaceRoomId = joinedSpaceRoom(chat);
    let targetRoomId = current.targetRoomId;

    if (targetRoomId !== null && !hasRoom(chat, targetRoomId)) targetRoomId = null;
    // A resolved project room is a target only while our membership is still join.
    if (targetRoomId !== null && targetRoomId === current.spaceRoomId && spaceRoomId === null) {
      targetRoomId = null;
    }
    if (!userSelected && spaceRoomId !== null && targetRoomId === null) {
      targetRoomId = spaceRoomId;
    }

    let status = derivedStatus(chat, current);
    if (current.status === 'sending' && current.targetRoomId !== null && targetRoomId === null) {
      // Finish accounting for the request already in flight, but do not start a
      // subsequent reference in a room which the user has left.
      status = 'failed';
      if (operation?.ticket === ticket) operation.cancelled = true;
    }

    if (
      status !== current.status ||
      targetRoomId !== current.targetRoomId ||
      spaceRoomId !== current.spaceRoomId
    ) {
      store.set({...current, status, targetRoomId, spaceRoomId});
    }
  }

  async function resolveSpace(ticket: number, alias: string): Promise<void> {
    try {
      const roomId = await options.client.resolveAlias(alias);
      if (!active(ticket)) return;
      resolvedSpaceRoomId = typeof roomId === 'string' && roomId !== '' ? roomId : null;
    } catch {
      // Alias resolution is only a preselection hint. Failure never blocks choosing.
      if (!active(ticket)) return;
      resolvedSpaceRoomId = null;
    } finally {
      if (active(ticket)) {
        resolutionPending = false;
        refresh(ticket);
      }
    }
  }

  function startResolution(): void {
    if (stopped || resolutionStarted) return;
    resolutionStarted = true;
    if (options.space?.driveType !== 'project') return;

    let alias: string | null;
    try {
      alias = spaceRoomAlias(options.space.id, options.ownUserId);
    } catch {
      return;
    }
    if (alias === null) return;

    resolutionPending = true;
    const ticket = ++generation;
    // The continuation handles rejections itself; this last guard also keeps an
    // unexpected host/store failure from becoming an unhandled rejection.
    void resolveSpace(ticket, alias).catch(() => {
      if (active(ticket)) resolutionPending = false;
    });
  }

  function observe(state: ChatState): void {
    if (stopped) return;
    if (state.connection === 'ready') {
      loaded = true;
      startResolution();
    }
    refresh();
  }

  const unsubscribe = options.client.state.subscribe(observe);
  observe(options.client.state.getSnapshot());

  async function runSend(current: SendOperation, roomId: string, startIndex: number): Promise<void> {
    try {
      for (let index = startIndex; index < references.length; index += 1) {
        if (!active(current.ticket) || current.cancelled) return;
        try {
          await options.client.sendFileReference(
            roomId,
            references[index],
            index === 0 ? lastText : undefined,
          );
        } catch {
          patch(current.ticket, {status: 'failed'});
          return;
        }
        if (!active(current.ticket)) return;

        const sentCount = index + 1;
        const complete = sentCount === references.length && !current.cancelled;
        // Count a request which succeeded while its room was being left, but do
        // not continue with another reference after that cancellation.
        patch(current.ticket, {sentCount, ...(complete ? {status: 'sent' as const} : {})});
        if (current.cancelled) return;
      }
    } catch {
      patch(current.ticket, {status: 'failed'});
    } finally {
      if (operation === current) operation = null;
    }
  }

  function startSend(retry: boolean, text?: string): Promise<void> {
    if (stopped || operation !== null) return Promise.resolve();
    const current = store.getSnapshot();
    if (retry ? current.status !== 'failed' : current.status !== 'choosing') {
      return Promise.resolve();
    }
    if (current.targetRoomId === null || references.length === 0) return Promise.resolve();

    const startIndex = retry ? current.sentCount : 0;
    if (startIndex < 0 || startIndex >= references.length) return Promise.resolve();
    const roomId = current.targetRoomId;
    const ticket = ++generation;
    const nextOperation = {ticket, cancelled: false};
    operation = nextOperation;
    if (!retry) lastText = optionalText(text);
    patch(ticket, {status: 'sending', ...(retry ? {} : {sentCount: 0})});

    // Sending is deliberately total from the caller's perspective: expected
    // client failures are represented by `failed`, never by a rejected promise.
    return runSend(nextOperation, roomId, startIndex).catch(() => {});
  }

  return {
    state: store,

    selectTarget(roomId) {
      if (stopped) return;
      const current = store.getSnapshot();
      if (current.status !== 'choosing' && current.status !== 'failed') return;
      if (!hasRoom(options.client.state.getSnapshot(), roomId)) return;
      userSelected = true;
      // Invalidate a stale continuation before exposing the new explicit choice.
      const ticket = ++generation;
      patch(ticket, {targetRoomId: roomId});
    },

    send(text) {
      return startSend(false, text);
    },

    retry() {
      return startSend(true);
    },

    stop() {
      if (stopped) return;
      stopped = true;
      generation += 1;
      if (operation !== null) operation.cancelled = true;
      unsubscribe();
    },
  };
}
