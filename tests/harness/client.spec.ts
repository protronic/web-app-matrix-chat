import type {Page} from '@playwright/test';
import {expect, homeserverUrl, test} from './fixtures';

const chat = `./?homeserverUrl=${encodeURIComponent(homeserverUrl)}`;
const bob = '@bob:matrix.example.org';

async function signIn(page: Page) {
  const popupOpened = page.waitForEvent('popup');
  await page.getByRole('button', {name: 'Sign in'}).click();
  const popup = await popupOpened;
  if (!popup.isClosed()) await popup.waitForEvent('close');
  await expect(page.getByTestId('matrix-chat-user-id')).toHaveText('@alice:matrix.example.org');
}

const syncRequests = (requests: Array<{url: string}>) =>
  requests.filter((request) => request.url.includes('/_matrix/client/v3/sync')).length;

test('loads matrix-js-sdk after the sign-in only and shows the rooms of the homeserver', async ({
  page,
  homeserver,
}) => {
  homeserver.addRoom({
    id: '!a:x',
    name: 'Alpha',
    members: {[bob]: 'Bob'},
    events: [{sender: bob, body: 'Hi'}],
  });
  homeserver.addRoom({id: '!b:x', name: 'Beta'});
  homeserver.addRoom({id: '!space:x', name: 'A space', space: true});
  homeserver.addInvite({id: '!inv:x', name: 'Planning', inviter: bob, inviterName: 'Bob'});
  const sdkRequests: string[] = [];
  page.on('request', (request) => {
    if (/matrix-js-sdk|src\/matrix\/sdk/.test(request.url())) sdkRequests.push(request.url());
  });

  await page.goto(chat);
  await expect(page.getByRole('button', {name: 'Sign in'})).toBeVisible();
  // Opening the chat without a session does not load the SDK.
  expect(sdkRequests).toEqual([]);

  await signIn(page);
  const connection = page.getByTestId('matrix-chat-connection');
  await expect(connection).toHaveAttribute('data-state', 'ready');
  // The space is no chat room.
  await expect(page.getByTestId('matrix-chat-room')).toHaveCount(2);
  await expect(page.getByTestId('matrix-chat-invite')).toHaveCount(1);
  expect(sdkRequests.length).toBeGreaterThan(0);

  // The state follows the homeserver.
  homeserver.addRoom({id: '!c:x', name: 'Gamma'});
  await expect(page.getByTestId('matrix-chat-room')).toHaveCount(3);

  // Tokens travel in the header only.
  const {accessToken} = homeserver.devices[0];
  for (const request of homeserver.requests) expect(request.url).not.toContain(accessToken);
  // Nothing of encryption and nothing stored by the SDK.
  expect(homeserver.requests.filter((request) => /\/keys\/|room_keys/.test(request.url))).toEqual(
    [],
  );
  expect(await page.evaluate(async () => (await indexedDB.databases()).length)).toBe(0);
  expect(await page.evaluate(() => Object.keys(window.localStorage).sort())).toEqual([
    'matrix-chat:client',
    'matrix-chat:devices',
    'matrix-chat:session',
  ]);
});

test('shows the German texts for the state of the chat', async ({page, homeserver}) => {
  homeserver.addRoom({id: '!a:x', name: 'Alpha'});
  await page.goto(`${chat}&lang=de`);
  const popupOpened = page.waitForEvent('popup');
  await page.getByRole('button', {name: 'Anmelden'}).click();
  await popupOpened;
  await expect(page.getByTestId('matrix-chat-rooms')).toContainText('Räume');
  await expect(page.getByTestId('matrix-chat-room')).toHaveCount(1);
  await expect(page.getByTestId('matrix-chat-connection')).toContainText('Kein Raum gewählt');
});

test('starts the client again after a reload', async ({page, homeserver}) => {
  homeserver.addRoom({id: '!a:x', name: 'Alpha'});
  await page.goto(chat);
  await signIn(page);
  await expect(page.getByTestId('matrix-chat-room')).toHaveCount(1);
  await page.reload();
  await expect(page.getByTestId('matrix-chat-room')).toHaveCount(1);
});

test('stops the client on sign-out', async ({page, homeserver}) => {
  homeserver.addRoom({id: '!a:x', name: 'Alpha'});
  await page.goto(chat);
  await signIn(page);
  await expect(page.getByTestId('matrix-chat-connection')).toHaveAttribute('data-state', 'ready');

  await page.getByRole('button', {name: 'Sign out'}).click();
  await expect(page.getByRole('button', {name: 'Sign in'})).toBeVisible();
  await expect(page.getByTestId('matrix-chat-connection')).toHaveCount(0);
  await expect.poll(() => homeserver.devices).toHaveLength(0);

  // No request of the stopped client follows.
  const requests = syncRequests(homeserver.requests);
  homeserver.addRoom({id: '!b:x', name: 'Beta'});
  await page.waitForTimeout(500);
  expect(syncRequests(homeserver.requests)).toBe(requests);
});

test('tells when the homeserver does not answer the chat', async ({
  page,
  context,
  homeserver,
  pageErrors,
}) => {
  homeserver.addRoom({id: '!a:x', name: 'Alpha'});
  await page.goto(chat);
  await signIn(page);
  const connection = page.getByTestId('matrix-chat-connection');
  await expect(connection).toHaveAttribute('data-state', 'ready');

  // From now on the chat requests fail, as without a network.
  await context.route(`${homeserverUrl}/_matrix/client/**`, (route) => route.abort());
  await page.reload();
  await expect(connection).toHaveAttribute('data-state', 'unreachable');
  await expect(page.getByTestId('matrix-chat-unreachable')).toContainText(
    'The Matrix homeserver cannot be reached.',
  );
  await expect(page.getByTestId('matrix-chat-user-id')).toBeVisible();

  // The browser reports each failed request in the console; nothing else is expected there.
  expect(pageErrors.length).toBeGreaterThan(0);
  for (const error of pageErrors) expect(error).toContain('Failed to load resource');
  pageErrors.length = 0;
  await context.unroute(`${homeserverUrl}/_matrix/client/**`);
});

test('returns to "Sign in" when the homeserver has ended the session', async ({
  page,
  homeserver,
  pageErrors,
}) => {
  homeserver.addRoom({id: '!a:x', name: 'Alpha'});
  await page.goto(chat);
  await signIn(page);
  await expect(page.getByTestId('matrix-chat-connection')).toHaveAttribute('data-state', 'ready');

  // The session is removed at the homeserver, for example in Element Web.
  homeserver.devices.length = 0;
  homeserver.addRoom({id: '!b:x', name: 'Beta'});
  await expect(page.getByTestId('matrix-chat-failure')).toContainText(
    'The chat session has expired.',
  );
  await expect(page.getByRole('button', {name: 'Sign in'})).toBeVisible();
  await expect(page.getByTestId('matrix-chat-signed-in')).toHaveCount(0);
  expect(await page.evaluate(() => window.localStorage.getItem('matrix-chat:session'))).toBeNull();

  // The refused request (401) and the refused renewal (400), as the browser reports them.
  expect(pageErrors).toHaveLength(2);
  for (const error of pageErrors)
    expect(error).toContain('the server responded with a status of 40');
  pageErrors.length = 0;
});
