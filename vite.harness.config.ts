import {createReadStream, existsSync} from 'node:fs';
import {basename, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import vue from '@vitejs/plugin-vue';
import {defineConfig, type Plugin} from 'vite';

/** Port of the harness dev server; playwright.config.ts starts it there. */
export const harnessPort = 5325;

/**
 * Serves the icons of the design system under `/icons/`, as OpenCloud Web does
 * for the app: the components load them by name at run time.
 */
function designSystemIcons(): Plugin {
  const icons = fileURLToPath(
    new URL('node_modules/@opencloud-eu/design-system/dist/icons', import.meta.url),
  );
  return {
    name: 'harness:design-system-icons',
    configureServer(server) {
      server.middlewares.use('/icons', (request, response, next) => {
        const name = basename(decodeURIComponent((request.url ?? '').split('?')[0]));
        const file = join(icons, name);
        if (!name.endsWith('.svg') || !existsSync(file)) return next();
        response.setHeader('Content-Type', 'image/svg+xml');
        createReadStream(file).pipe(response);
      });
    },
  };
}

// Dev-only config for tests/harness: serves a page that mounts the views of
// the app in a mocked runtime, without OpenCloud and without Module Federation.
export default defineConfig({
  root: 'tests/harness',
  // The static files of the app, among them the return page of the sign-in.
  publicDir: fileURLToPath(new URL('public', import.meta.url)),
  plugins: [vue(), tailwindcss(), designSystemIcons()],
  // Known from the start: finding the SDK only at its dynamic import would make
  // the dev server reload the page in the middle of a test.
  optimizeDeps: {
    include: [
      'matrix-js-sdk/lib/matrix.js',
      'matrix-js-sdk/lib/logger.js',
      '@opencloud-eu/design-system',
      'vue-router',
    ],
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
