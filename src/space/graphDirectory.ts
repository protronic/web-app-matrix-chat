import type {
  DirectoryUser,
  SpaceDirectory,
  SpacePermission,
} from './members';

/** Authenticated GET of an OpenCloud path, returning its parsed JSON body. */
export type GraphGet = (
  path: string,
  options?: {signal?: AbortSignal},
) => Promise<unknown>;

type UnknownRecord = Record<string, unknown>;

function malformed(field: string): Error {
  return new Error(`Malformed Graph response: ${field}`);
}

function record(value: unknown, field: string): UnknownRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw malformed(field);
  }
  return value as UnknownRecord;
}

function array(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) throw malformed(field);
  return value;
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) throw malformed(field);
  return value;
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw malformed(field);
  return value;
}

function stringArray(value: unknown, field: string): string[] {
  return Array.from(array(value, field), (entry) => requiredString(entry, field));
}

function directoryUser(value: unknown, field: string): DirectoryUser {
  const user = record(value, field);
  const id = requiredString(user.id, `${field}.id`);
  const displayName = optionalString(user.displayName, `${field}.displayName`);
  const username = optionalString(
    user.onPremisesSamAccountName,
    `${field}.onPremisesSamAccountName`,
  );
  return {
    id,
    ...(displayName !== undefined ? {displayName} : {}),
    ...(username !== undefined ? {onPremisesSamAccountName: username} : {}),
  };
}

function identity(value: unknown, field: string): {id: string; displayName?: string} | undefined {
  if (value === undefined) return undefined;
  const identityRecord = record(value, field);
  const id = requiredString(identityRecord.id, `${field}.id`);
  const displayName = optionalString(identityRecord.displayName, `${field}.displayName`);
  return {id, ...(displayName !== undefined ? {displayName} : {})};
}

function permission(value: unknown): SpacePermission {
  const permissionRecord = record(value, 'value[]');
  const roleIds =
    permissionRecord.roles === undefined
      ? []
      : stringArray(permissionRecord.roles, 'value[].roles');

  if (permissionRecord.grantedToV2 === undefined) return {roleIds};
  const granted = record(permissionRecord.grantedToV2, 'value[].grantedToV2');
  const user = identity(granted.user, 'value[].grantedToV2.user');
  const group = identity(granted.group, 'value[].grantedToV2.group');
  if (user && group) throw malformed('value[].grantedToV2');

  return {
    roleIds,
    ...(user ? {user} : {}),
    ...(group ? {group} : {}),
  };
}

/**
 * Maps the three Graph endpoints used for space membership. IDs are encoded as
 * path segments exactly as in web-client's generated Graph API.
 */
export function graphSpaceDirectory(get: GraphGet): SpaceDirectory {
  return {
    async listPermissions(spaceId, options) {
      const path = `graph/v1beta1/drives/${encodeURIComponent(spaceId)}/root/permissions`;
      const answer = record(await get(path, options), 'permissions');
      const permissions = Array.from(array(answer.value, 'permissions.value'), permission);
      const roles = Array.from(
        array(
          answer['@libre.graph.permissions.roles.allowedValues'],
          'permissions.@libre.graph.permissions.roles.allowedValues',
        ),
        (value) => {
          const role = record(value, 'permissions.roles[]');
          const id = requiredString(role.id, 'permissions.roles[].id');
          const displayName = optionalString(
            role.displayName,
            'permissions.roles[].displayName',
          );
          return {id, ...(displayName !== undefined ? {displayName} : {})};
        },
      );
      return {permissions, roles};
    },

    async groupMembers(groupId, options) {
      const path = `graph/v1.0/groups/${encodeURIComponent(groupId)}?$expand=members`;
      const answer = record(await get(path, options), 'group');
      return Array.from(array(answer.members, 'group.members'), (member) =>
        directoryUser(member, 'group.members[]'),
      );
    },

    async user(userId, options) {
      const path = `graph/v1.0/users/${encodeURIComponent(userId)}`;
      return directoryUser(await get(path, options), 'user');
    },
  };
}
