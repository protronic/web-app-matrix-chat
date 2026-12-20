import type {ChatClient} from '../matrix/client';
import {createStore, type ReadableStore} from '../matrix/store';
import {spaceRoomAlias, spaceRoomAliasName} from './alias';
import {spaceRoomDesired, type SpaceAssistantConfig} from './assistants';
import {readSpaceMembers, type SpaceDirectory, type SpaceMembers} from './members';
import {
  creationPlan,
  hasDesiredAssistants,
  isEmptyPlan,
  planReconcile,
} from './reconcile';

export type SpaceChatStatus =
  | 'loading'
  | 'unreachable'
  | 'no-room'
  | 'invited'
  | 'member'
  | 'no-access';

export type SpaceChatBusy = 'setup' | 'join' | null;
export type SpaceChatError = 'members' | 'setup' | 'join' | null;
export type SpaceChatReconcile =
  | 'idle'
  | 'running'
  | 'done'
  | 'members-unreadable'
  | 'partial';

export type SpaceChatState = {
  status: SpaceChatStatus;
  roomId: string | null;
  /** Whether the OpenCloud user may manage the space; null while unknown or unreadable. */
  canManage: boolean | null;
  busy: SpaceChatBusy;
  error: SpaceChatError;
  reconcile: SpaceChatReconcile;
};

export const emptySpaceChatState: SpaceChatState = Object.freeze({
  status: 'loading',
  roomId: null,
  canManage: null,
  busy: null,
  error: null,
  reconcile: 'idle',
});

export type SpaceChatOptions = {
  client: ChatClient;
  directory: SpaceDirectory;
  space: {id: string; name: string};
  own: {openCloudUserId: string; matrixUserId: string};
  /** Parsed optional assistant configuration; invalid values are omitted by parseChatConfig. */
  assistant?: SpaceAssistantConfig;
};

export type SpaceChat = {
  state: ReadableStore<SpaceChatState>;
  /** Creates the room if the current user may manage the space. */
  setUp(): Promise<void>;
  /** Re-resolves the room, retries an invitation or asks an unreachable client to reconnect. */
  retry(): Promise<void>;
  /** Invalidates all continuations and aborts directory requests. The client is owned by the caller. */
  stop(): void;
};

type QueueEntry = {
  ticket: number;
  run: (ticket: number) => Promise<void>;
  resolve: () => void;
};

function errorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null;
  const candidate = error as {errcode?: unknown; data?: {errcode?: unknown}};
  if (typeof candidate.errcode === 'string') return candidate.errcode;
  return typeof candidate.data?.errcode === 'string' ? candidate.data.errcode : null;
}

/**
 * Opens and maintains the one chat room belonging to a project space. All async
 * work is serialized: opening, creation and reconciliation never run in parallel.
 * A new explicit action invalidates older continuations; `stop` invalidates all.
 */
export function createSpaceChat(options: SpaceChatOptions): SpaceChat {
  const store = createStore<SpaceChatState>({...emptySpaceChatState});
  const queue: QueueEntry[] = [];
  let currentEntry: QueueEntry | null = null;
  let running = false;
  let openQueued = false;
  let stopped = false;
  let generation = 0;
  let directoryAbort: AbortController | null = null;
  let reconcileStarted = false;

  const active = (ticket: number): boolean => !stopped && ticket === generation;

  function patch(ticket: number, next: Partial<SpaceChatState>): void {
    if (!active(ticket)) return;
    store.set({...store.getSnapshot(), ...next});
  }

  function abortDirectory(): void {
    directoryAbort?.abort();
    directoryAbort = null;
  }

  async function readMembers(): Promise<SpaceMembers> {
    const controller = new AbortController();
    directoryAbort = controller;
    try {
      return await readSpaceMembers(options.directory, options.space.id, options.own, {
        signal: controller.signal,
        assistantUser: options.assistant?.assistantUser,
      });
    } finally {
      if (directoryAbort === controller) directoryAbort = null;
    }
  }

  function desiredRoom(members: SpaceMembers) {
    return spaceRoomDesired(
      options.space.name,
      members,
      options.own.matrixUserId,
      options.assistant,
    );
  }

  async function drain(): Promise<void> {
    if (running || stopped) return;
    running = true;
    try {
      while (!stopped) {
        const entry = queue.shift();
        if (entry) {
          currentEntry = entry;
          try {
            await entry.run(entry.ticket);
          } catch {
            // Every expected failure is represented in the public state. A stopped
            // client can also reject a call; it must not become an unhandled rejection.
          } finally {
            currentEntry = null;
            entry.resolve();
          }
          continue;
        }
        if (openQueued) {
          openQueued = false;
          await openOnce(generation);
          continue;
        }
        break;
      }
    } finally {
      running = false;
      if (stopped) {
        openQueued = false;
        for (const entry of queue.splice(0)) entry.resolve();
      } else if (queue.length > 0 || openQueued) {
        void drain();
      }
    }
  }

  function enqueue(run: (ticket: number) => Promise<void>, ticket: number): Promise<void> {
    if (stopped) return Promise.resolve();
    return new Promise<void>((resolve) => {
      queue.push({ticket, run, resolve});
      void drain();
    });
  }

  function scheduleOpen(): void {
    if (stopped) return;
    openQueued = true;
    void drain();
  }

  async function reconcileRoom(ticket: number, roomId: string): Promise<void> {
    patch(ticket, {reconcile: 'running'});
    let desired: SpaceMembers;
    try {
      desired = await readMembers();
    } catch {
      // Without a complete desired member list no write is safe. The joined room
      // remains selected and usable.
      patch(ticket, {canManage: null, reconcile: 'members-unreadable'});
      return;
    }
    if (!active(ticket)) return;
    patch(ticket, {canManage: desired.ownManager});

    const roomDesired = desiredRoom(desired);
    let actual;
    try {
      actual = await options.client.roomSnapshot(roomId, hasDesiredAssistants(roomDesired));
    } catch {
      patch(ticket, {reconcile: 'partial'});
      return;
    }
    if (!active(ticket)) return;
    if (!actual) {
      patch(ticket, {reconcile: 'partial'});
      return;
    }

    const plan = planReconcile(roomDesired, actual);
    if (isEmptyPlan(plan)) {
      patch(ticket, {reconcile: 'done'});
      return;
    }

    let failures = plan.incomplete ? 1 : 0;
    let assistantsReady = !plan.incomplete && plan.replyMode === null;
    if (plan.replyMode !== null) {
      if (!active(ticket)) return;
      try {
        await options.client.setReplyMode(roomId, plan.replyMode);
        assistantsReady = true;
      } catch {
        failures += 1;
      }
    }
    for (const userId of plan.invite) {
      if (!active(ticket)) return;
      try {
        await options.client.inviteMember(roomId, userId);
      } catch {
        failures += 1;
      }
    }
    if (assistantsReady) {
      for (const userId of plan.assistantInvite) {
        if (!active(ticket)) return;
        try {
          await options.client.inviteMember(roomId, userId);
        } catch {
          failures += 1;
        }
      }
    }
    for (const userId of plan.remove) {
      if (!active(ticket)) return;
      try {
        await options.client.removeMember(roomId, userId);
      } catch {
        failures += 1;
      }
    }
    if (Object.keys(plan.powerLevels).length > 0) {
      if (!active(ticket)) return;
      try {
        await options.client.setMemberLevels(roomId, plan.powerLevels);
      } catch {
        failures += 1;
      }
    }
    if (plan.name !== null) {
      if (!active(ticket)) return;
      try {
        await options.client.setRoomName(roomId, plan.name);
      } catch {
        failures += 1;
      }
    }
    patch(ticket, {reconcile: failures === 0 ? 'done' : 'partial'});
  }

  async function enterMember(
    ticket: number,
    roomId: string,
    allowReconcile: boolean,
  ): Promise<void> {
    if (!active(ticket)) return;
    const startReconcile = allowReconcile && !reconcileStarted;
    if (allowReconcile) reconcileStarted = true;
    const markCreatedDone = !allowReconcile && !reconcileStarted;
    if (markCreatedDone) reconcileStarted = true;

    options.client.selectRoom(roomId);
    patch(ticket, {
      status: 'member',
      roomId,
      busy: null,
      error: null,
      ...(markCreatedDone ? {reconcile: 'done' as const} : {}),
    });
    if (startReconcile) await reconcileRoom(ticket, roomId);
  }

  async function openNoRoom(ticket: number): Promise<void> {
    options.client.selectRoom(null);
    patch(ticket, {
      status: 'no-room',
      roomId: null,
      canManage: null,
      busy: null,
      error: null,
    });
    try {
      const members = await readMembers();
      patch(ticket, {canManage: members.ownManager, error: null});
    } catch {
      // In particular, setUp must not use an incomplete or stale member list.
      patch(ticket, {canManage: null, error: 'members'});
    }
  }

  async function openOnce(ticket: number): Promise<void> {
    if (!active(ticket)) return;
    const connection = options.client.state.getSnapshot().connection;
    if (connection === 'unreachable') {
      patch(ticket, {status: 'unreachable', roomId: null, busy: null, error: null});
      return;
    }
    if (connection !== 'ready') {
      patch(ticket, {status: 'loading', roomId: null, busy: null, error: null});
      return;
    }

    const alias = spaceRoomAlias(options.space.id, options.own.matrixUserId);
    if (alias === null) {
      patch(ticket, {status: 'no-access', roomId: null, canManage: null, busy: null});
      return;
    }

    patch(ticket, {status: 'loading', roomId: null, busy: null, error: null});
    let roomId: string | null;
    try {
      roomId = await options.client.resolveAlias(alias);
    } catch {
      patch(ticket, {status: 'unreachable', roomId: null, busy: null, error: null});
      return;
    }
    if (!active(ticket)) return;
    if (options.client.state.getSnapshot().connection !== 'ready') return;
    if (roomId === null) {
      await openNoRoom(ticket);
      return;
    }

    const membership = options.client.ownMembership(roomId);
    if (membership === 'join') {
      await enterMember(ticket, roomId, true);
      return;
    }
    if (membership !== 'invite') {
      options.client.selectRoom(null);
      patch(ticket, {
        status: 'no-access',
        roomId,
        canManage: null,
        busy: null,
        error: null,
      });
      return;
    }

    options.client.selectRoom(null);
    patch(ticket, {
      status: 'invited',
      roomId,
      canManage: null,
      busy: 'join',
      error: null,
    });
    const accepted = await options.client.acceptInvite(roomId);
    if (!active(ticket)) return;
    if (!accepted || options.client.ownMembership(roomId) !== 'join') {
      patch(ticket, {status: 'invited', busy: null, error: 'join'});
      return;
    }
    await enterMember(ticket, roomId, true);
  }

  let previousConnection = options.client.state.getSnapshot().connection;
  const unsubscribe = options.client.state.subscribe((state) => {
    if (stopped || state.connection === previousConnection) return;
    previousConnection = state.connection;
    if (state.connection === 'ready' || state.connection === 'unreachable') scheduleOpen();
  });
  scheduleOpen();

  return {
    state: store,

    setUp() {
      const snapshot = store.getSnapshot();
      const aliasName = spaceRoomAliasName(options.space.id);
      if (
        stopped ||
        snapshot.status !== 'no-room' ||
        snapshot.canManage !== true ||
        snapshot.busy !== null ||
        aliasName === null
      ) {
        return Promise.resolve();
      }

      const ticket = ++generation;
      abortDirectory();
      patch(ticket, {busy: 'setup', error: null});
      return enqueue(async (current) => {
        let desired: SpaceMembers;
        try {
          desired = await readMembers();
        } catch {
          patch(current, {busy: null, canManage: null, error: 'members'});
          return;
        }
        if (!active(current)) return;
        patch(current, {canManage: desired.ownManager});
        if (!desired.ownManager) {
          patch(current, {busy: null, error: null});
          return;
        }
        if (options.client.state.getSnapshot().connection !== 'ready') {
          patch(current, {status: 'unreachable', busy: null, error: null});
          scheduleOpen();
          return;
        }

        const creation = creationPlan(desiredRoom(desired), options.own.matrixUserId);
        try {
          const roomId = await options.client.createSpaceRoom({
            aliasName,
            name: options.space.name,
            invite: creation.invite,
            moderators: creation.moderators,
            replyMode: creation.replyMode,
          });
          if (!active(current)) return;
          await enterMember(current, roomId, false);
        } catch (error) {
          if (!active(current)) return;
          if (errorCode(error) === 'M_ROOM_IN_USE') {
            // Another member won the creation race. Its room is now authoritative.
            patch(current, {busy: null, error: null});
            scheduleOpen();
            return;
          }
          patch(current, {status: 'no-room', busy: null, error: 'setup'});
        }
      }, ticket);
    },

    retry() {
      if (stopped || store.getSnapshot().busy !== null) return Promise.resolve();
      const ticket = ++generation;
      abortDirectory();
      patch(ticket, {error: null});
      return enqueue(async (current) => {
        if (options.client.state.getSnapshot().connection === 'unreachable') {
          options.client.reconnect();
        }
        await openOnce(current);
      }, ticket);
    },

    stop() {
      if (stopped) return;
      stopped = true;
      generation += 1;
      abortDirectory();
      unsubscribe();
      openQueued = false;
      currentEntry?.resolve();
      for (const entry of queue.splice(0)) entry.resolve();
    },
  };
}
