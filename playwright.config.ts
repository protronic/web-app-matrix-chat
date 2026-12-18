import {defineConfig} from '@playwright/test';
import {harnessPort} from './vite.harness.config';

const baseURL = `http://127.0.0.1:${harnessPort}/`;

// Browser test of the views in the harness (tests/harness). Chromium is not
// downloaded by Playwright: HARNESS_CHROMIUM names the binary to use.
export default defineConfig({
  testDir: 'tests/harness',
  outputDir: 'tests/harness/results',
  forbidOnly: !!process.env.CI,
  reporter: 'list',
  use: {
    baseURL,
    browserName: 'chromium',
    launchOptions: {
      executablePath: process.env.HARNESS_CHROMIUM,
    },
    viewport: {width: 1280, height: 900},
  },
  webServer: {
    command: 'pnpm run harness',
    url: baseURL,
    reuseExistingServer: !process.env.CI,
  },
});
