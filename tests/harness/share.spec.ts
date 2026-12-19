import type {Page} from '@playwright/test';
import type {FileReference} from '../../src/files/reference';
import type {MockHomeserver} from '../mocks/homeserver';
import {
  chatUrl,
  expect,
  expectOnlyFailedRequests,
  signIn,
  test,
} from './fixtures';

const roomId = '!share:x';
const spaceId = 'storage$ABC-123';
const alias = '#oc-space-abc-123:matrix.example.org';
const spaceRoomId = '!space-share:x';
const defaultReference: FileReference = {
  id: 'storage$space!report',
  name: 'Report.pdf',
  kind: 'file',
};

const shareUrl = (options: Record<string, string> = {}) =>
  chatUrl({panel: 'share', spaceDriveType: 'none', ...options});
const dialog = (page: Page) => page.getByTestId('matrix-chat-share');
const targets = (page: Page) => page.getByTestId('matrix-chat-share-target');
const target = (page: Page, id: string) =>
  page.locator(`[data-testid="matrix-chat-share-target"][data-room-id="${id}"]`);
const closed = (page: Page) => page.getByTestId('harness-share-closed');
const messageInput = (page: Page, name = 'Message (optional)') =>
  page.getByRole('textbox', {name, exact: true});

function originOf(baseURL: string | undefined): string {
  if (!baseURL) throw new Error('The harness base URL is not configured');
  return new URL(baseURL).origin;
}

function fileEvents(homeserver: MockHomeserver, id = roomId) {
  return (homeserver.rooms.get(id)?.events ?? []).filter(
    (event) =>
      event.type === 'm.room.message' &&
      event.content['io.github.protronic.opencloud.file'] !== undefined,
  );
}

async function choose(page: Page, id = roomId) {
  const radio = target(page, id);
  await radio.check();
  await expect(radio).toBeChecked();
}

async function closedResult(page: Page) {
  await expect(closed(page)).toBeVisible();
  const raw = await closed(page).getAttribute('data-result');
  expect(raw).toBeTruthy();
  return JSON.parse(raw ?? '') as {roomId: string; roomName: string; count: number};
}

function observeForbiddenRequests(page: Page) {
  const media: string[] = [];
  const graphWrites: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.includes('/_matrix/media') || url.pathname.includes('/media/')) {
      media.push(request.url());
    }
    if (
      url.pathname.startsWith('/graph/') &&
      ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method())
    ) {
      graphWrites.push(`${request.method()} ${request.url()}`);
    }
  });
  return {media, graphWrites};
}

function expectNoForbiddenRequests(
  homeserver: MockHomeserver,
  observed: ReturnType<typeof observeForbiddenRequests>,
) {
  expect(observed.media).toEqual([]);
  expect(observed.graphWrites).toEqual([]);
  expect(
    homeserver.requests.filter((request) => {
      const path = new URL(request.url).pathname;
      return path.includes('/_matrix/media') || path.includes('/media/');
    }),
  ).toEqual([]);
  expect(homeserver.createdRooms).toEqual([]);
  expect(
    homeserver.requests.filter((request) => new URL(request.url).pathname.includes('/join/')),
  ).toEqual([]);
}

test('signs in through the popup and continues in the dialog', async ({page, homeserver}) => {
  homeserver.addRoom({id: roomId, name: 'Alpha'});
  await page.goto(shareUrl());
  await expect(dialog(page)).toHaveAttribute('data-state', 'signed-out');
  await expect(page.getByTestId('matrix-chat-share-references')).toHaveText('Report.pdf');
  await expect(page.getByRole('button', {name: 'Sign in'})).toBeVisible();

  await signIn(page);
  await expect(dialog(page)).toHaveAttribute('data-state', 'choosing');
  await expect(targets(page)).toHaveCount(1);
  await expect(target(page, roomId)).not.toBeChecked();
  await expect(page.getByTestId('matrix-chat-share-send')).toBeDisabled();
});

test('shows no rooms with a link which opens and closes the chat dialog', async ({
  page,
  homeserver,
}) => {
  await page.goto(shareUrl());
  await signIn(page);
  await expect(dialog(page)).toHaveAttribute('data-state', 'no-rooms');
  await expect(page.getByTestId('matrix-chat-share-no-rooms')).toContainText('No rooms yet');
  const openChat = page.getByTestId('matrix-chat-share-open-chat');
  await expect(openChat).toHaveText('Open chat');
  await expect(openChat).toHaveAttribute('href', /#/);

  await openChat.click();
  await expect(closed(page)).toBeVisible();
  await expect(closed(page)).toHaveAttribute('data-result', '');
  expect(homeserver.createdRooms).toEqual([]);
});

test('explains a missing homeserver configuration', async ({page}) => {
  await page.goto('./?panel=share&spaceDriveType=none');
  await expect(dialog(page)).toHaveAttribute('data-state', 'not-configured');
  await expect(page.getByTestId('matrix-chat-not-configured')).toContainText(
    'The address of the Matrix homeserver is missing.',
  );
  await expect(page.getByTestId('matrix-chat-sign-in')).toHaveCount(0);
});

test('preselects and labels the joined room of the project space', async ({
  page,
  homeserver,
}) => {
  homeserver.addRoom({
    id: spaceRoomId,
    alias,
    name: 'Project',
    roomVersion: '12',
  });
  homeserver.addRoom({id: roomId, name: 'Alpha'});
  await page.goto(
    shareUrl({spaceDriveType: 'project', spaceId, spaceName: 'Project'}),
  );
  await signIn(page);

  await expect(dialog(page)).toHaveAttribute('data-state', 'choosing');
  const spaceTarget = target(page, spaceRoomId);
  await expect(spaceTarget).toBeChecked();
  await expect(spaceTarget).toHaveAttribute('data-selected', 'true');
  await expect(spaceTarget).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('matrix-chat-share-space-room')).toHaveText(
    'Room of this space',
  );
  await expect(page.getByTestId('matrix-chat-share-send')).toBeEnabled();
  await expect(target(page, roomId)).not.toBeChecked();
});

test('continues without a space room after the expected alias 404 and supports keyboard selection', async ({
  page,
  homeserver,
  pageErrors,
}) => {
  homeserver.addRoom({id: roomId, name: 'Alpha'});
  homeserver.addRoom({id: '!second:x', name: 'Beta'});
  await page.goto(
    shareUrl({spaceDriveType: 'project', spaceId, spaceName: 'Project'}),
  );
  await signIn(page);
  await expect(dialog(page)).toHaveAttribute('data-state', 'choosing');
  await expect(page.getByTestId('matrix-chat-share-space-room')).toHaveCount(0);
  await expect(page.getByTestId('matrix-chat-share-send')).toBeDisabled();
  await expect.poll(() => pageErrors.length).toBeGreaterThan(0);
  expectOnlyFailedRequests(pageErrors);

  const first = targets(page).nth(0);
  const second = targets(page).nth(1);
  await first.check();
  await expect(page.getByTestId('matrix-chat-share-send')).toBeEnabled();
  await first.press('ArrowDown');
  await expect(second).toBeChecked();
  await expect(first).not.toBeChecked();
});

test('sends a checked file reference with text and closes with its result', async ({
  page,
  homeserver,
  baseURL,
}) => {
  const observed = observeForbiddenRequests(page);
  const origin = originOf(baseURL);
  homeserver.addRoom({id: roomId, name: 'Alpha'});
  await page.goto(shareUrl());
  await signIn(page);
  await expect(dialog(page)).toHaveAttribute('data-state', 'choosing');
  await choose(page);
  await messageInput(page).fill('Please review');
  await page.getByTestId('matrix-chat-share-send').click();

  await expect(await closedResult(page)).toEqual({roomId, roomName: 'Alpha', count: 1});
  const events = fileEvents(homeserver);
  expect(events).toHaveLength(1);
  expect(events[0].content).toEqual({
    msgtype: 'm.text',
    body: `Please review\nReport.pdf\n${origin}/f/${defaultReference.id}`,
    'io.github.protronic.opencloud.file': defaultReference,
  });
  expectNoForbiddenRequests(homeserver, observed);
});

test('locks the form and shows a spinner while the homeserver is sending', async ({
  page,
  homeserver,
}) => {
  homeserver.addRoom({id: roomId, name: 'Alpha'});
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/_matrix/client/v3/rooms/*/send/**', async (route) => {
    await held;
    await route.fallback().catch(() => {});
  });
  await page.goto(shareUrl());
  await signIn(page);
  await expect(dialog(page)).toHaveAttribute('data-state', 'choosing');
  await choose(page);
  await messageInput(page).fill('Wait for the server');
  await page.getByTestId('matrix-chat-share-send').click();

  try {
    await expect(dialog(page)).toHaveAttribute('data-state', 'sending');
    await expect(dialog(page)).toHaveAttribute('aria-busy', 'true');
    await expect(page.getByTestId('matrix-chat-share-send')).toBeDisabled();
    await expect(page.getByTestId('matrix-chat-share-send')).toContainText('Sending …');
    await expect(page.getByTestId('matrix-chat-share-send').locator('.oc-spinner')).toBeVisible();
    await expect(page.getByTestId('matrix-chat-share-cancel')).toBeDisabled();
    await expect(target(page, roomId)).toBeDisabled();
    await expect(messageInput(page)).toBeDisabled();
  } finally {
    release();
  }

  await expect(await closedResult(page)).toEqual({roomId, roomName: 'Alpha', count: 1});
  expect(fileEvents(homeserver)).toHaveLength(1);
});

test('sends one message per reference and puts the text only on the first', async ({
  page,
  homeserver,
  baseURL,
}) => {
  const observed = observeForbiddenRequests(page);
  const origin = originOf(baseURL);
  const references: FileReference[] = [
    {id: 'storage$space!first', name: 'First.pdf', kind: 'file'},
    {id: 'storage$space!documents', name: 'Documents', kind: 'folder'},
  ];
  homeserver.addRoom({id: roomId, name: 'Alpha'});
  await page.goto(shareUrl({refs: JSON.stringify(references)}));
  await expect(page.getByTestId('matrix-chat-share-references')).toHaveText('2 items');
  await signIn(page);
  await expect(dialog(page)).toHaveAttribute('data-state', 'choosing');
  await choose(page);
  await messageInput(page).fill('Only once');
  await page.getByTestId('matrix-chat-share-send').click();

  await expect(await closedResult(page)).toEqual({roomId, roomName: 'Alpha', count: 2});
  const events = fileEvents(homeserver);
  expect(events).toHaveLength(2);
  expect(
    events.map((event) => event.content['io.github.protronic.opencloud.file']),
  ).toEqual(references);
  expect(events[0].content.body).toBe(
    `Only once\nFirst.pdf\n${origin}/f/${references[0].id}`,
  );
  expect(events[1].content.body).toBe(`Documents\n${origin}/f/${references[1].id}`);
  expect(events[1].content.body).not.toContain('Only once');
  expectNoForbiddenRequests(homeserver, observed);
});

test('keeps target and text after a failure and retries the missing reference', async ({
  page,
  homeserver,
  pageErrors,
}) => {
  homeserver.addRoom({id: roomId, name: 'Alpha'});
  homeserver.failNextMatching(/\/send\/m\.room\.message\//, 403, {
    errcode: 'M_FORBIDDEN',
    error: 'Forbidden',
  });
  await page.goto(shareUrl());
  await signIn(page);
  await expect(dialog(page)).toHaveAttribute('data-state', 'choosing');
  await choose(page);
  await messageInput(page).fill('Keep this text');
  await page.getByTestId('matrix-chat-share-send').click();

  await expect(dialog(page)).toHaveAttribute('data-state', 'failed');
  await expect(page.getByTestId('matrix-chat-share-failed')).toHaveText(
    'The file could not be shared.',
  );
  await expect(target(page, roomId)).toBeChecked();
  await expect(messageInput(page)).toHaveValue('Keep this text');
  expect(fileEvents(homeserver)).toHaveLength(0);
  await expect.poll(() => pageErrors.length).toBeGreaterThan(0);
  expectOnlyFailedRequests(pageErrors);

  await page.getByTestId('matrix-chat-share-retry').click();
  await expect(await closedResult(page)).toEqual({roomId, roomName: 'Alpha', count: 1});
  expect(fileEvents(homeserver)).toHaveLength(1);
  expect(fileEvents(homeserver)[0].content.body).toContain('Keep this text');
});

test('reports a partial failure and retries only the second reference', async ({
  page,
  homeserver,
  pageErrors,
}) => {
  const references: FileReference[] = [
    {id: 'storage$space!first', name: 'First.pdf', kind: 'file'},
    {id: 'storage$space!second', name: 'Second.pdf', kind: 'file'},
  ];
  homeserver.addRoom({id: roomId, name: 'Alpha'});
  let sendRequests = 0;
  await page.route('**/_matrix/client/v3/rooms/*/send/**', async (route) => {
    sendRequests += 1;
    // The sequential sender starts request two only after request one succeeded.
    // Register the failure here so it affects request two, not the first one.
    if (sendRequests === 2) {
      homeserver.failNextMatching(/\/send\/m\.room\.message\//, 403, {
        errcode: 'M_FORBIDDEN',
        error: 'Forbidden',
      });
    }
    await route.fallback().catch(() => {});
  });

  await page.goto(shareUrl({refs: JSON.stringify(references)}));
  await signIn(page);
  await expect(dialog(page)).toHaveAttribute('data-state', 'choosing');
  await choose(page);
  await messageInput(page).fill('Not repeated');
  await page.getByTestId('matrix-chat-share-send').click();

  await expect(dialog(page)).toHaveAttribute('data-state', 'failed');
  await expect(page.getByTestId('matrix-chat-share-failed')).toHaveText(
    '1 of 2 were shared.',
  );
  await expect(target(page, roomId)).toBeChecked();
  await expect(messageInput(page)).toHaveValue('Not repeated');
  expect(fileEvents(homeserver)).toHaveLength(1);
  expect(sendRequests).toBe(2);
  await expect.poll(() => pageErrors.length).toBeGreaterThan(0);
  expectOnlyFailedRequests(pageErrors);

  await page.getByTestId('matrix-chat-share-retry').click();
  await expect(await closedResult(page)).toEqual({roomId, roomName: 'Alpha', count: 2});
  const events = fileEvents(homeserver);
  expect(events).toHaveLength(2);
  expect(
    events.map((event) => event.content['io.github.protronic.opencloud.file']),
  ).toEqual(references);
  expect(events[0].content.body).toContain('Not repeated');
  expect(events[1].content.body).not.toContain('Not repeated');
  expect(sendRequests).toBe(3);
});

test('filters a long room list case-insensitively without losing a filtered selection', async ({
  page,
  homeserver,
}) => {
  for (let index = 0; index < 8; index += 1) {
    homeserver.addRoom({
      id: `!room-${index}:x`,
      name: `Room ${String(index + 1).padStart(2, '0')}`,
    });
  }
  await page.goto(shareUrl());
  await signIn(page);
  await expect(dialog(page)).toHaveAttribute('data-state', 'choosing');
  const filter = page.getByRole('textbox', {name: 'Filter', exact: true});
  await expect(filter).toBeVisible();
  await expect(targets(page)).toHaveCount(8);

  const selected = targets(page).nth(0);
  await selected.check();
  const selectedId = await selected.getAttribute('data-room-id');
  await filter.fill('rOoM 08');
  await expect(targets(page)).toHaveCount(1);
  await expect(targets(page).nth(0)).toHaveAttribute('data-room-id', '!room-7:x');
  await expect(dialog(page)).toHaveAttribute('data-target-room-id', selectedId ?? '');
  await expect(page.getByTestId('matrix-chat-share-send')).toBeEnabled();

  await filter.fill('no matching room');
  await expect(targets(page)).toHaveCount(0);
  await expect(page.getByTestId('matrix-chat-share-empty-filter')).toHaveText(
    'No rooms match the filter.',
  );
  await expect(dialog(page)).toHaveAttribute('data-target-room-id', selectedId ?? '');
  await filter.fill('');
  await expect(target(page, selectedId ?? '')).toBeChecked();
});

test('shows the title, buttons, message label and failure state in German', async ({
  page,
  homeserver,
  pageErrors,
}) => {
  homeserver.addRoom({id: roomId, name: 'Alpha'});
  homeserver.failNextMatching(/\/send\/m\.room\.message\//, 403, {
    errcode: 'M_FORBIDDEN',
    error: 'Forbidden',
  });
  await page.goto(shareUrl({lang: 'de'}));
  await expect(page.getByRole('heading', {name: 'Im Chat teilen'})).toBeVisible();
  await expect(page.getByRole('button', {name: 'Anmelden'})).toBeVisible();
  await signIn(page);

  await expect(dialog(page)).toHaveAttribute('data-state', 'choosing');
  await expect(page.getByTestId('matrix-chat-share-cancel')).toHaveText('Abbrechen');
  await expect(page.getByTestId('matrix-chat-share-send')).toHaveText('Teilen');
  await expect(messageInput(page, 'Nachricht (optional)')).toBeVisible();
  await choose(page);
  await messageInput(page, 'Nachricht (optional)').fill('Bitte prüfen');
  await page.getByTestId('matrix-chat-share-send').click();

  await expect(dialog(page)).toHaveAttribute('data-state', 'failed');
  await expect(page.getByTestId('matrix-chat-share-failed')).toHaveText(
    'Die Datei konnte nicht geteilt werden.',
  );
  await expect(page.getByTestId('matrix-chat-share-retry')).toHaveText('Erneut senden');
  await expect(messageInput(page, 'Nachricht (optional)')).toHaveValue('Bitte prüfen');
  await expect.poll(() => pageErrors.length).toBeGreaterThan(0);
  expectOnlyFailedRequests(pageErrors);
});
