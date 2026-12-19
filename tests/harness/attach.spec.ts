import type {Locator, Page} from '@playwright/test';
import type {ShareResourceLike} from '../../src/files/share';
import type {MockHomeserver} from '../mocks/homeserver';
import type {MockSpaceDirectory} from '../mocks/spaceDirectory';
import {chatUrl, expect, signIn, test} from './fixtures';

const roomId = '!attach:x';
const spaceRoomId = '!attach-space:x';
const spaceId = 'storage$ABC-123';
const alias = '#oc-space-abc-123:matrix.example.org';
const alice = '@alice:matrix.example.org';
const firstId = 'storage$space!first';
const secondId = 'storage$space!second';
const firstResource: ShareResourceLike = {
  id: firstId,
  name: 'First.pdf',
  isFolder: false,
};
const secondResource: ShareResourceLike = {
  id: secondId,
  name: 'Second.pdf',
  isFolder: false,
};

const attachButton = (page: Page) => page.getByTestId('matrix-chat-composer-attach');
const attachments = (page: Page) => page.getByTestId('matrix-chat-composer-attachment');
const sendButton = (page: Page) => page.getByTestId('matrix-chat-composer-send');
const messageInput = (page: Page) => page.getByRole('textbox', {name: 'Message', exact: true});
const cards = (page: Page) => page.getByTestId('matrix-chat-file-card');

async function layoutBox(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('Expected the element to have a layout box');
  return box;
}

function pickerUrl(results: unknown[], options: Record<string, string> = {}) {
  return chatUrl({pickFile: JSON.stringify(results), ...options});
}

function panelUrl(options: Record<string, string> = {}) {
  return chatUrl({panel: 'space', spaceId, spaceName: 'Project', ...options});
}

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

function observeMediaRequests(page: Page): string[] {
  const media: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.includes('/_matrix/media/') || path.includes('/_matrix/client/v1/media/')) {
      media.push(request.url());
    }
  });
  return media;
}

function expectNoMediaRequests(homeserver: MockHomeserver, observed: string[]) {
  expect(observed).toEqual([]);
  expect(
    homeserver.requests.filter((request) => {
      const path = new URL(request.url).pathname;
      return path.includes('/_matrix/media/') || path.includes('/_matrix/client/v1/media/');
    }),
  ).toEqual([]);
}

async function expectPickerCalls(page: Page, expected: Array<{spaceId?: string}>) {
  await expect
    .poll(() => page.evaluate(() => window.__harnessPickFileCalls))
    .toEqual(expected);
}

function configurePanelSpace(spaces: MockSpaceDirectory) {
  spaces.addUser({id: 'alice-id', username: 'alice', displayName: 'Alice'});
  spaces.setSpace(spaceId, {members: [{userId: 'alice-id', role: 'manager'}]});
}

function addPanelRoom(homeserver: MockHomeserver) {
  homeserver.addRoom({
    id: spaceRoomId,
    alias,
    name: 'Project',
    creator: alice,
    roomVersion: '12',
  });
}

test('attaches and sends one file with text in the full view', async ({
  page,
  homeserver,
  files,
  baseURL,
}) => {
  const media = observeMediaRequests(page);
  const origin = originOf(baseURL);
  files.setItem(firstId, {name: 'First.pdf', kind: 'file'});
  homeserver.addRoom({id: roomId, name: 'Alpha'});
  await page.goto(`${pickerUrl([firstResource])}#/${roomId}`);
  await signIn(page);

  await expect(attachButton(page)).toHaveAttribute('aria-label', 'Attach file from OpenCloud');
  await attachButton(page).click();
  await expect(attachments(page)).toHaveCount(1);
  await expect(attachments(page)).toContainText('First.pdf');
  await expectPickerCalls(page, [{}]);
  // Attachments alone make the send action available.
  await expect(sendButton(page)).toBeEnabled();
  await messageInput(page).fill('Please review');
  await sendButton(page).click();

  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page)).toHaveAttribute('data-state', 'found');
  await expect(page.getByTestId('matrix-chat-history')).toContainText('Please review');
  await expect.poll(() => fileEvents(homeserver)).toHaveLength(1);
  expect(fileEvents(homeserver)[0].content).toEqual({
    msgtype: 'm.text',
    body: `Please review\nFirst.pdf\n${origin}/f/${firstId}`,
    'io.github.protronic.opencloud.file': {id: firstId, name: 'First.pdf', kind: 'file'},
  });
  expectNoMediaRequests(homeserver, media);
});

test('sends several files sequentially in list order with text only on the first', async ({
  page,
  homeserver,
  files,
  baseURL,
}) => {
  const media = observeMediaRequests(page);
  const origin = originOf(baseURL);
  files.setItem(firstId, {name: 'First.pdf', kind: 'file'});
  files.setItem(secondId, {name: 'Second.pdf', kind: 'file'});
  homeserver.addRoom({id: roomId, name: 'Alpha'});
  await page.goto(`${pickerUrl([firstResource, secondResource])}#/${roomId}`);
  await signIn(page);

  await attachButton(page).click();
  await expect(attachments(page)).toHaveCount(1);
  await attachButton(page).click();
  await expect(attachments(page)).toHaveCount(2);
  await expectPickerCalls(page, [{}, {}]);
  await messageInput(page).fill('First only');
  await sendButton(page).click();

  await expect.poll(() => fileEvents(homeserver)).toHaveLength(2);
  const events = fileEvents(homeserver);
  expect(events.map((event) => event.content['io.github.protronic.opencloud.file'])).toEqual([
    {id: firstId, name: 'First.pdf', kind: 'file'},
    {id: secondId, name: 'Second.pdf', kind: 'file'},
  ]);
  expect(events[0].content.body).toBe(`First only\nFirst.pdf\n${origin}/f/${firstId}`);
  expect(events[1].content.body).toBe(`Second.pdf\n${origin}/f/${secondId}`);
  await expect(cards(page)).toHaveCount(2);
  expect(
    await cards(page).evaluateAll((elements) =>
      elements.map((element) => element.getAttribute('data-resource-id')),
    ),
  ).toEqual([firstId, secondId]);
  expectNoMediaRequests(homeserver, media);
});

test('does not duplicate an id, removes an attachment and sends without text', async ({
  page,
  homeserver,
  files,
  baseURL,
}) => {
  const media = observeMediaRequests(page);
  const origin = originOf(baseURL);
  files.setItem(secondId, {name: 'Second.pdf', kind: 'file'});
  homeserver.addRoom({id: roomId, name: 'Alpha'});
  await page.goto(
    `${pickerUrl([firstResource, firstResource, secondResource])}#/${roomId}`,
  );
  await signIn(page);

  await attachButton(page).click();
  await expect(attachments(page)).toHaveCount(1);
  await attachButton(page).click();
  await expectPickerCalls(page, [{}, {}]);
  await expect(attachments(page)).toHaveCount(1);
  await attachButton(page).click();
  await expect(attachments(page)).toHaveCount(2);

  await page
    .getByRole('button', {name: 'Remove attachment First.pdf', exact: true})
    .click();
  await expect(attachments(page)).toHaveCount(1);
  await expect(attachments(page)).toHaveAttribute('data-resource-id', secondId);
  await expect(messageInput(page)).toHaveValue('');
  await expect(sendButton(page)).toBeEnabled();
  await sendButton(page).click();

  await expect.poll(() => fileEvents(homeserver)).toHaveLength(1);
  expect(fileEvents(homeserver)[0].content).toEqual({
    msgtype: 'm.text',
    body: `Second.pdf\n${origin}/f/${secondId}`,
    'io.github.protronic.opencloud.file': {id: secondId, name: 'Second.pdf', kind: 'file'},
  });
  await expectPickerCalls(page, [{}, {}, {}]);
  expectNoMediaRequests(homeserver, media);
});

test('cancellation and picker failure preserve the draft and attach nothing', async ({
  page,
  homeserver,
}) => {
  const media = observeMediaRequests(page);
  homeserver.addRoom({id: roomId, name: 'Alpha'});
  await page.goto(`${pickerUrl([null, 'error'])}#/${roomId}`);
  await signIn(page);
  await messageInput(page).fill('Draft stays');

  await attachButton(page).click();
  await expectPickerCalls(page, [{}]);
  await expect(attachments(page)).toHaveCount(0);
  await expect(messageInput(page)).toHaveValue('Draft stays');

  await attachButton(page).click();
  await expectPickerCalls(page, [{}, {}]);
  await expect(attachButton(page)).toBeEnabled();
  await expect(attachments(page)).toHaveCount(0);
  await expect(messageInput(page)).toHaveValue('Draft stays');
  expect(fileEvents(homeserver)).toEqual([]);
  expectNoMediaRequests(homeserver, media);
});

test('shows no attach button in the full view without a picker', async ({
  page,
  homeserver,
}) => {
  homeserver.addRoom({id: roomId, name: 'Alpha'});
  await page.goto(`${chatUrl()}#/${roomId}`);
  await signIn(page);
  await expect(page.getByTestId('matrix-chat-composer')).toBeVisible();
  await expect(attachButton(page)).toHaveCount(0);
  expect(await page.evaluate(() => window.__harnessPickFileCalls)).toEqual([]);
});

test('keeps attach, input and send in one row in the full view', async ({
  page,
  homeserver,
}) => {
  homeserver.addRoom({id: roomId, name: 'Alpha'});
  await page.setViewportSize({width: 1280, height: 900});
  await page.goto(`${pickerUrl([firstResource])}#/${roomId}`);
  await signIn(page);

  const input = page.locator('div.matrix-chat-composer-input');
  await expect(messageInput(page)).toBeVisible();
  await expect(attachButton(page)).toBeVisible();
  await expect(sendButton(page)).toBeVisible();
  const attachBox = await layoutBox(attachButton(page));
  const inputBox = await layoutBox(input);
  const sendBox = await layoutBox(sendButton(page));
  const centerY = (box: Awaited<ReturnType<typeof layoutBox>>) => box.y + box.height / 2;
  expect(Math.abs(centerY(attachBox) - centerY(inputBox))).toBeLessThanOrEqual(1);
  expect(Math.abs(centerY(sendBox) - centerY(inputBox))).toBeLessThanOrEqual(1);
  expect(attachBox.x + attachBox.width).toBeLessThan(inputBox.x);
  expect(inputBox.x + inputBox.width).toBeLessThan(sendBox.x);
  expect(
    await page
      .locator('.matrix-chat-composer-row')
      .evaluate((element) => getComputedStyle(element).flexWrap),
  ).toBe('nowrap');
});

test('shows no attach button in the space panel without a picker', async ({
  page,
  homeserver,
  spaces,
}) => {
  configurePanelSpace(spaces);
  addPanelRoom(homeserver);
  await page.goto(panelUrl());
  await signIn(page);
  await expect(page.getByTestId('matrix-chat-space-panel')).toHaveAttribute(
    'data-state',
    'member',
  );
  await expect(page.getByTestId('matrix-chat-composer')).toBeVisible();
  await expect(attachButton(page)).toHaveCount(0);
  expect(await page.evaluate(() => window.__harnessPickFileCalls)).toEqual([]);
});

test('attaches in the space panel with the current space id', async ({
  page,
  homeserver,
  spaces,
  files,
  baseURL,
}) => {
  const media = observeMediaRequests(page);
  const origin = originOf(baseURL);
  configurePanelSpace(spaces);
  addPanelRoom(homeserver);
  files.setItem(firstId, {name: 'First.pdf', kind: 'file'});
  await page.goto(
    pickerUrl([firstResource], {panel: 'space', spaceId, spaceName: 'Project'}),
  );
  await signIn(page);
  await expect(page.getByTestId('matrix-chat-space-panel')).toHaveAttribute(
    'data-state',
    'member',
  );

  await attachButton(page).click();
  await expect(attachments(page)).toHaveCount(1);
  await expectPickerCalls(page, [{spaceId}]);
  await sendButton(page).click();

  await expect
    .poll(() => fileEvents(homeserver, spaceRoomId))
    .toHaveLength(1);
  expect(fileEvents(homeserver, spaceRoomId)[0].content).toEqual({
    msgtype: 'm.text',
    body: `First.pdf\n${origin}/f/${firstId}`,
    'io.github.protronic.opencloud.file': {id: firstId, name: 'First.pdf', kind: 'file'},
  });
  await expect(cards(page)).toHaveAttribute('data-state', 'found');
  expectNoMediaRequests(homeserver, media);
});
