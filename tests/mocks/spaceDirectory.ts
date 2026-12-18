import type {GraphGet} from '../../src/space/graphDirectory';
import {spaceManagerRoleId} from '../../src/space/members';

export type MockSpaceUser = {
  id: string;
  displayName: string;
  username: string;
};

export type MockSpaceGroup = {
  id: string;
  displayName: string;
  memberIds: string[];
};

export type MockSpaceRole = 'viewer' | 'editor' | 'manager';

export type MockSpaceMember = {
  userId?: string;
  groupId?: string;
  role: MockSpaceRole;
};

export type MockSpaceDefinition = {
  members: MockSpaceMember[];
};

export type MockSpaceRequest = {
  method: string;
  url: string;
};

export type MockSpaceResponse = {
  status: number;
  headers: Record<string, string>;
  body: string;
};

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
};

// Space viewer/editor IDs from opencloud-eu/opencloud v9.3.0,
// services/graph/pkg/unifiedrole/roles.go. The manager ID is shared with the
// production logic so fixtures cannot accidentally recognize a different role.
const roleIds: Record<MockSpaceRole, string> = {
  viewer: 'a8d5fe5e-96e3-418d-825b-534dbdf22b99',
  editor: '58c63c02-1d89-4572-916a-870abc5a1b7d',
  manager: spaceManagerRoleId,
};

const roleDisplayNames: Record<MockSpaceRole, string> = {
  viewer: 'Can view',
  editor: 'Can edit',
  manager: 'Can manage',
};

function decodedSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/**
 * Synchronous Graph fixture for unit tests and Playwright routes. `graphGet`
 * adapts the same responses to the GraphGet interface used by the production
 * directory adapter.
 */
export function createMockSpaceDirectory() {
  const users = new Map<string, MockSpaceUser>();
  const groups = new Map<string, MockSpaceGroup>();
  const spaces = new Map<string, MockSpaceDefinition>();
  const requests: MockSpaceRequest[] = [];
  let failing = false;

  const json = (status: number, body: unknown): MockSpaceResponse => ({
    status,
    headers: {...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store'},
    body: JSON.stringify(body),
  });
  const error = (status: number, code: string, message: string): MockSpaceResponse =>
    json(status, {error: {code, message}});

  function addUser(user: MockSpaceUser): void {
    users.set(user.id, {...user});
  }

  function addGroup(group: MockSpaceGroup): void {
    groups.set(group.id, {...group, memberIds: [...group.memberIds]});
  }

  function setSpace(spaceId: string, space: MockSpaceDefinition | null): void {
    if (space === null) {
      spaces.delete(spaceId);
      return;
    }
    for (const member of space.members) {
      const hasUser = typeof member.userId === 'string' && member.userId.length > 0;
      const hasGroup = typeof member.groupId === 'string' && member.groupId.length > 0;
      if (hasUser === hasGroup) {
        throw new Error('A mock space member needs exactly one of userId or groupId');
      }
      if (!(member.role in roleIds)) throw new Error('Unknown mock space role');
    }
    spaces.set(spaceId, {
      members: space.members.map((member) => ({...member})),
    });
  }

  function removeSpace(spaceId: string): void {
    spaces.delete(spaceId);
  }

  function fail(value: boolean): void {
    failing = value;
  }

  function permissions(spaceId: string): MockSpaceResponse {
    const space = spaces.get(spaceId);
    if (!space) return error(404, 'itemNotFound', 'Unknown mock space');

    const value = space.members.map((member, index) => {
      const userId = member.userId;
      const groupId = member.groupId;
      const identity = userId
        ? {
            user: {
              id: userId,
              displayName: users.get(userId)?.displayName ?? userId,
            },
          }
        : {
            group: {
              id: groupId,
              displayName: groups.get(groupId ?? '')?.displayName ?? groupId,
            },
          };
      return {
        id: `permission-${index + 1}`,
        roles: [roleIds[member.role]],
        grantedToV2: identity,
      };
    });

    return json(200, {
      value,
      '@libre.graph.permissions.roles.allowedValues': (
        ['viewer', 'editor', 'manager'] as const
      ).map((role) => ({id: roleIds[role], displayName: roleDisplayNames[role]})),
    });
  }

  function group(groupId: string): MockSpaceResponse {
    const mockGroup = groups.get(groupId);
    if (!mockGroup) return error(404, 'itemNotFound', 'Unknown mock group');
    const members = [];
    for (const memberId of mockGroup.memberIds) {
      const user = users.get(memberId);
      if (!user) return error(500, 'generalException', 'Unknown user in mock group');
      members.push({
        id: user.id,
        displayName: user.displayName,
        onPremisesSamAccountName: user.username,
        userType: 'Member',
      });
    }
    return json(200, {
      id: mockGroup.id,
      displayName: mockGroup.displayName,
      members,
    });
  }

  function user(userId: string): MockSpaceResponse {
    const mockUser = users.get(userId);
    if (!mockUser) return error(404, 'itemNotFound', 'Unknown mock user');
    return json(200, {
      id: mockUser.id,
      displayName: mockUser.displayName,
      onPremisesSamAccountName: mockUser.username,
      userType: 'Member',
    });
  }

  /** Answers the three GET endpoints; unknown spaces, groups and users are 404. */
  function respond(request: MockSpaceRequest): MockSpaceResponse {
    requests.push({method: request.method, url: request.url});
    if (failing) return error(500, 'generalException', 'Mocked directory failure');

    let url: URL;
    try {
      url = new URL(request.url, 'https://directory.invalid');
    } catch {
      return error(400, 'invalidRequest', 'Invalid mock request URL');
    }
    if (request.method !== 'GET') {
      return error(404, 'notFound', 'Not the mocked space directory');
    }

    const permissionMatch = url.pathname.match(
      /^\/graph\/v1beta1\/drives\/([^/]+)\/root\/permissions$/,
    );
    if (permissionMatch) {
      const spaceId = decodedSegment(permissionMatch[1]);
      return spaceId === null
        ? error(400, 'invalidRequest', 'Invalid encoded space id')
        : permissions(spaceId);
    }

    const groupMatch = url.pathname.match(/^\/graph\/v1.0\/groups\/([^/]+)$/);
    if (groupMatch) {
      if (url.searchParams.get('$expand') !== 'members') {
        return error(400, 'invalidRequest', '$expand=members is required');
      }
      const groupId = decodedSegment(groupMatch[1]);
      return groupId === null
        ? error(400, 'invalidRequest', 'Invalid encoded group id')
        : group(groupId);
    }

    const userMatch = url.pathname.match(/^\/graph\/v1.0\/users\/([^/]+)$/);
    if (userMatch) {
      const userId = decodedSegment(userMatch[1]);
      return userId === null
        ? error(400, 'invalidRequest', 'Invalid encoded user id')
        : user(userId);
    }

    return error(404, 'notFound', 'Not the mocked space directory');
  }

  const aborted = () => new DOMException('The request was aborted', 'AbortError');
  const graphGet: GraphGet = async (path, options) => {
    const signal = options?.signal;
    if (signal?.aborted) throw aborted();
    const response = respond({method: 'GET', url: `https://directory.invalid/${path}`});
    if (signal?.aborted) throw aborted();
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`The space directory answered with status ${response.status}`);
    }
    return JSON.parse(response.body) as unknown;
  };

  return {addUser, addGroup, setSpace, removeSpace, fail, respond, requests, graphGet};
}

export type MockSpaceDirectory = ReturnType<typeof createMockSpaceDirectory>;
