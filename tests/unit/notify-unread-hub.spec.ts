import {describe, expect, it, vi} from 'vitest';
import type {BackgroundSync, BackgroundSyncState} from '../../src/notify/backgroundSync';
import {createUnreadHub} from '../../src/notify/unreadHub';
import {createEmptySyncCountsState} from '../../src/notify/syncCounts';
import {createStore} from '../../src/matrix/store';
import type {ChatState} from '../../src/matrix/types';

function fakeBackground() {
  const store = createStore<BackgroundSyncState>({
    status: 'syncing',
    ready: false,
    total: 0,
    singleUnreadRoomId: null,
    counts: createEmptySyncCountsState(),
  });
  const instance: BackgroundSync = {
    state: store,
    stop: vi.fn(() => {
      const current = store.getSnapshot();
      if (current.status !== 'stopped') store.set({...current, status: 'stopped'});
    }),
  };
  return {
    instance,
    set(patch: Partial<BackgroundSyncState>): void {
      store.set({...store.getSnapshot(), ...patch});
    },
  };
}

function setup() {
  const backgrounds: ReturnType<typeof fakeBackground>[] = [];
  const startBackground = vi.fn(() => {
    const background = fakeBackground();
    backgrounds.push(background);
    return background.instance;
  });
  const hub = createUnreadHub({startBackground});
  return {hub, backgrounds, startBackground};
}

describe('unread hub background source', () => {
  it('starts once, publishes background numbers and refreshes with a fresh instance', () => {
    const {hub, backgrounds, startBackground} = setup();
    expect(startBackground).not.toHaveBeenCalled();
    hub.start();
    hub.start();
    expect(startBackground).toHaveBeenCalledTimes(1);
    expect(hub.state.getSnapshot()).toEqual({
      source: 'background',
      total: 0,
      singleUnreadRoomId: null,
    });

    backgrounds[0].set({ready: true, total: 4, singleUnreadRoomId: '!a:x'});
    expect(hub.state.getSnapshot()).toEqual({
      source: 'background',
      total: 4,
      singleUnreadRoomId: '!a:x',
    });

    hub.refresh();
    expect(startBackground).toHaveBeenCalledTimes(2);
    expect(backgrounds[0].instance.stop).toHaveBeenCalledTimes(1);
    expect(backgrounds[1]).toBeDefined();
    expect(hub.state.getSnapshot()).toEqual({
      source: 'background',
      total: 0,
      singleUnreadRoomId: null,
    });
  });

  it('uses source none and zero when there is no session', () => {
    const startBackground = vi.fn(() => null);
    const hub = createUnreadHub({startBackground});
    hub.start();
    expect(hub.state.getSnapshot()).toEqual({
      source: 'none',
      total: 0,
      singleUnreadRoomId: null,
    });
    hub.refresh();
    expect(startBackground).toHaveBeenCalledTimes(2);
  });

  it('clears the numbers and stops when the background reports signed-out', () => {
    const {hub, backgrounds, startBackground} = setup();
    hub.start();
    backgrounds[0].set({ready: true, total: 4, singleUnreadRoomId: '!a:x'});
    backgrounds[0].set({status: 'signed-out'});

    expect(hub.state.getSnapshot()).toEqual({
      source: 'none',
      total: 0,
      singleUnreadRoomId: null,
    });
    expect(backgrounds[0].instance.stop).toHaveBeenCalledTimes(1);

    hub.refresh();
    expect(startBackground).toHaveBeenCalledTimes(2);
    expect(hub.state.getSnapshot().source).toBe('background');
  });
});

describe('unread hub live sources', () => {
  it('switches from background to live and restarts after the last release', () => {
    const {hub, backgrounds, startBackground} = setup();
    hub.start();
    backgrounds[0].set({ready: true, total: 5, singleUnreadRoomId: '!old:x'});

    const live = hub.registerLive();
    expect(backgrounds[0].instance.stop).toHaveBeenCalledTimes(1);
    expect(hub.state.getSnapshot()).toEqual({
      source: 'live',
      total: 5,
      singleUnreadRoomId: '!old:x',
    });

    const chat: ChatState = {
      connection: 'ready',
      rooms: [
        {
          id: '!a:x',
          name: 'Alpha',
          lastMessage: null,
          lastActivity: 0,
          unreadCount: 2,
        },
      ],
      invites: [],
      timeline: null,
    };
    // ChatState fits the structural live interface without an adapter.
    live.update(chat);
    expect(hub.state.getSnapshot()).toEqual({
      source: 'live',
      total: 2,
      singleUnreadRoomId: '!a:x',
    });

    live.release();
    live.release();
    expect(startBackground).toHaveBeenCalledTimes(2);
    expect(backgrounds).toHaveLength(2);
    expect(hub.state.getSnapshot().source).toBe('background');
  });

  it('uses the latest report and falls back to the remaining source on release', () => {
    const {hub, startBackground} = setup();
    hub.start();
    const first = hub.registerLive();
    const second = hub.registerLive();
    expect(startBackground).toHaveBeenCalledTimes(1);

    first.update({rooms: [{id: '!a:x', unreadCount: 1}], invites: []});
    expect(hub.state.getSnapshot()).toMatchObject({total: 1, singleUnreadRoomId: '!a:x'});
    second.update({
      rooms: [{id: '!b:x', unreadCount: 2}],
      invites: [{roomId: '!invite:x'}],
    });
    expect(hub.state.getSnapshot()).toEqual({
      source: 'live',
      total: 3,
      singleUnreadRoomId: null,
    });

    second.release();
    second.release();
    expect(startBackground).toHaveBeenCalledTimes(1);
    expect(hub.state.getSnapshot()).toEqual({
      source: 'live',
      total: 1,
      singleUnreadRoomId: '!a:x',
    });

    first.release();
    expect(startBackground).toHaveBeenCalledTimes(2);
    expect(hub.state.getSnapshot().source).toBe('background');
  });

  it('keeps the last numbers when a remaining live source has not reported yet', () => {
    const {hub} = setup();
    hub.start();
    const reporting = hub.registerLive();
    const silent = hub.registerLive();
    reporting.update({rooms: [{id: '!a:x', unreadCount: 3}], invites: []});

    reporting.release();
    expect(hub.state.getSnapshot()).toEqual({
      source: 'live',
      total: 3,
      singleUnreadRoomId: '!a:x',
    });
    silent.update({rooms: [], invites: []});
    expect(hub.state.getSnapshot()).toMatchObject({total: 0, singleUnreadRoomId: null});
  });

  it('remembers registrations and reports while stopped and reuses them on start', () => {
    const {hub, startBackground} = setup();
    const live = hub.registerLive();
    live.update({rooms: [{id: '!a:x', unreadCount: 2}], invites: []});
    expect(hub.state.getSnapshot()).toEqual({
      source: 'none',
      total: 0,
      singleUnreadRoomId: null,
    });
    expect(startBackground).not.toHaveBeenCalled();

    hub.start();
    expect(startBackground).not.toHaveBeenCalled();
    expect(hub.state.getSnapshot()).toEqual({
      source: 'live',
      total: 2,
      singleUnreadRoomId: '!a:x',
    });

    hub.stop();
    live.update({rooms: [{id: '!b:x', unreadCount: 4}], invites: []});
    expect(hub.state.getSnapshot()).toEqual({
      source: 'none',
      total: 0,
      singleUnreadRoomId: null,
    });
    hub.start();
    expect(startBackground).not.toHaveBeenCalled();
    expect(hub.state.getSnapshot()).toEqual({
      source: 'live',
      total: 4,
      singleUnreadRoomId: '!b:x',
    });
  });

  it('uses the latest remaining report after a release while stopped', () => {
    const {hub, startBackground} = setup();
    const first = hub.registerLive();
    const second = hub.registerLive();
    first.update({rooms: [{id: '!a:x', unreadCount: 1}], invites: []});
    second.update({rooms: [{id: '!b:x', unreadCount: 2}], invites: []});

    hub.start();
    expect(hub.state.getSnapshot()).toEqual({
      source: 'live',
      total: 2,
      singleUnreadRoomId: '!b:x',
    });
    hub.stop();
    second.release();
    expect(startBackground).not.toHaveBeenCalled();
    expect(hub.state.getSnapshot()).toEqual({
      source: 'none',
      total: 0,
      singleUnreadRoomId: null,
    });

    hub.start();
    expect(startBackground).not.toHaveBeenCalled();
    expect(hub.state.getSnapshot()).toEqual({
      source: 'live',
      total: 1,
      singleUnreadRoomId: '!a:x',
    });
  });

  it('does not start background sync when the last live source is released while stopped', () => {
    const {hub, startBackground} = setup();
    hub.start();
    const live = hub.registerLive();
    live.update({rooms: [{id: '!a:x', unreadCount: 2}], invites: []});
    hub.stop();

    live.release();
    live.release();
    live.update({rooms: [{id: '!b:x', unreadCount: 9}], invites: []});
    expect(startBackground).toHaveBeenCalledTimes(1);
    expect(hub.state.getSnapshot()).toEqual({
      source: 'none',
      total: 0,
      singleUnreadRoomId: null,
    });

    hub.start();
    expect(startBackground).toHaveBeenCalledTimes(2);
    expect(hub.state.getSnapshot().source).toBe('background');
  });
});
