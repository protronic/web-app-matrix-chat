import {describe, expect, it, vi} from 'vitest';
import {useLiveUnread} from '../../src/composables/useLiveUnread';
import type {ChatClient} from '../../src/matrix/client';
import {createStore} from '../../src/matrix/store';
import {emptyChatState, type ChatState} from '../../src/matrix/types';
import type {UnreadLink} from '../../src/notify/headerUnread';

const alpha = '!alpha:matrix.example.org';
const invite = '!invite:matrix.example.org';
const bob = '@bob:matrix.example.org';

function fakeClient(events: string[] = []) {
  const state = createStore<ChatState>({...emptyChatState, connection: 'loading'});
  const client = {
    state,
    stop: vi.fn(() => {
      events.push('stop');
      state.set({...emptyChatState, connection: 'stopped'});
    }),
  } as unknown as ChatClient;
  return {client, state};
}

function fakeUnread(events: string[] = []) {
  const source = {
    update: vi.fn(),
    release: vi.fn(() => events.push('release')),
  };
  const unread: UnreadLink = {
    registerLive: vi.fn(() => {
      events.push('register');
      return source;
    }),
    sessionChanged: vi.fn(),
  };
  return {unread, source};
}

describe('live unread client link', () => {
  it('registers before client start, reports every state and stops before release', () => {
    const events: string[] = [];
    const {unread, source} = fakeUnread(events);
    const {client, state} = fakeClient(events);
    const live = useLiveUnread(unread);

    expect(
      live.start(() => {
        events.push('factory');
        return client;
      }),
    ).toBe(client);
    expect(events.slice(0, 2)).toEqual(['register', 'factory']);
    expect(source.update).toHaveBeenLastCalledWith({rooms: [], invites: []});

    state.set({
      ...state.getSnapshot(),
      rooms: [
        {id: alpha, name: 'Alpha', lastMessage: null, lastActivity: 0, unreadCount: 2},
      ],
      invites: [
        {
          roomId: invite,
          roomName: 'Invite',
          isSpace: false,
          inviterId: bob,
          inviterName: 'Bob',
        },
      ],
    });
    expect(source.update).toHaveBeenLastCalledWith({
      rooms: state.getSnapshot().rooms,
      invites: state.getSnapshot().invites,
    });

    events.length = 0;
    live.stop(client);
    expect(client.stop).toHaveBeenCalledTimes(1);
    expect(events[0]).toBe('stop');
    expect(events.at(-1)).toBe('release');
    expect(source.release).toHaveBeenCalledTimes(1);

    live.stop(client);
    expect(source.release).toHaveBeenCalledTimes(1);
  });

  it('releases the registration when the client factory fails', () => {
    const {unread, source} = fakeUnread();
    const live = useLiveUnread(unread);
    const failure = new Error('start failed');

    expect(() =>
      live.start(() => {
        throw failure;
      }),
    ).toThrow(failure);
    expect(source.release).toHaveBeenCalledTimes(1);
  });

  it('leaves the client unchanged when no unread link is provided', () => {
    const {client} = fakeClient();
    const live = useLiveUnread(undefined);

    expect(live.start(() => client)).toBe(client);
    live.stop(client);
    expect(client.stop).toHaveBeenCalledTimes(1);
  });
});
