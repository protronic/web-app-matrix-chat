import {chatUrl, expect, homeserverUrl as homeserverAddress, signIn, test} from './fixtures';

const homeserverUrl = encodeURIComponent(homeserverAddress);

test('shows the view with the title "Chat" and offers to sign in', async ({page}) => {
  await page.goto(`./?homeserverUrl=${homeserverUrl}`);
  await expect(page.getByRole('heading', {level: 1, name: 'Chat'})).toBeVisible();
  await expect(page.getByRole('button', {name: 'Sign in'})).toBeVisible();
  await expect(page.getByTestId('matrix-chat-not-configured')).toHaveCount(0);
});

test('shows the German texts', async ({page}) => {
  await page.goto(`./?lang=de&homeserverUrl=${homeserverUrl}`);
  await expect(page.getByRole('heading', {level: 1, name: 'Chat'})).toBeVisible();
  await expect(page.getByRole('button', {name: 'Anmelden'})).toBeVisible();
  await expect(page.getByTestId('matrix-chat')).toContainText('Ein Passwort ist nicht nötig.');
});

test('explains what to configure when the address of the homeserver is missing', async ({page}) => {
  await page.goto('./');
  const hint = page.getByTestId('matrix-chat-not-configured');
  await expect(hint).toContainText('The chat is not set up yet.');
  await expect(hint).toContainText('The address of the Matrix homeserver is missing.');
  await expect(hint).toContainText('"homeserverUrl"');
  await expect(page.getByRole('button', {name: 'Sign in'})).toHaveCount(0);
});

test('explains what to configure when the address of the homeserver is invalid', async ({page}) => {
  await page.goto(`./?homeserverUrl=${encodeURIComponent('http://matrix.example.org')}`);
  const hint = page.getByTestId('matrix-chat-not-configured');
  await expect(hint).toContainText('The address of the Matrix homeserver is not valid.');
  await expect(hint).toContainText('https://');
});

test('shows the hint in German', async ({page}) => {
  await page.goto('./?lang=de');
  const hint = page.getByTestId('matrix-chat-not-configured');
  await expect(hint).toContainText('Der Chat ist noch nicht eingerichtet.');
  await expect(hint).toContainText('Die Adresse des Matrix-Homeservers fehlt.');
});

test('still shows the chat when only the address of Element Web is invalid', async ({page}) => {
  await page.goto(`./?homeserverUrl=${homeserverUrl}&elementWebUrl=not-an-address`);
  await expect(page.getByRole('button', {name: 'Sign in'})).toBeVisible();
  await expect(page.getByTestId('matrix-chat-not-configured')).toHaveCount(0);
});

test('shows earlier sender names as soon as an accepted invitation loads history', async ({
  page,
  homeserver,
}) => {
  const bob = '@bob:matrix.example.org';
  const carol = '@carol:matrix.example.org';
  homeserver.addInvite({
    id: '!inv:x',
    name: 'Planning',
    inviter: bob,
    inviterName: 'Bob',
    roomVersion: '12',
    events: [
      {
        type: 'm.room.member',
        sender: carol,
        state_key: carol,
        content: {membership: 'join', displayname: 'Carol'},
      },
      {sender: bob, body: 'From Bob'},
      {sender: carol, body: 'From Carol'},
    ],
  });
  await page.goto(chatUrl());
  await signIn(page);

  const historyResponse = page.waitForResponse((response) => /\/messages\?/.test(response.url()));
  await page.getByRole('button', {name: 'Accept the invitation to Planning'}).click();
  const payload = (await (await historyResponse).json()) as {
    state?: Array<{type?: string; state_key?: string; content?: Record<string, unknown>}>;
  };
  expect(payload.state).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: 'm.room.member',
        state_key: carol,
        content: {membership: 'join', displayname: 'Carol'},
      }),
    ]),
  );

  await expect(page).toHaveURL(/#\/!inv:x$/);
  for (const [text, senderName] of [
    ['From Bob', 'Bob'],
    ['From Carol', 'Carol'],
  ]) {
    const message = page.getByTestId('matrix-chat-message').filter({hasText: text});
    await expect(message).toBeVisible();
    await expect(message.locator('.matrix-chat-message-sender')).toHaveText(senderName);
  }
  expect(
    homeserver.requests.filter(
      (request) =>
        request.method === 'GET' &&
        decodeURIComponent(new URL(request.url).pathname).endsWith('/rooms/!inv:x/members'),
    ),
  ).toEqual([]);
});
