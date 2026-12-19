import type {Page} from '@playwright/test';
import type {MockHomeserver, MockRequest} from '../mocks/homeserver';
import {chatUrl, expect, homeserverUrl, test} from './fixtures';

const alice = '@alice:matrix.example.org';
const bob = '@bob:matrix.example.org';
const alpha = '!alpha:matrix.example.org';
const beta = '!beta:matrix.example.org';

const indicator = (page: Page) => page.getByTestId('header-chat-indicator');
const count = (page: Page) => page.getByTestId('header-chat-count');
const filesPage = (page: Page) => page.getByTestId('harness-files');
const headerUrl = (options: Record<string, string> = {}) =>
  chatUrl({panel: 'header', ...options});
// vue-router uses path encoding: valid path characters such as `!` and `:` stay literal.
const roomHash = (roomId: string) =>
  `#/${encodeURI(roomId).replace(/#/g, '%23').replace(/\?/g, '%3F').replace(/\//g, '%2F')}`;

/** Creates a server-side device and stores its session without opening the chat view. */
async function seedSession(page: Page, homeserver: MockHomeserver): Promise<void> {
  const device = {
    userId: alice,
    deviceId: 'HEADERDEVICE',
    accessToken: 'header-access-token',
    refreshToken: 'header-refresh-token',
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
    clientId: 'header-client',
    tokenEndpoint: `${homeserverUrl}/_tuwunel/oidc/token`,
    revocationEndpoint: `${homeserverUrl}/_tuwunel/oidc/revoke`,
  });
}

async function openHeader(
  page: Page,
  homeserver: MockHomeserver,
  options: Record<string, string> = {},
): Promise<void> {
  await seedSession(page, homeserver);
  await page.goto(headerUrl(options));
  await expect(filesPage(page)).toBeVisible();
}

function isSync(request: MockRequest): boolean {
  return (
    request.method === 'GET' &&
    new URL(request.url).pathname.endsWith('/_matrix/client/v3/sync')
  );
}

/** The notification poller uses an inline filter with a timeline limit of five. */
function isBackgroundSync(request: MockRequest): boolean {
  if (!isSync(request)) return false;
  const raw = new URL(request.url).searchParams.get('filter');
  if (!raw) return false;
  try {
    const filter = JSON.parse(raw) as {room?: {timeline?: {limit?: unknown}}};
    return filter.room?.timeline?.limit === 5;
  } catch {
    return false;
  }
}

/** Waits until the background poller, rather than the SDK, holds one long poll. */
async function waitForBackgroundLongPoll(
  homeserver: MockHomeserver,
  after = 0,
): Promise<void> {
  await expect
    .poll(() =>
      homeserver.requests
        .slice(after)
        .some(
          (request) =>
            isBackgroundSync(request) && new URL(request.url).searchParams.has('since'),
        ),
    )
    .toBe(true);
  await expect.poll(() => homeserver.openSyncs()).toBe(1);
}

/** Unread badges of the visible room list plus its invitations. */
async function roomListTotal(page: Page): Promise<number> {
  const badges = await page
    .getByTestId('matrix-chat-unread')
    .locator('span[aria-hidden="true"]')
    .allTextContents();
  const invitations = await page.getByTestId('matrix-chat-invite').count();
  return badges.reduce((total, text) => total + Number(text), invitations);
}

/**
 * A negative request assertion needs a bounded observation window. The final
 * 1200 ms exceeds the poller's one-second spacing; the short first pause lets
 * requests which were already in flight when the session ended finish.
 */
async function expectNoFurtherRequests(
  page: Page,
  homeserver: MockHomeserver,
  trigger: () => void,
): Promise<void> {
  await expect.poll(() => homeserver.openSyncs()).toBe(0);
  await page.waitForTimeout(250);
  const settled = homeserver.requests.length;
  trigger();
  await page.waitForTimeout(1200);
  expect(homeserver.requests.length).toBe(settled);
  expect(homeserver.requests.slice(settled).filter(isSync)).toEqual([]);
}

test('does not load matrix-js-sdk on the files page and opens the only unread room on click', async ({
  page,
  homeserver,
}) => {
  homeserver.addRoom({
    id: alpha,
    name: 'Alpha',
    members: {[bob]: 'Bob'},
    events: [
      {sender: bob, body: 'One'},
      {sender: bob, body: 'Two'},
      {sender: bob, body: 'Three'},
    ],
    unread: 3,
  });
  homeserver.addRoom({id: beta, name: 'Beta'});
  const sdkRequests: string[] = [];
  // Must be installed before the first navigation, including session seeding.
  page.on('request', (request) => {
    if (request.url().includes('matrix-js-sdk')) sdkRequests.push(request.url());
  });

  await openHeader(page, homeserver);
  await expect(count(page)).toHaveText('3');
  expect(sdkRequests).toEqual([]);

  await indicator(page).click();
  await expect.poll(() => new URL(page.url()).hash).toBe(roomHash(alpha));
  await expect(page.getByTestId('matrix-chat-room-title')).toHaveText('Alpha');
  await expect.poll(() => sdkRequests.length).toBeGreaterThan(0);
});

test('sums room counters and invitations and follows reads and new invitations', async ({
  page,
  homeserver,
}) => {
  homeserver.addRoom({id: alpha, name: 'Alpha', unread: 2});
  homeserver.addRoom({id: beta, name: 'Beta', unread: 1});
  homeserver.addInvite({id: '!invite-one:x', name: 'One', inviter: bob});
  await openHeader(page, homeserver);
  await expect(count(page)).toHaveText('4');

  homeserver.readElsewhere(alpha);
  await expect(count(page)).toHaveText('2');

  homeserver.addInvite({id: '!invite-two:x', name: 'Two', inviter: bob});
  await expect(count(page)).toHaveText('3');
});

test('uses one sync source, matches the room list and resumes background sync on files', async ({
  page,
  homeserver,
}) => {
  homeserver.addRoom({
    id: alpha,
    name: 'Alpha',
    members: {[bob]: 'Bob'},
    events: [
      {sender: bob, body: 'One'},
      {sender: bob, body: 'Two'},
    ],
    unread: 2,
  });
  homeserver.addRoom({
    id: beta,
    name: 'Beta',
    members: {[bob]: 'Bob'},
    events: [{sender: bob, body: 'Three'}],
    unread: 1,
  });
  homeserver.addInvite({id: '!invite-one:x', name: 'One', inviter: bob});
  await openHeader(page, homeserver);
  await expect(count(page)).toHaveText('4');
  await waitForBackgroundLongPoll(homeserver);
  const backgroundUrl = homeserver.requests.findLast(
    (request) =>
      isBackgroundSync(request) && new URL(request.url).searchParams.has('since'),
  )!.url;
  const failedRequests: string[] = [];
  page.on('requestfailed', (request) => failedRequests.push(request.url()));

  // An invitation means that the header opens the overview, not a single room.
  await indicator(page).click();
  await expect.poll(() => failedRequests).toContain(backgroundUrl);
  await expect.poll(() => new URL(page.url()).hash).toBe('#/');
  await expect(page.getByTestId('matrix-chat-connection')).toHaveAttribute('data-state', 'ready');
  await expect(page.getByTestId('matrix-chat-room')).toHaveCount(2);
  await expect(page.getByTestId('matrix-chat-invite')).toHaveCount(1);
  await expect
    .poll(async () => ({
      header: Number(await count(page).textContent()),
      roomList: await roomListTotal(page),
    }))
    .toEqual({header: 4, roomList: 4});
  expect(homeserver.maxOpenSyncs()).toBeLessThanOrEqual(1);
  expect(homeserver.openSyncs()).toBeLessThanOrEqual(1);

  const beforeLeaving = homeserver.requests.length;
  await page.getByTestId('harness-files-link').click();
  await expect(filesPage(page)).toBeVisible();
  await waitForBackgroundLongPoll(homeserver, beforeLeaving);

  homeserver.addInvite({id: '!invite-two:x', name: 'Two', inviter: bob});
  await expect(count(page)).toHaveText('5');
  await expect.poll(() => homeserver.openSyncs()).toBe(1);
  expect(homeserver.maxOpenSyncs()).toBeLessThanOrEqual(1);
});

test('shows no indicator, makes no homeserver call and opens no popup without a session', async ({
  page,
  homeserver,
}) => {
  let popups = 0;
  page.on('popup', () => popups++);
  await page.goto(headerUrl());
  await expect(filesPage(page)).toBeVisible();
  await expect(indicator(page)).toHaveCount(0);

  // The page is mounted; a short window is sufficient because no poll was started.
  await page.waitForTimeout(300);
  expect(homeserver.requests).toEqual([]);
  expect(popups).toBe(0);
});

test('hides the indicator on sign-out and stops every homeserver request', async ({
  page,
  homeserver,
}) => {
  homeserver.addInvite({id: '!invite-one:x', name: 'One', inviter: bob});
  await openHeader(page, homeserver);
  await expect(count(page)).toHaveText('1');
  await indicator(page).click();
  await expect(page.getByTestId('matrix-chat-connection')).toHaveAttribute('data-state', 'ready');
  await expect.poll(() => homeserver.openSyncs()).toBe(1);

  const beforeSignOut = homeserver.requests.length;
  await page.getByTestId('matrix-chat-sign-out').click();
  await expect(page.getByTestId('matrix-chat-sign-in')).toBeVisible();
  await expect(indicator(page)).toHaveCount(0);
  await expect.poll(() => homeserver.devices).toHaveLength(0);
  await expect
    .poll(() => homeserver.requests.filter((request) => request.url.endsWith('/revoke')))
    .toHaveLength(1);
  expect(await page.evaluate(() => localStorage.getItem('matrix-chat:session'))).toBeNull();

  await expectNoFurtherRequests(page, homeserver, () => {
    homeserver.addInvite({id: '!invite-two:x', name: 'Two', inviter: bob});
  });
  expect(
    homeserver.requests
      .slice(beforeSignOut)
      .filter((request) => !request.url.endsWith('/revoke')),
  ).toEqual([]);
});

test('hides the indicator after token and renewal are rejected, without a popup or later calls', async ({
  page,
  homeserver,
  pageErrors,
}) => {
  homeserver.addRoom({
    id: alpha,
    name: 'Alpha',
    members: {[bob]: 'Bob'},
    unread: 1,
  });
  let popups = 0;
  page.on('popup', () => popups++);
  await openHeader(page, homeserver);
  await expect(count(page)).toHaveText('1');
  await waitForBackgroundLongPoll(homeserver);

  // End the device as Element Web would, then wake the pending long poll.
  const beforeExpiry = homeserver.requests.length;
  homeserver.devices.length = 0;
  homeserver.addEvent(alpha, {sender: bob, body: 'Session ended'});
  await expect(indicator(page)).toHaveCount(0);
  await expect
    .poll(() => homeserver.requests.filter((request) => request.url.endsWith('/token')))
    .toHaveLength(1);
  expect(await page.evaluate(() => localStorage.getItem('matrix-chat:session'))).toBeNull();
  expect(popups).toBe(0);

  await expectNoFurtherRequests(page, homeserver, () => {
    homeserver.addEvent(alpha, {sender: bob, body: 'Must not be polled'});
  });
  expect(popups).toBe(0);
  expect(
    homeserver.requests
      .slice(beforeExpiry)
      .filter((request) => !request.url.endsWith('/token')),
  ).toEqual([]);

  // The refused sync (401) and renewal (400) are the expected browser errors.
  expect(pageErrors).toHaveLength(2);
  for (const error of pageErrors) expect(error).toMatch(/status of 40[01]/);
  pageErrors.length = 0;
});

test('notifications=false hides the indicator and makes no call even with a session', async ({
  page,
  homeserver,
}) => {
  homeserver.addRoom({id: alpha, name: 'Alpha', unread: 2});
  await openHeader(page, homeserver, {notifications: 'false'});
  await expect(indicator(page)).toHaveCount(0);

  // As without a session, no background poller or other client may be started.
  await page.waitForTimeout(300);
  expect(homeserver.requests).toEqual([]);
});

test('includes invitations in the accessible unread label', async ({
  page,
  homeserver,
}) => {
  homeserver.addRoom({id: alpha, name: 'Alpha', unread: 2});
  homeserver.addInvite({id: '!invite-one:x', name: 'One', inviter: bob});
  await openHeader(page, homeserver);
  await expect(count(page)).toHaveText('3');
  await expect(
    page.getByRole('button', {name: 'Chat, 3 unread', exact: true}),
  ).toBeVisible();
});

test('supports keyboard opening and English accessible names for zero, one and many', async ({
  page,
  homeserver,
}) => {
  await openHeader(page, homeserver);
  await expect(page.getByRole('button', {name: 'Chat', exact: true})).toBeVisible();
  await expect(count(page)).toHaveCount(0);

  homeserver.addRoom({
    id: alpha,
    name: 'Alpha',
    members: {[bob]: 'Bob'},
    unread: 1,
  });
  await expect(
    page.getByRole('button', {name: 'Chat, 1 unread', exact: true}),
  ).toBeVisible();
  await expect(count(page)).toHaveText('1');

  homeserver.addEvent(alpha, {sender: bob, body: 'Two'});
  homeserver.addEvent(alpha, {sender: bob, body: 'Three'});
  const button = page.getByRole('button', {name: 'Chat, 3 unread', exact: true});
  await expect(button).toBeVisible();

  // The files link is the first tab stop, the header indicator the second.
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('harness-files-link')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(button).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(() => new URL(page.url()).hash).toBe(roomHash(alpha));

  await page.getByTestId('harness-files-link').click();
  homeserver.readElsewhere(alpha);
  await expect(page.getByRole('button', {name: 'Chat', exact: true})).toBeVisible();
  await expect(count(page)).toHaveCount(0);
});

test('uses German accessible names for many, one and zero', async ({
  page,
  homeserver,
}) => {
  homeserver.addRoom({id: alpha, name: 'Alpha', unread: 3});
  await openHeader(page, homeserver, {lang: 'de'});
  await expect(
    page.getByRole('button', {name: 'Chat, 3 ungelesen', exact: true}),
  ).toBeVisible();

  homeserver.readElsewhere(alpha);
  await expect(page.getByRole('button', {name: 'Chat', exact: true})).toBeVisible();
  await expect(count(page)).toHaveCount(0);

  homeserver.setUnread(alpha, 1);
  await expect(
    page.getByRole('button', {name: 'Chat, 1 ungelesen', exact: true}),
  ).toBeVisible();
  await expect(count(page)).toHaveText('1');
});
