import type {Locator, Page} from '@playwright/test';
import type {MockEventInput, MockHomeserver} from '../mocks/homeserver';
import type {MockSpaceDirectory} from '../mocks/spaceDirectory';
import {chatUrl, expect, expectOnlyFailedRequests, signIn, test} from './fixtures';

const spaceId = 'storage$ABC-123';
const roomId = '!long-space:x';
const alias = '#oc-space-abc-123:matrix.example.org';
const alice = '@alice:matrix.example.org';
const bob = '@bob:matrix.example.org';

const panelUrl = (options: Record<string, string> = {}) =>
  chatUrl({panel: 'space', spaceId, spaceName: 'Project', ...options});
const panel = (page: Page) => page.getByTestId('matrix-chat-space-panel');
const body = (page: Page) => page.getByTestId('harness-sidebar-body');
const history = (page: Page) => page.getByTestId('matrix-chat-history');
const messages = (page: Page) => page.getByTestId('matrix-chat-message');
const message = (page: Page, text: string) =>
  messages(page).filter({has: page.getByText(text, {exact: true})});
const input = (page: Page) => page.getByRole('textbox', {name: 'Message', exact: true});
const card = (page: Page, id: string) =>
  page.locator(`[data-testid="matrix-chat-file-card"][data-resource-id="${id}"]`);

const distanceFromEnd = (page: Page) =>
  history(page).evaluate(
    (element) => element.scrollHeight - element.scrollTop - element.clientHeight,
  );

async function expectAtEnd(page: Page) {
  await expect.poll(() => distanceFromEnd(page)).toBeLessThan(2);
}

async function expectBodyNotScrolling(page: Page) {
  await expect
    .poll(() => body(page).evaluate((element) => element.scrollHeight - element.clientHeight))
    .toBeLessThanOrEqual(1);
}

async function expectPanelFillsBody(page: Page) {
  await expect
    .poll(async () => {
      const available = await body(page).evaluate((element) => {
        const style = getComputedStyle(element);
        return (
          element.clientHeight -
          Number.parseFloat(style.paddingTop) -
          Number.parseFloat(style.paddingBottom)
        );
      });
      return Math.abs((await box(panel(page))).height - available);
    })
    .toBeLessThan(2);
}

async function box(locator: Locator) {
  const result = await locator.boundingBox();
  if (!result) throw new Error('Expected the element to have a layout box');
  return result;
}

async function expectInside(page: Page, locator: Locator, container: Locator) {
  await expect
    .poll(async () => {
      const inner = await box(locator);
      const outer = await box(container);
      const viewport = page.viewportSize();
      if (!viewport) throw new Error('Expected a viewport');
      return {
        top: inner.y >= Math.max(0, outer.y) - 1,
        bottom:
          inner.y + inner.height <= Math.min(viewport.height, outer.y + outer.height) + 1,
      };
    })
    .toEqual({top: true, bottom: true});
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

function fileId(index: number) {
  return `storage$space!layout-${index}`;
}

function fileEvent(origin: string, index: number): MockEventInput {
  const id = fileId(index);
  const name = `Report ${index}.pdf`;
  return {
    sender: bob,
    content: {
      msgtype: 'm.text',
      body: `Message ${index}\n${name}\n${origin}/f/${id}`,
      'io.github.protronic.opencloud.file': {id, name, kind: 'file'},
    },
  };
}

function addLongRoom(homeserver: MockHomeserver, origin: string) {
  homeserver.addRoom({
    id: roomId,
    alias,
    name: 'Project',
    creator: alice,
    roomVersion: '12',
    members: {[bob]: 'Bob'},
    events: Array.from({length: 60}, (_, offset) => {
      const index = offset + 1;
      return index >= 45 && index % 5 === 0
        ? fileEvent(origin, index)
        : {sender: bob, body: `Message ${index}`};
    }),
  });
}

test('keeps a long space history in its own scroller and follows the latest message', async ({
  page,
  homeserver,
  spaces,
  files,
  baseURL,
}) => {
  if (!baseURL) throw new Error('The harness base URL is not configured');
  const origin = new URL(baseURL).origin;
  configureSpace(spaces);
  addLongRoom(homeserver, origin);
  for (const index of [45, 50, 55, 60]) {
    files.setItem(fileId(index), {
      name:
        index === 60
          ? `${'Current resource name with many words '.repeat(6)}report.pdf`
          : `Current report ${index}.pdf`,
      kind: 'file',
    });
  }

  // The last card grows only after the opening layout and scroll position exist.
  let releaseLookup!: () => void;
  const lookupHeld = new Promise<void>((resolve) => {
    releaseLookup = resolve;
  });
  await page.route('**/graph/v1.0/drives/*/items/*', async (route) => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname);
    if (path.endsWith(`/items/${fileId(60)}`)) await lookupHeld;
    await route.fallback().catch(() => {});
  });

  try {
    await page.setViewportSize({width: 1400, height: 900});
    await page.goto(panelUrl({elementWebUrl: 'https://element.example.org'}));
    await signIn(page);
    await expect(panel(page)).toHaveAttribute('data-state', 'member');
    await expect(messages(page)).toHaveCount(20);
    await expect(card(page, fileId(60))).toHaveAttribute('data-state', 'loading');
    await expectAtEnd(page);

    const initialCardHeight = (await box(card(page, fileId(60)))).height;
    await expectInside(page, input(page), body(page));
    await expectInside(page, message(page, 'Message 60'), history(page));
    await expectInside(page, page.getByTestId('matrix-chat-room-title'), body(page));
    await expectInside(page, page.getByTestId('matrix-chat-room-in-element'), body(page));
    await expectBodyNotScrolling(page);
    await expectPanelFillsBody(page);
    const historyMetrics = await history(page).evaluate((element) => ({
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
    }));
    expect(historyMetrics.scrollHeight).toBeGreaterThan(historyMetrics.clientHeight + 1);

    releaseLookup();
    await expect(card(page, fileId(60))).toHaveAttribute('data-state', 'found');
    expect((await box(card(page, fileId(60)))).height).toBeGreaterThan(initialCardHeight + 20);
    await expectAtEnd(page);
    await expectInside(page, message(page, 'Message 60'), history(page));
    await expectBodyNotScrolling(page);

    homeserver.addEvent(roomId, {sender: bob, body: 'Fresh news'});
    await expect(message(page, 'Fresh news')).toHaveCount(1);
    await expectAtEnd(page);
    await expectInside(page, message(page, 'Fresh news'), history(page));
    await expectBodyNotScrolling(page);

    // Growing the panel again must not leave the history behind at its old end.
    await page.setViewportSize({width: 1400, height: 650});
    await expectInside(page, input(page), body(page));
    await expectAtEnd(page);
    await expectBodyNotScrolling(page);
    await page.setViewportSize({width: 1400, height: 900});
    await expectAtEnd(page);
    await expectInside(page, message(page, 'Fresh news'), history(page));
    await expectInside(page, input(page), body(page));
    await expectBodyNotScrolling(page);

    // Pagination keeps the first previously visible message at the same position.
    const loadOlder = page.getByRole('button', {name: 'Load older messages'});
    await loadOlder.scrollIntoViewIfNeeded();
    const anchor = page.getByText('Message 41', {exact: true});
    const anchorY = (await box(anchor)).y;
    await loadOlder.click();
    await expect(message(page, 'Message 11')).toHaveCount(1);
    expect(Math.abs((await box(anchor)).y - anchorY)).toBeLessThan(2);
    await expectBodyNotScrolling(page);
  } finally {
    releaseLookup();
  }
});

test('keeps the no-room state inside a short sidebar', async ({
  page,
  homeserver: _homeserver,
  spaces,
  pageErrors,
}) => {
  configureSpace(spaces);
  await page.setViewportSize({width: 1400, height: 240});
  await page.goto(panelUrl());
  await signIn(page);

  await expect(panel(page)).toHaveAttribute('data-state', 'no-room');
  await expect(page.getByTestId('matrix-chat-space-no-room')).toBeVisible();
  await expectInside(page, page.locator('.matrix-chat-space-header'), body(page));
  await expectInside(page, page.getByTestId('matrix-chat-space-no-room'), panel(page));
  await expectBodyNotScrolling(page);
  await expectPanelFillsBody(page);
  // Resolving the not-yet-existing alias is the expected 404 of this state.
  expectOnlyFailedRequests(pageErrors);
});
