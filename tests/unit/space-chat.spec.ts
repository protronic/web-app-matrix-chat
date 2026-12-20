import {afterEach, describe, expect, it, vi} from 'vitest';
import {type ChatClient, startChatClient} from '../../src/matrix/client';
import type {ReadableStore} from '../../src/matrix/store';
import type {SpaceAssistantConfig} from '../../src/space/assistants';
import {graphSpaceDirectory} from '../../src/space/graphDirectory';
import type {SpaceDirectory} from '../../src/space/members';
import {
  createSpaceChat,
  type SpaceChat,
  type SpaceChatState,
} from '../../src/space/spaceChat';
import {createMockHomeserver} from '../mocks/homeserver';
import {
  createMockSpaceDirectory,
  type MockSpaceMember,
} from '../mocks/spaceDirectory';

const homeserverUrl = 'https://matrix.example.org';
const spaceId = 'storage$ABC-123';
const alias = '#oc-space-abc-123:matrix.example.org';
const alice = '@alice:matrix.example.org';
const bob = '@bob:matrix.example.org';
const carol = '@carol:matrix.example.org';
const dave = '@dave:matrix.example.org';
const former = '@former:matrix.example.org';
const claude = '@mindroom_claude:matrix.example.org';
const mistral = '@mindroom_mistral:matrix.example.org';
const derivedAssistant = '@kiext:matrix.example.org';
const assistantConfig: SpaceAssistantConfig = {
  assistantUser: 'kiext',
  assistantMatrixIds: [claude, mistral],
};

const clients: ChatClient[] = [];
const chats: SpaceChat[] = [];
afterEach(() => {
  for (const chat of chats.splice(0)) chat.stop();
  for (const client of clients.splice(0)) client.stop();
});

async function waitFor<T>(
  store: ReadableStore<T>,
  predicate: (snapshot: T) => boolean,
): Promise<T> {
  await vi.waitFor(
    () => {
      expect(predicate(store.getSnapshot())).toBe(true);
    },
    {timeout: 5000, interval: 10},
  );
  return store.getSnapshot();
}

const ready = (client: ChatClient) =>
  waitFor(client.state, (state) => state.connection === 'ready');
const spaceState = (chat: SpaceChat, status: SpaceChatState['status']) =>
  waitFor(chat.state, (state) => state.status === status);

function setup(members: MockSpaceMember[] = [{userId: 'alice-id', role: 'manager'}]) {
  const homeserver = createMockHomeserver({
    baseUrl: homeserverUrl,
    userId: alice,
    syncHoldMs: 30,
  });
  homeserver.devices.push({
    userId: alice,
    deviceId: 'DEVICE',
    accessToken: 'first-access',
    refreshToken: 'first-refresh',
  });
  const mockDirectory = createMockSpaceDirectory();
  for (const [id, username] of [
    ['alice-id', 'alice'],
    ['bob-id', 'bob'],
    ['carol-id', 'carol'],
    ['dave-id', 'dave'],
    ['former-id', 'former'],
    ['assistant-id', 'kiext'],
  ]) {
    mockDirectory.addUser({id, username, displayName: username});
  }
  mockDirectory.setSpace(spaceId, {members});

  return {
    homeserver,
    mockDirectory,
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
      clients.push(client);
      return client;
    },
    open(
      client: ChatClient,
      directory?: SpaceDirectory,
      name = 'Project',
      assistant?: SpaceAssistantConfig,
    ): SpaceChat {
      const chat = createSpaceChat({
        client,
        directory: directory ?? graphSpaceDirectory(mockDirectory.graphGet),
        space: {id: spaceId, name},
        own: {openCloudUserId: 'alice-id', matrixUserId: alice},
        assistant,
      });
      chats.push(chat);
      return chat;
    },
  };
}

function member(homeserver: ReturnType<typeof createMockHomeserver>, roomId: string, userId: string) {
  return homeserver.members(roomId).find((candidate) => candidate.userId === userId);
}

function stateEvent(
  homeserver: ReturnType<typeof createMockHomeserver>,
  roomId: string,
  type: string,
  stateKey = '',
) {
  return homeserver.roomState(roomId).find(
    (event) => event.type === type && event.state_key === stateKey,
  );
}

const writingRequests = (homeserver: ReturnType<typeof createMockHomeserver>) =>
  homeserver.requests.filter(
    (request) => request.method !== 'GET' && !new URL(request.url).pathname.endsWith('/filter'),
  );

function replyModeWrites(
  homeserver: ReturnType<typeof createMockHomeserver>,
  roomId: string,
) {
  return homeserver.requests
    .map((request, index) => ({request, index}))
    .filter(
      ({request}) =>
        request.method === 'PUT' &&
        decodeURIComponent(new URL(request.url).pathname).endsWith(
          `/rooms/${roomId}/state/io.mindroom.room_settings/reply_mode`,
        ),
    );
}

describe('space chat opening', () => {
  it('shows unreachable and continues when the homeserver recovers', async () => {
    const {homeserver, start, open} = setup();
    homeserver.addRoom({id: '!room:x', alias, name: 'Project', creator: alice, roomVersion: '12'});
    homeserver.setUnreachable(true);
    const client = start();
    await waitFor(client.state, (state) => state.connection === 'unreachable');
    const chat = open(client);
    expect((await spaceState(chat, 'unreachable')).roomId).toBeNull();

    homeserver.setUnreachable(false);
    await chat.retry();
    const state = await spaceState(chat, 'member');
    expect(state.roomId).toBe('!room:x');
    await waitFor(chat.state, (current) => current.reconcile === 'done');
    expect(client.state.getSnapshot().timeline?.roomId).toBe('!room:x');
  });

  it('shows no-access when the alias exists but the user has left the room', async () => {
    const {homeserver, start, open} = setup();
    homeserver.addRoom({
      id: '!left:x',
      alias,
      creator: bob,
      members: {[alice]: {membership: 'leave'}, [bob]: 'Bob'},
    });
    const client = start();
    await ready(client);
    const chat = open(client);
    const state = await spaceState(chat, 'no-access');
    expect(state).toMatchObject({roomId: '!left:x', canManage: null, error: null});
    expect(client.state.getSnapshot().timeline).toBeNull();
  });

  it('accepts an invitation, reads history and retries a refused join', async () => {
    const {homeserver, start, open} = setup([
      {userId: 'alice-id', role: 'viewer'},
      {userId: 'bob-id', role: 'manager'},
    ]);
    homeserver.addInvite({
      id: '!invited:x',
      alias,
      name: 'Project',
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
      events: [{sender: bob, body: 'Before the invitation'}],
    });
    homeserver.failNextMatching(/\/join/, 403, {errcode: 'M_FORBIDDEN', error: 'No'});
    const client = start();
    await ready(client);
    const chat = open(client);
    await waitFor(chat.state, (state) => state.status === 'invited' && state.error === 'join');
    expect(chat.state.getSnapshot().busy).toBeNull();

    await chat.retry();
    const state = await spaceState(chat, 'member');
    expect(state.roomId).toBe('!invited:x');
    expect(client.ownMembership('!invited:x')).toBe('join');
    await waitFor(client.state, (current) =>
      current.timeline?.messages.some((message) => message.text === 'Before the invitation'),
    );
  });

  it('stops, aborts a pending directory read and makes no later calls', async () => {
    const {homeserver, mockDirectory, start, open} = setup();
    const client = start();
    await ready(client);
    let rejectRead: (error: unknown) => void = () => {};
    let readSignal: AbortSignal | undefined;
    let readStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => (readStarted = resolve));
    const graph = graphSpaceDirectory(mockDirectory.graphGet);
    const directory: SpaceDirectory = {
      ...graph,
      listPermissions: (_spaceId, options) =>
        new Promise((_resolve, reject) => {
          rejectRead = reject;
          readSignal = options?.signal;
          options?.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          );
          readStarted();
        }),
    };
    const chat = open(client, directory);
    await started;
    await spaceState(chat, 'no-room');
    const before = chat.state.getSnapshot();

    chat.stop();
    // The panel owns and stops the client too; this keeps its independent sync
    // out of the assertion about calls made by the space controller.
    client.stop();
    const requestCount = homeserver.requests.length;
    expect(readSignal?.aborted).toBe(true);
    rejectRead(new Error('late failure'));
    await chat.retry();
    await chat.setUp();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(chat.state.getSnapshot()).toBe(before);
    expect(homeserver.requests).toHaveLength(requestCount);
  });
});

describe('space chat creation', () => {
  it('creates the aliased room, invites direct and group members and makes managers moderators', async () => {
    const {homeserver, mockDirectory, start, open} = setup([
      {userId: 'alice-id', role: 'manager'},
      {userId: 'bob-id', role: 'viewer'},
      {groupId: 'managers', role: 'manager'},
    ]);
    mockDirectory.addGroup({
      id: 'managers',
      displayName: 'Managers',
      memberIds: ['carol-id', 'dave-id'],
    });
    const client = start();
    await ready(client);
    const chat = open(client);
    await waitFor(chat.state, (state) => state.status === 'no-room' && state.canManage === true);

    await chat.setUp();
    const state = await spaceState(chat, 'member');
    const roomId = state.roomId;
    expect(roomId).toBeTruthy();
    expect(homeserver.createdRooms).toEqual([roomId]);
    expect(await client.resolveAlias(alias)).toBe(roomId);
    expect(stateEvent(homeserver, roomId, 'm.room.name')?.content).toEqual({name: 'Project'});
    expect(
      stateEvent(homeserver, roomId, 'io.mindroom.room_settings', 'reply_mode'),
    ).toBeUndefined();
    expect(member(homeserver, roomId, alice)).toMatchObject({membership: 'join'});
    expect(member(homeserver, roomId, bob)).toMatchObject({membership: 'invite', powerLevel: 0});
    expect(member(homeserver, roomId, carol)).toMatchObject({membership: 'invite', powerLevel: 50});
    expect(member(homeserver, roomId, dave)).toMatchObject({membership: 'invite', powerLevel: 50});
    expect(chat.state.getSnapshot().reconcile).toBe('done');
  });

  it('invites configured assistants at level zero and never their derived account ID', async () => {
    const {homeserver, start, open} = setup([
      {userId: 'alice-id', role: 'manager'},
      // Can manage on the authorizing account must not moderate the bots.
      {userId: 'assistant-id', role: 'manager'},
    ]);
    const client = start();
    await ready(client);
    const chat = open(client, undefined, 'Project', assistantConfig);
    await waitFor(chat.state, (state) => state.status === 'no-room' && state.canManage === true);

    await chat.setUp();
    const state = await spaceState(chat, 'member');
    const roomId = state.roomId;
    expect(roomId).toBeTruthy();
    expect(
      stateEvent(homeserver, roomId, 'io.mindroom.room_settings', 'reply_mode')?.content,
    ).toEqual({value: 'mentions'});
    expect(member(homeserver, roomId, claude)).toMatchObject({
      membership: 'invite',
      powerLevel: 0,
    });
    expect(member(homeserver, roomId, mistral)).toMatchObject({
      membership: 'invite',
      powerLevel: 0,
    });
    expect(member(homeserver, roomId, derivedAssistant)).toBeUndefined();
  });

  it('does not create a room for a non-manager', async () => {
    const {homeserver, start, open} = setup([{userId: 'alice-id', role: 'viewer'}]);
    const client = start();
    await ready(client);
    const chat = open(client);
    await waitFor(chat.state, (state) => state.status === 'no-room' && state.canManage === false);
    await chat.setUp();
    expect(homeserver.createdRooms).toEqual([]);
    expect(writingRequests(homeserver)).toEqual([]);
    expect(chat.state.getSnapshot().status).toBe('no-room');
  });

  it('does not create when the fresh member read fails and can retry the read', async () => {
    const {homeserver, mockDirectory, start, open} = setup();
    const client = start();
    await ready(client);
    const chat = open(client);
    await waitFor(chat.state, (state) => state.status === 'no-room' && state.canManage === true);
    mockDirectory.fail(true);

    await chat.setUp();
    await waitFor(chat.state, (state) => state.error === 'members');
    expect(homeserver.createdRooms).toEqual([]);
    expect(writingRequests(homeserver)).toEqual([]);

    mockDirectory.fail(false);
    await chat.retry();
    await waitFor(chat.state, (state) => state.status === 'no-room' && state.canManage === true);
    expect(chat.state.getSnapshot().error).toBeNull();
  });

  it('re-resolves instead of failing when another creator wins the alias race', async () => {
    const {homeserver, start, open} = setup();
    const client = start();
    await ready(client);
    const chat = open(client);
    await waitFor(chat.state, (state) => state.status === 'no-room' && state.canManage === true);

    homeserver.failNextMatching(/\/createRoom$/, 400, {
      errcode: 'M_ROOM_IN_USE',
      error: 'Alias in use',
    });
    homeserver.addRoom({id: '!racer:x', alias, name: 'Project', creator: bob, roomVersion: '12'});
    await chat.setUp();
    const state = await spaceState(chat, 'member');
    expect(state.roomId).toBe('!racer:x');
    expect(state.error).toBeNull();
    expect(homeserver.createdRooms).toEqual([]);
  });
});

describe('space chat reconciliation', () => {
  it('as moderator invites missing users, removes former members, sets levels and renames', async () => {
    const {homeserver, start, open} = setup([
      {userId: 'alice-id', role: 'manager'},
      {userId: 'bob-id', role: 'manager'},
      {userId: 'carol-id', role: 'viewer'},
      {userId: 'dave-id', role: 'viewer'},
    ]);
    homeserver.addRoom({
      id: '!manage:x',
      alias,
      name: 'Old name',
      creator: alice,
      roomVersion: '12',
      members: {
        [bob]: {membership: 'join', displayName: 'Bob', powerLevel: 0},
        [carol]: {membership: 'join', displayName: 'Carol', powerLevel: 50},
        [former]: {membership: 'join', displayName: 'Former', powerLevel: 0},
      },
      powerLevels: {
        invite: 0,
        kick: 50,
        state_default: 50,
        events: {'m.room.name': 50, 'm.room.power_levels': 50},
      },
    });
    const client = start();
    await ready(client);
    const chat = open(client);
    await waitFor(chat.state, (state) => state.status === 'member' && state.reconcile === 'done');

    expect(member(homeserver, '!manage:x', dave)).toMatchObject({membership: 'invite'});
    expect(member(homeserver, '!manage:x', former)).toMatchObject({membership: 'leave'});
    expect(member(homeserver, '!manage:x', bob)).toMatchObject({powerLevel: 50});
    expect(member(homeserver, '!manage:x', carol)).toMatchObject({powerLevel: 0});
    expect(stateEvent(homeserver, '!manage:x', 'm.room.name')?.content).toEqual({name: 'Project'});
  });

  it('reconciles assistants for a group member and keeps them when reopened', async () => {
    const {homeserver, mockDirectory, start, open} = setup([
      {userId: 'alice-id', role: 'manager'},
      {groupId: 'assistant-group', role: 'manager'},
    ]);
    mockDirectory.addGroup({
      id: 'assistant-group',
      displayName: 'Assistant access',
      memberIds: ['assistant-id'],
    });
    homeserver.addRoom({
      id: '!assistants:x',
      alias,
      name: 'Project',
      creator: alice,
      roomVersion: '12',
      members: {
        [claude]: {membership: 'join', displayName: 'Claude', powerLevel: 50},
      },
      powerLevels: {
        invite: 0,
        kick: 50,
        state_default: 50,
        events: {'m.room.name': 50, 'm.room.power_levels': 50},
      },
    });
    const client = start();
    await ready(client);
    const first = open(client, undefined, 'Project', assistantConfig);
    await waitFor(
      first.state,
      (state) => state.status === 'member' && state.reconcile === 'done',
    );

    const settingsWrites = replyModeWrites(homeserver, '!assistants:x');
    expect(settingsWrites).toHaveLength(1);
    expect(JSON.parse(settingsWrites[0].request.body ?? '{}')).toEqual({value: 'mentions'});
    const assistantInvite = homeserver.requests.findIndex((request) => {
      if (request.method !== 'POST' || !request.url.endsWith('/invite')) return false;
      return (JSON.parse(request.body ?? '{}') as {user_id?: string}).user_id === mistral;
    });
    expect(assistantInvite).toBeGreaterThan(settingsWrites[0].index);
    expect(
      stateEvent(homeserver, '!assistants:x', 'io.mindroom.room_settings', 'reply_mode')
        ?.content,
    ).toEqual({value: 'mentions'});
    expect(member(homeserver, '!assistants:x', mistral)).toMatchObject({
      membership: 'invite',
      powerLevel: 0,
    });
    expect(member(homeserver, '!assistants:x', claude)).toMatchObject({
      membership: 'join',
      powerLevel: 0,
    });

    first.stop();
    const reopened = open(client, undefined, 'Project', assistantConfig);
    await waitFor(
      reopened.state,
      (state) => state.status === 'member' && state.reconcile === 'done',
    );
    expect(member(homeserver, '!assistants:x', claude)).toMatchObject({membership: 'join'});
    expect(member(homeserver, '!assistants:x', mistral)).toMatchObject({
      membership: 'invite',
    });
    expect(replyModeWrites(homeserver, '!assistants:x')).toHaveLength(1);
  });

  it('removes configured assistants when their OpenCloud account is not a space member', async () => {
    const {homeserver, start, open} = setup([{userId: 'alice-id', role: 'manager'}]);
    homeserver.addRoom({
      id: '!assistants-removed:x',
      alias,
      name: 'Project',
      creator: alice,
      roomVersion: '12',
      members: {[claude]: 'Claude', [mistral]: 'Mistral'},
    });
    const client = start();
    await ready(client);
    const chat = open(client, undefined, 'Project', assistantConfig);
    await waitFor(
      chat.state,
      (state) => state.status === 'member' && state.reconcile === 'done',
    );

    expect(member(homeserver, '!assistants-removed:x', claude)).toMatchObject({
      membership: 'leave',
    });
    expect(member(homeserver, '!assistants-removed:x', mistral)).toMatchObject({
      membership: 'leave',
    });
    expect(replyModeWrites(homeserver, '!assistants-removed:x')).toEqual([]);
  });

  it('continues after a failed assistant invitation and reports a partial result', async () => {
    const {homeserver, start, open} = setup([
      {userId: 'alice-id', role: 'manager'},
      {userId: 'assistant-id', role: 'viewer'},
    ]);
    homeserver.addRoom({
      id: '!assistant-partial:x',
      alias,
      name: 'Project',
      creator: alice,
      roomVersion: '12',
    });
    homeserver.failNextMatching(/\/invite$/, 403, {errcode: 'M_FORBIDDEN', error: 'No'});
    const client = start();
    await ready(client);
    const chat = open(client, undefined, 'Project', assistantConfig);
    await waitFor(chat.state, (state) => state.reconcile === 'partial');

    // Claude sorts first and fails; Mistral's invitation still runs.
    expect(member(homeserver, '!assistant-partial:x', claude)).toBeUndefined();
    expect(member(homeserver, '!assistant-partial:x', mistral)).toMatchObject({
      membership: 'invite',
    });
  });

  it('blocks assistants without reply-mode permission but continues ordinary invitations', async () => {
    const {homeserver, start, open} = setup([
      {userId: 'alice-id', role: 'manager'},
      {userId: 'assistant-id', role: 'viewer'},
      {userId: 'carol-id', role: 'viewer'},
    ]);
    homeserver.addRoom({
      id: '!reply-forbidden:x',
      alias,
      name: 'Project',
      creator: bob,
      roomVersion: '12',
      members: {
        [alice]: {membership: 'join', displayName: 'Alice', powerLevel: 50},
        [bob]: {membership: 'join', displayName: 'Bob'},
      },
      powerLevels: {
        users_default: 0,
        invite: 0,
        kick: 50,
        state_default: 50,
        events: {
          'm.room.name': 50,
          'm.room.power_levels': 50,
          'io.mindroom.room_settings': 51,
        },
      },
    });
    const client = start();
    await ready(client);
    const chat = open(client, undefined, 'Project', assistantConfig);
    await waitFor(chat.state, (state) => state.reconcile === 'partial');

    expect(replyModeWrites(homeserver, '!reply-forbidden:x')).toEqual([]);
    expect(member(homeserver, '!reply-forbidden:x', claude)).toBeUndefined();
    expect(member(homeserver, '!reply-forbidden:x', mistral)).toBeUndefined();
    expect(member(homeserver, '!reply-forbidden:x', carol)).toMatchObject({
      membership: 'invite',
    });
  });

  it('skips assistant invitations after a failed reply-mode write and continues', async () => {
    const {homeserver, start, open} = setup([
      {userId: 'alice-id', role: 'manager'},
      {userId: 'assistant-id', role: 'viewer'},
      {userId: 'carol-id', role: 'viewer'},
    ]);
    homeserver.addRoom({
      id: '!reply-failed:x',
      alias,
      name: 'Project',
      creator: alice,
      roomVersion: '12',
      powerLevels: {
        invite: 0,
        kick: 50,
        state_default: 50,
        events: {'m.room.name': 50, 'm.room.power_levels': 50},
      },
    });
    homeserver.failNextMatching(/\/state\/io\.mindroom\.room_settings\/reply_mode$/, 403, {
      errcode: 'M_FORBIDDEN',
      error: 'No',
    });
    const client = start();
    await ready(client);
    const chat = open(client, undefined, 'Project', assistantConfig);
    await waitFor(chat.state, (state) => state.reconcile === 'partial');

    expect(replyModeWrites(homeserver, '!reply-failed:x')).toHaveLength(1);
    expect(member(homeserver, '!reply-failed:x', claude)).toBeUndefined();
    expect(member(homeserver, '!reply-failed:x', mistral)).toBeUndefined();
    expect(member(homeserver, '!reply-failed:x', carol)).toMatchObject({
      membership: 'invite',
    });
    expect(
      stateEvent(homeserver, '!reply-failed:x', 'io.mindroom.room_settings', 'reply_mode'),
    ).toBeUndefined();
  });

  it('as non-moderator only invites and leaves levels, former members and name alone', async () => {
    const {homeserver, start, open} = setup([
      {userId: 'alice-id', role: 'viewer'},
      {userId: 'bob-id', role: 'manager'},
      {userId: 'carol-id', role: 'viewer'},
    ]);
    homeserver.addRoom({
      id: '!member:x',
      alias,
      name: 'Old name',
      creator: bob,
      roomVersion: '12',
      members: {[bob]: 'Bob', [former]: 'Former'},
      powerLevels: {
        invite: 0,
        kick: 50,
        state_default: 50,
        events: {'m.room.name': 50, 'm.room.power_levels': 50},
      },
    });
    const client = start();
    await ready(client);
    const chat = open(client);
    await waitFor(chat.state, (state) => state.status === 'member' && state.reconcile === 'done');

    expect(member(homeserver, '!member:x', carol)).toMatchObject({membership: 'invite'});
    expect(member(homeserver, '!member:x', former)).toMatchObject({membership: 'join'});
    expect(stateEvent(homeserver, '!member:x', 'm.room.name')?.content).toEqual({name: 'Old name'});
  });

  it('changes nothing when the space members are unreadable but keeps the chat selected', async () => {
    const {homeserver, mockDirectory, start, open} = setup([
      {userId: 'alice-id', role: 'manager'},
      {userId: 'bob-id', role: 'viewer'},
    ]);
    homeserver.addRoom({
      id: '!offline-directory:x',
      alias,
      name: 'Old name',
      creator: alice,
      roomVersion: '12',
      members: {[former]: 'Former'},
    });
    const client = start();
    await ready(client);
    mockDirectory.fail(true);
    const chat = open(client);
    await waitFor(
      chat.state,
      (state) => state.status === 'member' && state.reconcile === 'members-unreadable',
    );

    expect(writingRequests(homeserver)).toEqual([]);
    expect(member(homeserver, '!offline-directory:x', bob)).toBeUndefined();
    expect(member(homeserver, '!offline-directory:x', former)).toMatchObject({membership: 'join'});
    expect(stateEvent(homeserver, '!offline-directory:x', 'm.room.name')?.content).toEqual({
      name: 'Old name',
    });
    expect(client.state.getSnapshot().timeline?.roomId).toBe('!offline-directory:x');
  });

  it('continues after one failed Matrix action and reports a partial result', async () => {
    const {homeserver, start, open} = setup([
      {userId: 'alice-id', role: 'manager'},
      {userId: 'bob-id', role: 'viewer'},
      {userId: 'carol-id', role: 'viewer'},
    ]);
    homeserver.addRoom({
      id: '!partial:x',
      alias,
      name: 'Old name',
      creator: alice,
      roomVersion: '12',
    });
    homeserver.failNextMatching(/\/invite$/, 403, {errcode: 'M_FORBIDDEN', error: 'No'});
    const client = start();
    await ready(client);
    const chat = open(client);
    await waitFor(chat.state, (state) => state.reconcile === 'partial');

    // Bob's sorted invitation fails; Carol's and the rename still run.
    expect(member(homeserver, '!partial:x', bob)).toBeUndefined();
    expect(member(homeserver, '!partial:x', carol)).toMatchObject({membership: 'invite'});
    expect(stateEvent(homeserver, '!partial:x', 'm.room.name')?.content).toEqual({name: 'Project'});
  });

  it('runs reconciliation only once even when opening is retried', async () => {
    const {homeserver, mockDirectory, start, open} = setup();
    homeserver.addRoom({id: '!once:x', alias, name: 'Project', creator: alice, roomVersion: '12'});
    const client = start();
    await ready(client);
    const chat = open(client);
    await waitFor(chat.state, (state) => state.reconcile === 'done');
    const directoryRequests = mockDirectory.requests.length;
    const matrixWrites = writingRequests(homeserver).length;

    await chat.retry();
    await spaceState(chat, 'member');
    expect(mockDirectory.requests).toHaveLength(directoryRequests);
    expect(writingRequests(homeserver)).toHaveLength(matrixWrites);
  });
});
