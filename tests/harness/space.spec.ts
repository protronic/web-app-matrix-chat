import type {Locator, Page} from '@playwright/test';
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
const claude = '@mindroom_claude:matrix.example.org';
const mistral = '@mindroom_mistral:matrix.example.org';
const derivedAssistant = '@kiext:matrix.example.org';
const assistantOptions = {
  assistantUser: 'KieXT',
  assistantMatrixIds: JSON.stringify([claude, mistral]),
};
const replyModeState = {
  type: 'io.mindroom.room_settings',
  state_key: 'reply_mode',
  content: {value: 'mentions'},
};

const panelUrl = (options: Record<string, string> = {}) =>
  chatUrl({panel: 'space', spaceId, spaceName: 'Project', ...options});
const panel = (page: Page) => page.getByTestId('matrix-chat-space-panel');

async function layoutBox(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('Expected the element to have a layout box');
  return box;
}

function configureSpaces(spaces: MockSpaceDirectory, members: MockSpaceMember[]) {
  for (const [id, username] of [
    ['alice-id', 'alice'],
    ['bob-id', 'bob'],
    ['carol-id', 'carol'],
    ['former-id', 'former'],
    ['assistant-id', 'kiext'],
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

function createdRoomSettings(homeserver: MockHomeserver) {
  const requests = roomWrites(homeserver).filter(
    (request) =>
      request.method === 'POST' && new URL(request.url).pathname.endsWith('/createRoom'),
  );
  expect(requests).toHaveLength(1);
  const body = JSON.parse(requests[0].body ?? '{}') as {
    initial_state?: Array<Record<string, unknown>>;
  };
  return (body.initial_state ?? []).filter(
    (event) => event.type === 'io.mindroom.room_settings',
  );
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
  expect(createdRoomSettings(homeserver)).toEqual([]);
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

test('setup invites configured assistants at level zero and never the derived account', async ({
  page,
  homeserver,
  spaces,
  pageErrors,
}) => {
  configureSpaces(spaces, [
    {userId: 'alice-id', role: 'manager'},
    {userId: 'assistant-id', role: 'manager'},
  ]);
  await page.goto(panelUrl(assistantOptions));
  await signInToChat(page);
  const setUp = page.getByRole('button', {name: 'Set up chat'});
  await expect(setUp).toBeVisible();
  await setUp.click();

  await expect(panel(page)).toHaveAttribute('data-state', 'member');
  await expect.poll(() => homeserver.createdRooms).toHaveLength(1);
  const roomId = homeserver.createdRooms[0];
  expect(createdRoomSettings(homeserver)).toEqual([replyModeState]);
  expect(member(homeserver, roomId, claude)).toMatchObject({
    membership: 'invite',
    powerLevel: 0,
  });
  expect(member(homeserver, roomId, mistral)).toMatchObject({
    membership: 'invite',
    powerLevel: 0,
  });
  expect(member(homeserver, roomId, derivedAssistant)).toBeUndefined();
  expectOnlyFailedRequests(pageErrors);
});

test('reconciliation invites assistants and keeps an existing one after a moderator reload', async ({
  page,
  homeserver,
  spaces,
}) => {
  configureSpaces(spaces, [
    {userId: 'alice-id', role: 'manager'},
    {groupId: 'assistant-group', role: 'manager'},
  ]);
  spaces.addGroup({
    id: 'assistant-group',
    displayName: 'Assistant access',
    memberIds: ['assistant-id'],
  });
  homeserver.addRoom({
    id: '!assistants:x',
    alias,
    name: 'Project',
    creator: alice,
    roomVersion: '12',
    members: {
      [claude]: {membership: 'join', displayName: 'Claude', powerLevel: 50},
    },
    powerLevels: {
      invite: 0,
      kick: 50,
      state_default: 50,
      events: {'m.room.name': 50, 'm.room.power_levels': 50},
    },
  });
  await page.goto(panelUrl(assistantOptions));
  await signInToChat(page);
  await expect(panel(page)).toHaveAttribute('data-state', 'member');
  await expect(panel(page)).toHaveAttribute('data-reconcile', 'done');

  const replyModeWrites = homeserver.requests
    .map((request, index) => ({request, index}))
    .filter(
      ({request}) =>
        request.method === 'PUT' &&
        decodeURIComponent(new URL(request.url).pathname).endsWith(
          '/rooms/!assistants:x/state/io.mindroom.room_settings/reply_mode',
        ),
    );
  expect(replyModeWrites).toHaveLength(1);
  expect(JSON.parse(replyModeWrites[0].request.body ?? '{}')).toEqual({value: 'mentions'});
  const replyModeIndex = replyModeWrites[0].index;
  const assistantInvites = homeserver.requests
    .map((request, index) => ({request, index}))
    .filter(({request}) => {
      if (request.method !== 'POST') return false;
      const path = decodeURIComponent(new URL(request.url).pathname);
      if (!path.endsWith('/rooms/!assistants:x/invite')) return false;
      const body = JSON.parse(request.body ?? '{}') as {user_id?: string};
      return body.user_id === claude || body.user_id === mistral;
    });
  expect(assistantInvites.length).toBeGreaterThan(0);
  for (const invite of assistantInvites) {
    expect(replyModeIndex).toBeLessThan(invite.index);
  }

  expect(member(homeserver, '!assistants:x', mistral)).toMatchObject({
    membership: 'invite',
    powerLevel: 0,
  });
  expect(member(homeserver, '!assistants:x', claude)).toMatchObject({
    membership: 'join',
    powerLevel: 0,
  });
  expect(member(homeserver, '!assistants:x', derivedAssistant)).toBeUndefined();

  await page.reload();
  await expect(panel(page)).toHaveAttribute('data-state', 'member');
  await expect(panel(page)).toHaveAttribute('data-reconcile', 'done');
  expect(member(homeserver, '!assistants:x', claude)).toMatchObject({membership: 'join'});
  expect(member(homeserver, '!assistants:x', mistral)).toMatchObject({
    membership: 'invite',
  });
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

test('lays out the composer in two unclipped rows in a 350 px sidebar', async ({
  page,
  homeserver,
  spaces,
}) => {
  configureSpaces(spaces, [{userId: 'alice-id', role: 'manager'}]);
  homeserver.addRoom({id: '!layout:x', alias, name: 'Project', creator: alice, roomVersion: '12'});
  await page.setViewportSize({width: 352, height: 400});
  await page.goto(
    panelUrl({
      pickFile: JSON.stringify([
        {
          id: 'storage$space!layout-one',
          name: 'A very long project document name that must be shortened in the narrow sidebar.pdf',
          isFolder: false,
        },
        {
          id: 'storage$space!layout-two',
          name: 'Another equally long project document name for checking wrapping in the sidebar.pdf',
          isFolder: false,
        },
      ]),
    }),
  );
  await signInToChat(page);
  await expect(panel(page)).toHaveAttribute('data-state', 'member');

  const composer = page.getByTestId('matrix-chat-composer');
  const input = page.getByRole('textbox', {name: 'Message', exact: true});
  const hint = page.getByText('Enter sends the message, Shift+Enter starts a new line.', {
    exact: true,
  });
  const attach = page.getByTestId('matrix-chat-composer-attach');
  const send = page.getByTestId('matrix-chat-composer-send');
  const attachmentList = page.getByTestId('matrix-chat-composer-attachments');
  const attachments = page.getByTestId('matrix-chat-composer-attachment');
  await expect(composer).toBeVisible();
  await expect(attach).toBeVisible();
  const historyHeightBefore = (await layoutBox(page.getByTestId('matrix-chat-history'))).height;

  await attach.click();
  await expect(attachments).toHaveCount(1);
  await attach.click();
  await expect(attachments).toHaveCount(2);

  const panelBox = await layoutBox(panel(page));
  const composerBox = await layoutBox(composer);
  expect(
    await page.locator('#harness-space-sidebar').evaluate((element) => element.clientWidth),
  ).toBe(350);
  const availableWidth = await page.getByTestId('harness-sidebar-body').evaluate((element) => {
    const style = getComputedStyle(element);
    return (
      element.clientWidth -
      Number.parseFloat(style.paddingLeft) -
      Number.parseFloat(style.paddingRight)
    );
  });
  expect(panelBox.width).toBe(availableWidth);
  expect(composerBox.width).toBe(availableWidth);
  const content = await composer.evaluate((element) => {
    const style = getComputedStyle(element);
    const bounds = element.getBoundingClientRect();
    const left =
      bounds.left + Number.parseFloat(style.borderLeftWidth) + Number.parseFloat(style.paddingLeft);
    const right =
      bounds.right -
      Number.parseFloat(style.borderRightWidth) -
      Number.parseFloat(style.paddingRight);
    return {left, right, width: right - left};
  });
  const inputBox = await layoutBox(input);
  expect(inputBox.width).toBeGreaterThanOrEqual(content.width - 2);
  expect(inputBox.width).toBeGreaterThan(250);
  expect(inputBox.x).toBeGreaterThanOrEqual(content.left - 1);
  expect(inputBox.x + inputBox.width).toBeLessThanOrEqual(content.right + 1);

  await expect(hint).toBeVisible();
  const hintBox = await layoutBox(hint);
  expect(hintBox.y).toBeGreaterThanOrEqual(inputBox.y + inputBox.height);
  expect(hintBox.x).toBeGreaterThanOrEqual(panelBox.x);
  expect(hintBox.x + hintBox.width).toBeLessThanOrEqual(panelBox.x + panelBox.width);
  expect(hintBox.y).toBeGreaterThanOrEqual(panelBox.y);
  expect(hintBox.y + hintBox.height).toBeLessThanOrEqual(panelBox.y + panelBox.height);
  expect(hintBox.y + hintBox.height).toBeLessThanOrEqual(400);

  await expect(send).toBeVisible();
  await expect(send).toBeEnabled();
  const attachBox = await layoutBox(attach);
  const sendBox = await layoutBox(send);
  for (const buttonBox of [attachBox, sendBox]) {
    expect(buttonBox.y).toBeGreaterThanOrEqual(hintBox.y + hintBox.height);
    expect(buttonBox.x).toBeGreaterThanOrEqual(panelBox.x);
    expect(buttonBox.x + buttonBox.width).toBeLessThanOrEqual(panelBox.x + panelBox.width);
    expect(buttonBox.y + buttonBox.height).toBeLessThanOrEqual(panelBox.y + panelBox.height);
    expect(buttonBox.y + buttonBox.height).toBeLessThanOrEqual(400);
  }
  expect(attachBox.x).toBeLessThan(content.left + 2);
  expect(sendBox.x + sendBox.width).toBeGreaterThan(content.right - 2);

  const composerMetrics = await composer.evaluate((element) => ({
    flexShrink: getComputedStyle(element).flexShrink,
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
  }));
  expect(composerMetrics.flexShrink).toBe('0');
  expect(composerMetrics.scrollHeight).toBeLessThanOrEqual(composerMetrics.clientHeight + 1);

  const listMetrics = await attachmentList.evaluate((element) => ({
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
  }));
  expect(listMetrics.scrollWidth).toBeLessThanOrEqual(listMetrics.clientWidth + 1);
  for (let index = 0; index < 2; index += 1) {
    const attachment = attachments.nth(index);
    await expect(attachment).toBeVisible();
    const attachmentBox = await layoutBox(attachment);
    expect(attachmentBox.x).toBeGreaterThanOrEqual(content.left - 1);
    expect(attachmentBox.x + attachmentBox.width).toBeLessThanOrEqual(content.right + 1);
    const remove = attachment.getByTestId('matrix-chat-composer-attachment-remove');
    await expect(remove).toBeVisible();
    const removeBox = await layoutBox(remove);
    expect(removeBox.x + removeBox.width).toBeLessThanOrEqual(content.right + 1);
    const name = attachment.locator('.matrix-chat-composer-attachment-name');
    expect(await name.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
  }

  const historyHeightAfter = (await layoutBox(page.getByTestId('matrix-chat-history'))).height;
  expect(historyHeightAfter).toBeGreaterThan(0);
  expect(historyHeightAfter).toBeLessThan(historyHeightBefore);
});
