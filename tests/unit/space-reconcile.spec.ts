import {describe, expect, it} from 'vitest';
import {
  creationPlan,
  isEmptyPlan,
  moderatorLevel,
  planReconcile,
  type ReconcilePlan,
  type RoomActual,
  type RoomDesired,
} from '../../src/space/reconcile';

const own = '@alice:matrix.test';
const bob = '@bob:matrix.test';
const carol = '@carol:matrix.test';
const dave = '@dave:matrix.test';
const erin = '@erin:matrix.test';
const frank = '@frank:matrix.test';
const claude = '@mindroom_claude:matrix.example.org';
const mistral = '@mindroom_mistral:matrix.example.org';
const derivedAssistant = '@kiext:matrix.test';

function actual(overrides: Partial<RoomActual> = {}): RoomActual {
  return {
    name: 'Project',
    ownUserId: own,
    ownPowerLevel: moderatorLevel,
    members: [{userId: own, membership: 'join', powerLevel: moderatorLevel}],
    required: {invite: 50, kick: 50, name: 50, powerLevels: 50},
    replyMode: {exists: true, content: {value: 'mentions'}, required: 50},
    ...overrides,
  };
}

function desired(overrides: Partial<RoomDesired> = {}): RoomDesired {
  return {
    name: 'Project',
    members: [{userId: own, manager: true}],
    ...overrides,
  };
}

const noChanges: ReconcilePlan = {
  invite: [],
  assistantInvite: [],
  remove: [],
  powerLevels: {},
  name: null,
  replyMode: null,
  incomplete: false,
};

describe('planReconcile', () => {
  it('returns an empty plan when name, members and levels already match', () => {
    const room = actual({
      members: [
        {userId: own, membership: 'join', powerLevel: 50},
        {userId: bob, membership: 'join', powerLevel: 50},
        {userId: carol, membership: 'invite', powerLevel: 0},
      ],
    });
    const wanted = desired({
      members: [
        {userId: own, manager: true},
        {userId: bob, manager: true},
        {userId: carol, manager: false},
      ],
    });
    expect(planReconcile(wanted, room)).toEqual(noChanges);
  });

  it('invites only missing users, once and in sorted order', () => {
    const room = actual({
      members: [
        {userId: own, membership: 'join', powerLevel: 50},
        {userId: bob, membership: 'invite', powerLevel: 0},
      ],
    });
    const wanted = desired({
      members: [
        {userId: carol, manager: false},
        {userId: own, manager: false},
        {userId: bob, manager: false},
        {userId: carol, manager: false},
      ],
    });
    expect(planReconcile(wanted, room)).toEqual({...noChanges, invite: [carol]});
  });

  it('does not invite without the required invite level', () => {
    const room = actual({required: {invite: 51, kick: 50, name: 50, powerLevels: 50}});
    const wanted = desired({
      members: [
        {userId: own, manager: true},
        {userId: bob, manager: false},
      ],
    });
    expect(planReconcile(wanted, room)).toEqual(noChanges);
  });

  it('lets a non-moderator only invite, even when other levels are sufficient', () => {
    const room = actual({
      name: 'Old name',
      ownPowerLevel: 40,
      members: [
        {userId: own, membership: 'join', powerLevel: 40},
        {userId: dave, membership: 'join', powerLevel: 0},
      ],
      required: {invite: 40, kick: 0, name: 0, powerLevels: 0},
    });
    const wanted = desired({
      name: 'New name',
      members: [
        {userId: own, manager: false},
        {userId: bob, manager: true},
      ],
    });
    expect(planReconcile(wanted, room)).toEqual({...noChanges, invite: [bob]});
  });

  it('removes only non-desired users below the own level, never the own user', () => {
    const room = actual({
      ownPowerLevel: 60,
      members: [
        {userId: own, membership: 'join', powerLevel: 60},
        {userId: '@z:matrix.test', membership: 'join', powerLevel: 0},
        {userId: '@a:matrix.test', membership: 'invite', powerLevel: 0},
        {userId: bob, membership: 'join', powerLevel: 60},
        {userId: carol, membership: 'join', powerLevel: 61},
        {userId: dave, membership: 'join', powerLevel: Infinity},
      ],
      required: {invite: 50, kick: 50, name: 50, powerLevels: 999},
    });
    expect(planReconcile(desired({members: []}), room)).toEqual({
      ...noChanges,
      remove: ['@a:matrix.test', '@z:matrix.test'],
    });
  });

  it('does not remove without the required kick level', () => {
    const room = actual({
      members: [
        {userId: own, membership: 'join', powerLevel: 50},
        {userId: bob, membership: 'join', powerLevel: 0},
      ],
      required: {invite: 50, kick: 51, name: 50, powerLevels: 999},
    });
    expect(planReconcile(desired({members: []}), room)).toEqual(noChanges);
  });

  it('promotes desired managers, including users who are only invited', () => {
    const room = actual({
      members: [
        {userId: own, membership: 'join', powerLevel: 50},
        {userId: carol, membership: 'invite', powerLevel: 0},
        {userId: dave, membership: 'join', powerLevel: 49},
        {userId: erin, membership: 'join', powerLevel: 50},
        {userId: frank, membership: 'join', powerLevel: Infinity},
      ],
    });
    const wanted = desired({
      members: [
        {userId: own, manager: true},
        {userId: bob, manager: true},
        {userId: carol, manager: true},
        {userId: dave, manager: true},
        {userId: erin, manager: true},
        {userId: frank, manager: true},
      ],
    });
    expect(planReconcile(wanted, room)).toEqual({
      ...noChanges,
      invite: [bob],
      powerLevels: {[bob]: 50, [carol]: 50, [dave]: 50},
    });
  });

  it('can set a missing manager level even when an invitation is not permitted', () => {
    const room = actual({required: {invite: 51, kick: 50, name: 50, powerLevels: 50}});
    const wanted = desired({
      members: [
        {userId: own, manager: true},
        {userId: bob, manager: true},
      ],
    });
    expect(planReconcile(wanted, room)).toEqual({
      ...noChanges,
      powerLevels: {[bob]: 50},
    });
  });

  it('does not change power levels without moderator and event permission', () => {
    const wanted = desired({
      members: [
        {userId: own, manager: false},
        {userId: bob, manager: true},
      ],
    });
    const nonModerator = actual({
      ownPowerLevel: 49,
      required: {invite: 49, kick: 0, name: 0, powerLevels: 0},
    });
    expect(planReconcile(wanted, nonModerator)).toEqual({...noChanges, invite: [bob]});

    const forbidden = actual({
      required: {invite: 50, kick: 50, name: 50, powerLevels: 51},
    });
    expect(planReconcile(wanted, forbidden)).toEqual({...noChanges, invite: [bob]});
  });

  it('demotes non-managers only below the own level and never the own user', () => {
    const room = actual({
      ownPowerLevel: 60,
      members: [
        {userId: own, membership: 'join', powerLevel: 50},
        {userId: bob, membership: 'join', powerLevel: 50},
        {userId: carol, membership: 'join', powerLevel: 50},
        {userId: dave, membership: 'join', powerLevel: 60},
        {userId: erin, membership: 'join', powerLevel: Infinity},
        {userId: frank, membership: 'join', powerLevel: 49},
      ],
      required: {invite: 50, kick: 999, name: 50, powerLevels: 50},
    });
    const wanted = desired({
      members: [
        {userId: own, manager: false},
        {userId: bob, manager: true},
        {userId: carol, manager: false},
      ],
    });
    expect(planReconcile(wanted, room)).toEqual({
      ...noChanges,
      powerLevels: {[carol]: 0},
    });
  });

  it('keeps assistants, invites missing ones and demotes them despite a manager collision', () => {
    const room = actual({
      ownPowerLevel: 60,
      members: [
        {userId: own, membership: 'join', powerLevel: 60},
        {userId: claude, membership: 'join', powerLevel: 50},
        {userId: derivedAssistant, membership: 'join', powerLevel: 0},
      ],
    });
    const wanted = desired({
      members: [
        {userId: own, manager: true},
        // A coinciding ordinary manager grant must not promote the assistant.
        {userId: claude, manager: true},
        {userId: derivedAssistant, manager: true},
      ],
      assistantIds: [claude, mistral, derivedAssistant],
      excludedUserIds: [derivedAssistant],
    });

    expect(planReconcile(wanted, room)).toEqual({
      ...noChanges,
      assistantInvite: [mistral],
      remove: [derivedAssistant],
      powerLevels: {[claude]: 0},
    });
  });

  it('removes assistants like other nonmembers when the assistant account is absent', () => {
    const room = actual({
      members: [
        {userId: own, membership: 'join', powerLevel: 50},
        {userId: claude, membership: 'join', powerLevel: 0},
        {userId: mistral, membership: 'invite', powerLevel: 0},
      ],
    });
    expect(planReconcile(desired(), room)).toEqual({
      ...noChanges,
      remove: [claude, mistral].sort(),
    });
  });

  it('uses the ordinary invite and power-level permissions for assistants', () => {
    const room = actual({
      ownPowerLevel: 60,
      members: [
        {userId: own, membership: 'join', powerLevel: 60},
        {userId: claude, membership: 'join', powerLevel: 50},
      ],
      required: {invite: 61, kick: 50, name: 50, powerLevels: 61},
    });
    const wanted = desired({assistantIds: [claude, mistral]});
    expect(planReconcile(wanted, room)).toEqual(noChanges);
  });

  it('plans a missing mentions setting and holds assistant invitations separately', () => {
    const room = actual({
      replyMode: {exists: false, content: undefined, required: 50},
    });
    const wanted = desired({
      members: [
        {userId: own, manager: true},
        {userId: bob, manager: false},
      ],
      assistantIds: [mistral, claude],
    });

    expect(planReconcile(wanted, room)).toEqual({
      ...noChanges,
      invite: [bob],
      assistantInvite: [claude, mistral].sort(),
      replyMode: 'mentions',
    });
  });

  it('does not write an already correct setting, even without write permission', () => {
    const room = actual({
      replyMode: {exists: true, content: {value: 'mentions'}, required: 51},
    });
    const wanted = desired({assistantIds: [claude]});

    expect(planReconcile(wanted, room)).toEqual({
      ...noChanges,
      assistantInvite: [claude],
    });
  });

  it.each([
    ['another mode', {value: 'auto'}],
    ['an additional field', {value: 'mentions', extra: true}],
    ['a non-object value', null],
  ])('replaces a setting with %s', (_name, content) => {
    const room = actual({replyMode: {exists: true, content, required: 50}});
    const wanted = desired({assistantIds: [claude]});

    expect(planReconcile(wanted, room)).toEqual({
      ...noChanges,
      assistantInvite: [claude],
      replyMode: 'mentions',
    });
  });

  it('blocks only assistant invitations when a missing setting is not writable', () => {
    const room = actual({
      replyMode: {exists: false, content: undefined, required: 51},
    });
    const wanted = desired({
      members: [
        {userId: own, manager: true},
        {userId: bob, manager: false},
      ],
      assistantIds: [claude, mistral],
    });

    expect(planReconcile(wanted, room)).toEqual({
      ...noChanges,
      invite: [bob],
      incomplete: true,
    });
    expect(
      planReconcile(desired({assistantIds: [claude, mistral]}), room),
    ).toEqual({...noChanges, incomplete: true});
  });

  it('also blocks assistants when a different setting is not writable', () => {
    const room = actual({
      replyMode: {exists: true, content: {value: 'auto'}, required: 51},
    });
    expect(planReconcile(desired({assistantIds: [claude]}), room)).toEqual({
      ...noChanges,
      incomplete: true,
    });
  });

  it('fails closed when an assistant snapshot did not include the setting', () => {
    const room = actual({replyMode: undefined});
    expect(planReconcile(desired({assistantIds: [claude]}), room)).toEqual({
      ...noChanges,
      incomplete: true,
    });
  });

  it('does not touch the setting without effectively desired assistants', () => {
    const room = actual({
      replyMode: {exists: true, content: {value: 'auto'}, required: 0},
    });
    expect(planReconcile(desired(), room)).toEqual(noChanges);
    const excluded = desired({
      assistantIds: [derivedAssistant],
      excludedUserIds: [derivedAssistant],
    });
    expect(planReconcile(excluded, room)).toEqual(noChanges);
    expect(creationPlan(desired(), own).replyMode).toBeNull();
    expect(creationPlan(excluded, own).replyMode).toBeNull();
  });

  it('trims and updates a non-empty name only with moderator and name permission', () => {
    const wanted = desired({name: '  New name  '});
    expect(planReconcile(wanted, actual({name: 'Old name'}))).toEqual({
      ...noChanges,
      name: 'New name',
    });
    expect(planReconcile(desired({name: 'Project'}), actual())).toEqual(noChanges);
    expect(planReconcile(desired({name: '   '}), actual())).toEqual(noChanges);
    expect(
      planReconcile(
        wanted,
        actual({required: {invite: 50, kick: 50, name: 51, powerLevels: 50}}),
      ),
    ).toEqual(noChanges);
    expect(
      planReconcile(
        wanted,
        actual({
          ownPowerLevel: 49,
          required: {invite: 49, kick: 0, name: 0, powerLevels: 0},
        }),
      ),
    ).toEqual(noChanges);
  });

  it('handles an infinite own level without changing infinite target levels', () => {
    const room = actual({
      name: 'Old name',
      ownPowerLevel: Infinity,
      members: [
        {userId: own, membership: 'join', powerLevel: Infinity},
        {userId: bob, membership: 'join', powerLevel: 20},
        {userId: carol, membership: 'join', powerLevel: Infinity},
        {userId: dave, membership: 'join', powerLevel: 0},
      ],
      required: {invite: Infinity, kick: Infinity, name: Infinity, powerLevels: Infinity},
    });
    const wanted = desired({
      name: ' New name ',
      members: [
        {userId: own, manager: false},
        {userId: dave, manager: true},
        {userId: erin, manager: true},
      ],
    });
    expect(planReconcile(wanted, room)).toEqual({
      ...noChanges,
      invite: [erin],
      remove: [bob],
      powerLevels: {[dave]: 50, [erin]: 50},
      name: 'New name',
    });
  });
});

describe('isEmptyPlan', () => {
  it('checks every action in the plan', () => {
    const empty: ReconcilePlan = {...noChanges};
    expect(isEmptyPlan(empty)).toBe(true);
    expect(isEmptyPlan({...empty, invite: [bob]})).toBe(false);
    expect(isEmptyPlan({...empty, assistantInvite: [claude]})).toBe(false);
    expect(isEmptyPlan({...empty, remove: [bob]})).toBe(false);
    expect(isEmptyPlan({...empty, powerLevels: {[bob]: 50}})).toBe(false);
    expect(isEmptyPlan({...empty, name: 'Project'})).toBe(false);
    expect(isEmptyPlan({...empty, replyMode: 'mentions'})).toBe(false);
    expect(isEmptyPlan({...empty, incomplete: true})).toBe(false);
  });
});

describe('creationPlan', () => {
  it('invites everybody except the creator and lists only other managers', () => {
    const wanted = desired({
      members: [
        {userId: dave, manager: true},
        {userId: own, manager: true},
        {userId: carol, manager: false},
        {userId: bob, manager: true},
        {userId: bob, manager: false},
      ],
    });
    expect(creationPlan(wanted, own)).toEqual({
      invite: [bob, carol, dave].sort(),
      moderators: [bob, dave],
      replyMode: null,
    });
  });

  it('invites assistants at level zero and never invites the excluded derived account', () => {
    const wanted = desired({
      members: [
        {userId: own, manager: true},
        {userId: bob, manager: true},
        {userId: claude, manager: true},
        {userId: derivedAssistant, manager: true},
      ],
      assistantIds: [claude, mistral, derivedAssistant],
      excludedUserIds: [derivedAssistant],
    });
    expect(creationPlan(wanted, own)).toEqual({
      invite: [bob, claude, mistral].sort(),
      moderators: [bob],
      replyMode: 'mentions',
    });
  });

  it('returns empty arrays for an empty desired membership', () => {
    expect(creationPlan(desired({members: []}), own)).toEqual({
      invite: [],
      moderators: [],
      replyMode: null,
    });
  });
});
