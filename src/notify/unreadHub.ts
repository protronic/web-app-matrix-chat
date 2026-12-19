import {createStore, type ReadableStore} from '../matrix/store';
import type {BackgroundSync, BackgroundSyncState} from './backgroundSync';
import {summarizeCounts, type CountSummary} from './syncCounts';

export type UnreadSource = 'none' | 'background' | 'live';

export type UnreadHubState = {
  total: number;
  singleUnreadRoomId: string | null;
  source: UnreadSource;
};

/** Structural minimum of `RoomSummary`; `ChatState` can be passed directly. */
export type LiveRoom = {
  id: string;
  unreadCount: number;
};

/** Structural minimum of `Invite`; `ChatState` can be passed directly. */
export type LiveInvite = {
  roomId: string;
};

export type LiveUnreadUpdate = {
  rooms: Iterable<LiveRoom>;
  invites: Iterable<LiveInvite>;
};

export type LiveSource = {
  /** While enabled, the latest report supplies the numbers; reports while stopped are remembered. */
  update(update: LiveUnreadUpdate): void;
  /** Idempotent. Only an enabled hub starts background sync after the last release. */
  release(): void;
};

export type UnreadHubOptions = {
  /** Returns null when there is no session. Called afresh after the last live release. */
  startBackground: () => BackgroundSync | null;
};

export type UnreadHub = {
  state: ReadableStore<UnreadHubState>;
  /** Keeps the registration while stopped; registration does not enable the hub. */
  registerLive(): LiveSource;
  /** Enables the hub and starts background sync when no live source exists. */
  start(): void;
  /** Restarts background sync, for example after a new sign-in. */
  refresh(): void;
  /** Stops background sync and clears counts; live registrations and reports survive. */
  stop(): void;
};

type LiveRecord = {
  active: boolean;
  summary: CountSummary | null;
  sequence: number;
};

type BackgroundRecord = {
  instance: BackgroundSync;
  unsubscribe: () => void;
};

function inviteCount(invites: Iterable<LiveInvite>): number {
  const roomIds = new Set<string>();
  for (const invite of invites) {
    if (invite && typeof invite.roomId === 'string' && invite.roomId !== '') {
      roomIds.add(invite.roomId);
    }
  }
  return roomIds.size;
}

/**
 * One shared unread source per browser tab. Create one hub and pass it to the
 * view, sidebar and share dialog; this module intentionally creates no singleton.
 */
export function createUnreadHub(options: UnreadHubOptions): UnreadHub {
  const store = createStore<UnreadHubState>({
    total: 0,
    singleUnreadRoomId: null,
    source: 'none',
  });
  const liveSources = new Set<LiveRecord>();
  let background: BackgroundRecord | null = null;
  let lastReporter: LiveRecord | null = null;
  let sequence = 0;
  let enabled = false;

  function publish(source: UnreadSource, summary?: CountSummary): void {
    const previous = store.getSnapshot();
    const next = summary ?? {
      total: previous.total,
      singleUnreadRoomId: previous.singleUnreadRoomId,
    };
    if (
      previous.source === source &&
      previous.total === next.total &&
      previous.singleUnreadRoomId === next.singleUnreadRoomId
    ) {
      return;
    }
    store.set({source, total: next.total, singleUnreadRoomId: next.singleUnreadRoomId});
  }

  function publishEmpty(source: UnreadSource): void {
    publish(source, {total: 0, singleUnreadRoomId: null});
  }

  function stopBackground(): void {
    const current = background;
    background = null;
    if (!current) return;
    current.unsubscribe();
    current.instance.stop();
  }

  function onBackground(record: BackgroundRecord, snapshot: BackgroundSyncState): void {
    if (background !== record || !enabled || liveSources.size > 0) return;
    if (snapshot.status === 'signed-out' || snapshot.status === 'stopped') {
      stopBackground();
      publishEmpty('none');
      return;
    }
    publish('background', {
      total: snapshot.total,
      singleUnreadRoomId: snapshot.singleUnreadRoomId,
    });
  }

  function launchBackground(): void {
    stopBackground();
    if (!enabled || liveSources.size > 0) return;
    let instance: BackgroundSync | null;
    try {
      instance = options.startBackground();
    } catch {
      instance = null;
    }
    if (!instance) {
      publishEmpty('none');
      return;
    }

    const record: BackgroundRecord = {instance, unsubscribe: () => {}};
    background = record;
    try {
      record.unsubscribe = instance.state.subscribe((snapshot) => onBackground(record, snapshot));
      onBackground(record, instance.state.getSnapshot());
    } catch {
      stopBackground();
      publishEmpty('none');
    }
  }

  function releaseLive(record: LiveRecord): void {
    if (!record.active) return;
    record.active = false;
    if (!liveSources.delete(record)) return;

    if (liveSources.size === 0) {
      lastReporter = null;
      if (enabled) launchBackground();
      return;
    }
    if (lastReporter !== record) return;

    // Fall back to the most recently reporting remaining source, if it has one.
    lastReporter = null;
    let latest: LiveRecord | null = null;
    for (const candidate of liveSources) {
      if (candidate.summary && (!latest || candidate.sequence > latest.sequence)) {
        latest = candidate;
      }
    }
    lastReporter = latest;
    if (enabled && latest?.summary) publish('live', latest.summary);
    // Without a remaining report, keep the last numbers instead of jumping to 0.
  }

  function start(): void {
    if (enabled) return;
    enabled = true;
    if (liveSources.size > 0) publish('live', lastReporter?.summary ?? undefined);
    else launchBackground();
  }

  function refresh(): void {
    if (!enabled) {
      start();
      return;
    }
    if (liveSources.size > 0) {
      if (lastReporter?.summary) publish('live', lastReporter.summary);
      return;
    }
    launchBackground();
  }

  function stop(): void {
    enabled = false;
    stopBackground();
    publishEmpty('none');
  }

  return {
    state: store,

    registerLive(): LiveSource {
      const record: LiveRecord = {active: true, summary: null, sequence: 0};
      liveSources.add(record);
      if (enabled && liveSources.size === 1) {
        stopBackground();
        // Until this source reports, retain the background/live numbers.
        publish('live');
      }
      return {
        update(update): void {
          if (!record.active || !liveSources.has(record) || !update) return;
          try {
            const summary = summarizeCounts(update.rooms, inviteCount(update.invites));
            record.summary = summary;
            record.sequence = ++sequence;
            lastReporter = record;
            if (enabled) publish('live', summary);
          } catch {
            // A malformed live snapshot must not break the other sources.
          }
        },
        release(): void {
          releaseLive(record);
        },
      };
    },

    start,
    refresh,
    stop,
  };
}
