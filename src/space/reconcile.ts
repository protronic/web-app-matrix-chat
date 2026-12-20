import {
  replyModeContents,
  type ReplyMode,
  type ReplyModeSnapshot,
} from '../matrix/mindroom';

export const moderatorLevel = 50;

export type RoomActual = {
  name: string;
  ownUserId: string;
  ownPowerLevel: number;
  members: Array<{
    userId: string;
    membership: 'join' | 'invite';
    powerLevel: number;
  }>;
  required: {invite: number; kick: number; name: number; powerLevels: number};
  /** Read only when assistants are desired; absent otherwise or before an opted-in snapshot. */
  replyMode?: ReplyModeSnapshot;
};

export type RoomDesired = {
  name: string;
  members: Array<{userId: string; manager: boolean}>;
  /** Configured bots: desired at level zero, even if also listed as a space manager. */
  assistantIds?: readonly string[];
  /** Addresses which must never become desired members, notably the assistant account itself. */
  excludedUserIds?: readonly string[];
};

export type ReconcilePlan = {
  /** Ordinary invitations, independent of the assistant reply-mode setting. */
  invite: string[];
  /** Assistant invitations; the caller holds these until any planned setting write succeeds. */
  assistantInvite: string[];
  remove: string[];
  powerLevels: Record<string, number>;
  name: string | null;
  /** Setting to write before assistant invitations, or null when no write is needed. */
  replyMode: ReplyMode | null;
  /** The setting is not correct and the signed-in user cannot replace it. */
  incomplete: boolean;
};

type ActualMember = RoomActual['members'][number];
type DesiredMember = RoomDesired['members'][number];

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort(compareStrings);
}

function desiredAssistantIds(desired: RoomDesired): string[] {
  const excluded = new Set(desired.excludedUserIds ?? []);
  return sorted((desired.assistantIds ?? []).filter((userId) => !excluded.has(userId)));
}

/** Whether at least one configured assistant should actually become a room member. */
export function hasDesiredAssistants(desired: RoomDesired): boolean {
  return desiredAssistantIds(desired).length > 0;
}

function desiredMembers(desired: RoomDesired): Map<string, DesiredMember> {
  const members = new Map<string, DesiredMember>();
  const excluded = new Set(desired.excludedUserIds ?? []);
  for (const member of desired.members) {
    if (excluded.has(member.userId)) continue;
    const previous = members.get(member.userId);
    members.set(member.userId, {
      userId: member.userId,
      // Duplicate input must not accidentally demote a manager.
      manager: previous?.manager || member.manager,
    });
  }
  for (const userId of desiredAssistantIds(desired)) {
    // Apply bots after ordinary members: a coinciding manager grant must never
    // promote a configured assistant, regardless of duplicate input order.
    members.set(userId, {userId, manager: false});
  }
  return members;
}

function actualMembers(actual: RoomActual): Map<string, ActualMember> {
  const members = new Map<string, ActualMember>();
  for (const member of actual.members) {
    const previous = members.get(member.userId);
    if (!previous) {
      members.set(member.userId, {...member});
      continue;
    }
    members.set(member.userId, {
      userId: member.userId,
      membership:
        previous.membership === 'join' || member.membership === 'join' ? 'join' : 'invite',
      // Be conservative if malformed input contains the same user twice.
      powerLevel: Math.max(previous.powerLevel, member.powerLevel),
    });
  }
  return members;
}

function hasExactMentionsContent(snapshot: ReplyModeSnapshot | undefined): boolean {
  if (!snapshot?.exists || typeof snapshot.content !== 'object' || snapshot.content === null) {
    return false;
  }
  if (Array.isArray(snapshot.content)) return false;
  const content = snapshot.content as Record<string, unknown>;
  const expected = replyModeContents.mentions;
  return (
    Object.keys(content).length === Object.keys(expected).length &&
    Object.entries(expected).every(
      ([key, value]) => Object.hasOwn(content, key) && content[key] === value,
    )
  );
}

/** Computes the changes needed to bring a room closer to the space membership. */
export function planReconcile(desired: RoomDesired, actual: RoomActual): ReconcilePlan {
  const wanted = desiredMembers(desired);
  const current = actualMembers(actual);
  const moderator = actual.ownPowerLevel >= moderatorLevel;
  const assistantIds = new Set(desiredAssistantIds(desired));
  const assistantsDesired = assistantIds.size > 0;
  const replyModeNeeded = assistantsDesired && !hasExactMentionsContent(actual.replyMode);
  const canWriteReplyMode =
    assistantsDesired &&
    actual.replyMode !== undefined &&
    actual.ownPowerLevel >= actual.replyMode.required;
  // Without a correct setting, inviting an assistant could send every message to
  // its model provider. An unreadable snapshot also fails closed.
  const incomplete = replyModeNeeded && !canWriteReplyMode;
  const replyMode: ReplyMode | null =
    replyModeNeeded && canWriteReplyMode ? 'mentions' : null;

  const invite: string[] = [];
  const assistantInvite: string[] = [];
  if (actual.ownPowerLevel >= actual.required.invite) {
    for (const userId of wanted.keys()) {
      if (current.has(userId)) continue;
      if (assistantIds.has(userId)) {
        if (!incomplete) assistantInvite.push(userId);
      } else {
        invite.push(userId);
      }
    }
  }

  const remove: string[] = [];
  const powerLevels = new Map<string, number>();
  let name: string | null = null;

  if (moderator) {
    if (actual.ownPowerLevel >= actual.required.kick) {
      for (const [userId, member] of current) {
        if (
          userId !== actual.ownUserId &&
          !wanted.has(userId) &&
          actual.ownPowerLevel > member.powerLevel
        ) {
          remove.push(userId);
        }
      }
    }

    if (actual.ownPowerLevel >= actual.required.powerLevels) {
      for (const [userId, member] of wanted) {
        if (userId === actual.ownUserId || !member.manager) continue;
        // Users who are not in the room yet start at level zero. This also
        // covers managers for whom an invitation is part of the same plan.
        const powerLevel = current.get(userId)?.powerLevel ?? 0;
        if (Number.isFinite(powerLevel) && powerLevel < moderatorLevel) {
          powerLevels.set(userId, moderatorLevel);
        }
      }

      for (const [userId, member] of current) {
        if (userId === actual.ownUserId || !Number.isFinite(member.powerLevel)) continue;
        const manager = wanted.get(userId)?.manager === true;
        if (
          !manager &&
          member.powerLevel >= moderatorLevel &&
          member.powerLevel < actual.ownPowerLevel
        ) {
          powerLevels.set(userId, 0);
        }
      }
    }

    const desiredName = desired.name.trim();
    if (
      desiredName.length > 0 &&
      desiredName !== actual.name &&
      actual.ownPowerLevel >= actual.required.name
    ) {
      name = desiredName;
    }
  }

  return {
    invite: sorted(invite),
    assistantInvite: sorted(assistantInvite),
    remove: sorted(remove),
    powerLevels: Object.fromEntries(
      [...powerLevels].sort(([left], [right]) => compareStrings(left, right)),
    ),
    name,
    replyMode,
    incomplete,
  };
}

export function isEmptyPlan(plan: ReconcilePlan): boolean {
  return (
    plan.invite.length === 0 &&
    plan.assistantInvite.length === 0 &&
    plan.remove.length === 0 &&
    Object.keys(plan.powerLevels).length === 0 &&
    plan.name === null &&
    plan.replyMode === null &&
    !plan.incomplete
  );
}

/** Returns the invitations, initial moderator levels and settings for a new room. */
export function creationPlan(
  desired: RoomDesired,
  ownUserId: string,
): {invite: string[]; moderators: string[]; replyMode: ReplyMode | null} {
  const members = desiredMembers(desired);
  const invite: string[] = [];
  const moderators: string[] = [];

  for (const [userId, member] of members) {
    // In room version 12 the creator has infinite power and must not be listed
    // in the users section of the power-levels event.
    if (userId === ownUserId) continue;
    invite.push(userId);
    if (member.manager) moderators.push(userId);
  }

  return {
    invite: sorted(invite),
    moderators: sorted(moderators),
    replyMode: hasDesiredAssistants(desired) ? 'mentions' : null,
  };
}
