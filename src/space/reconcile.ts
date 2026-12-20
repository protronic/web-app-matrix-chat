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
  invite: string[];
  remove: string[];
  powerLevels: Record<string, number>;
  name: string | null;
};

type ActualMember = RoomActual['members'][number];
type DesiredMember = RoomDesired['members'][number];

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort(compareStrings);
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
  for (const userId of desired.assistantIds ?? []) {
    if (excluded.has(userId)) continue;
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

/** Computes the changes needed to bring a room closer to the space membership. */
export function planReconcile(desired: RoomDesired, actual: RoomActual): ReconcilePlan {
  const wanted = desiredMembers(desired);
  const current = actualMembers(actual);
  const moderator = actual.ownPowerLevel >= moderatorLevel;

  const invite: string[] = [];
  if (actual.ownPowerLevel >= actual.required.invite) {
    for (const userId of wanted.keys()) {
      if (!current.has(userId)) invite.push(userId);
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
    remove: sorted(remove),
    powerLevels: Object.fromEntries(
      [...powerLevels].sort(([left], [right]) => compareStrings(left, right)),
    ),
    name,
  };
}

export function isEmptyPlan(plan: ReconcilePlan): boolean {
  return (
    plan.invite.length === 0 &&
    plan.remove.length === 0 &&
    Object.keys(plan.powerLevels).length === 0 &&
    plan.name === null
  );
}

/** Returns the invitations and initial moderator levels for a new room. */
export function creationPlan(
  desired: RoomDesired,
  ownUserId: string,
): {invite: string[]; moderators: string[]} {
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

  return {invite: sorted(invite), moderators: sorted(moderators)};
}
