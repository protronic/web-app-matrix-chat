import type {Page} from '@playwright/test';
import type {MockEventInput} from '../mocks/homeserver';
import type {MockSpaceDirectory} from '../mocks/spaceDirectory';
import {
  chatUrl,
  expect,
  expectOnlyFailedRequests,
  signIn,
  test,
} from './fixtures';

const bob = '@bob:matrix.example.org';
const roomId = '!files:x';
const fileId = 'storage$space!report';
const folderId = 'storage$space!documents';
const missingId = 'storage$space!missing';
const brokenId = 'storage$space!broken';
const foreignId = 'storage$space!foreign';
const forgedId = 'storage$space!forged';

const spaceId = 'storage$ABC-123';
const alias = '#oc-space-abc-123:matrix.example.org';

type Reference = {id: string; name: string; kind: 'file' | 'folder'};

function originOf(baseURL: string | undefined): string {
  if (!baseURL) throw new Error('The harness base URL is not configured');
  return new URL(baseURL).origin;
}

function referenceEvent(
  origin: string,
  reference: Reference,
  options: {text?: string; own?: boolean; link?: string} = {},
): MockEventInput {
  const link = options.link ?? `${origin}/f/${reference.id}`;
  return {
    ...(!options.own ? {sender: bob} : {}),
    content: {
      msgtype: 'm.text',
      body: `${options.text ? `${options.text}\n` : ''}${reference.name}\n${link}`,
      'io.github.protronic.opencloud.file': reference,
    },
  };
}

const messages = (page: Page) => page.getByTestId('matrix-chat-message');
const cards = (page: Page) => page.getByTestId('matrix-chat-file-card');
const card = (page: Page, id: string) =>
  page.locator(`[data-testid="matrix-chat-file-card"][data-resource-id="${id}"]`);
const messageForCard = (page: Page, id: string) => messages(page).filter({has: card(page, id)});
const cardName = (page: Page, id: string) =>
  card(page, id).getByTestId('matrix-chat-file-card-name');
const cardOpen = (page: Page, id: string) =>
  card(page, id).getByTestId('matrix-chat-file-card-open');

const distanceFromEnd = (page: Page) =>
  page
    .getByTestId('matrix-chat-history')
    .evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight);

const panelUrl = (options: Record<string, string> = {}) =>
  chatUrl({panel: 'space', spaceId, spaceName: 'Project', ...options});

function configurePanelSpace(spaces: MockSpaceDirectory) {
  spaces.addUser({id: 'alice-id', username: 'alice', displayName: 'Alice'});
  spaces.addUser({id: 'bob-id', username: 'bob', displayName: 'Bob'});
  spaces.setSpace(spaceId, {
    members: [
      {userId: 'alice-id', role: 'viewer'},
      {userId: 'bob-id', role: 'manager'},
    ],
  });
}

for (const theme of ['light', 'dark'] as const) {
  test(`shows current names and kinds without repeating the reference body (${theme})`, async ({
    page,
    homeserver,
    files,
    baseURL,
  }) => {
    const origin = originOf(baseURL);
    files.setItem(fileId, {name: 'Renamed report final.pdf', kind: 'file'});
    files.setItem(folderId, {name: 'Renamed project documents', kind: 'folder'});
    homeserver.addRoom({
      id: roomId,
      name: 'Alpha',
      members: {[bob]: 'Bob'},
      events: [
        referenceEvent(
          origin,
          {id: folderId, name: 'Old folder name', kind: 'folder'},
          {text: 'Our project folder', own: true},
        ),
        referenceEvent(
          origin,
          {id: fileId, name: 'Old report name.pdf', kind: 'file'},
          {text: 'Please review'},
        ),
      ],
    });
    await page.goto(`${chatUrl({theme})}#/${roomId}`);
    await signIn(page);

    const fileCard = card(page, fileId);
    await expect(fileCard).toHaveAttribute('data-state', 'found');
    await expect(fileCard).toHaveAttribute('data-kind', 'file');
    await expect(cardName(page, fileId)).toHaveText('Renamed report final.pdf');
    await expect(cardOpen(page, fileId)).toHaveAttribute('href', `${origin}/f/${fileId}`);
    await expect(cardOpen(page, fileId)).toHaveText('Open in OpenCloud');

    const fileMessage = messageForCard(page, fileId);
    await expect(fileMessage).not.toHaveClass(/matrix-chat-message-own/);
    await expect(fileMessage.getByTestId('matrix-chat-message-text')).toHaveText('Please review');
    await expect(fileMessage).not.toContainText('Old report name.pdf');
    await expect(fileMessage).not.toContainText(`/f/${fileId}`);

    const folderCard = card(page, folderId);
    await expect(folderCard).toHaveAttribute('data-state', 'found');
    await expect(folderCard).toHaveAttribute('data-kind', 'folder');
    await expect(cardName(page, folderId)).toHaveText('Renamed project documents');
    const folderMessage = messageForCard(page, folderId);
    await expect(folderMessage).toHaveClass(/matrix-chat-message-own/);
    await expect(folderMessage.getByTestId('matrix-chat-message-text')).toHaveText(
      'Our project folder',
    );
    await expect(folderMessage).not.toContainText('Old folder name');
    await expect(folderMessage).not.toContainText(`/f/${folderId}`);

    // The preview uses the checked name from the message, not the looked-up name.
    await expect(page.getByTestId('matrix-chat-room').filter({hasText: 'Alpha'})).toContainText(
      'Bob: Please review – File: Old report name.pdf',
    );
  });
}

test('shows the new name after a rename when the room is loaded again', async ({
  page,
  homeserver,
  files,
  baseURL,
}) => {
  const origin = originOf(baseURL);
  files.setItem(fileId, {name: 'notiz.txt', kind: 'file'});
  homeserver.addRoom({
    id: roomId,
    name: 'Alpha',
    events: [referenceEvent(origin, {id: fileId, name: 'notiz.txt', kind: 'file'})],
  });
  await page.goto(`${chatUrl()}#/${roomId}`);
  await signIn(page);

  await expect(card(page, fileId)).toHaveAttribute('data-state', 'found');
  await expect(cardName(page, fileId)).toHaveText('notiz.txt');
  expect(files.requests).toHaveLength(1);

  files.setItem(fileId, {name: 'notiz-umbenannt.txt', kind: 'file'});
  await page.reload();

  await expect(card(page, fileId)).toHaveAttribute('data-state', 'found');
  await expect(cardName(page, fileId)).toHaveText('notiz-umbenannt.txt');
  expect(files.requests).toHaveLength(2);
  for (const request of files.requests) {
    expect(request).toMatch(/^\/graph\/v1\.0\/drives\/[^/]+\/items\/[^/]+$/);
  }
});

test('keeps the message name and safe link on 404 and 500', async ({
  page,
  homeserver,
  files,
  baseURL,
  pageErrors,
}) => {
  const origin = originOf(baseURL);
  files.setStatus(missingId, 404);
  files.setStatus(brokenId, 500);
  homeserver.addRoom({
    id: roomId,
    name: 'Alpha',
    events: [
      referenceEvent(origin, {id: missingId, name: 'Removed report.pdf', kind: 'file'}),
      referenceEvent(origin, {id: brokenId, name: 'Unknown report.pdf', kind: 'file'}),
    ],
  });
  await page.goto(`${chatUrl()}#/${roomId}`);
  await signIn(page);

  const missing = card(page, missingId);
  await expect(missing).toHaveAttribute('data-state', 'no-access');
  await expect(cardName(page, missingId)).toHaveText('Removed report.pdf');
  await expect(missing.getByTestId('matrix-chat-file-card-note')).toHaveText(
    'No access or no longer available',
  );
  await expect(cardOpen(page, missingId)).toBeVisible();
  await expect(cardOpen(page, missingId)).toHaveAttribute('href', `${origin}/f/${missingId}`);

  const broken = card(page, brokenId);
  await expect(broken).toHaveAttribute('data-state', 'unknown');
  await expect(cardName(page, brokenId)).toHaveText('Unknown report.pdf');
  await expect(broken.getByTestId('matrix-chat-file-card-note')).toHaveCount(0);
  await expect(cardOpen(page, brokenId)).toHaveAttribute('href', `${origin}/f/${brokenId}`);

  await expect.poll(() => pageErrors.length).toBe(2);
  expectOnlyFailedRequests(pageErrors);
});

test('shows text and a card for a recognised permanent link', async ({
  page,
  homeserver,
  files,
  baseURL,
}) => {
  const origin = originOf(baseURL);
  const link = `${origin}/f/${fileId}`;
  files.setItem(fileId, {name: 'Current linked report.pdf', kind: 'file'});
  homeserver.addRoom({
    id: roomId,
    name: 'Alpha',
    members: {[bob]: 'Bob'},
    events: [{sender: bob, body: `See ${link} please`}],
  });
  await page.goto(`${chatUrl()}#/${roomId}`);
  await signIn(page);

  await expect(card(page, fileId)).toHaveAttribute('data-state', 'found');
  await expect(cardName(page, fileId)).toHaveText('Current linked report.pdf');
  const text = messageForCard(page, fileId).getByTestId('matrix-chat-message-text');
  await expect(text).toContainText('See');
  await expect(text).toContainText('please');
  await expect(text.getByRole('link', {name: link, exact: true})).toHaveAttribute('href', link);
  expect(files.requests).toHaveLength(1);
});

test('cards a bare permanent link with the current file name', async ({
  page,
  homeserver,
  files,
  baseURL,
}) => {
  const origin = originOf(baseURL);
  const link = `${origin}/f/${fileId}`;
  files.setItem(fileId, {name: 'Bare link report.pdf', kind: 'file'});
  homeserver.addRoom({
    id: roomId,
    name: 'Alpha',
    members: {[bob]: 'Bob'},
    events: [{sender: bob, body: link}],
  });
  await page.goto(`${chatUrl()}#/${roomId}`);
  await signIn(page);

  await expect(card(page, fileId)).toHaveAttribute('data-state', 'found');
  await expect(cardName(page, fileId)).toHaveText('Bare link report.pdf');
  await expect(cardOpen(page, fileId)).toHaveAttribute('href', link);
  expect(files.requests).toEqual([
    `/graph/v1.0/drives/${encodeURIComponent('storage$space')}/items/${encodeURIComponent(fileId)}`,
  ]);
});

test('does not card a foreign link and rebuilds every card link from our origin', async ({
  page,
  homeserver,
  files,
  baseURL,
}) => {
  const origin = originOf(baseURL);
  const foreignLink = `https://evil.example/f/${foreignId}`;
  const forgedForeignLink = `https://evil.example/f/${forgedId}`;
  files.setItem(forgedId, {name: 'Checked forged field.pdf', kind: 'file'});
  homeserver.addRoom({
    id: roomId,
    name: 'Alpha',
    members: {[bob]: 'Bob'},
    events: [
      {sender: bob, body: `Plain ${foreignLink}`},
      referenceEvent(
        origin,
        {id: forgedId, name: 'Forged old name.pdf', kind: 'file'},
        {text: 'Forged field', link: forgedForeignLink},
      ),
    ],
  });
  await page.goto(`${chatUrl()}#/${roomId}`);
  await signIn(page);

  const plain = messages(page).filter({hasText: 'Plain'});
  await expect(plain.getByTestId('matrix-chat-file-card')).toHaveCount(0);
  await expect(plain.getByTestId('matrix-chat-message-text').getByRole('link')).toHaveAttribute(
    'href',
    foreignLink,
  );

  await expect(card(page, forgedId)).toHaveAttribute('data-state', 'found');
  await expect(cardOpen(page, forgedId)).toHaveAttribute('href', `${origin}/f/${forgedId}`);
  const hrefs = await page
    .getByTestId('matrix-chat-file-card-open')
    .evaluateAll((links) => links.map((link) => link.getAttribute('href') ?? ''));
  expect(hrefs.length).toBeGreaterThan(0);
  for (const href of hrefs) expect(href.startsWith(`${origin}/f/`)).toBe(true);
  expect(files.requests).toHaveLength(1);
  expect(files.requests[0]).toContain(encodeURIComponent(forgedId));
});

for (const theme of ['light', 'dark'] as const) {
  test(`shows a file card in the space sidebar panel (${theme})`, async ({
    page,
    homeserver,
    spaces,
    files,
    baseURL,
  }) => {
    const origin = originOf(baseURL);
    configurePanelSpace(spaces);
    files.setItem(fileId, {name: 'Panel report current.pdf', kind: 'file'});
    homeserver.addInvite({
      id: '!files-panel:x',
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
        referenceEvent(
          origin,
          {id: fileId, name: 'Panel report old.pdf', kind: 'file'},
          {text: 'Panel user text'},
        ),
      ],
    });
    await page.goto(panelUrl({theme}));
    await signIn(page);

    await expect(page.getByTestId('matrix-chat-space-panel')).toHaveAttribute(
      'data-state',
      'member',
    );
    await expect(card(page, fileId)).toHaveAttribute('data-state', 'found');
    await expect(cardName(page, fileId)).toHaveText('Panel report current.pdf');
    await expect(cardOpen(page, fileId)).toHaveAttribute('href', `${origin}/f/${fileId}`);
    await expect(messageForCard(page, fileId).getByTestId('matrix-chat-message-text')).toHaveText(
      'Panel user text',
    );
    expect(files.requests).toHaveLength(1);
  });
}

test('shows the German preview, open label and no-access note', async ({
  page,
  homeserver,
  files,
  baseURL,
  pageErrors,
}) => {
  const origin = originOf(baseURL);
  files.setStatus(fileId, 404);
  homeserver.addRoom({
    id: roomId,
    name: 'Alpha',
    members: {[bob]: 'Bob'},
    events: [
      referenceEvent(origin, {id: fileId, name: 'Alter Bericht.pdf', kind: 'file'}),
    ],
  });
  await page.goto(`${chatUrl({lang: 'de'})}#/${roomId}`);
  await signIn(page);

  await expect(page.getByTestId('matrix-chat-room').filter({hasText: 'Alpha'})).toContainText(
    'Bob: Datei: Alter Bericht.pdf',
  );
  await expect(card(page, fileId)).toHaveAttribute('data-state', 'no-access');
  await expect(cardOpen(page, fileId)).toHaveText('In OpenCloud öffnen');
  await expect(card(page, fileId).getByTestId('matrix-chat-file-card-note')).toHaveText(
    'Kein Zugriff oder nicht mehr vorhanden',
  );
  await expect.poll(() => pageErrors.length).toBe(1);
  expectOnlyFailedRequests(pageErrors);
});

test('coalesces and caches two cards with the same resource id', async ({
  page,
  homeserver,
  files,
  baseURL,
}) => {
  const origin = originOf(baseURL);
  files.setItem(fileId, {name: 'Shared current name.pdf', kind: 'file'});
  homeserver.addRoom({
    id: roomId,
    name: 'Alpha',
    events: [
      referenceEvent(
        origin,
        {id: fileId, name: 'First old name.pdf', kind: 'file'},
        {text: 'First copy'},
      ),
      referenceEvent(
        origin,
        {id: fileId, name: 'Second old name.pdf', kind: 'file'},
        {text: 'Second copy'},
      ),
    ],
  });
  await page.goto(`${chatUrl()}#/${roomId}`);
  await signIn(page);

  await expect(cards(page)).toHaveCount(2);
  await expect(cards(page).nth(0)).toHaveAttribute('data-state', 'found');
  await expect(cards(page).nth(1)).toHaveAttribute('data-state', 'found');
  await expect(cardName(page, fileId).nth(0)).toHaveText('Shared current name.pdf');
  await expect(cardName(page, fileId).nth(1)).toHaveText('Shared current name.pdf');
  expect(files.requests).toHaveLength(1);
});

test('keeps the history at its end when a card grows after lookup', async ({
  page,
  homeserver,
  files,
  baseURL,
}) => {
  const origin = originOf(baseURL);
  const currentName = `${'Current resource name '.repeat(8)}report.pdf`;
  files.setItem(fileId, {name: currentName, kind: 'file'});
  homeserver.addRoom({
    id: roomId,
    name: 'Alpha',
    members: {[bob]: 'Bob'},
    events: [
      ...Array.from({length: 30}, (_, index) => ({
        sender: bob,
        body: `Message ${index + 1}`,
      })),
      referenceEvent(origin, {id: fileId, name: 'Old.pdf', kind: 'file'}),
    ],
  });

  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/graph/v1.0/drives/*/items/*', async (route) => {
    await held;
    await route.fallback().catch(() => {});
  });

  // No later sync may scroll the history and hide a missing size correction.
  let releaseSync!: () => void;
  const syncHeld = new Promise<void>((resolve) => {
    releaseSync = resolve;
  });
  await page.route('**/_matrix/client/v3/sync**', async (route) => {
    if (!new URL(route.request().url()).searchParams.has('since')) {
      return route.fallback();
    }
    await syncHeld;
    await route.fallback().catch(() => {});
  });

  try {
    await page.goto(`${chatUrl()}#/${roomId}`);
    await signIn(page);
    await expect(messages(page)).toHaveCount(20);
    await expect(card(page, fileId)).toHaveAttribute('data-state', 'loading');
    await expect(card(page, fileId)).toBeInViewport();
    await expect.poll(() => distanceFromEnd(page)).toBeLessThan(2);
    await expect
      .poll(() => homeserver.requests.filter((request) => request.url.endsWith('/read_markers')))
      .toHaveLength(1);
    const initialHeight = (await card(page, fileId).boundingBox()).height;

    release();
    await expect(card(page, fileId)).toHaveAttribute('data-state', 'found');
    await expect(cardName(page, fileId)).toHaveText(currentName);
    const grownHeight = (await card(page, fileId).boundingBox()).height;
    expect(grownHeight).toBeGreaterThan(initialHeight + 20);
    await expect.poll(() => distanceFromEnd(page)).toBeLessThan(2);
  } finally {
    release();
    releaseSync();
  }
});
