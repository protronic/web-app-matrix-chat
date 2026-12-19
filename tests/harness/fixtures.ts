import {test as base, expect, type Page, type Request} from '@playwright/test';
import {createMockDriveItems, type MockDriveItems} from '../mocks/driveItems';
import {createMockHomeserver, type MockHomeserver} from '../mocks/homeserver';
import {createMockSpaceDirectory, type MockSpaceDirectory} from '../mocks/spaceDirectory';
import {createMockUserDirectory, type MockUserDirectory} from '../mocks/userDirectory';

/** Address of the mocked homeserver; no such server exists. */
export const homeserverUrl = 'https://matrix.example.org';

type HarnessFixtures = {
  /** Requests to other hosts than the harness; they are blocked like the CSP of OpenCloud would. */
  externalRequests: string[];
  /**
   * Mocked homeserver at `homeserverUrl`, for tests that ask for it. It answers
   * the requests of the page and of the sign-in popup. Unlike Tuwunel it takes
   * the `http` redirect URI of the harness page, which has no certificate.
   */
  homeserver: MockHomeserver;
  /** Mocked Graph user directory at the harness origin, for tests that ask for it. */
  directory: MockUserDirectory;
  /** Mocked space permissions, groups and user lookups at the harness origin. */
  spaces: MockSpaceDirectory;
  /** Mocked OpenCloud DriveItems for file cards at the harness origin. */
  files: MockDriveItems;
  /** Console errors and uncaught errors of the page. */
  pageErrors: string[];
};

/**
 * Test with the rules that hold for every page of the app: nothing is loaded
 * from foreign servers and the page reports no errors. Both are checked after
 * each test.
 */
export const test = base.extend<HarnessFixtures>({
  externalRequests: [
    async ({context, baseURL}, use) => {
      const external: string[] = [];
      const harnessHost = new URL(baseURL).host;
      // For the whole context: the sign-in popup is a page of its own.
      await context.route('**/*', (route) => {
        const url = new URL(route.request().url());
        if (url.host === harnessHost || url.protocol === 'blob:' || url.protocol === 'data:') {
          return route.continue();
        }
        external.push(url.href);
        return route.abort();
      });
      await use(external);
      expect(external, 'requests to foreign servers').toEqual([]);
    },
    {auto: true},
  ],
  // After `externalRequests`: the route added last is asked first.
  homeserver: async ({context, externalRequests: _externalRequests}, use) => {
    const homeserver = createMockHomeserver({
      baseUrl: homeserverUrl,
      allowLoopbackHttp: true,
      // A `/sync` without news is held (long poll), but not longer than a test waits.
      syncHoldMs: 2000,
    });
    // Playwright routes do not expose the browser's abort signal. Forward a failed
    // sync to the mock so an aborted long poll stops counting as open at once.
    const syncs = new Map<
      Request,
      {controller: AbortController; settled: Promise<void>; settle: () => void}
    >();
    const onRequestFailed = (request: Request) => syncs.get(request)?.controller.abort();
    context.on('requestfailed', onRequestFailed);
    await context.route(`${homeserverUrl}/**`, async (route) => {
      const request = route.request();
      const controller = new AbortController();
      const {promise: settled, resolve} = Promise.withResolvers<void>();
      const pending = {controller, settled, settle: () => resolve()};
      const isSync = new URL(request.url()).pathname.endsWith('/_matrix/client/v3/sync');
      if (isSync) syncs.set(request, pending);
      try {
        if (isSync) {
          const replaced = [...syncs.values()].filter((candidate) => candidate !== pending);
          if (replaced.length > 0) {
            // A replacement can be emitted before Playwright delivers the old abort.
            // Wait for that cancellation, but only briefly: a genuinely running old
            // sync must still overlap and be recorded by the mock's high-water mark.
            let timer: ReturnType<typeof setTimeout> | undefined;
            await Promise.race([
              Promise.all(replaced.map((candidate) => candidate.settled)),
              new Promise<void>((resolveTimeout) => {
                timer = setTimeout(resolveTimeout, 100);
              }),
            ]);
            if (timer !== undefined) clearTimeout(timer);
          }
        }
        // `homeserver.setUnreachable(true)`: as without a network.
        if (homeserver.isUnreachable()) return route.abort('connectionfailed');
        const response = await homeserver.respond(
          {
            method: request.method(),
            url: request.url(),
            headers: request.headers(),
            body: request.postData(),
          },
          controller.signal,
        );
        if (homeserver.isUnreachable()) return route.abort('connectionfailed').catch(() => {});
        // The page may be gone by now (a held `/sync` at the end of a test).
        await route.fulfill(response).catch(() => {});
      } catch (error) {
        // The browser already cancelled this request; there is nothing to fulfil.
        if (!controller.signal.aborted) throw error;
      } finally {
        if (isSync) {
          syncs.delete(request);
          pending.settle();
        }
      }
    });
    await use(homeserver);
    context.off('requestfailed', onRequestFailed);
  },
  // After `externalRequests`: the route added last is asked first. Foreign
  // requests fall through to that rule instead of being hidden by this mock.
  directory: async ({context, baseURL, externalRequests: _externalRequests}, use) => {
    const directory = createMockUserDirectory();
    const harnessOrigin = new URL(baseURL).origin;
    await context.route('**/graph/v1.0/users*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== harnessOrigin) return route.fallback();
      const response = directory.respond({method: request.method(), url: request.url()});
      // The page may be gone while a search is being cancelled at test end.
      await route.fulfill(response).catch(() => {});
    });
    await use(directory);
  },
  // Registered after `directory`: individual space users are answered here,
  // while the collection `/graph/v1.0/users` falls through to the search mock.
  spaces: async (
    {context, baseURL, directory: _directory, externalRequests: _externalRequests},
    use,
  ) => {
    const spaces = createMockSpaceDirectory();
    const harnessOrigin = new URL(baseURL).origin;
    await context.route('**/graph/**', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== harnessOrigin || url.pathname === '/graph/v1.0/users') {
        return route.fallback();
      }
      const response = spaces.respond({method: request.method(), url: request.url()});
      await route.fulfill(response).catch(() => {});
    });
    await use(spaces);
  },
  // Depending on `spaces` registers this route after its Graph catch-all, so
  // DriveItem requests, including the rejected legacy path, are answered here
  // even when a test uses both fixtures.
  files: async (
    {context, baseURL, spaces: _spaces, externalRequests: _externalRequests},
    use,
  ) => {
    const files = createMockDriveItems();
    const harnessOrigin = new URL(baseURL).origin;
    await context.route(/\/graph\/v1(?:\.0|beta1)\/drives\/[^/]+\/items\/[^/]+/, async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== harnessOrigin) return route.fallback();
      const response = files.respond({method: request.method(), url: request.url()});
      await route.fulfill(response).catch(() => {});
    });
    await use(files);
  },
  pageErrors: [
    async ({page}, use) => {
      const errors: string[] = [];
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
      });
      page.on('pageerror', (error) => errors.push(error.message));
      await use(errors);
      errors.push(...(await page.evaluate(() => window.__harnessErrors ?? [])));
      expect(errors, 'errors of the page').toEqual([]);
    },
    {auto: true},
  ],
});

export {expect};

/** Address of the harness page with the mocked homeserver configured, plus more options. */
export const chatUrl = (options: Record<string, string> = {}) =>
  `./?${new URLSearchParams({homeserverUrl, ...options})}`;

/** Clicks "Sign in" and waits until the popup has closed itself and the chat has its rooms. */
export async function signIn(page: Page) {
  const popupOpened = page.waitForEvent('popup');
  await page.getByTestId('matrix-chat-sign-in').click();
  const popup = await popupOpened;
  if (!popup.isClosed()) await popup.waitForEvent('close');
  await expect(page.getByTestId('matrix-chat-connection')).toHaveAttribute('data-state', 'ready');
}

/**
 * The browser itself reports every request that failed in the console. Where a
 * test provokes that, these are the expected entries; they are taken off the list.
 */
export function expectOnlyFailedRequests(pageErrors: string[]) {
  for (const error of pageErrors) expect(error).toContain('Failed to load resource');
  pageErrors.length = 0;
}
