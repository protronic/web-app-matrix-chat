import type {Page} from '@playwright/test';
import type {MockHomeserver} from '../mocks/homeserver';
import type {MockSpaceDirectory, MockSpaceMember} from '../mocks/spaceDirectory';
import {
  chatUrl,
  expect,
  expectOnlyFailedRequests,
  signIn as signInToChat,
  test,
} from './fixtures';

const spaceId = 'storage$ABC-123';
const alias = '#oc-space-abc-123:matrix.example.org';
const alice = '@alice:matrix.example.org';
const bob = '@bob:matrix.example.org';
const carol = '@carol:matrix.example.org';
const former = '@former:matrix.example.org';

const panelUrl = (options: Record<string, string> = {}) =>
  chatUrl({panel: 'space', spaceId, spaceName: 'Project', ...options});
const panel = (page: Page) => page.getByTestId('matrix-chat-space-panel');

function configureSpaces(spaces: MockSpaceDirectory, members: MockSpaceMember[]) {
  for (const [id, username] of [
    ['alice-id', 'alice'],
    ['bob-id', 'bob'],
    ['carol-id', 'carol'],
    ['former-id', 'former'],
  ]) {
    spaces.addUser({id, username, displayName: username});
  }
  spaces.setSpace(spaceId, {members});
}

function member(homeserver: MockHomeserver, roomId: string, userId: string) {
  return homeserver.members(roomId).find((candidate) => candidate.userId === userId);
}

function roomWrites(homeserver: MockHomeserver) {
  return homeserver.requests.filter((request) => {
    const path = new URL(request.url).pathname;
    return (
      request.method !== 'GET' && path.startsWith('/_matrix/client/') && !path.endsWith('/filter')
    );
  });
}

async function send(page: Page, text: string) {
  const input = page.getByRole('textbox', {name: 'Message'});
  await input.fill(text);
  await input.press('Enter');
  await expect(page.getByTestId('matrix-chat-history')).toContainText(text);
}

test('shows signed out, signs in through the popup and opens the space state', async ({
  page,
  homeserver,
  spaces,
  pageErrors,
}) => {
  configureSpaces(spaces, [{userId: 'alice-id', role: 'manager'}]);
  await page.goto(panelUrl());
  await expect(panel(page)).toHaveAttribute('data-state', 'signed-out');
  await expect(page.getByRole('button', {name: 'Sign in'})).toBeVisible();

  await signInToChat(page);
  await expect(panel(page)).toHaveAttribute('data-state', 'no-room');
  await expect(page.getByTestId('matrix-chat-user-id')).toHaveText(alice);
  await expect(page.getByRole('button', {name: 'Set up chat'})).toBeVisible();
  expect(homeserver.devices).toHaveLength(1);
  // Resolving the not-yet-existing alias is the expected 404 of this state.
  expectOnlyFailedRequests(pageErrors);
});

test('a manager sets up the room, invites the members and sends a message', async ({
  page,
  homeserver,
  spaces,
  pageErrors,
}) => {
  configureSpaces(spaces, [
    {userId: 'alice-id', role: 'manager'},
    {userId: 'bob-id', role: 'viewer'},
    {userId: 'carol-id', role: 'manager'},
  ]);
  await page.goto(panelUrl());
  await signInToChat(page);
  const setUp = page.getByRole('button', {name: 'Set up chat'});
  await expect(setUp).toBeVisible();
  await setUp.click();

  await expect(panel(page)).toHaveAttribute('data-state', 'member');
  await expect(page.getByTestId('matrix-chat-conversation')).toBeVisible();
  await expect.poll(() => homeserver.createdRooms).toHaveLength(1);
  const roomId = homeserver.createdRooms[0];
  expect(member(homeserver, roomId, bob)).toMatchObject({membership: 'invite', powerLevel: 0});
  expect(member(homeserver, roomId, carol)).toMatchObject({membership: 'invite', powerLevel: 50});

  await send(page, 'Hello project');
  await expect
    .poll(() =>
      homeserver.rooms.get(roomId)?.events.some((event) => event.content.body === 'Hello project'),
    )
    .toBe(true);
  expectOnlyFailedRequests(pageErrors);
});

test('a non-manager sees the setup hint without a button', async ({
  page,
  homeserver,
  spaces,
  pageErrors,
}) => {
  configureSpaces(spaces, [
    {userId: 'alice-id', role: 'viewer'},
    {userId: 'bob-id', role: 'manager'},
  ]);
  await page.goto(panelUrl());
  await signInToChat(page);
  await expect(panel(page)).toHaveAttribute('data-state', 'no-room');
  await expect(page.getByTestId('matrix-chat-space-no-room')).toContainText(
    'A space manager can set up the chat.',
  );
  await expect(page.getByRole('button', {name: 'Set up chat'})).toHaveCount(0);
  expect(homeserver.createdRooms).toEqual([]);
  expectOnlyFailedRequests(pageErrors);
});

test('an invited member joins automatically, reads history and writes', async ({
  page,
  homeserver,
  spaces,
}) => {
  configureSpaces(spaces, [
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
    events: [{sender: bob, body: 'Welcome to the project'}],
  });
  await page.goto(panelUrl());
  await signInToChat(page);

  await expect(panel(page)).toHaveAttribute('data-state', 'member');
  await expect(page.getByTestId('matrix-chat-history')).toContainText('Welcome to the project');
  expect(homeserver.rooms.get('!invited:x')?.membership).toBe('join');
  await send(page, 'Thank you');
  await expect
    .poll(() =>
      homeserver.rooms
        .get('!invited:x')
        ?.events.some((event) => event.content.body === 'Thank you'),
    )
    .toBe(true);
});

test('shows the names of earlier senders as soon as the joined history arrives', async ({
  page,
  homeserver,
  spaces,
}) => {
  configureSpaces(spaces, [
    {userId: 'alice-id', role: 'viewer'},
    {userId: 'bob-id', role: 'manager'},
    {userId: 'carol-id', role: 'viewer'},
  ]);
  homeserver.addInvite({
    id: '!history:x',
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
    events: [
      {
        type: 'm.room.member',
        sender: carol,
        state_key: carol,
        content: {membership: 'join', displayname: 'Carol'},
      },
      {sender: bob, body: 'Bob was here'},
      {sender: carol, body: 'Carol was here'},
    ],
  });
  await page.goto(panelUrl());
  await signInToChat(page);

  await expect(panel(page)).toHaveAttribute('data-state', 'member');
  for (const [text, senderName] of [
    ['Bob was here', 'Bob'],
    ['Carol was here', 'Carol'],
  ]) {
    const message = page.getByTestId('matrix-chat-message').filter({hasText: text});
    await expect(message).toBeVisible();
    await expect(message.locator('.matrix-chat-message-sender')).toHaveText(senderName);
  }
});

test('shows no-access when the alias exists but the user is neither joined nor invited', async ({
  page,
  homeserver,
  spaces,
}) => {
  configureSpaces(spaces, [{userId: 'alice-id', role: 'viewer'}]);
  homeserver.addRoom({
    id: '!left:x',
    alias,
    name: 'Project',
    creator: bob,
    roomVersion: '12',
    members: {[alice]: {membership: 'leave'}, [bob]: 'Bob'},
  });
  await page.goto(panelUrl());
  await signInToChat(page);

  await expect(panel(page)).toHaveAttribute('data-state', 'no-access');
  await expect(page.getByTestId('matrix-chat-space-no-access')).toContainText(
    'Another member of the space must open this tab so that you are invited.',
  );
  await expect(page.getByTestId('matrix-chat-composer')).toHaveCount(0);
});

test('shows an unreachable homeserver and recovers with try again', async ({
  page,
  homeserver,
  spaces,
  pageErrors,
}) => {
  configureSpaces(spaces, [{userId: 'alice-id', role: 'manager'}]);
  homeserver.addRoom({id: '!room:x', alias, name: 'Project', creator: alice, roomVersion: '12'});
  await page.goto(panelUrl());
  await signInToChat(page);
  await expect(panel(page)).toHaveAttribute('data-state', 'member');

  homeserver.setUnreachable(true);
  await page.reload();
  await expect(panel(page)).toHaveAttribute('data-state', 'unreachable');
  await expect(page.getByTestId('matrix-chat-space-unreachable')).toContainText(
    'The Matrix homeserver cannot be reached.',
  );
  expectOnlyFailedRequests(pageErrors);

  homeserver.setUnreachable(false);
  await page.getByTestId('matrix-chat-space-retry').click();
  await expect(panel(page)).toHaveAttribute('data-state', 'member');
  await expect(page.getByTestId('matrix-chat-conversation')).toBeVisible();
});

test('reconciles as moderator: invites missing users, removes former members and updates the room', async ({
  page,
  homeserver,
  spaces,
}) => {
  configureSpaces(spaces, [
    {userId: 'alice-id', role: 'manager'},
    {userId: 'bob-id', role: 'manager'},
    {userId: 'carol-id', role: 'viewer'},
  ]);
  homeserver.addRoom({
    id: '!manage:x',
    alias,
    name: 'Old name',
    creator: alice,
    roomVersion: '12',
    members: {
      [bob]: {membership: 'join', displayName: 'Bob', powerLevel: 0},
      [former]: {membership: 'join', displayName: 'Former', powerLevel: 0},
    },
    powerLevels: {
      invite: 0,
      kick: 50,
      state_default: 50,
      events: {'m.room.name': 50, 'm.room.power_levels': 50},
    },
  });
  await page.goto(panelUrl());
  await signInToChat(page);
  await expect(panel(page)).toHaveAttribute('data-state', 'member');
  await expect(panel(page)).toHaveAttribute('data-reconcile', 'done');

  expect(member(homeserver, '!manage:x', carol)).toMatchObject({membership: 'invite'});
  expect(member(homeserver, '!manage:x', former)).toMatchObject({membership: 'leave'});
  expect(member(homeserver, '!manage:x', bob)).toMatchObject({powerLevel: 50});
  expect(
    homeserver.roomState('!manage:x').find((event) => event.type === 'm.room.name')?.content,
  ).toEqual({name: 'Project'});
});

test('makes no reconciliation changes when Graph fails and keeps the chat usable', async ({
  page,
  homeserver,
  spaces,
  pageErrors,
}) => {
  configureSpaces(spaces, [
    {userId: 'alice-id', role: 'manager'},
    {userId: 'bob-id', role: 'viewer'},
  ]);
  homeserver.addRoom({
    id: '!unchanged:x',
    alias,
    name: 'Old name',
    creator: alice,
    roomVersion: '12',
    members: {[former]: 'Former'},
  });
  spaces.fail(true);
  await page.goto(panelUrl());
  await signInToChat(page);

  await expect(panel(page)).toHaveAttribute('data-state', 'member');
  await expect(panel(page)).toHaveAttribute('data-reconcile', 'members-unreadable');
  await expect(page.getByTestId('matrix-chat-space-reconcile-members-error')).toBeVisible();
  await expect(page.getByTestId('matrix-chat-composer')).toBeVisible();
  expect(roomWrites(homeserver)).toEqual([]);
  expect(member(homeserver, '!unchanged:x', bob)).toBeUndefined();
  expect(member(homeserver, '!unchanged:x', former)).toMatchObject({membership: 'join'});
  expectOnlyFailedRequests(pageErrors);
});

test('does not set up after a Graph error and retries the member read', async ({
  page,
  homeserver,
  spaces,
  pageErrors,
}) => {
  configureSpaces(spaces, [{userId: 'alice-id', role: 'manager'}]);
  spaces.fail(true);
  await page.goto(panelUrl());
  await signInToChat(page);

  await expect(page.getByTestId('matrix-chat-space-members-error')).toBeVisible();
  await expect(page.getByRole('button', {name: 'Set up chat'})).toHaveCount(0);
  expect(homeserver.createdRooms).toEqual([]);
  expect(roomWrites(homeserver)).toEqual([]);
  expectOnlyFailedRequests(pageErrors);

  spaces.fail(false);
  await page.getByTestId('matrix-chat-space-retry').click();
  await expect(page.getByRole('button', {name: 'Set up chat'})).toBeVisible();
  expectOnlyFailedRequests(pageErrors);
});

test('shows the panel and setup action in German', async ({
  page,
  homeserver,
  spaces,
  pageErrors,
}) => {
  configureSpaces(spaces, [{userId: 'alice-id', role: 'manager'}]);
  await page.goto(panelUrl({lang: 'de'}));
  await expect(page.getByRole('button', {name: 'Anmelden'})).toBeVisible();
  await expect(panel(page)).toContainText('Ein Passwort ist nicht nötig.');

  await signInToChat(page);
  await expect(page.getByRole('button', {name: 'Chat einrichten'})).toBeVisible();
  await expect(page.getByTestId('matrix-chat-space-no-room')).toContainText('Noch kein Chat-Raum');
  expect(homeserver.devices).toHaveLength(1);
  expectOnlyFailedRequests(pageErrors);
});

test('explains a missing homeserver configuration in the panel', async ({page}) => {
  const query = new URLSearchParams({panel: 'space', spaceId, spaceName: 'Project'});
  await page.goto(`./?${query}`);
  await expect(panel(page)).toHaveAttribute('data-state', 'not-configured');
  await expect(page.getByTestId('matrix-chat-not-configured')).toContainText(
    'The address of the Matrix homeserver is missing.',
  );
  await expect(page.getByRole('button', {name: 'Sign in'})).toHaveCount(0);
});

test('stops the panel client on sign-out', async ({page, homeserver, spaces}) => {
  configureSpaces(spaces, [{userId: 'alice-id', role: 'manager'}]);
  homeserver.addRoom({id: '!room:x', alias, name: 'Project', creator: alice, roomVersion: '12'});
  await page.goto(panelUrl());
  await signInToChat(page);
  await expect(panel(page)).toHaveAttribute('data-state', 'member');

  await page.getByRole('button', {name: 'Sign out'}).click();
  await expect(panel(page)).toHaveAttribute('data-state', 'signed-out');
  await expect.poll(() => homeserver.devices).toHaveLength(0);
  const syncRequests = () =>
    homeserver.requests.filter((request) => request.url.includes('/_matrix/client/v3/sync')).length;
  const count = syncRequests();
  await page.waitForTimeout(400);
  expect(syncRequests()).toBe(count);
});
