import {expect, homeserverUrl as homeserverAddress, test} from './fixtures';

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
