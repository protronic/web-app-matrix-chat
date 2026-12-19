import {toValue, type MaybeRefOrGetter} from 'vue';
import type {ChatClient} from '../matrix/client';
import type {LiveSource, UnreadLink} from '../notify/headerUnread';

type ActiveLiveSource = {
  source: LiveSource;
  unsubscribe: () => void;
};

/**
 * Connects one component's client to the tab-wide unread hub. The caller stops
 * an earlier client with `stop` before starting its replacement.
 */
export function useLiveUnread(unread: MaybeRefOrGetter<UnreadLink | undefined>) {
  let active: ActiveLiveSource | null = null;

  function release(): void {
    const current = active;
    active = null;
    if (!current) return;
    current.unsubscribe();
    current.source.release();
  }

  /** Registers before the factory starts the client, so the hub aborts background sync first. */
  function start<T extends ChatClient>(factory: () => T): T {
    release();
    const source = toValue(unread)?.registerLive();
    let client: T;
    try {
      client = factory();
    } catch (error) {
      source?.release();
      throw error;
    }
    if (!source) return client;

    const unsubscribe = client.state.subscribe((snapshot) => {
      source.update({rooms: snapshot.rooms, invites: snapshot.invites});
    });
    active = {source, unsubscribe};
    // Include changes which happened synchronously inside the factory.
    const snapshot = client.state.getSnapshot();
    source.update({rooms: snapshot.rooms, invites: snapshot.invites});
    return client;
  }

  /** Stops the SDK client first; only then may the hub start background sync again. */
  function stop(client: ChatClient | null | undefined): void {
    client?.stop();
    release();
  }

  return {start, stop};
}
