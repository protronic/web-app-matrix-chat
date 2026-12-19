import {describe, expect, it} from 'vitest';
import {
  applySync,
  createEmptySyncCountsState,
  summarizeCounts,
  summarizeSyncCounts,
  type SyncCountsState,
} from '../../src/notify/syncCounts';

const alice = '@alice:matrix.example.org';
const bob = '@bob:matrix.example.org';

function member(
  userId: string,
  displayname: string,
  membership = 'join',
  sender = userId,
): Record<string, unknown> {
  return {
    type: 'm.room.member',
    sender,
    state_key: userId,
    content: {membership, displayname},
  };
}

function roomName(name: string): Record<string, unknown> {
  return {type: 'm.room.name', sender: bob, state_key: '', content: {name}};
}

function create(space = false): Record<string, unknown> {
  return {
    type: 'm.room.create',
    sender: bob,
    state_key: '',
    content: space ? {type: 'm.space'} : {},
  };
}

function message(
  id: string,
  body = 'hello',
  sender = bob,
): Record<string, unknown> {
  return {
    event_id: id,
    type: 'm.room.message',
    sender,
    origin_server_ts: 1_700_000_000_000,
    content: {msgtype: 'm.text', body},
  };
}

function invitation(
  options: {name?: string; space?: boolean; inviter?: string; inviterName?: string} = {},
): Record<string, unknown> {
  const inviter = options.inviter ?? bob;
  return {
    invite_state: {
      events: [
        ...(options.name !== undefined ? [roomName(options.name)] : []),
        ...(options.space ? [create(true)] : []),
        member(inviter, options.inviterName ?? 'Bob'),
        member(alice, 'Alice', 'invite', inviter),
      ],
    },
  };
}

function sync(
  nextBatch: unknown,
  rooms: {join?: unknown; invite?: unknown; leave?: unknown} = {},
): Record<string, unknown> {
  return {next_batch: nextBatch, rooms};
}

function joined(count?: unknown, events: unknown[] = [], state: unknown[] = []) {
  return {
    ...(count === undefined ? {} : {unread_notifications: {notification_count: count}}),
    state: {events: state},
    timeline: {events},
  };
}

function baseline(): SyncCountsState {
  const result = applySync(
    createEmptySyncCountsState(),
    sync('s1', {
      join: {
        '!a:x': joined(2, [], [roomName('Alpha')]),
        '!b:x': joined(0),
      },
    }),
    {userId: alice},
  );
  expect(result.ok).toBe(true);
  return result.state;
}

describe('applySync counts', () => {
  it('sums joined rooms and every invitation, but not joined spaces', () => {
    const result = applySync(
      createEmptySyncCountsState(),
      sync('s1', {
        join: {
          '!a:x': joined(2),
          '!b:x': joined(3),
          '!space:x': joined(20, [], [create(true)]),
        },
        invite: {
          '!invite:x': invitation({name: 'Invite'}),
          '!space-invite:x': invitation({space: true}),
        },
      }),
      {userId: alice},
    );

    expect(result.ok).toBe(true);
    expect(result.news).toEqual({rooms: [], invites: []});
    expect([...result.state.rooms]).toEqual([
      ['!a:x', 2],
      ['!b:x', 3],
    ]);
    expect(result.state.invites.size).toBe(2);
    expect(result.state.spaceRoomIds.has('!space:x')).toBe(true);
    expect(summarizeSyncCounts(result.state)).toEqual({total: 7, singleUnreadRoomId: null});
  });

  it('treats missing and invalid counters as unchanged and accepts an explicit zero', () => {
    const initial = baseline();
    const reset = applySync(initial, sync('reset', {join: {'!a:x': joined(0)}}));
    expect(reset.state.rooms.get('!a:x')).toBe(0);

    const missing = applySync(
      initial,
      sync('s2', {join: {'!a:x': {unread_notifications: {}}, '!b:x': joined(0)}}),
    );
    expect(missing.state.rooms.get('!a:x')).toBe(2);
    expect(missing.state.rooms.get('!b:x')).toBe(0);

    for (const [index, count] of [-1, Number.NaN, 1.5, Number.POSITIVE_INFINITY, '4'].entries()) {
      const result = applySync(
        missing.state,
        sync(`invalid-${index}`, {join: {'!a:x': joined(count)}}),
      );
      expect(result.ok).toBe(true);
      expect(result.state.rooms.get('!a:x')).toBe(2);
    }

    const newRoom = applySync(missing.state, sync('s3', {join: {'!new:x': {}}}));
    expect(newRoom.state.rooms.get('!new:x')).toBe(0);
  });

  it('removes invitations on join and leave and reads the own invite event', () => {
    const initial = applySync(
      createEmptySyncCountsState(),
      sync('s1', {
        invite: {
          '!i:x': invitation({name: 'Project', inviterName: 'Robert'}),
          '!j:x': invitation(),
        },
      }),
      {userId: alice},
    );
    expect(initial.state.invites.get('!i:x')).toEqual({
      roomName: 'Project',
      inviterId: bob,
      inviterName: 'Robert',
      isSpace: false,
    });
    expect(summarizeSyncCounts(initial.state).total).toBe(2);

    const accepted = applySync(initial.state, sync('s2', {join: {'!i:x': joined(0)}}));
    expect(accepted.state.invites.has('!i:x')).toBe(false);
    expect(accepted.state.joinedRoomIds.has('!i:x')).toBe(true);
    expect(summarizeSyncCounts(accepted.state).total).toBe(1);

    const leftJoined = applySync(accepted.state, sync('left', {leave: {'!i:x': {}}}));
    expect(leftJoined.state.joinedRoomIds.has('!i:x')).toBe(false);
    expect(leftJoined.state.rooms.has('!i:x')).toBe(false);

    const rejected = applySync(accepted.state, sync('s3', {leave: {'!j:x': {}}}));
    expect(rejected.state.invites.has('!j:x')).toBe(false);
    expect(summarizeSyncCounts(rejected.state).total).toBe(0);
  });

  it('prefers the own invite event and otherwise uses the last invite membership', () => {
    const room = invitation({inviter: bob});
    const events = (room.invite_state as {events: unknown[]}).events;
    events.push(member('@other:x', 'Other', 'invite', '@other:x'));
    const answer = sync('s1', {invite: {'!i:x': room}});

    const knownUser = applySync(createEmptySyncCountsState(), answer, {userId: alice});
    expect(knownUser.state.invites.get('!i:x')?.inviterId).toBe(bob);
    const unknownUser = applySync(createEmptySyncCountsState(), answer);
    expect(unknownUser.state.invites.get('!i:x')?.inviterId).toBe('@other:x');
  });

  it('remembers spaces from later incremental answers and from state_after', () => {
    const initial = applySync(
      createEmptySyncCountsState(),
      sync('s1', {
        join: {
          '!space:x': {
            state_after: {events: [create(true)]},
            unread_notifications: {notification_count: 4},
          },
          '!a:x': joined(1),
        },
      }),
    );
    expect(summarizeSyncCounts(initial.state).total).toBe(1);

    const later = applySync(
      initial.state,
      sync('s2', {
        join: {
          '!space:x': joined(8, [message('$space')]),
          '!a:x': joined(1),
        },
      }),
    );
    expect(later.state.rooms.has('!space:x')).toBe(false);
    expect(later.news.rooms).toEqual([]);
    expect(summarizeSyncCounts(later.state).total).toBe(1);
  });

  it('never throws for malformed answers and rejects a missing next_batch without changes', () => {
    const state = baseline();
    const malformed: unknown[] = [
      null,
      [],
      42,
      'answer',
      {},
      {next_batch: ''},
      {next_batch: '   '},
      {next_batch: 7},
      {next_batch: null},
    ];
    for (const answer of malformed) {
      expect(() => applySync(state, answer)).not.toThrow();
      const result = applySync(state, answer);
      expect(result.ok).toBe(false);
      expect(result.state).toBe(state);
      expect(result.news).toEqual({rooms: [], invites: []});
    }

    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error('untrusted getter');
        },
      },
    );
    expect(applySync(state, hostile)).toMatchObject({ok: false, state});
  });

  it('does not mutate the old maps and reuses the state for a truly unchanged answer', () => {
    const state = baseline();
    const oldRooms = state.rooms;
    const changed = applySync(state, sync('s2', {join: {'!a:x': joined(5)}}));
    expect(state.rooms).toBe(oldRooms);
    expect(state.rooms.get('!a:x')).toBe(2);
    expect(changed.state.rooms).not.toBe(oldRooms);
    expect(changed.state.rooms.get('!a:x')).toBe(5);

    const unchanged = applySync(
      changed.state,
      sync('s2', {join: {'!a:x': joined(5), '!b:x': joined(0)}}),
    );
    expect(unchanged.state).toBe(changed.state);
    expect(unchanged.news).toEqual({rooms: [], invites: []});
  });
});

describe('sync news', () => {
  it('reports changed rooms with timeline events and current display names', () => {
    const initial = applySync(
      createEmptySyncCountsState(),
      sync('s1', {
        join: {
          '!a:x': joined(1, [], [roomName('Old'), member(bob, 'Bob')]),
        },
      }),
    );
    const content = {msgtype: 'm.text', body: 'new'};
    const event = {...message('$new', 'new'), content};
    const result = applySync(
      initial.state,
      sync('s2', {
        join: {
          '!a:x': joined(
            3,
            [event, null, {sender: bob}, {...message('$untyped'), type: 7}],
            [roomName('New'), member(bob, 'Bobby')],
          ),
        },
      }),
    );

    expect(result.news.invites).toEqual([]);
    expect(result.news.rooms).toHaveLength(1);
    expect(result.news.rooms[0]).toMatchObject({
      type: 'room',
      roomId: '!a:x',
      roomName: 'New',
      previousUnreadCount: 1,
      unreadCount: 3,
    });
    expect(result.news.rooms[0].events).toHaveLength(1);
    expect(result.news.rooms[0].events[0]).toEqual({
      event_id: '$new',
      type: 'm.room.message',
      sender: bob,
      senderName: 'Bobby',
      origin_server_ts: 1_700_000_000_000,
      content,
    });
    expect(result.news.rooms[0].events[0].content).toBe(content);
  });

  it('reports only new invitations, including their inviter and space flag', () => {
    const initial = baseline();
    const result = applySync(
      initial,
      sync('s2', {
        invite: {
          '!i:x': invitation({name: 'Space invite', space: true, inviterName: 'Robert'}),
        },
      }),
      {userId: alice},
    );
    expect(result.news.rooms).toEqual([]);
    expect(result.news.invites).toEqual([
      {
        type: 'invite',
        roomId: '!i:x',
        roomName: 'Space invite',
        inviterId: bob,
        inviterName: 'Robert',
        isSpace: true,
      },
    ]);

    const unchanged = applySync(
      result.state,
      sync('s3', {invite: {'!i:x': invitation({name: 'Renamed'})}}),
      {userId: alice},
    );
    expect(unchanged.news.invites).toEqual([]);
  });
});

describe('count summaries', () => {
  it('identifies exactly one unread room only when no invitation is open', () => {
    let state = baseline();
    expect(summarizeSyncCounts(state)).toEqual({total: 2, singleUnreadRoomId: '!a:x'});

    state = applySync(state, sync('s2', {join: {'!b:x': joined(1)}})).state;
    expect(summarizeSyncCounts(state)).toEqual({total: 3, singleUnreadRoomId: null});

    state = applySync(state, sync('s3', {join: {'!b:x': joined(0)}})).state;
    expect(summarizeSyncCounts(state)).toEqual({total: 2, singleUnreadRoomId: '!a:x'});

    state = applySync(state, sync('s4', {invite: {'!i:x': invitation()}})).state;
    expect(summarizeSyncCounts(state)).toEqual({total: 3, singleUnreadRoomId: null});
  });

  it('shares the same summation with live sources and sanitizes their input', () => {
    expect(
      summarizeCounts(
        [
          {id: '!a:x', unreadCount: 2},
          {id: '!a:x', unreadCount: 2},
          {id: '!bad:x', unreadCount: -4},
        ],
        1,
      ),
    ).toEqual({total: 3, singleUnreadRoomId: null});
    expect(summarizeCounts([{id: '!a:x', unreadCount: 2}], 0)).toEqual({
      total: 2,
      singleUnreadRoomId: '!a:x',
    });
  });
});
