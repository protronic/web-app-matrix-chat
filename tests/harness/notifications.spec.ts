import type {Page} from '@playwright/test';
import {FILE_REFERENCE_FIELD} from '../../src/files/reference';
import type {MockHomeserver} from '../mocks/homeserver';
import {chatUrl, expect, homeserverUrl, test} from './fixtures';
import {
  clickNotification,
  installFakeNotifications,
  permissionRequests,
  permissionRequestsInUserGesture,
  setPermission,
  setWindowState,
  shownNotifications,
  windowFocusCalls,
} from './notificationApi';

const alice = '@alice:matrix.example.org';
const bob = '@bob:matrix.example.org';
const alpha = '!alpha:matrix.example.org';
const beta = '!beta:matrix.example.org';

const roomHash = (roomId: string) =>
  `#/${encodeURI(roomId).replace(/#/g, '%23').replace(/\?/g, '%3F').replace(/\//g, '%2F')}`;
const headerUrl = (options: Record<string, string> = {}) =>
  chatUrl({panel: 'header', ...options});
const notificationSwitch = (page: Page, label = 'Browser notifications') =>
  page.getByRole('switch', {name: label, exact: true});
const filesPage = (page: Page) => page.getByTestId('harness-files');
const headerCount = (page: Page) => page.getByTestId('header-chat-count');

type OpenOptions = {
  enabled?: boolean;
  query?: Record<string, string>;
};

/** Creates a valid server-side device and stores its session without opening chat. */
async function seedSession(
  page: Page,
  homeserver: MockHomeserver,
  enabled = false,
): Promise<void> {
  const device = {
    userId: alice,
    deviceId: 'NOTIFYDEVICE',
    accessToken: 'notification-access-token',
    refreshToken: 'notification-refresh-token',
  };
  homeserver.devices.push(device);
  await page.goto('./');
  await page.evaluate(
    ({session, enabled: preference}) => {
      window.localStorage.setItem('matrix-chat:session', JSON.stringify(session));
      window.localStorage.setItem(
        'matrix-chat:browser-notifications',
        preference ? 'true' : 'false',
      );
    },
    {
      session: {
        ownerId: 'alice-id',
        homeserverUrl,
        userId: alice,
        deviceId: device.deviceId,
        accessToken: device.accessToken,
        refreshToken: device.refreshToken,
        clientId: 'notification-client',
        tokenEndpoint: `${homeserverUrl}/_tuwunel/oidc/token`,
        revocationEndpoint: `${homeserverUrl}/_tuwunel/oidc/revoke`,
      },
      enabled,
    },
  );
}

async function showLive(
  page: Page,
  roomId: string | null,
  query: Record<string, string> = {},
): Promise<void> {
  await page.goto(`${chatUrl(query)}${roomId ? roomHash(roomId) : '#/'}`);
  await expect(page.getByTestId('matrix-chat-connection')).toHaveAttribute(
    'data-state',
    'ready',
  );
  if (roomId) {
    const room = roomId === alpha ? 'Alpha' : 'Beta';
    await expect(page.getByTestId('matrix-chat-room-title')).toHaveText(room);
  }
}

async function openLive(
  page: Page,
  homeserver: MockHomeserver,
  roomId: string | null,
  options: OpenOptions = {},
): Promise<void> {
  await seedSession(page, homeserver, options.enabled ?? false);
  await showLive(page, roomId, options.query);
}

function isBackgroundSync(rawUrl: string): boolean {
  const url = new URL(rawUrl);
  if (!url.pathname.endsWith('/_matrix/client/v3/sync')) return false;
  const rawFilter = url.searchParams.get('filter');
  if (!rawFilter) return false;
  try {
    const filter = JSON.parse(rawFilter) as {room?: {timeline?: {limit?: unknown}}};
    return filter.room?.timeline?.limit === 5;
  } catch {
    return false;
  }
}

function backgroundBaseline(page: Page) {
  return page.waitForResponse((response) => {
    const url = new URL(response.url());
    return isBackgroundSync(response.url()) && !url.searchParams.has('since');
  });
}

function backgroundLongPoll(page: Page) {
  return page.waitForRequest((request) => {
    const url = new URL(request.url());
    return isBackgroundSync(request.url()) && url.searchParams.has('since');
  });
}

async function showHeader(
  page: Page,
  query: Record<string, string> = {},
): Promise<void> {
  const baseline = backgroundBaseline(page);
  await page.goto(headerUrl(query));
  await expect(filesPage(page)).toBeVisible();
  expect((await baseline).status()).toBe(200);
}

async function openHeader(
  page: Page,
  homeserver: MockHomeserver,
  options: OpenOptions = {},
): Promise<void> {
  await seedSession(page, homeserver, options.enabled ?? false);
  await showHeader(page, options.query);
}

function addRooms(homeserver: MockHomeserver): void {
  homeserver.addRoom({id: alpha, name: 'Alpha', members: {[bob]: 'Bob'}});
  homeserver.addRoom({id: beta, name: 'Beta', members: {[bob]: 'Bob'}});
}

function collectPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  return errors;
}

async function notificationTotal(pages: Page[]): Promise<number> {
  let total = 0;
  for (const page of pages) total += (await shownNotifications(page)).length;
  return total;
}

async function expectStableNotificationTotal(pages: Page[], total: number): Promise<void> {
  await expect.poll(() => notificationTotal(pages)).toBe(total);
  // Duplicate delivery would be another sync turn for the same event. This short
  // bounded window is only for that negative assertion, not for waiting for news.
  await pages[0].waitForTimeout(150);
  expect(await notificationTotal(pages)).toBe(total);
}

test('is off by default, asks for no permission on load and shows nothing', async ({
  page,
  homeserver,
}) => {
  await installFakeNotifications(page, {permission: 'default', answer: 'granted'});
  addRooms(homeserver);
  await openLive(page, homeserver, beta);
  await expect(notificationSwitch(page)).toBeVisible();
  await expect(notificationSwitch(page)).not.toBeChecked();
  expect(await permissionRequests(page)).toBe(0);

  homeserver.addEvent(alpha, {sender: bob, body: 'New while off'});
  const room = page.getByTestId('matrix-chat-room').filter({hasText: 'Alpha'});
  await expect(room).toContainText('New while off');
  expect(await shownNotifications(page)).toEqual([]);
  expect(await permissionRequests(page)).toBe(0);
});

test('enables from a pointer click in the user gesture and disables again', async ({
  page,
  homeserver,
}) => {
  await installFakeNotifications(page, {permission: 'default', answer: 'granted'});
  await openLive(page, homeserver, null);
  const toggle = notificationSwitch(page);
  await toggle.click();

  await expect(toggle).toBeChecked();
  expect(await permissionRequestsInUserGesture(page)).toEqual([true]);
  expect(
    await page.evaluate(() => localStorage.getItem('matrix-chat:browser-notifications')),
  ).toBe('true');

  await toggle.click();
  await expect(toggle).not.toBeChecked();
  expect(
    await page.evaluate(() => localStorage.getItem('matrix-chat:browser-notifications')),
  ).toBe('false');
  expect(await permissionRequests(page)).toBe(1);
});

test('enables from the keyboard with Enter in the user gesture', async ({
  page,
  homeserver,
}) => {
  await installFakeNotifications(page, {permission: 'default', answer: 'granted'});
  await openLive(page, homeserver, null);
  const toggle = notificationSwitch(page);
  await toggle.focus();
  await expect(toggle).toBeFocused();
  await page.keyboard.press('Enter');

  await expect(toggle).toBeChecked();
  expect(await permissionRequestsInUserGesture(page)).toEqual([true]);
});

test('explains denied permission, stays off and does not ask again', async ({
  page,
  homeserver,
}) => {
  await installFakeNotifications(page, {permission: 'default', answer: 'denied'});
  await openLive(page, homeserver, null);
  const toggle = notificationSwitch(page);
  await toggle.click();

  const hint = page.getByTestId('matrix-chat-notification-hint');
  await expect(hint).toContainText('Notifications are blocked for this site in the browser');
  await expect(hint).toContainText('turn this switch on again');
  await expect(hint).not.toContainText('Site settings');
  await expect(hint).toHaveAttribute('role', 'status');
  await expect(toggle).not.toBeChecked();
  expect(await permissionRequests(page)).toBe(1);

  await toggle.click();
  await expect(hint).toBeVisible();
  expect(await permissionRequests(page)).toBe(1);
  await expect(toggle).not.toBeChecked();
});

test('stays off when the permission request closes without a decision', async ({
  page,
  homeserver,
}) => {
  await installFakeNotifications(page, {permission: 'default', answer: 'default'});
  await openLive(page, homeserver, null);
  const toggle = notificationSwitch(page);
  await toggle.click();

  await expect(page.getByTestId('matrix-chat-notification-hint')).toContainText(
    'closed without a decision',
  );
  await expect(toggle).not.toBeChecked();
  expect(
    await page.evaluate(() => localStorage.getItem('matrix-chat:browser-notifications')),
  ).toBe('false');
});

test('disables the switch and explains unsupported browser notifications', async ({
  page,
  homeserver,
}) => {
  await installFakeNotifications(page, {supported: false});
  await openLive(page, homeserver, null);

  await expect(notificationSwitch(page)).toBeDisabled();
  await expect(page.getByTestId('matrix-chat-notification-hint')).toContainText(
    'not supported',
  );
  expect(await permissionRequests(page)).toBe(0);
});

test('notifies for foreign live news except in the open foreground room and for own events', async ({
  page,
  homeserver,
}) => {
  await installFakeNotifications(page, {permission: 'granted'});
  addRooms(homeserver);
  await openLive(page, homeserver, beta, {enabled: true});

  homeserver.addEvent(alpha, {sender: bob, body: 'Hello from Bob'});
  await expect.poll(() => shownNotifications(page)).toHaveLength(1);
  expect(await shownNotifications(page)).toEqual([
    expect.objectContaining({
      title: 'Alpha',
      body: 'Bob: Hello from Bob',
      silent: true,
    }),
  ]);

  homeserver.addEvent(beta, {sender: bob, body: 'Visible here'});
  await expect(
    page.getByTestId('matrix-chat-message').filter({hasText: 'Visible here'}),
  ).toBeVisible();
  expect(await shownNotifications(page)).toHaveLength(1);

  await setWindowState(page, {focused: false, visible: false});
  homeserver.addEvent(beta, {sender: bob, body: 'Background news'});
  await expect.poll(() => shownNotifications(page)).toHaveLength(2);
  expect((await shownNotifications(page))[1]).toMatchObject({
    title: 'Beta',
    body: 'Bob: Background news',
    silent: true,
  });

  // Own events remain silent even while the window is in the background. The
  // rendered event proves that the corresponding sync answer was processed.
  homeserver.addEvent(beta, {sender: alice, body: 'Own from mock'});
  await expect(
    page.getByTestId('matrix-chat-message').filter({hasText: 'Own from mock'}),
  ).toBeVisible();
  expect(await shownNotifications(page)).toHaveLength(2);
});

test('shows live invitations and English file references', async ({page, homeserver}) => {
  await installFakeNotifications(page, {permission: 'granted'});
  addRooms(homeserver);
  await openLive(page, homeserver, beta, {enabled: true});

  homeserver.addInvite({
    id: '!live-invite:x',
    name: 'Planning',
    inviter: bob,
    inviterName: 'Bob',
  });
  await expect.poll(() => shownNotifications(page)).toHaveLength(1);
  expect((await shownNotifications(page))[0]).toMatchObject({
    title: 'Planning',
    body: 'Bob invited you to a conversation',
    silent: true,
  });

  homeserver.addEvent(alpha, {
    sender: bob,
    content: {
      msgtype: 'm.text',
      body: 'Report.pdf\nhttps://invalid.example/from-message',
      [FILE_REFERENCE_FIELD]: {
        id: 'storage$space!report',
        name: 'Report.pdf',
        kind: 'file',
      },
    },
  });
  await expect.poll(() => shownNotifications(page)).toHaveLength(2);
  expect((await shownNotifications(page))[1]).toMatchObject({
    title: 'Alpha',
    body: 'Bob: File: Report.pdf',
  });
});

test('uses German switch and file notification texts', async ({page, homeserver}) => {
  await installFakeNotifications(page, {permission: 'granted'});
  addRooms(homeserver);
  await openLive(page, homeserver, beta, {enabled: true, query: {lang: 'de'}});
  await expect(notificationSwitch(page, 'Benachrichtigungen im Browser')).toBeChecked();

  homeserver.addEvent(alpha, {
    sender: bob,
    content: {
      msgtype: 'm.text',
      body: 'Report.pdf',
      [FILE_REFERENCE_FIELD]: {
        id: 'storage$space!report',
        name: 'Report.pdf',
        kind: 'file',
      },
    },
  });
  await expect.poll(() => shownNotifications(page)).toHaveLength(1);
  expect((await shownNotifications(page))[0]).toMatchObject({
    title: 'Alpha',
    body: 'Bob: Datei: Report.pdf',
  });
});

test('background sync ignores the baseline and reports only new foreign news', async ({
  page,
  homeserver,
}) => {
  await installFakeNotifications(page, {permission: 'granted'});
  homeserver.addRoom({
    id: alpha,
    name: 'Alpha',
    members: {[bob]: 'Bob'},
    events: [{sender: bob, body: 'Already here'}],
    unread: 1,
  });
  homeserver.addInvite({id: '!old-invite:x', name: 'Old', inviter: bob, inviterName: 'Bob'});
  await openHeader(page, homeserver, {enabled: true});
  await expect(headerCount(page)).toHaveText('2');
  expect(await shownNotifications(page)).toEqual([]);

  homeserver.addEvent(alpha, {sender: bob, body: 'Fresh news'});
  await expect(headerCount(page)).toHaveText('3');
  await expect.poll(() => shownNotifications(page)).toHaveLength(1);
  expect((await shownNotifications(page))[0]).toMatchObject({
    title: 'Alpha',
    body: 'Bob: Fresh news',
  });

  homeserver.addInvite({id: '!new-invite:x', name: 'New', inviter: bob, inviterName: 'Bob'});
  await expect(headerCount(page)).toHaveText('4');
  await expect.poll(() => shownNotifications(page)).toHaveLength(2);
  expect((await shownNotifications(page))[1]).toMatchObject({
    title: 'New',
    body: 'Bob invited you to a conversation',
  });

  // The own event resets Alpha's counter. Waiting for that visible change proves
  // the sync was processed before asserting that it produced no notification.
  homeserver.addEvent(alpha, {sender: alice, body: 'Own background news'});
  await expect(headerCount(page)).toHaveText('2');
  expect(await shownNotifications(page)).toHaveLength(2);
});

test('notification clicks from the header focus, close and open message rooms or the invite overview', async ({
  page,
  homeserver,
}) => {
  await installFakeNotifications(page, {permission: 'granted'});
  homeserver.addRoom({id: alpha, name: 'Alpha', members: {[bob]: 'Bob'}});
  await openHeader(page, homeserver, {enabled: true});

  homeserver.addEvent(alpha, {sender: bob, body: 'Open me'});
  await expect.poll(() => shownNotifications(page)).toHaveLength(1);
  await clickNotification(page, 0);
  await expect.poll(() => new URL(page.url()).hash).toBe(roomHash(alpha));
  await expect(page.getByTestId('matrix-chat-room-title')).toHaveText('Alpha');
  expect(await windowFocusCalls(page)).toBe(1);
  expect((await shownNotifications(page))[0]?.closed).toBe(true);

  const baseline = backgroundBaseline(page);
  await page.getByTestId('harness-files-link').click();
  await expect(filesPage(page)).toBeVisible();
  expect((await baseline).status()).toBe(200);
  // The next request exists only after the baseline was applied. New news after
  // this point therefore cannot accidentally become part of that baseline.
  await backgroundLongPoll(page);

  homeserver.addInvite({
    id: '!header-invite:x',
    name: 'Header invite',
    inviter: bob,
    inviterName: 'Bob',
  });
  await expect.poll(() => shownNotifications(page)).toHaveLength(2);
  await clickNotification(page, 1);
  await expect.poll(() => new URL(page.url()).hash).toBe('#/');
  await expect(page.getByTestId('matrix-chat-no-room-selected')).toBeVisible();
  expect(await windowFocusCalls(page)).toBe(2);
  expect((await shownNotifications(page))[1]?.closed).toBe(true);
});

test('notification clicks from a live client focus, close and navigate', async ({
  page,
  homeserver,
}) => {
  await installFakeNotifications(page, {permission: 'granted'});
  addRooms(homeserver);
  await openLive(page, homeserver, beta, {enabled: true});

  homeserver.addEvent(alpha, {sender: bob, body: 'Open from live'});
  await expect.poll(() => shownNotifications(page)).toHaveLength(1);
  await clickNotification(page, 0);
  await expect.poll(() => new URL(page.url()).hash).toBe(roomHash(alpha));
  await expect(page.getByTestId('matrix-chat-room-title')).toHaveText('Alpha');
  expect(await windowFocusCalls(page)).toBe(1);
  expect((await shownNotifications(page))[0]?.closed).toBe(true);

  homeserver.addInvite({
    id: '!live-click-invite:x',
    name: 'Live invite',
    inviter: bob,
    inviterName: 'Bob',
  });
  await expect.poll(() => shownNotifications(page)).toHaveLength(2);
  await clickNotification(page, 1);
  await expect.poll(() => new URL(page.url()).hash).toBe('#/');
  await expect(page.getByTestId('matrix-chat-no-room-selected')).toBeVisible();
  expect(await windowFocusCalls(page)).toBe(2);
  expect((await shownNotifications(page))[1]?.closed).toBe(true);
});

test('two background tabs claim each event only once', async ({
  page,
  context,
  homeserver,
}) => {
  await installFakeNotifications(context, {permission: 'granted'});
  homeserver.addRoom({id: alpha, name: 'Alpha', members: {[bob]: 'Bob'}});
  await seedSession(page, homeserver, true);
  const second = await context.newPage();
  const secondErrors = collectPageErrors(second);
  await showHeader(page);
  await showHeader(second);

  homeserver.addEvent(alpha, {sender: bob, body: 'One event, two background tabs'});
  await expectStableNotificationTotal([page, second], 1);
  expect(secondErrors).toEqual([]);
});

test('one background tab and one live client claim each event only once', async ({
  page,
  context,
  homeserver,
}) => {
  await installFakeNotifications(context, {permission: 'granted'});
  addRooms(homeserver);
  await seedSession(page, homeserver, true);
  const second = await context.newPage();
  const secondErrors = collectPageErrors(second);
  await showHeader(page);
  await showLive(second, beta);

  homeserver.addEvent(alpha, {sender: bob, body: 'One event, background and live'});
  await expectStableNotificationTotal([page, second], 1);
  expect(secondErrors).toEqual([]);
});

test('notifications=false provides no switch and no notifications', async ({
  page,
  homeserver,
}) => {
  await installFakeNotifications(page, {permission: 'granted'});
  addRooms(homeserver);
  await openLive(page, homeserver, beta, {
    enabled: true,
    query: {notifications: 'false'},
  });
  await expect(page.getByTestId('matrix-chat-notification-settings')).toHaveCount(0);
  await expect(notificationSwitch(page)).toHaveCount(0);

  homeserver.addEvent(alpha, {sender: bob, body: 'Disabled by configuration'});
  const room = page.getByTestId('matrix-chat-room').filter({hasText: 'Alpha'});
  await expect(room).toContainText('Disabled by configuration');
  expect(await shownNotifications(page)).toEqual([]);
  expect(await permissionRequests(page)).toBe(0);
});
