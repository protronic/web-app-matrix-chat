import {describe, expect, it, vi} from 'vitest';
import {graphSpaceDirectory} from '../../src/space/graphDirectory';
import {
  readSpaceMembers,
  spaceManagerRoleId,
  type DirectoryUser,
  type SpaceDirectory,
  type SpacePermission,
} from '../../src/space/members';
import {createMockSpaceDirectory} from '../mocks/spaceDirectory';

const spaceId = 'storage$ABC-123!opaque';
const own = {openCloudUserId: 'own-id', matrixUserId: '@alice:matrix.test'};
const allowedValuesKey = '@libre.graph.permissions.roles.allowedValues';

function directory(overrides: Partial<SpaceDirectory> = {}): SpaceDirectory {
  return {
    listPermissions: async () => ({permissions: [], roles: []}),
    groupMembers: async () => [],
    user: async (id) => ({id}),
    ...overrides,
  };
}

function addUser(
  mock: ReturnType<typeof createMockSpaceDirectory>,
  id: string,
  username: string,
  displayName = id,
): void {
  mock.addUser({id, username, displayName});
}

describe('graphSpaceDirectory with the Graph mock', () => {
  it('maps the real response shapes and encodes every id as a path segment', async () => {
    const mock = createMockSpaceDirectory();
    addUser(mock, 'user/1', 'Alice', 'Alice Example');
    mock.addGroup({id: 'group/1', displayName: 'Project group', memberIds: ['user/1']});
    mock.setSpace(spaceId, {
      members: [
        {userId: 'user/1', role: 'viewer'},
        {groupId: 'group/1', role: 'manager'},
      ],
    });
    const graph = graphSpaceDirectory(mock.graphGet);

    const listing = await graph.listPermissions(spaceId);
    expect(listing.permissions).toEqual([
      {roleIds: [expect.any(String)], user: {id: 'user/1', displayName: 'Alice Example'}},
      {
        roleIds: [spaceManagerRoleId],
        group: {id: 'group/1', displayName: 'Project group'},
      },
    ]);
    expect(listing.roles).toEqual(
      expect.arrayContaining([{id: spaceManagerRoleId, displayName: 'Can manage'}]),
    );
    expect(await graph.groupMembers('group/1')).toEqual([
      {
        id: 'user/1',
        displayName: 'Alice Example',
        onPremisesSamAccountName: 'Alice',
      },
    ]);
    expect(await graph.user('user/1')).toEqual({
      id: 'user/1',
      displayName: 'Alice Example',
      onPremisesSamAccountName: 'Alice',
    });

    expect(mock.requests.map((request) => request.url)).toEqual([
      `https://directory.invalid/graph/v1beta1/drives/${encodeURIComponent(spaceId)}/root/permissions`,
      'https://directory.invalid/graph/v1.0/groups/group%2F1?$expand=members',
      'https://directory.invalid/graph/v1.0/users/user%2F1',
    ]);
  });

  it('answers unknown spaces with 404, supports removal and can fail every request', async () => {
    const mock = createMockSpaceDirectory();
    const path = `https://directory.invalid/graph/v1beta1/drives/${encodeURIComponent(spaceId)}/root/permissions`;
    expect(mock.respond({method: 'GET', url: path}).status).toBe(404);

    mock.setSpace(spaceId, {members: []});
    const response = mock.respond({method: 'GET', url: path});
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toHaveProperty(allowedValuesKey);

    mock.fail(true);
    expect(mock.respond({method: 'GET', url: path}).status).toBe(500);
    await expect(graphSpaceDirectory(mock.graphGet).listPermissions(spaceId)).rejects.toThrow(
      'status 500',
    );
    mock.fail(false);
    expect(mock.respond({method: 'GET', url: path}).status).toBe(200);

    mock.removeSpace(spaceId);
    expect(mock.respond({method: 'GET', url: path}).status).toBe(404);
    mock.setSpace(spaceId, {members: []});
    mock.setSpace(spaceId, null);
    expect(mock.respond({method: 'GET', url: path}).status).toBe(404);
  });
});

describe('readSpaceMembers', () => {
  it('deduplicates direct users, ignores links and counts invalid usernames once', async () => {
    const permissions: SpacePermission[] = [
      {roleIds: ['viewer'], user: {id: 'own-id', displayName: 'Permission Alice'}},
      {roleIds: ['editor'], user: {id: 'bob-id', displayName: 'Bob'}},
      {roleIds: [spaceManagerRoleId], user: {id: 'bob-id'}},
      {roleIds: ['viewer'], user: {id: 'bad-id'}},
      {roleIds: [spaceManagerRoleId], user: {id: 'bad-id'}},
      {roleIds: ['custom-manager'], user: {id: 'dave-id'}},
      {roleIds: [spaceManagerRoleId]},
    ];
    const users: Record<string, DirectoryUser> = {
      'own-id': {id: 'own-id', displayName: 'Alice Example', onPremisesSamAccountName: 'Alice'},
      'bob-id': {id: 'bob-id', displayName: 'Bob Example', onPremisesSamAccountName: 'Bob'},
      'bad-id': {id: 'bad-id', displayName: 'Bad Name', onPremisesSamAccountName: 'bad name'},
      'dave-id': {id: 'dave-id', displayName: 'Dave Example', onPremisesSamAccountName: 'Dave'},
    };
    const user = vi.fn(async (id: string) => users[id]);
    const groupMembers = vi.fn(async () => []);
    const graph = directory({
      listPermissions: async () => ({
        permissions,
        roles: [
          {id: spaceManagerRoleId, displayName: 'Kann verwalten'},
          // A localized or custom display name alone must not grant manager.
          {id: 'custom-manager', displayName: 'Can manage'},
        ],
      }),
      user,
      groupMembers,
    });

    const result = await readSpaceMembers(graph, spaceId, own);
    expect(result).toEqual({
      members: [
        {userId: '@alice:matrix.test', displayName: 'Alice Example', manager: false},
        {userId: '@bob:matrix.test', displayName: 'Bob Example', manager: true},
        {userId: '@dave:matrix.test', displayName: 'Dave Example', manager: false},
      ],
      ownManager: false,
      skipped: 1,
    });
    expect(user.mock.calls.map(([id]) => id).sort()).toEqual([
      'bad-id',
      'bob-id',
      'dave-id',
      'own-id',
    ]);
    expect(groupMembers).not.toHaveBeenCalled();
  });

  it('resolves groups, detects ownManager through a group and merges direct membership', async () => {
    const mock = createMockSpaceDirectory();
    addUser(mock, 'own-id', 'Alice', 'Alice Example');
    addUser(mock, 'bob-id', 'Bob', 'Bob Example');
    addUser(mock, 'carol-id', 'carol smith', 'Carol Example');
    addUser(mock, 'erin-id', 'Erin', 'Erin Example');
    addUser(mock, 'frank-id', 'Frank', 'Frank Example');
    mock.addGroup({
      id: 'group-id',
      displayName: 'Managers',
      memberIds: ['own-id', 'bob-id', 'carol-id', 'erin-id'],
    });
    mock.setSpace(spaceId, {
      members: [
        {userId: 'own-id', role: 'viewer'},
        {groupId: 'group-id', role: 'manager'},
        {groupId: 'group-id', role: 'viewer'},
        {userId: 'bob-id', role: 'editor'},
        {userId: 'carol-id', role: 'viewer'},
        {userId: 'frank-id', role: 'viewer'},
      ],
    });

    const result = await readSpaceMembers(graphSpaceDirectory(mock.graphGet), spaceId, own);
    expect(result).toEqual({
      members: [
        {userId: '@alice:matrix.test', displayName: 'Alice Example', manager: true},
        {userId: '@bob:matrix.test', displayName: 'Bob Example', manager: true},
        {userId: '@erin:matrix.test', displayName: 'Erin Example', manager: true},
        {userId: '@frank:matrix.test', displayName: 'Frank Example', manager: false},
      ],
      ownManager: true,
      skipped: 1,
    });

    const userRequests = mock.requests.filter((request) => request.url.includes('/users/'));
    expect(userRequests.map((request) => request.url).sort()).toEqual([
      'https://directory.invalid/graph/v1.0/users/bob-id',
      'https://directory.invalid/graph/v1.0/users/carol-id',
      'https://directory.invalid/graph/v1.0/users/frank-id',
      'https://directory.invalid/graph/v1.0/users/own-id',
    ]);
    expect(mock.requests.filter((request) => request.url.includes('/groups/'))).toHaveLength(1);
  });

  it('uses group attributes when a direct answer has no username', async () => {
    const graph = directory({
      listPermissions: async () => ({
        permissions: [
          {roleIds: ['viewer'], user: {id: 'own-id'}},
          {roleIds: [spaceManagerRoleId], group: {id: 'group-id'}},
        ],
        roles: [],
      }),
      user: async () => ({id: 'own-id', displayName: 'Alice Example'}),
      groupMembers: async () => [
        {id: 'own-id', onPremisesSamAccountName: 'Alice'},
      ],
    });
    await expect(readSpaceMembers(graph, spaceId, own)).resolves.toEqual({
      members: [{userId: '@alice:matrix.test', displayName: 'Alice Example', manager: true}],
      ownManager: true,
      skipped: 0,
    });
  });

  it('detects a direct assistant account case-insensitively and excludes its derived manager ID', async () => {
    const graph = directory({
      listPermissions: async () => ({
        permissions: [
          {roleIds: ['viewer'], user: {id: 'own-id'}},
          {roleIds: [spaceManagerRoleId], user: {id: 'assistant-id'}},
        ],
        roles: [],
      }),
      user: async (id) =>
        id === 'own-id'
          ? {id, displayName: 'Alice Example', onPremisesSamAccountName: 'Alice'}
          : {id, displayName: 'Assistant account', onPremisesSamAccountName: 'KieXT'},
    });

    await expect(
      readSpaceMembers(
        graph,
        spaceId,
        {...own, matrixUserId: '@alice:matrix.example.org'},
        {assistantUser: 'kiext'},
      ),
    ).resolves.toEqual({
      members: [
        {
          userId: '@alice:matrix.example.org',
          displayName: 'Alice Example',
          manager: false,
        },
      ],
      ownManager: false,
      skipped: 0,
      assistantAccountMember: true,
    });
  });

  it('detects an assistant account through a group and still excludes its derived ID', async () => {
    const graph = directory({
      listPermissions: async () => ({
        permissions: [
          {roleIds: ['viewer'], user: {id: 'own-id'}},
          {roleIds: [spaceManagerRoleId], group: {id: 'group-id'}},
        ],
        roles: [],
      }),
      user: async (id) => ({
        id,
        displayName: 'Alice Example',
        onPremisesSamAccountName: 'Alice',
      }),
      groupMembers: async () => [
        {
          id: 'assistant-id',
          displayName: 'Assistant account',
          onPremisesSamAccountName: 'kiext',
        },
      ],
    });

    const result = await readSpaceMembers(
      graph,
      spaceId,
      {...own, matrixUserId: '@alice:matrix.example.org'},
      {assistantUser: 'KIExt'},
    );
    expect(result.assistantAccountMember).toBe(true);
    expect(result.members.map((member) => member.userId)).toEqual([
      '@alice:matrix.example.org',
    ]);
    expect(result.members.some((member) => member.userId === '@kiext:matrix.example.org')).toBe(
      false,
    );
  });

  it('reports an absent assistant account without changing ordinary members', async () => {
    const graph = directory({
      listPermissions: async () => ({
        permissions: [
          {roleIds: ['viewer'], user: {id: 'own-id'}},
          {roleIds: ['viewer'], user: {id: 'bob-id'}},
        ],
        roles: [],
      }),
      user: async (id) => ({
        id,
        onPremisesSamAccountName: id === 'own-id' ? 'Alice' : 'Bob',
      }),
    });

    const result = await readSpaceMembers(graph, spaceId, own, {assistantUser: 'kiext'});
    expect(result.assistantAccountMember).toBe(false);
    expect(result.members.map((member) => member.userId)).toEqual([
      '@alice:matrix.test',
      '@bob:matrix.test',
    ]);
  });

  it('counts a group user without a usable username as skipped', async () => {
    const graph = directory({
      listPermissions: async () => ({
        permissions: [{roleIds: ['viewer'], group: {id: 'group-id'}}],
        roles: [],
      }),
      groupMembers: async () => [{id: 'missing-name', displayName: 'Missing Name'}],
    });
    await expect(readSpaceMembers(graph, spaceId, own)).resolves.toEqual({
      members: [],
      ownManager: false,
      skipped: 1,
    });
  });

  it('rejects when the permission, user or group request fails', async () => {
    const permissionFailure = directory({
      listPermissions: async () => {
        throw new Error('permissions failed');
      },
    });
    await expect(readSpaceMembers(permissionFailure, spaceId, own)).rejects.toThrow(
      'permissions failed',
    );

    const userFailure = directory({
      listPermissions: async () => ({
        permissions: [{roleIds: ['viewer'], user: {id: 'user-id'}}],
        roles: [],
      }),
      user: async () => {
        throw new Error('user failed');
      },
    });
    await expect(readSpaceMembers(userFailure, spaceId, own)).rejects.toThrow('user failed');

    const groupFailure = directory({
      listPermissions: async () => ({
        permissions: [{roleIds: ['viewer'], group: {id: 'group-id'}}],
        roles: [],
      }),
      groupMembers: async () => {
        throw new Error('group failed');
      },
    });
    await expect(readSpaceMembers(groupFailure, spaceId, own)).rejects.toThrow('group failed');
  });

  it('lookups each direct user and group once with at most six requests in flight', async () => {
    const userIds = Array.from({length: 14}, (_, index) => `user-${index}`);
    const groupIds = ['group-a', 'group-b', 'group-c'];
    const permissions: SpacePermission[] = [
      ...userIds.map((id) => ({roleIds: ['viewer'], user: {id}})),
      {roleIds: [spaceManagerRoleId], user: {id: userIds[0]}},
      ...groupIds.map((id) => ({roleIds: ['viewer'], group: {id}})),
    ];
    const userCalls: string[] = [];
    const groupCalls: string[] = [];
    let active = 0;
    let maxActive = 0;
    const work = async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
    };
    const graph = directory({
      listPermissions: async () => ({permissions, roles: []}),
      user: async (id) => {
        userCalls.push(id);
        await work();
        return {id, onPremisesSamAccountName: id};
      },
      groupMembers: async (id) => {
        groupCalls.push(id);
        await work();
        return [];
      },
    });

    const result = await readSpaceMembers(graph, spaceId, own);
    expect(maxActive).toBe(6);
    expect(userCalls.sort()).toEqual([...userIds].sort());
    expect(groupCalls.sort()).toEqual([...groupIds].sort());
    expect(result.members).toHaveLength(userIds.length);
    expect(result.skipped).toBe(0);
  });

  it('does not start a request for an already aborted signal', async () => {
    const listPermissions = vi.fn(async () => ({permissions: [], roles: []}));
    const controller = new AbortController();
    controller.abort();
    await expect(
      readSpaceMembers(directory({listPermissions}), spaceId, own, {signal: controller.signal}),
    ).rejects.toMatchObject({name: 'AbortError'});
    expect(listPermissions).not.toHaveBeenCalled();
  });
});

describe('graphSpaceDirectory validation', () => {
  it.each([
    ['null', null],
    ['missing collections', {}],
    ['invalid value', {value: {}, [allowedValuesKey]: []}],
    ['invalid roles', {value: [], [allowedValuesKey]: {}}],
    [
      'invalid permission roles',
      {value: [{roles: 'manager'}], [allowedValuesKey]: []},
    ],
    [
      'missing identity id',
      {
        value: [{roles: [], grantedToV2: {user: {displayName: 'Alice'}}}],
        [allowedValuesKey]: [],
      },
    ],
    [
      'ambiguous identity',
      {
        value: [
          {
            roles: [],
            grantedToV2: {user: {id: 'u'}, group: {id: 'g'}},
          },
        ],
        [allowedValuesKey]: [],
      },
    ],
    [
      'invalid allowed role',
      {value: [], [allowedValuesKey]: [{displayName: 'Can manage'}]},
    ],
  ])('rejects malformed permissions: %s', async (_name, answer) => {
    const graph = graphSpaceDirectory(async () => answer);
    await expect(graph.listPermissions(spaceId)).rejects.toThrow('Malformed Graph response');
  });

  it.each([
    ['missing members', {}],
    ['invalid members', {members: {}}],
    ['missing member id', {members: [{displayName: 'Alice'}]}],
    ['invalid username', {members: [{id: 'u', onPremisesSamAccountName: 42}]}],
  ])('rejects malformed groups: %s', async (_name, answer) => {
    const graph = graphSpaceDirectory(async () => answer);
    await expect(graph.groupMembers('group-id')).rejects.toThrow('Malformed Graph response');
  });

  it.each([
    ['null', null],
    ['missing id', {displayName: 'Alice'}],
    ['invalid display name', {id: 'u', displayName: 42}],
  ])('rejects malformed users: %s', async (_name, answer) => {
    const graph = graphSpaceDirectory(async () => answer);
    await expect(graph.user('user-id')).rejects.toThrow('Malformed Graph response');
  });

  it('accepts omitted optional user attributes and propagates request failures', async () => {
    await expect(graphSpaceDirectory(async () => ({id: 'u'})).user('u')).resolves.toEqual({id: 'u'});
    await expect(
      graphSpaceDirectory(async () => {
        throw new Error('network failed');
      }).user('u'),
    ).rejects.toThrow('network failed');
  });
});
