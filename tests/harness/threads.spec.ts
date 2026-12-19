import type {Page} from '@playwright/test';
import type {MockHomeserver} from '../mocks/homeserver';
import type {MockSpaceDirectory} from '../mocks/spaceDirectory';
import {chatUrl, expect, homeserverUrl, signIn, test as harnessTest} from './fixtures';

const alice = '@alice:matrix.example.org';
const bob = '@bob:matrix.example.org';
const alpha = '!thread-alpha:x';
const beta = '!thread-beta:x';
const spaceId = 'storage$ABC-123';
const spaceRoom = '!thread-space:x';
const alias = '#oc-space-abc-123:matrix.example.org';

const rooms = (page: Page) => page.getByTestId('matrix-chat-room');
const room = (page: Page, name: string) => rooms(page).filter({hasText: name});
const unread = (page: Page, name: string) => room(page, name).getByTestId('matrix-chat-unread');
const messages = (page: Page) => page.getByTestId('matrix-chat-message');
const field = (page: Page) => page.getByRole('textbox', {name: 'Message', exact: true});
const panel = (page: Page) => page.getByTestId('matrix-chat-space-panel');
const indicator = (page: Page) => page.getByTestId('header-chat-indicator');
const headerCount = (page: Page) => page.getByTestId('header-chat-count');
const filesPage = (page: Page) => page.getByTestId('harness-files');
const panelUrl = () => chatUrl({panel: 'space', spaceId, spaceName: 'Project'});
const headerUrl = () => chatUrl({panel: 'header'});

// Keep the common console-error rule, but bound its final evaluation. A renderer
// caught in a microtask loop must not hold the fixture teardown for 30 seconds.
const test = harnessTest.extend<{pageErrors: string[]}>({
  pageErrors: async ({page}, use) => {
    const errors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    page.on('pageerror', (error) => errors.push(error.message));
    await use(errors);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('The page did not answer during teardown within 1000 ms')),
        1000,
      );
    });
    try {
      errors.push(
        ...(await Promise.race([page.evaluate(() => window.__harnessErrors ?? []), timeout])),
      );
    } finally {
      if (timer) clearTimeout(timer);
    }
    expect(errors, 'errors of the page').toEqual([]);
  },
});

test.setTimeout(10_000);
test.beforeEach(async ({page}) => {
  page.setDefaultTimeout(5000);
});

function threadContent(rootId: string, replyTo = rootId, fallingBack = true, body = 'im Thread') {
  return {
    msgtype: 'm.text',
    body,
    'm.relates_to': {
      rel_type: 'm.thread',
      event_id: rootId,
      is_falling_back: fallingBack,
      'm.in_reply_to': {event_id: replyTo},
    },
  };
}

function rootId(homeserver: MockHomeserver, roomId: string): string {
  const root = homeserver.rooms
    .get(roomId)
    ?.events.find((event) => event.content.body === 'Thread root');
  if (!root) throw new Error(`The mock has no thread root in ${roomId}`);
  return root.event_id;
}

function addRootRoom(homeserver: MockHomeserver, roomId = alpha, name = 'Alpha') {
  homeserver.addRoom({
    id: roomId,
    name,
    members: {[bob]: 'Bob'},
    events: [{sender: bob, body: 'Thread root'}],
  });
  return rootId(homeserver, roomId);
}

/** Read-marker requests acknowledging one particular event. */
function readMarkers(homeserver: MockHomeserver, eventId: string) {
  return homeserver.requests.filter((request) => {
    if (request.method !== 'POST') return false;
    const path = decodeURIComponent(new URL(request.url).pathname);
    if (!path.endsWith('/read_markers')) return false;
    const body = JSON.parse(request.body ?? '{}') as Record<string, unknown>;
    return [body['m.fully_read'], body['m.read'], body['m.read.private']].includes(eventId);
  });
}

/** A thread message is an ordinary text entry, not a separate thread view. */
async function expectThreadMessage(page: Page, eventId: string, body: string) {
  const message = messages(page).filter({hasText: body});
  await expect(message).toBeVisible();
  await expect(message).toHaveAttribute('data-message-id', eventId);
  await expect(message).toHaveAttribute('data-kind', 'text');
  await expect(message.getByTestId('matrix-chat-message-text')).toHaveText(body);
}

/**
 * A renderer caught in a microtask loop cannot answer this evaluation. Race it
 * on the Node side so the test fails promptly instead of waiting for Playwright.
 */
async function expectResponsive(page: Page) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('The page did not answer within 1000 ms')), 1000);
  });
  try {
    expect(await Promise.race([page.evaluate(() => 1), timeout])).toBe(1);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Leave time for the receipt-driven refresh which used to repeat the request. */
async function expectReadOnce(page: Page, homeserver: MockHomeserver, eventId: string) {
  await expect.poll(() => readMarkers(homeserver, eventId)).toHaveLength(1);
  await page.waitForTimeout(300);
  expect(readMarkers(homeserver, eventId)).toHaveLength(1);
}

async function send(page: Page, homeserver: MockHomeserver, roomId: string, body: string) {
  await field(page).fill(body);
  await field(page).press('Enter');
  await expect(messages(page).filter({hasText: body})).toBeVisible();
  await expect
    .poll(() => homeserver.rooms.get(roomId)?.events.some((event) => event.content.body === body))
    .toBe(true);
  await expectResponsive(page);
}

function configureSpace(spaces: MockSpaceDirectory) {
  spaces.addUser({id: 'alice-id', username: 'alice', displayName: 'Alice'});
  spaces.addUser({id: 'bob-id', username: 'bob', displayName: 'Bob'});
  spaces.setSpace(spaceId, {
    members: [
      {userId: 'alice-id', role: 'manager'},
      {userId: 'bob-id', role: 'viewer'},
    ],
  });
}

/** Creates a server-side device and stores its session without opening the chat view. */
async function seedSession(page: Page, homeserver: MockHomeserver): Promise<void> {
  const device = {
    userId: alice,
    deviceId: 'THREADDEVICE',
    accessToken: 'thread-access-token',
    refreshToken: 'thread-refresh-token',
  };
  homeserver.devices.push(device);
  await page.goto('./');
  await page.evaluate((session) => {
    window.localStorage.setItem('matrix-chat:session', JSON.stringify(session));
  }, {
    ownerId: 'alice-id',
    homeserverUrl,
    userId: alice,
    deviceId: device.deviceId,
    accessToken: device.accessToken,
    refreshToken: device.refreshToken,
    clientId: 'thread-client',
    tokenEndpoint: `${homeserverUrl}/_tuwunel/oidc/token`,
    revocationEndpoint: `${homeserverUrl}/_tuwunel/oidc/revoke`,
  });
}

test('keeps the open view usable when another user sends a fallback thread message', async ({
  page,
  homeserver,
}) => {
  const root = addRootRoom(homeserver);
  homeserver.setUnread(alpha, 1);
  await page.goto(`${chatUrl()}#/${alpha}`);
  await signIn(page);
  await expect(messages(page).filter({hasText: 'Thread root'})).toBeVisible();
  await expect(unread(page, 'Alpha')).toHaveCount(0);
  await expectReadOnce(page, homeserver, root);

  const thread = homeserver.addEvent(alpha, {
    sender: bob,
    content: threadContent(root),
  });
  await expectThreadMessage(page, thread.event_id, 'im Thread');
  await expectResponsive(page);
  await expect(unread(page, 'Alpha')).toHaveCount(0);
  await expectReadOnce(page, homeserver, thread.event_id);

  await send(page, homeserver, alpha, 'Still usable');
});

test('keeps the room counter at zero after opening an unread thread message and another sync', async ({
  page,
  homeserver,
}) => {
  const root = addRootRoom(homeserver);
  const thread = homeserver.addEvent(alpha, {
    sender: bob,
    content: threadContent(root),
  });
  homeserver.addRoom({id: beta, name: 'Beta', members: {[bob]: 'Bob'}});
  expect(homeserver.rooms.get(alpha)?.unread).toBe(0);
  expect([...(homeserver.rooms.get(alpha)?.threadUnread.values() ?? [])]).toEqual([1]);

  await page.goto(`${chatUrl()}#/${alpha}`);
  await signIn(page);
  await expectThreadMessage(page, thread.event_id, 'im Thread');
  await expectResponsive(page);
  await expect(unread(page, 'Alpha')).toHaveCount(0);
  await expectReadOnce(page, homeserver, thread.event_id);

  homeserver.addEvent(beta, {sender: bob, body: 'News in another room'});
  await expect(unread(page, 'Beta')).toContainText('1');
  await expectResponsive(page);
  await expect(unread(page, 'Alpha')).toHaveCount(0);
  await expectReadOnce(page, homeserver, thread.event_id);
});

test('shows a real thread reply arriving in the open view as an ordinary message', async ({
  page,
  homeserver,
}) => {
  const root = addRootRoom(homeserver);
  const first = homeserver.addEvent(alpha, {
    sender: bob,
    content: threadContent(root, root, true, 'First thread reply'),
  });
  await page.goto(`${chatUrl()}#/${alpha}`);
  await signIn(page);
  await expectThreadMessage(page, first.event_id, 'First thread reply');
  await expectResponsive(page);
  await expectReadOnce(page, homeserver, first.event_id);

  const reply = homeserver.addEvent(alpha, {
    sender: bob,
    content: threadContent(root, first.event_id, false, 'Real thread reply'),
  });
  await expectThreadMessage(page, reply.event_id, 'Real thread reply');
  await expectResponsive(page);
  await expect(unread(page, 'Alpha')).toHaveCount(0);
  await expectReadOnce(page, homeserver, reply.event_id);
});

test('shows an existing real thread reply in the opened history as an ordinary message', async ({
  page,
  homeserver,
}) => {
  const root = addRootRoom(homeserver);
  const first = homeserver.addEvent(alpha, {
    sender: bob,
    content: threadContent(root, root, true, 'First thread reply'),
  });
  const reply = homeserver.addEvent(alpha, {
    sender: bob,
    content: threadContent(root, first.event_id, false, 'Real thread reply'),
  });

  await page.goto(`${chatUrl()}#/${alpha}`);
  await signIn(page);
  await expectThreadMessage(page, first.event_id, 'First thread reply');
  await expectThreadMessage(page, reply.event_id, 'Real thread reply');
  await expectResponsive(page);
  await expect(unread(page, 'Alpha')).toHaveCount(0);
  await expectReadOnce(page, homeserver, reply.event_id);
});

test('keeps the space chat tab usable with an existing thread message', async ({
  page,
  homeserver,
  spaces,
}) => {
  configureSpace(spaces);
  homeserver.addRoom({
    id: spaceRoom,
    alias,
    name: 'Project',
    creator: alice,
    roomVersion: '12',
    members: {[bob]: 'Bob'},
    events: [{sender: bob, body: 'Thread root'}],
  });
  const root = rootId(homeserver, spaceRoom);
  const thread = homeserver.addEvent(spaceRoom, {
    sender: bob,
    content: threadContent(root, root, true, 'Space thread reply'),
  });

  await page.goto(panelUrl());
  await signIn(page);
  await expect(panel(page)).toHaveAttribute('data-state', 'member');
  await expectThreadMessage(page, thread.event_id, 'Space thread reply');
  await expectResponsive(page);
  await expectReadOnce(page, homeserver, thread.event_id);
  await send(page, homeserver, spaceRoom, 'Space still usable');
});

test('clears the header counter after reading a room whose latest message is in a thread', async ({
  page,
  homeserver,
}) => {
  const root = addRootRoom(homeserver);
  const thread = homeserver.addEvent(alpha, {
    sender: bob,
    content: threadContent(root),
  });
  await seedSession(page, homeserver);
  await page.goto(headerUrl());
  await expect(filesPage(page)).toBeVisible();
  await expect(headerCount(page)).toHaveText('1');

  // With one unread room and no invitation, the header opens that room directly.
  await indicator(page).click();
  await expect(page.getByTestId('matrix-chat-room-title')).toHaveText('Alpha');
  await expectThreadMessage(page, thread.event_id, 'im Thread');
  await expectResponsive(page);
  await expect(unread(page, 'Alpha')).toHaveCount(0);
  await expect(headerCount(page)).toHaveCount(0);
  await expectReadOnce(page, homeserver, thread.event_id);

  // The background poller resumes on the files page without reviving the count.
  await page.getByTestId('harness-files-link').click();
  await expect(filesPage(page)).toBeVisible();
  await page.waitForTimeout(300);
  await expect(headerCount(page)).toHaveCount(0);
  await expectResponsive(page);
});
