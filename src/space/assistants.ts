import {
  parseAssistantMatrixIds,
  parseAssistantUser,
  type ChatConfig,
} from '../config';
import {directUserId} from '../matrix/direct';
import type {SpaceMembers} from './members';
import type {RoomDesired} from './reconcile';

/** Optional assistant settings; both valid fields are needed to enable the feature. */
export type SpaceAssistantConfig = Pick<
  ChatConfig,
  'assistantUser' | 'assistantMatrixIds'
>;

/**
 * Builds the desired room membership from resolved space members and parsed settings.
 * The derived account ID is excluded whenever a usable username exists, independently
 * of whether the configured bot list enables the feature.
 */
export function spaceRoomDesired(
  name: string,
  members: SpaceMembers,
  ownUserId: string,
  assistant?: SpaceAssistantConfig,
): RoomDesired {
  const username = parseAssistantUser(assistant?.assistantUser) ?? '';
  const ids = parseAssistantMatrixIds(assistant?.assistantMatrixIds);
  const derivedUserId = username === '' ? null : directUserId(username, ownUserId);
  const assistantIds =
    username !== '' && ids !== null && members.assistantAccountMember === true ? ids : null;

  return {
    name,
    members: members.members,
    ...(assistantIds === null ? {} : {assistantIds: [...assistantIds]}),
    ...(derivedUserId === null ? {} : {excludedUserIds: [derivedUserId]}),
  };
}
