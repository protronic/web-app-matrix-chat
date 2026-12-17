import {test as base, expect} from '@playwright/test';

type HarnessFixtures = {
  /** Requests to other hosts than the harness; they are blocked like the CSP of OpenCloud would. */
  externalRequests: string[];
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
    async ({page, baseURL}, use) => {
      const external: string[] = [];
      const harnessHost = new URL(baseURL).host;
      await page.route('**/*', (route) => {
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
