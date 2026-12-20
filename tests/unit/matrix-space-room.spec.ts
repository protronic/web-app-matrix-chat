import {afterEach, describe, expect, it, vi} from 'vitest';
import {type ChatClient, startChatClient} from '../../src/matrix/client';
import type {ChatState} from '../../src/matrix/types';
import {createMockHomeserver, type MockHomeserver} from '../mocks/homeserver';

const homeserverUrl = 'https://matrix.example.org';
const alice = '@alice:matrix.example.org';
const bob = '@bob:matrix.example.org';
const carol = '@carol:matrix.example.org';
const dave = '@dave:matrix.example.org';
const erin = '@erin:matrix.example.org';

const running: ChatClient[] = [];
afterEach(() => {
  for (const client of running.splice(0)) client.stop();
});

function setup() {
  const homeserver = createMockHomeserver({
    baseUrl: homeserverUrl,
    userId: alice,
    syncHoldMs: 50,
  });
  homeserver.devices.push({
    userId: alice,
    deviceId: 'DEVICE',
    accessToken: 'first-access',
    refreshToken: 'first-refresh',
  });
  return {
    homeserver,
    start(): ChatClient {
      const client = startChatClient({
        homeserverUrl,
        openCloudUrl: 'https://cloud.example.org',
        userId: alice,
        deviceId: 'DEVICE',
        accessToken: async () => 'first-access',
        fetch: homeserver.fetch,
        initialSyncLimit: 50,
        pageSize: 10,
      });
      running.push(client);
      return client;
    },
  };
}

function until(
  client: ChatClient,
  condition: (state: ChatState) => unknown,
  timeoutMs = 4000,
): Promise<ChatState> {
  return new Promise((resolve, reject) => {
    const check = (state: ChatState) => {
      if (!condition(state)) return false;
      clearTimeout(timer);
      unsubscribe();
      resolve(state);
      return true;
    };
    const timer = setTimeout(() => {
      unsubscribe();
      reject(
        new Error(
          `the state did not get there in time: ${JSON.stringify(client.state.getSnapshot())}`,
        ),
      );
    }, timeoutMs);
    const unsubscribe = client.state.subscribe(check);
    check(client.state.getSnapshot());
  });
}

const ready = (client: ChatClient) => until(client, (state) => state.connection === 'ready');

function stateEvent(
  homeserver: MockHomeserver,
  roomId: string,
  type: string,
  stateKey = '',
) {
  return homeserver
    .roomState(roomId)
    .find((event) => event.type === type && event.state_key === stateKey);
}

function member(homeserver: MockHomeserver, roomId: string, userId: string) {
  return homeserver.members(roomId).find((candidate) => candidate.userId === userId);
}

function memberRequests(homeserver: MockHomeserver, roomId: string) {
  return homeserver.requests.filter((request) => {
    if (request.method !== 'GET') return false;
    const path = decodeURIComponent(new URL(request.url).pathname);
    return path.endsWith(`/rooms/${roomId}/members`);
  });
}

describe('space room aliases and membership', () => {
  it('resolves an alias and distinguishes missing, refused and unreachable servers', async () => {
    const {homeserver, start} = setup();
    const alias = '#oc-space-one:matrix.example.org';
    homeserver.addRoom({id: '!space:x', alias});
    const client = start();
    await ready(client);

    expect(await client.resolveAlias(alias)).toBe('!space:x');
    expect(await client.resolveAlias('#missing:matrix.example.org')).toBeNull();

    homeserver.failNextMatching(/\/directory\/room\//, 500, {
      errcode: 'M_UNKNOWN',
      error: 'Broken directory',
    });
    await expect(client.resolveAlias('#broken:matrix.example.org')).rejects.toMatchObject({
      errcode: 'M_UNKNOWN',
      httpStatus: 500,
    });

    homeserver.setUnreachable(true);
    const failure: unknown = await client
      .resolveAlias('#offline:matrix.example.org')
      .catch((error: unknown): unknown => error);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).not.toContain('first-access');
    expect((failure as Error & {url?: string}).url).toBeUndefined();
  });

  it('reports the last synced membership and waits for an accepted invite to arrive', async () => {
    const {homeserver, start} = setup();
    homeserver.addInvite({
      id: '!invited-space:x',
      alias: 'oc-space-invited',
      name: 'Invited project',
      inviter: bob,
      inviterName: 'Bob',
      roomVersion: '12',
      powerLevels: {
        users_default: 0,
        invite: 0,
        kick: 50,
        state_default: 50,
        events: {'m.room.name': 50, 'm.room.power_levels': 50},
      },
    });
    const client = start();
    await until(client, (state) => state.invites.length === 1);

    expect(client.ownMembership('!invited-space:x')).toBe('invite');
    expect(client.ownMembership('!unknown:x')).toBeNull();
    expect(await client.roomSnapshot('!invited-space:x')).toBeNull();
    expect(await client.resolveAlias('#oc-space-invited:matrix.example.org')).toBe(
      '!invited-space:x',
    );

    expect(await client.acceptInvite('!invited-space:x')).toBe(true);
    expect(client.ownMembership('!invited-space:x')).toBe('join');
    expect(client.state.getSnapshot().rooms.some((room) => room.id === '!invited-space:x')).toBe(
      true,
    );
    const snapshot = await client.roomSnapshot('!invited-space:x');
    expect(snapshot).toMatchObject({
      roomId: '!invited-space:x',
      name: 'Invited project',
      ownUserId: alice,
      ownPowerLevel: 0,
      required: {invite: 0, kick: 50, name: 50, powerLevels: 50},
    });
    expect(snapshot?.members).toEqual(
      expect.arrayContaining([
        {userId: alice, membership: 'join', powerLevel: 0},
        {userId: bob, membership: 'join', powerLevel: Infinity},
      ]),
    );
  });
});

describe('space room creation and snapshots', () => {
  it('creates a version-12 room with the required state and waits for its public room entry', async () => {
    const {homeserver, start} = setup();
    const client = start();
    await ready(client);

    const roomId = await client.createSpaceRoom({
      aliasName: 'oc-space-created',
      name: 'Created project',
      invite: [bob, carol],
      moderators: [bob, alice],
    });
    expect(client.state.getSnapshot().rooms.some((room) => room.id === roomId)).toBe(true);
    expect(client.ownMembership(roomId)).toBe('join');
    expect(await client.resolveAlias('#oc-space-created:matrix.example.org')).toBe(roomId);

    const request = homeserver.requests.find(
      (candidate) => candidate.method === 'POST' && candidate.url.endsWith('/createRoom'),
    );
    const body = JSON.parse(request?.body ?? '{}');
    expect(body).toMatchObject({
      room_alias_name: 'oc-space-created',
      name: 'Created project',
      invite: [bob, carol],
      preset: 'private_chat',
      room_version: '12',
      initial_state: [
        {
          type: 'm.room.history_visibility',
          state_key: '',
          content: {history_visibility: 'shared'},
        },
      ],
      power_level_content_override: {
        invite: 0,
        kick: 50,
        events_default: 0,
        state_default: 50,
        users_default: 0,
        users: {[bob]: 50},
        events: {
          'm.room.name': 50,
          'm.room.power_levels': 50,
          'm.room.server_acl': 100,
          'm.room.encryption': 100,
          'm.room.history_visibility': 100,
          'm.room.tombstone': 150,
          'org.matrix.msc3381.poll.response': 0,
          'm.poll.response': 0,
        },
      },
    });
    expect(body.power_level_content_override.users).not.toHaveProperty(alice);
    expect(
      body.initial_state.some((event: {type: string}) => event.type === 'm.room.encryption'),
    ).toBe(false);
    expect(stateEvent(homeserver, roomId, 'm.room.create')?.content).toMatchObject({
      room_version: '12',
    });
    expect(stateEvent(homeserver, roomId, 'm.room.join_rules')?.content).toEqual({
      join_rule: 'invite',
    });
    expect(stateEvent(homeserver, roomId, 'm.room.history_visibility')?.content).toEqual({
      history_visibility: 'shared',
    });
    expect(stateEvent(homeserver, roomId, 'm.room.encryption')).toBeUndefined();

    const snapshot = await client.roomSnapshot(roomId);
    expect(snapshot).toMatchObject({
      roomId,
      name: 'Created project',
      ownUserId: alice,
      ownPowerLevel: Infinity,
      required: {invite: 0, kick: 50, name: 50, powerLevels: 50},
    });
    expect(snapshot?.members).toEqual([
      {userId: alice, membership: 'join', powerLevel: Infinity},
      {userId: bob, membership: 'invite', powerLevel: 50},
      {userId: carol, membership: 'invite', powerLevel: 0},
    ]);
  });

  it('adds the exact mentions setting to initial state and reads it only on request', async () => {
    const {homeserver, start} = setup();
    const client = start();
    await ready(client);

    const roomId = await client.createSpaceRoom({
      aliasName: 'oc-space-reply-mode',
      name: 'Assistant project',
      invite: [],
      moderators: [],
      replyMode: 'mentions',
    });
    const request = homeserver.requests.find(
      (candidate) => candidate.method === 'POST' && candidate.url.endsWith('/createRoom'),
    );
    const body = JSON.parse(request?.body ?? '{}') as {
      initial_state?: Array<Record<string, unknown>>;
    };
    expect(body.initial_state).toContainEqual({
      type: 'io.mindroom.room_settings',
      state_key: 'reply_mode',
      content: {value: 'mentions'},
    });
    expect(
      stateEvent(homeserver, roomId, 'io.mindroom.room_settings', 'reply_mode')?.content,
    ).toEqual({value: 'mentions'});

    expect((await client.roomSnapshot(roomId))?.replyMode).toBeUndefined();
    expect((await client.roomSnapshot(roomId, true))?.replyMode).toEqual({
      exists: true,
      content: {value: 'mentions'},
      required: 50,
    });
  });

  it('rejects a taken alias and makes the mock reject creators in version-12 users', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!taken:x', alias: 'oc-space-taken'});
    const client = start();
    await ready(client);

    await expect(
      client.createSpaceRoom({
        aliasName: 'oc-space-taken',
        name: 'Duplicate',
        invite: [],
        moderators: [],
      }),
    ).rejects.toMatchObject({errcode: 'M_ROOM_IN_USE', httpStatus: 400});
    expect(homeserver.createdRooms).toEqual([]);

    const response = await homeserver.fetch(`${homeserverUrl}/_matrix/client/v3/createRoom`, {
      method: 'POST',
      headers: {Authorization: 'Bearer first-access', 'Content-Type': 'application/json'},
      body: JSON.stringify({
        room_version: '12',
        power_level_content_override: {users: {[alice]: 50}},
      }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({errcode: 'M_INVALID_PARAM'});
  });

  it('loads invited members lazily and reports raw name, creators, levels and required actions', async () => {
    const {homeserver, start} = setup();
    const left = '@left:matrix.example.org';
    homeserver.addRoom({
      id: '!snapshot:x',
      name: 'Raw state name',
      creator: bob,
      roomVersion: '12',
      additionalCreators: [carol],
      members: {
        [alice]: {membership: 'join', displayName: 'Alice'},
        [bob]: {membership: 'join', displayName: 'Bob'},
        [carol]: {membership: 'invite', displayName: 'Carol'},
        [dave]: {membership: 'join', displayName: 'Dave', powerLevel: 25},
        [erin]: {membership: 'invite', displayName: 'Erin'},
        [left]: {membership: 'leave', displayName: 'Left', powerLevel: 99},
      },
      powerLevels: {
        users: {[erin]: 30},
        users_default: 7,
        invite: 10,
        kick: 60,
        state_default: 70,
        events: {'m.room.name': 80, 'm.room.power_levels': 90},
      },
    });
    homeserver.addRoom({id: '!unnamed:x', members: {[bob]: 'Bob'}});
    const client = start();
    await ready(client);
    expect(memberRequests(homeserver, '!snapshot:x')).toHaveLength(0);

    const snapshot = await client.roomSnapshot('!snapshot:x');
    expect(memberRequests(homeserver, '!snapshot:x')).toHaveLength(1);
    expect(snapshot).toMatchObject({
      roomId: '!snapshot:x',
      name: 'Raw state name',
      ownUserId: alice,
      ownPowerLevel: 7,
      required: {invite: 10, kick: 60, name: 80, powerLevels: 90},
    });
    expect(snapshot?.members).toEqual([
      {userId: alice, membership: 'join', powerLevel: 7},
      {userId: bob, membership: 'join', powerLevel: Infinity},
      {userId: carol, membership: 'invite', powerLevel: Infinity},
      {userId: dave, membership: 'join', powerLevel: 25},
      {userId: erin, membership: 'invite', powerLevel: 30},
    ]);

    // The computed room-list name is Bob, but the raw m.room.name is absent.
    expect(client.state.getSnapshot().rooms.find((room) => room.id === '!unnamed:x')?.name).toBe(
      'Bob',
    );
    expect((await client.roomSnapshot('!unnamed:x'))?.name).toBe('');
    expect(await client.roomSnapshot('!unknown:x')).toBeNull();
  });

  it('merges a power-level override shallowly like Tuwunel', async () => {
    const {homeserver} = setup();
    const response = await homeserver.fetch(`${homeserverUrl}/_matrix/client/v3/createRoom`, {
      method: 'POST',
      headers: {Authorization: 'Bearer first-access', 'Content-Type': 'application/json'},
      body: JSON.stringify({
        room_version: '12',
        power_level_content_override: {events: {'m.room.name': 50}},
      }),
    });
    expect(response.status).toBe(200);
    const {room_id: roomId} = (await response.json()) as {room_id: string};
    expect(stateEvent(homeserver, roomId, 'm.room.power_levels')?.content.events).toEqual({
      'm.room.name': 50,
    });
  });
});

describe('space room reconciliation writes', () => {
  it('invites unknown accounts, withdraws invitations, removes members and renames', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!manage:x',
      name: 'Old name',
      creator: alice,
      roomVersion: '12',
      members: {[bob]: {membership: 'join', displayName: 'Bob', powerLevel: 25}},
      powerLevels: {
        invite: 0,
        kick: 50,
        state_default: 50,
        events: {'m.room.name': 50, 'm.room.power_levels': 50},
      },
    });
    const client = start();
    await ready(client);

    await client.inviteMember('!manage:x', carol);
    expect(member(homeserver, '!manage:x', carol)).toMatchObject({membership: 'invite'});
    await client.removeMember('!manage:x', carol);
    expect(member(homeserver, '!manage:x', carol)).toMatchObject({membership: 'leave'});
    await client.inviteMember('!manage:x', carol);
    expect(member(homeserver, '!manage:x', carol)).toMatchObject({membership: 'invite'});
    await client.removeMember('!manage:x', bob);
    expect(member(homeserver, '!manage:x', bob)).toMatchObject({membership: 'leave'});

    await client.setRoomName('!manage:x', 'New name');
    expect(stateEvent(homeserver, '!manage:x', 'm.room.name')?.content).toEqual({name: 'New name'});
    await until(
      client,
      (state) => state.rooms.find((room) => room.id === '!manage:x')?.name === 'New name',
    );
    expect((await client.roomSnapshot('!manage:x'))?.name).toBe('New name');
  });

  it('writes the exact reply mode with its state key and reports event-level overrides', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!reply-mode:x',
      creator: bob,
      roomVersion: '12',
      members: {
        [alice]: {membership: 'join', displayName: 'Alice', powerLevel: 50},
        [bob]: {membership: 'join', displayName: 'Bob'},
      },
      powerLevels: {
        users_default: 0,
        state_default: 70,
        events: {'io.mindroom.room_settings': 50},
      },
    });
    const client = start();
    await ready(client);

    expect((await client.roomSnapshot('!reply-mode:x'))?.replyMode).toBeUndefined();
    expect((await client.roomSnapshot('!reply-mode:x', true))?.replyMode).toEqual({
      exists: false,
      content: undefined,
      required: 50,
    });

    await client.setReplyMode('!reply-mode:x', 'mentions');
    const write = homeserver.requests.find(
      (request) =>
        request.method === 'PUT' &&
        decodeURIComponent(new URL(request.url).pathname).endsWith(
          '/rooms/!reply-mode:x/state/io.mindroom.room_settings/reply_mode',
        ),
    );
    expect(write).toBeDefined();
    expect(JSON.parse(write?.body ?? '{}')).toEqual({value: 'mentions'});
    expect(
      stateEvent(homeserver, '!reply-mode:x', 'io.mindroom.room_settings', 'reply_mode')
        ?.content,
    ).toEqual({value: 'mentions'});
  });

  it('changes only the requested user entries and removes level zero', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!levels:x',
      creator: alice,
      roomVersion: '12',
      members: {
        [bob]: {membership: 'join', displayName: 'Bob'},
        [carol]: {membership: 'join', displayName: 'Carol'},
        [dave]: {membership: 'join', displayName: 'Dave'},
      },
      powerLevels: {
        users: {[bob]: 50, [carol]: 25},
        users_default: 0,
        invite: 0,
        kick: 50,
        events_default: 0,
        state_default: 50,
        events: {
          'm.room.name': 50,
          'm.room.power_levels': 50,
          'm.room.encryption': 100,
          'custom.event': 75,
        },
        notifications: {room: 50},
        custom_top_level: 'keep',
      },
    });
    const client = start();
    await ready(client);

    await client.setMemberLevels('!levels:x', {[bob]: 0, [carol]: 50, [dave]: 50});
    const content = stateEvent(homeserver, '!levels:x', 'm.room.power_levels')?.content;
    expect(content).toMatchObject({
      users: {[carol]: 50, [dave]: 50},
      users_default: 0,
      invite: 0,
      kick: 50,
      events_default: 0,
      state_default: 50,
      events: {
        'm.room.name': 50,
        'm.room.power_levels': 50,
        'm.room.encryption': 100,
        'custom.event': 75,
      },
      notifications: {room: 50},
      custom_top_level: 'keep',
    });
    expect(content?.users).not.toHaveProperty(bob);

    await vi.waitFor(async () => {
      const snapshot = await client.roomSnapshot('!levels:x');
      expect(snapshot?.members).toEqual(
        expect.arrayContaining([
          {userId: bob, membership: 'join', powerLevel: 0},
          {userId: carol, membership: 'join', powerLevel: 50},
          {userId: dave, membership: 'join', powerLevel: 50},
        ]),
      );
    });
  });

  it('allows level-50 moderators to manage members, levels and the name', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!moderator:x',
      creator: bob,
      roomVersion: '12',
      members: {
        [alice]: {membership: 'join', displayName: 'Alice', powerLevel: 50},
        [bob]: {membership: 'join', displayName: 'Bob'},
        [dave]: {membership: 'join', displayName: 'Dave'},
      },
      powerLevels: {
        users_default: 0,
        invite: 0,
        kick: 50,
        state_default: 50,
        events: {'m.room.name': 50, 'm.room.power_levels': 50},
      },
    });
    const client = start();
    await ready(client);

    await client.setRoomName('!moderator:x', 'Moderated name');
    await client.inviteMember('!moderator:x', carol);
    await client.removeMember('!moderator:x', dave);
    await client.setMemberLevels('!moderator:x', {[carol]: 50});
    expect(stateEvent(homeserver, '!moderator:x', 'm.room.name')?.content).toEqual({
      name: 'Moderated name',
    });
    expect(member(homeserver, '!moderator:x', carol)).toMatchObject({
      membership: 'invite',
      powerLevel: 50,
    });
    expect(member(homeserver, '!moderator:x', dave)).toMatchObject({membership: 'leave'});
    await expect(client.setMemberLevels('!moderator:x', {[carol]: 100})).rejects.toMatchObject({
      errcode: 'M_FORBIDDEN',
      httpStatus: 403,
    });
  });

  it('rejects every write when the signed-in user lacks the required level', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({
      id: '!forbidden:x',
      name: 'Unchanged',
      creator: bob,
      roomVersion: '12',
      members: {
        [alice]: {membership: 'join', displayName: 'Alice'},
        [bob]: {membership: 'join', displayName: 'Bob'},
        [carol]: {membership: 'join', displayName: 'Carol'},
      },
      powerLevels: {
        users_default: 0,
        invite: 50,
        kick: 50,
        state_default: 50,
        events: {'m.room.name': 50, 'm.room.power_levels': 50},
      },
    });
    const client = start();
    await ready(client);

    await expect(client.inviteMember('!forbidden:x', dave)).rejects.toMatchObject({
      errcode: 'M_FORBIDDEN',
      httpStatus: 403,
    });
    await expect(client.removeMember('!forbidden:x', carol)).rejects.toMatchObject({
      errcode: 'M_FORBIDDEN',
      httpStatus: 403,
    });
    await expect(client.setRoomName('!forbidden:x', 'Not allowed')).rejects.toMatchObject({
      errcode: 'M_FORBIDDEN',
      httpStatus: 403,
    });
    await expect(client.setMemberLevels('!forbidden:x', {[carol]: 50})).rejects.toMatchObject({
      errcode: 'M_FORBIDDEN',
      httpStatus: 403,
    });
    await expect(client.setReplyMode('!forbidden:x', 'mentions')).rejects.toMatchObject({
      errcode: 'M_FORBIDDEN',
      httpStatus: 403,
    });
    expect(stateEvent(homeserver, '!forbidden:x', 'm.room.name')?.content).toEqual({
      name: 'Unchanged',
    });
    expect(member(homeserver, '!forbidden:x', carol)).toMatchObject({
      membership: 'join',
      powerLevel: 0,
    });
  });
});

describe('space room methods after stop', () => {
  it('returns null for snapshots and rejects operations without new requests', async () => {
    const {homeserver, start} = setup();
    homeserver.addRoom({id: '!space:x', alias: 'oc-space-stopped'});
    const client = start();
    await ready(client);
    client.stop();
    const requestCount = homeserver.requests.length;

    expect(client.ownMembership('!space:x')).toBeNull();
    expect(await client.roomSnapshot('!space:x')).toBeNull();
    await expect(client.resolveAlias('#oc-space-stopped:matrix.example.org')).rejects.toThrow(
      'stopped',
    );
    await expect(
      client.createSpaceRoom({aliasName: 'new-space', name: 'New', invite: [], moderators: []}),
    ).rejects.toThrow('stopped');
    await expect(client.inviteMember('!space:x', bob)).rejects.toThrow('stopped');
    await expect(client.removeMember('!space:x', bob)).rejects.toThrow('stopped');
    await expect(client.setMemberLevels('!space:x', {[bob]: 50})).rejects.toThrow('stopped');
    await expect(client.setRoomName('!space:x', 'Stopped')).rejects.toThrow('stopped');
    await expect(client.setReplyMode('!space:x', 'mentions')).rejects.toThrow('stopped');
    expect(homeserver.requests).toHaveLength(requestCount);
  });
});
