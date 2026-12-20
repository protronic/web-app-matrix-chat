import {describe, expect, it} from 'vitest';
import {parseChatConfig} from '../../src/config';
import {spaceRoomDesired, type SpaceAssistantConfig} from '../../src/space/assistants';
import type {SpaceMembers} from '../../src/space/members';
import {
  creationPlan,
  planReconcile,
  type RoomActual,
  type RoomDesired,
} from '../../src/space/reconcile';

const own = '@alice:matrix.example.org';
const derived = '@kiext:matrix.example.org';
const claude = '@mindroom_claude:matrix.example.org';
const mistral = '@mindroom_mistral:matrix.example.org';

function assistantConfig(raw: Record<string, unknown>): SpaceAssistantConfig {
  const result = parseChatConfig({
    homeserverUrl: 'https://matrix.example.org',
    ...raw,
  });
  if (result.ok !== true) throw new Error('Expected a valid homeserver');
  return result.config;
}

const ordinaryMembers: SpaceMembers['members'] = [
  {userId: own, displayName: 'Alice', manager: true},
  {userId: derived, displayName: 'Assistant account', manager: true},
];

function spaceMembers(assistantAccountMember?: boolean): SpaceMembers {
  return {
    members: ordinaryMembers,
    ownManager: true,
    skipped: 0,
    ...(assistantAccountMember === undefined ? {} : {assistantAccountMember}),
  };
}

const actual: RoomActual = {
  name: 'Project',
  ownUserId: own,
  ownPowerLevel: 60,
  members: [
    {userId: own, membership: 'join', powerLevel: 60},
    {userId: derived, membership: 'join', powerLevel: 0},
    {userId: claude, membership: 'join', powerLevel: 50},
    {userId: mistral, membership: 'join', powerLevel: 0},
  ],
  required: {invite: 50, kick: 50, name: 50, powerLevels: 50},
  replyMode: {exists: true, content: {value: 'mentions'}, required: 50},
};

function expectSamePlans(desired: RoomDesired, legacy: RoomDesired): void {
  const uncheckedActual: RoomActual = {
    ...actual,
    replyMode: {exists: true, content: {value: 'auto'}, required: 0},
  };
  const plan = planReconcile(desired, uncheckedActual);
  expect(plan).toEqual(planReconcile(legacy, uncheckedActual));
  expect(plan.replyMode).toBeNull();
  expect(plan.incomplete).toBe(false);
  expect(creationPlan(desired, own)).toEqual(creationPlan(legacy, own));
  expect(creationPlan(desired, own).replyMode).toBeNull();
}

describe('spaceRoomDesired', () => {
  it('adds configured assistants only for a member account and excludes the derived ID', () => {
    const desired = spaceRoomDesired(
      'Project',
      spaceMembers(true),
      own,
      assistantConfig({assistantUser: 'KieXT', assistantMatrixIds: [claude, mistral]}),
    );

    expect(desired).toEqual({
      name: 'Project',
      members: ordinaryMembers,
      assistantIds: [claude, mistral],
      excludedUserIds: [derived],
    });
    expect(creationPlan(desired, own)).toEqual({
      invite: [claude, mistral].sort(),
      moderators: [],
      replyMode: 'mentions',
    });
    expect(planReconcile(desired, actual)).toEqual({
      invite: [],
      assistantInvite: [],
      remove: [derived],
      powerLevels: {[claude]: 0},
      name: null,
      replyMode: null,
      incomplete: false,
    });
  });

  it('does not desire assistants when the account is absent', () => {
    const desired = spaceRoomDesired(
      'Project',
      spaceMembers(false),
      own,
      assistantConfig({assistantUser: 'kiext', assistantMatrixIds: [claude, mistral]}),
    );
    const legacy: RoomDesired = {
      name: 'Project',
      members: ordinaryMembers.filter((member) => member.userId !== derived),
    };

    expect(desired.assistantIds).toBeUndefined();
    expect(desired.excludedUserIds).toEqual([derived]);
    expectSamePlans(desired, legacy);
    expect(planReconcile(desired, actual).remove).toEqual(
      [claude, derived, mistral].sort(),
    );
  });

  it.each([
    ['no assistant entries', {}],
    ['only an ID list', {assistantMatrixIds: [claude, mistral]}],
    ['a non-text username', {assistantUser: 42, assistantMatrixIds: [claude]}],
    ['a blank username', {assistantUser: ' ', assistantMatrixIds: [claude]}],
  ])('produces exactly the legacy plan with %s', (_name, raw) => {
    const desired = spaceRoomDesired('Project', spaceMembers(), own, assistantConfig(raw));
    const legacy: RoomDesired = {name: 'Project', members: ordinaryMembers};

    expect(desired).toEqual(legacy);
    expectSamePlans(desired, legacy);
  });

  it.each([
    ['a missing list', {}],
    ['an invalid ID', {assistantMatrixIds: [claude, 'invalid']}],
    ['duplicates', {assistantMatrixIds: [claude, claude]}],
    [
      'more than ten IDs',
      {
        assistantMatrixIds: Array.from(
          {length: 11},
          (_, index) => `@mindroom_${index}:matrix.example.org`,
        ),
      },
    ],
  ])('disables bot invitations with %s but still excludes the derived ID', (_name, raw) => {
    const desired = spaceRoomDesired(
      'Project',
      spaceMembers(true),
      own,
      assistantConfig({assistantUser: 'kiext', ...raw}),
    );
    const legacy: RoomDesired = {
      name: 'Project',
      members: ordinaryMembers.filter((member) => member.userId !== derived),
    };

    expect(desired.assistantIds).toBeUndefined();
    expect(desired.excludedUserIds).toEqual([derived]);
    expectSamePlans(desired, legacy);
    expect(creationPlan(desired, own)).toEqual({invite: [], moderators: [], replyMode: null});
  });

  it('revalidates settings passed directly to the pure planning boundary', () => {
    for (const assistantMatrixIds of [
      [claude, claude],
      [claude, 'invalid'],
      Array.from({length: 11}, (_, index) => `@mindroom_${index}:matrix.example.org`),
    ]) {
      const desired = spaceRoomDesired('Project', spaceMembers(true), own, {
        assistantUser: 'kiext',
        assistantMatrixIds,
      });
      expect(desired.assistantIds).toBeUndefined();
      expect(desired.excludedUserIds).toEqual([derived]);
      expect(creationPlan(desired, own)).toEqual({invite: [], moderators: [], replyMode: null});
    }
  });
});
