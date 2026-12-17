import type {Page} from '@playwright/test';
import {expect, homeserverUrl, test} from './fixtures';

const chat = (user = 'alice-id') =>
  `./?homeserverUrl=${encodeURIComponent(homeserverUrl)}&user=${user}`;

/** Clicks "Sign in" and waits until the popup has closed itself. */
async function signIn(page: Page) {
  const popupOpened = page.waitForEvent('popup');
  await page.getByRole('button', {name: 'Sign in'}).click();
  const popup = await popupOpened;
  if (!popup.isClosed()) await popup.waitForEvent('close');
  await expect(page.getByTestId('matrix-chat-user-id')).toHaveText('@alice:matrix.example.org');
}

/**
 * The browser itself reports a request the server refused in the console. Where
 * a test provokes that, this is the one expected entry; it is taken off the list.
 */
function expectOnlyFailedRequest(pageErrors: string[], status: number) {
  expect(pageErrors).toHaveLength(1);
  expect(pageErrors[0]).toContain(`the server responded with a status of ${status}`);
  pageErrors.length = 0;
}

test('signs in through the popup, which closes itself', async ({page, homeserver}) => {
  await page.goto(chat());
  await signIn(page);
  await expect(page.getByTestId('matrix-chat-signed-in')).toContainText('Signed in as');
  await expect(page.getByRole('button', {name: 'Sign in'})).toHaveCount(0);
  expect(homeserver.devices).toHaveLength(1);

  // The popup went to the authorization endpoint with PKCE and came back to the return page.
  const authorize = homeserver.requests.find((request) => request.url.includes('/authorize?'));
  const params = new URL(authorize.url).searchParams;
  expect(params.get('code_challenge_method')).toBe('S256');
  expect(params.get('response_mode')).toBe('fragment');
  expect(params.get('redirect_uri')).toBe('http://127.0.0.1:5325/signin-callback.html');
  expect(params.get('scope')).toMatch(
    /^urn:matrix:client:api:\* urn:matrix:client:device:[A-Z]{10}$/,
  );
  // No token in any address.
  const {accessToken, refreshToken} = homeserver.devices[0];
  for (const request of homeserver.requests) {
    expect(request.url).not.toContain(accessToken);
    expect(request.url).not.toContain(refreshToken);
  }
});

test('keeps the session after a reload', async ({page, homeserver}) => {
  await page.goto(chat());
  await signIn(page);
  // Requests of the sign-in; the chat itself asks the homeserver all the time.
  const signInRequests = () =>
    homeserver.requests.filter((request) =>
      /\/_tuwunel\/oidc\/|\/auth_metadata$|\/account\/whoami$/.test(request.url),
    ).length;
  const requests = signInRequests();
  await page.reload();
  await expect(page.getByTestId('matrix-chat-user-id')).toHaveText('@alice:matrix.example.org');
  await expect(page.getByTestId('matrix-chat-connection')).toHaveAttribute('data-state', 'ready');
  // Nothing of the sign-in had to be asked of the homeserver again.
  expect(signInRequests()).toBe(requests);
});

test('signs out: revokes the session at the homeserver', async ({page, homeserver}) => {
  await page.goto(chat());
  await signIn(page);
  await page.getByRole('button', {name: 'Sign out'}).click();
  await expect(page.getByRole('button', {name: 'Sign in'})).toBeVisible();
  await expect.poll(() => homeserver.devices).toHaveLength(0);
  await page.reload();
  await expect(page.getByRole('button', {name: 'Sign in'})).toBeVisible();
});

test('drops and revokes the session when another OpenCloud user opens the chat', async ({
  page,
  homeserver,
}) => {
  await page.goto(chat('alice-id'));
  await signIn(page);
  await page.goto(chat('bob-id'));
  await expect(page.getByRole('button', {name: 'Sign in'})).toBeVisible();
  await expect(page.getByTestId('matrix-chat-signed-in')).toHaveCount(0);
  await expect.poll(() => homeserver.devices).toHaveLength(0);
  expect(await page.evaluate(() => window.localStorage.getItem('matrix-chat:session'))).toBeNull();
});

test('renews an expired session after a reload', async ({page, homeserver}) => {
  await page.goto(chat());
  await signIn(page);
  const firstToken = homeserver.devices[0].accessToken;
  await page.evaluate(() => {
    const session = JSON.parse(window.localStorage.getItem('matrix-chat:session'));
    session.expiresAt = Date.now() - 1000;
    window.localStorage.setItem('matrix-chat:session', JSON.stringify(session));
  });
  await page.reload();
  await expect(page.getByTestId('matrix-chat-user-id')).toHaveText('@alice:matrix.example.org');
  await expect.poll(() => homeserver.devices[0].accessToken).not.toBe(firstToken);
});

test('offers to sign in again when the session can not be renewed', async ({
  page,
  homeserver,
  pageErrors,
}) => {
  await page.goto(chat());
  await signIn(page);
  await page.evaluate(() => {
    const session = JSON.parse(window.localStorage.getItem('matrix-chat:session'));
    session.expiresAt = Date.now() - 1000;
    window.localStorage.setItem('matrix-chat:session', JSON.stringify(session));
  });
  homeserver.failNext('/token', 400, {error: 'invalid_grant'});
  await page.reload();
  await expect(page.getByTestId('matrix-chat-failure')).toContainText(
    'The chat session has expired.',
  );
  await expect(page.getByRole('button', {name: 'Sign in'})).toBeVisible();
  expectOnlyFailedRequest(pageErrors, 400);
});

test('tells when the user closes the sign-in window', async ({page, context, homeserver}) => {
  // The homeserver shows a page (as for a login) instead of returning at once.
  await context.route(`${homeserverUrl}/_tuwunel/oidc/authorize?**`, (route) =>
    route.fulfill({status: 200, contentType: 'text/html', body: '<p>Login</p>'}),
  );
  await page.goto(chat());
  const popupOpened = page.waitForEvent('popup');
  await page.getByRole('button', {name: 'Sign in'}).click();
  const popup = await popupOpened;
  await expect(page.getByTestId('matrix-chat-signing-in')).toBeVisible();
  await expect(popup.getByText('Login')).toBeVisible();
  await popup.close();
  await expect(page.getByTestId('matrix-chat-failure')).toContainText(
    'The sign-in window was closed',
  );
  await expect(page.getByRole('button', {name: 'Sign in'})).toBeEnabled();
  expect(homeserver.devices).toHaveLength(0);
});

test('tells when the browser blocks the sign-in window', async ({page, homeserver}) => {
  await page.goto(chat());
  await page.evaluate(() => {
    window.open = () => null;
  });
  await page.getByRole('button', {name: 'Sign in'}).click();
  await expect(page.getByTestId('matrix-chat-failure')).toContainText(
    'The browser has blocked the sign-in window.',
  );
  expect(homeserver.requests).toHaveLength(0);
});

test('tells when the homeserver can not be reached', async ({page, homeserver, pageErrors}) => {
  homeserver.failNext('/auth_metadata', 503);
  await page.goto('./?lang=de&homeserverUrl=' + encodeURIComponent(homeserverUrl));
  const popupOpened = page.waitForEvent('popup');
  await page.getByRole('button', {name: 'Anmelden'}).click();
  const popup = await popupOpened;
  await expect(page.getByTestId('matrix-chat-failure')).toContainText(
    'Der Matrix-Homeserver ist nicht erreichbar.',
  );
  await expect.poll(() => popup.isClosed()).toBe(true);
  expectOnlyFailedRequest(pageErrors, 503);
});
