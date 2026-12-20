import {parseAssistantUser} from '../config';
import {directUserId} from '../matrix/direct';

export type SpaceMember = {
  userId: string;
  displayName: string;
  manager: boolean;
};

export type SpaceMembers = {
  members: SpaceMember[];
  ownManager: boolean;
  skipped: number;
  /** Set when an assistant username was supplied and resolved directly or via a group. */
  assistantAccountMember?: boolean;
};

export type DirectoryUser = {
  id: string;
  displayName?: string;
  onPremisesSamAccountName?: string;
};

export type SpacePermission = {
  roleIds: string[];
  user?: {id: string; displayName?: string};
  group?: {id: string; displayName?: string};
};

export type SpaceDirectory = {
  /** Every method rejects on request failures and malformed answers. */
  listPermissions(
    spaceId: string,
    options?: {signal?: AbortSignal},
  ): Promise<{
    permissions: SpacePermission[];
    roles: Array<{id: string; displayName?: string}>;
  }>;
  groupMembers(groupId: string, options?: {signal?: AbortSignal}): Promise<DirectoryUser[]>;
  user(userId: string, options?: {signal?: AbortSignal}): Promise<DirectoryUser>;
};

// OpenCloud 9.3.0 (tag v9.3.0, commit c7e987da9836e5542db0efd81ea54cc2ccba8b4d),
// services/graph/pkg/unifiedrole/roles.go: UnifiedRoleManagerID. This is the only
// built-in space role with AddGrant, UpdateGrant and RemoveGrant; see also
// vendor/github.com/opencloud-eu/reva/v3/pkg/conversions/role.go: NewManagerRole.
// https://github.com/opencloud-eu/opencloud/blob/v9.3.0/services/graph/pkg/unifiedrole/roles.go#L56-L57
// The displayName is localized using Accept-Language in LocalizeRole, so role
// recognition must use this stable ID, never "Can manage" or a translation.
export const spaceManagerRoleId = '312c0871-5ef7-4b3a-85b6-0e4074c64049';

const maxConcurrentRequests = 6;

type PermissionGrant = {
  displayName?: string;
  manager: boolean;
};

type AggregateUser = {
  id: string;
  manager: boolean;
  directDisplayName?: string;
  directUsername?: string;
  groupDisplayName?: string;
  groupUsername?: string;
};

type Lookup =
  | {kind: 'user'; id: string}
  | {kind: 'group'; id: string};

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function malformed(field: string): Error {
  return new Error(`Malformed space directory response: ${field}`);
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('The request was aborted', 'AbortError');
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw abortReason(signal);
}

async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  callback: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let failed = false;
  let failure: unknown;

  const worker = async (): Promise<void> => {
    while (!failed) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      try {
        results[index] = await callback(items[index], index);
      } catch (error) {
        if (!failed) {
          failed = true;
          failure = error;
        }
        return;
      }
    }
  };

  await Promise.all(
    Array.from({length: Math.min(limit, items.length)}, () => worker()),
  );
  if (failed) throw failure;
  return results;
}

function validateDirectoryUser(user: DirectoryUser, field: string, expectedId?: string): void {
  if (typeof user !== 'object' || user === null || Array.isArray(user)) {
    throw malformed(field);
  }
  if (typeof user.id !== 'string' || user.id.length === 0) throw malformed(`${field}.id`);
  if (expectedId !== undefined && user.id !== expectedId) throw malformed(`${field}.id`);
  if (user.displayName !== undefined && typeof user.displayName !== 'string') {
    throw malformed(`${field}.displayName`);
  }
  if (
    user.onPremisesSamAccountName !== undefined &&
    typeof user.onPremisesSamAccountName !== 'string'
  ) {
    throw malformed(`${field}.onPremisesSamAccountName`);
  }
}

function permissionTarget(permission: SpacePermission): {
  kind: 'user' | 'group';
  id: string;
  displayName?: string;
} | null {
  if (typeof permission !== 'object' || permission === null || Array.isArray(permission)) {
    throw malformed('permissions[]');
  }
  const hasUser = permission.user !== undefined;
  const hasGroup = permission.group !== undefined;
  if (!hasUser && !hasGroup) return null;
  if (hasUser && hasGroup) throw malformed('permissions[].grantedToV2');

  const target = hasUser ? permission.user : permission.group;
  const kind = hasUser ? 'user' : 'group';
  if (typeof target !== 'object' || target === null || Array.isArray(target)) {
    throw malformed(`permissions[].${kind}`);
  }
  if (typeof target.id !== 'string' || target.id.length === 0) {
    throw malformed(`permissions[].${kind}.id`);
  }
  if (target.displayName !== undefined && typeof target.displayName !== 'string') {
    throw malformed(`permissions[].${kind}.displayName`);
  }
  if (
    !Array.isArray(permission.roleIds) ||
    permission.roleIds.some((roleId) => typeof roleId !== 'string')
  ) {
    throw malformed('permissions[].roleIds');
  }
  return {kind, id: target.id, ...(target.displayName !== undefined ? {displayName: target.displayName} : {})};
}

function validateRoles(roles: Array<{id: string; displayName?: string}>): void {
  if (!Array.isArray(roles)) throw malformed('roles');
  for (const role of roles) {
    if (typeof role !== 'object' || role === null || Array.isArray(role)) {
      throw malformed('roles[]');
    }
    if (typeof role.id !== 'string' || role.id.length === 0) throw malformed('roles[].id');
    if (role.displayName !== undefined && typeof role.displayName !== 'string') {
      throw malformed('roles[].displayName');
    }
  }
}

function grant(previous: PermissionGrant | undefined, manager: boolean, displayName?: string): PermissionGrant {
  return {
    manager: previous?.manager || manager,
    ...(previous?.displayName || displayName
      ? {displayName: previous?.displayName || displayName}
      : {}),
  };
}

/**
 * Resolves direct and group permissions without ever returning a partial result.
 * Direct users and groups are each looked up once, with at most six requests in
 * flight. Group expansion already contains the users' directory attributes.
 */
export async function readSpaceMembers(
  directory: SpaceDirectory,
  spaceId: string,
  own: {openCloudUserId: string; matrixUserId: string},
  options?: {signal?: AbortSignal; assistantUser?: string},
): Promise<SpaceMembers> {
  const signal = options?.signal;
  const assistantUser = parseAssistantUser(options?.assistantUser) ?? '';
  const comparedAssistantUser = assistantUser.toLowerCase();
  const excludedAssistantId =
    assistantUser === '' ? null : directUserId(assistantUser, own.matrixUserId);
  throwIfAborted(signal);
  const listing = await directory.listPermissions(spaceId, {signal});
  throwIfAborted(signal);
  if (
    typeof listing !== 'object' ||
    listing === null ||
    !Array.isArray(listing.permissions)
  ) {
    throw malformed('permissions');
  }
  validateRoles(listing.roles);

  const direct = new Map<string, PermissionGrant>();
  const groups = new Map<string, PermissionGrant>();
  for (const permission of listing.permissions) {
    const target = permissionTarget(permission);
    // Links and other permissions without grantedToV2 do not describe members.
    if (target === null) continue;
    const manager = permission.roleIds.includes(spaceManagerRoleId);
    const targetMap = target.kind === 'user' ? direct : groups;
    targetMap.set(
      target.id,
      grant(targetMap.get(target.id), manager, target.displayName),
    );
  }

  const lookups: Lookup[] = [
    [...direct.keys()].sort(compareStrings).map((id): Lookup => ({kind: 'user', id})),
    [...groups.keys()].sort(compareStrings).map((id): Lookup => ({kind: 'group', id})),
  ].flat();

  const lookedUp = await mapLimited(lookups, maxConcurrentRequests, async (lookup) => {
    throwIfAborted(signal);
    if (lookup.kind === 'user') {
      const user = await directory.user(lookup.id, {signal});
      throwIfAborted(signal);
      validateDirectoryUser(user, 'user', lookup.id);
      return {lookup, user} as const;
    }
    const members = await directory.groupMembers(lookup.id, {signal});
    throwIfAborted(signal);
    if (!Array.isArray(members)) throw malformed('group.members');
    members.forEach((member, index) => validateDirectoryUser(member, `group.members[${index}]`));
    return {lookup, members} as const;
  });
  throwIfAborted(signal);

  const users = new Map<string, AggregateUser>();
  for (const [id, permission] of direct) {
    users.set(id, {
      id,
      manager: permission.manager,
      ...(permission.displayName ? {directDisplayName: permission.displayName} : {}),
    });
  }

  for (const result of lookedUp) {
    if (result.lookup.kind !== 'user') continue;
    const aggregate = users.get(result.lookup.id);
    if (!aggregate) throw malformed('user');
    aggregate.directUsername = result.user.onPremisesSamAccountName;
    if (result.user.displayName) aggregate.directDisplayName = result.user.displayName;
  }

  for (const result of lookedUp) {
    if (result.lookup.kind !== 'group') continue;
    const permission = groups.get(result.lookup.id);
    if (!permission) throw malformed('group');
    const members = [...result.members].sort((left, right) => compareStrings(left.id, right.id));
    for (const member of members) {
      let aggregate = users.get(member.id);
      if (!aggregate) {
        aggregate = {id: member.id, manager: false};
        users.set(member.id, aggregate);
      }
      aggregate.manager = aggregate.manager || permission.manager;
      if (!aggregate.groupDisplayName && member.displayName) {
        aggregate.groupDisplayName = member.displayName;
      }
      if (aggregate.groupUsername === undefined) {
        aggregate.groupUsername = member.onPremisesSamAccountName;
      }
    }
  }

  const byMatrixId = new Map<string, SpaceMember>();
  let skipped = 0;
  let assistantAccountMember = false;
  const aggregates = [...users.values()].sort((left, right) => compareStrings(left.id, right.id));
  for (const aggregate of aggregates) {
    if (
      comparedAssistantUser !== '' &&
      [aggregate.directUsername, aggregate.groupUsername].some(
        (username) => username?.toLowerCase() === comparedAssistantUser,
      )
    ) {
      assistantAccountMember = true;
    }

    const username = aggregate.directUsername ?? aggregate.groupUsername;
    const userId =
      username === undefined ? null : directUserId(username, own.matrixUserId);
    if (userId === null) {
      skipped += 1;
      continue;
    }
    // The OpenCloud account only authorizes the configured bot accounts. Its own
    // derived Matrix ID is never a desired room member, even if it has Can manage.
    if (userId === excludedAssistantId) continue;

    const displayName =
      aggregate.directDisplayName ||
      aggregate.groupDisplayName ||
      username ||
      aggregate.id;
    const previous = byMatrixId.get(userId);
    if (previous) {
      previous.manager = previous.manager || aggregate.manager;
    } else {
      byMatrixId.set(userId, {userId, displayName, manager: aggregate.manager});
    }
  }

  return {
    members: [...byMatrixId.values()].sort((left, right) =>
      compareStrings(left.userId, right.userId),
    ),
    ownManager: users.get(own.openCloudUserId)?.manager ?? false,
    skipped,
    ...(assistantUser === '' ? {} : {assistantAccountMember}),
  };
}
