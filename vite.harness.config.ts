import {fileURLToPath} from 'node:url';
import vue from '@vitejs/plugin-vue';
import {defineConfig} from 'vite';

/** Port of the harness dev server; playwright.config.ts starts it there. */
export const harnessPort = 5325;

// Dev-only config for tests/harness: serves a page that mounts the views of
// the app in a mocked runtime, without OpenCloud and without Module Federation.
export default defineConfig({
  root: 'tests/harness',
  // The static files of the app, among them the return page of the sign-in.
  publicDir: fileURLToPath(new URL('public', import.meta.url)),
  plugins: [vue()],
  // Known from the start: finding the SDK only at its dynamic import would make
  // the dev server reload the page in the middle of a test.
  optimizeDeps: {
    include: ['matrix-js-sdk/lib/matrix.js', 'matrix-js-sdk/lib/logger.js'],
  },
  server: {
    host: '127.0.0.1',
    port: harnessPort,
    strictPort: true,
    // The harness imports src/ and l10n/ from the repository root.
    fs: {
      allow: [fileURLToPath(new URL('.', import.meta.url))],
    },
  },
});
