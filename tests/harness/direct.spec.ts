import type {Locator, Page} from '@playwright/test';
import type {MockHomeserver} from '../mocks/homeserver';
import type {MockUserDirectory} from '../mocks/userDirectory';
import {chatUrl, expect, expectOnlyFailedRequests, signIn, test} from './fixtures';

const alice = '@alice:matrix.example.org';
const bob = '@bob:matrix.example.org';
const bobUser = {id: 'bob-id', displayName: 'Bob Example', username: 'bob'};
const ownUser = {id: 'alice-id', displayName: 'Alice Example', username: 'alice'};

const newButton = (page: Page) => page.getByTestId('matrix-chat-new-conversation-button');
const panel = (page: Page) => page.getByTestId('matrix-chat-new-conversation-panel');
const field = (page: Page) => page.getByTestId('matrix-chat-user-search');
const hits = (page: Page) => page.getByTestId('matrix-chat-user-search-result');
const roomTitle = (page: Page) => page.getByTestId('matrix-chat-room-title');
const withoutAccount = (page: Page) => page.getByTestId('matrix-chat-peer-without-account');

async function openSearch(page: Page): Promise<Locator> {
  await newButton(page).click();
  const input = field(page);
  await expect(input).toBeVisible();
  await expect(input).toBeFocused();
  return input;
}

async function start(page: Page, options: Record<string, string> = {}): Promise<void> {
  await page.goto(chatUrl(options));
  await signIn(page);
  await expect(newButton(page)).toBeVisible();
}

async function search(page: Page, query: string): Promise<Locator> {
  const input = field(page);
  await input.fill(query);
  return input;
}

async function chooseFirstWithKeyboard(page: Page): Promise<void> {
  const input = field(page);
  await input.press('ArrowDown');
  await input.press('Enter');
}

function addBob(directory: MockUserDirectory): void {
  directory.addUser(ownUser);
  directory.addUser(bobUser);
}

function createRequests(homeserver: MockHomeserver) {
  return homeserver.requests.filter(
    (request) => request.method === 'POST' && /\/createRoom$/.test(request.url),
  );
}

test('offers new conversation in the empty state and above the room list', async ({
  page,
  homeserver,
  directory,
}) => {
  await start(page);
  await expect(page.getByTestId('matrix-chat-no-rooms')).toBeVisible();
  await expect(newButton(page)).toHaveText('New conversation');

  homeserver.addRoom({id: '!a:x', name: 'Alpha'});
  await expect(page.getByTestId('matrix-chat-room')).toHaveCount(1);
  await expect(page.getByTestId('matrix-chat-no-rooms')).toHaveCount(0);
  await expect(newButton(page)).toBeVisible();
  await expect(page.locator('.matrix-chat-sidebar').getByTestId('matrix-chat-rooms')).toBeVisible();
  expect(directory.requests).toEqual([]);
});

test('shows search states and hits with display name and username, but not the own user', async ({
  page,
  homeserver: _homeserver,
  directory,
}) => {
  addBob(directory);
  await start(page, {searchMinLength: '4'});
  const input = await openSearch(page);

  await search(page, 'bo');
  await expect(page.getByTestId('matrix-chat-user-search-too-short')).toHaveText(
    'Enter at least 4 characters to search.',
  );
  await search(page, 'bob');
  await expect(page.getByTestId('matrix-chat-user-search-too-short')).toHaveText(
    'Enter at least 4 characters to search.',
  );
  expect(directory.requests).toEqual([]);

  await search(page, 'example');
  await expect(page.getByTestId('matrix-chat-user-search-searching')).toBeVisible();
  await expect(hits(page)).toHaveCount(1);
  await expect(hits(page).first()).toContainText('Bob Example');
  await expect(hits(page).first()).toContainText('bob');
  await expect(hits(page)).not.toContainText('Alice Example');
  expect(directory.requests).toEqual(['example']);

  await search(page, 'nobody');
  await expect(page.getByTestId('matrix-chat-user-search-empty')).toHaveText('No users found.');
  await expect(hits(page)).toHaveCount(0);
  expect(directory.requests).toEqual(['example', 'nobody']);
  await expect(input).toBeVisible();
});

test('offers retry after a directory error', async ({
  page,
  homeserver: _homeserver,
  directory,
  pageErrors,
}) => {
  addBob(directory);
  directory.setFailing(true);
  await start(page);
  await openSearch(page);
  await search(page, 'bob');
  const error = page.getByTestId('matrix-chat-user-search-error');
  await expect(error).toContainText('The user search failed. Please try again.');
  expectOnlyFailedRequests(pageErrors);

  directory.setFailing(false);
  await panel(page).getByRole('button', {name: 'Try again'}).click();
  await expect(hits(page)).toHaveCount(1);
  await expect(hits(page).first()).toContainText('Bob Example');
  expect(directory.requests).toEqual(['bob', 'bob']);
});

test('creates and reuses a DM with the keyboard and names it after the peer', async ({
  page,
  homeserver,
  directory,
  pageErrors,
}) => {
  addBob(directory);
  directory.addUser({id: 'bobby-id', displayName: 'Bobby Example', username: 'bobby'});
  homeserver.addAccount(bob, 'Bob Example');
  await start(page);
  const input = await openSearch(page);
  await search(page, 'bob');
  await expect(hits(page)).toHaveCount(2);

  // Down, down, up leaves the first hit marked; Enter chooses only that hit.
  await input.press('ArrowDown');
  await input.press('ArrowDown');
  await input.press('ArrowUp');
  const firstId = await hits(page).first().getAttribute('id');
  expect(firstId).toBeTruthy();
  await expect(input).toHaveAttribute('aria-activedescendant', firstId as string);
  await expect(hits(page).first()).toHaveAttribute('aria-selected', 'true');

  const profileResponse = page.waitForResponse(
    (response) => response.url().includes('/profile/') && response.url().includes('bob'),
  );
  await input.press('Enter');
  expect((await profileResponse).status()).toBe(200);
  await expect(page).toHaveURL(/#\/!room1:matrix\.example\.org$/);
  await expect(roomTitle(page)).toHaveText('Bob Example');
  await expect(roomTitle(page)).not.toHaveText('Empty room');
  await expect(panel(page)).toHaveCount(0);
  await expect(withoutAccount(page)).toHaveCount(0);
  expect(homeserver.createdRooms).toEqual(['!room1:matrix.example.org']);
  expect(homeserver.direct[bob]).toEqual(['!room1:matrix.example.org']);
  expect(createRequests(homeserver)).toHaveLength(1);

  // A second search for the same person opens the existing room, not a new one.
  await openSearch(page);
  await search(page, 'bob');
  await expect(hits(page)).toHaveCount(2);
  await chooseFirstWithKeyboard(page);
  await expect(panel(page)).toHaveCount(0);
  await expect(page).toHaveURL(/#\/!room1:matrix\.example\.org$/);
  await expect(roomTitle(page)).toHaveText('Bob Example');
  expect(homeserver.createdRooms).toEqual(['!room1:matrix.example.org']);
  expect(createRequests(homeserver)).toHaveLength(1);
  expectOnlyFailedRequests(pageErrors);
});

test('shows the profile display name of an invited DM peer in the list and title', async ({
  page,
  homeserver,
}) => {
  homeserver.addAccount(bob, 'Bob Example');
  homeserver.addRoom({id: '!dm:x', creator: alice, members: {[bob]: {membership: 'invite'}}});
  homeserver.setDirect(bob, ['!dm:x']);
  await start(page);

  const room = page.getByTestId('matrix-chat-room').filter({hasText: 'Bob Example'});
  await expect(room).toHaveCount(1);
  await room.click();
  await expect(roomTitle(page)).toHaveText('Bob Example');
  expect(
    homeserver.requests.filter(
      (request) => request.method === 'GET' && /\/profile\//.test(request.url),
    ),
  ).toHaveLength(1);
});

test('keeps invited member names and the missing-account hint after a reload', async ({
  page,
  homeserver,
  pageErrors,
}) => {
  const carol = '@carol:matrix.example.org';
  const newbie = '@newbie:matrix.example.org';
  homeserver.addAccount(bob, 'Bob Example');
  homeserver.addRoom({id: '!dm:x', creator: alice, members: {[bob]: {membership: 'invite'}}});
  homeserver.setDirect(bob, ['!dm:x']);
  homeserver.addRoom({
    id: '!unnamed:x',
    creator: alice,
    members: {[carol]: {membership: 'invite', displayName: 'Carol Member'}},
  });
  homeserver.addRoom({
    id: '!missing:x',
    creator: alice,
    members: {[newbie]: {membership: 'invite'}},
  });
  homeserver.setDirect(newbie, ['!missing:x']);

  await start(page);
  const bobRoom = page.getByTestId('matrix-chat-room').filter({hasText: 'Bob Example'});
  const carolRoom = page.getByTestId('matrix-chat-room').filter({hasText: 'Carol Member'});
  const missingRoom = page.getByTestId('matrix-chat-room').filter({hasText: 'newbie'});
  await expect(bobRoom).toHaveCount(1);
  await expect(carolRoom).toHaveCount(1);
  await missingRoom.click();
  await expect(withoutAccount(page)).toBeVisible();

  // The reload creates a new SDK client and therefore a completely fresh sync.
  const requestCount = homeserver.requests.length;
  await page.reload();
  await expect(page.getByTestId('matrix-chat-connection')).toHaveAttribute('data-state', 'ready');
  await expect(bobRoom).toHaveCount(1);
  await expect(carolRoom).toHaveCount(1);
  await expect(withoutAccount(page)).toBeVisible();
  await bobRoom.click();
  await expect(roomTitle(page)).toHaveText('Bob Example');
  await carolRoom.click();
  await expect(roomTitle(page)).toHaveText('Carol Member');
  await missingRoom.click();
  await expect(withoutAccount(page)).toContainText('newbie');

  const reloadRequests = homeserver.requests.slice(requestCount);
  expect(
    reloadRequests.filter(
      (request) => request.method === 'GET' && /\/members\?/.test(request.url),
    ),
  ).toHaveLength(3);
  expect(
    reloadRequests.filter(
      (request) =>
        request.method === 'GET' &&
        decodeURIComponent(new URL(request.url).pathname).endsWith(`/profile/${bob}`),
    ),
  ).toHaveLength(1);
  expectOnlyFailedRequests(pageErrors);
});

test('Escape closes the search and returns focus to its button', async ({
  page,
  homeserver,
  directory,
}) => {
  addBob(directory);
  await start(page);
  const input = await openSearch(page);
  await search(page, 'bob');
  await expect(hits(page)).toHaveCount(1);
  await input.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await expect(newButton(page)).toBeFocused();
  expect(homeserver.createdRooms).toEqual([]);
});

test('tells when the invited peer has no Matrix account yet', async ({
  page,
  homeserver,
  directory,
  pageErrors,
}) => {
  directory.addUser({id: 'newbie-id', displayName: 'New Person', username: 'newbie'});
  await start(page, {lang: 'de'});
  const input = await openSearch(page);
  await search(page, 'newbie');
  await expect(hits(page)).toHaveCount(1);
  const profileResponse = page.waitForResponse(
    (response) => response.url().includes('/profile/') && response.url().includes('newbie'),
  );
  await chooseFirstWithKeyboard(page);
  expect((await profileResponse).status()).toBe(404);

  const hint = withoutAccount(page);
  await expect(hint).toBeVisible();
  await expect(hint).toHaveAttribute('role', 'status');
  await expect(hint).toContainText('newbie hat den Chat noch nicht geöffnet');
  await expect(hint).toContainText('sobald der Chat zum ersten Mal geöffnet wird');
  expect(homeserver.createdRooms).toHaveLength(1);
  expectOnlyFailedRequests(pageErrors);
});

test('rejects an invalid username without creating a room, in German and a narrow dark layout', async ({
  page,
  homeserver,
  directory,
}) => {
  await page.setViewportSize({width: 480, height: 800});
  directory.addUser({
    id: 'invalid-id',
    displayName: 'Jürgen Müller',
    username: 'jürgen müller',
  });
  await start(page, {lang: 'de', theme: 'dark'});
  await expect(newButton(page)).toHaveText('Neue Unterhaltung');
  const input = await openSearch(page);
  await expect(page.getByText('Name oder Benutzername', {exact: true})).toBeVisible();

  await search(page, 'jü');
  await expect(page.getByTestId('matrix-chat-user-search-too-short')).toContainText(
    'mindestens 3 Zeichen',
  );
  await search(page, 'nobody');
  await expect(page.getByTestId('matrix-chat-user-search-empty')).toHaveText(
    'Keine Benutzer gefunden.',
  );
  await search(page, 'jürgen');
  await expect(hits(page)).toHaveCount(1);
  await chooseFirstWithKeyboard(page);
  const error = page.getByTestId('matrix-chat-new-conversation-error');
  await expect(error).toContainText('Für Jürgen Müller lässt sich keine Chat-Adresse bilden');
  await expect(error).toContainText('jürgen müller');
  await expect(panel(page)).toBeVisible();
  await expect(hits(page)).toHaveCount(1);
  expect(homeserver.createdRooms).toEqual([]);
  expect(createRequests(homeserver)).toHaveLength(0);
});

test('keeps the search open when createRoom fails and allows another attempt', async ({
  page,
  homeserver,
  directory,
  pageErrors,
}) => {
  addBob(directory);
  homeserver.addAccount(bob, 'Bob Example');
  await start(page);
  await openSearch(page);
  await search(page, 'bob');
  await expect(hits(page)).toHaveCount(1);
  homeserver.failNextMatching(/\/createRoom$/, 403, {
    errcode: 'M_FORBIDDEN',
    error: 'No new rooms',
  });
  await hits(page).first().click();
  const error = page.getByTestId('matrix-chat-new-conversation-error');
  await expect(error).toHaveText('The conversation could not be created. Please try again.');
  await expect(panel(page)).toBeVisible();
  await expect(hits(page)).toHaveCount(1);
  expect(homeserver.createdRooms).toEqual([]);
  expectOnlyFailedRequests(pageErrors);

  await hits(page).first().click();
  await expect(panel(page)).toHaveCount(0);
  await expect(roomTitle(page)).toHaveText('Bob Example');
  expect(homeserver.createdRooms).toHaveLength(1);
  expectOnlyFailedRequests(pageErrors);
});

test('Enter with unmarked or empty free text never creates a room', async ({
  page,
  homeserver,
  directory,
}) => {
  addBob(directory);
  await start(page);
  const input = await openSearch(page);
  await search(page, 'bob');
  await expect(hits(page)).toHaveCount(1);
  await expect(input).not.toHaveAttribute('aria-activedescendant');
  await input.press('Enter');
  await expect(panel(page)).toBeVisible();

  await search(page, 'nobody');
  await expect(page.getByTestId('matrix-chat-user-search-empty')).toBeVisible();
  await input.press('Enter');
  // Finish another real search so any erroneous request would have had time to arrive.
  await search(page, 'bob');
  await expect(hits(page)).toHaveCount(1);
  expect(homeserver.createdRooms).toEqual([]);
  expect(createRequests(homeserver)).toHaveLength(0);
  await expect(panel(page)).toBeVisible();
});
