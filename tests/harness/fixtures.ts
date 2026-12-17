import {test as base, expect} from '@playwright/test';
import {createMockHomeserver, type MockHomeserver} from '../mocks/homeserver';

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
    const homeserver = createMockHomeserver({baseUrl: homeserverUrl, allowLoopbackHttp: true});
    await context.route(`${homeserverUrl}/**`, (route) => {
      const request = route.request();
      const response = homeserver.handle({
        method: request.method(),
        url: request.url(),
        headers: request.headers(),
        body: request.postData(),
      });
      return route.fulfill(response);
    });
    await use(homeserver);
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
