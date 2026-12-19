import {fileURLToPath} from 'node:url';
import {defineConfig} from '@opencloud-eu/extension-sdk';
import type {Plugin} from 'vite';
import {appId} from './src/app.ts';
import {thirdPartyLicenses} from './third-party-licenses.ts';

const noCrypto = fileURLToPath(new URL('./src/matrix/no-crypto.ts', import.meta.url));

/**
 * Keeps the encryption of matrix-js-sdk out of the build. The SDK loads it
 * with `import('./rust-crypto/index.js')`, which alone makes the bundler emit
 * that code and the WASM file. The app never calls it (see
 * `src/matrix/no-crypto.ts`); `scripts/check-build.mjs` checks the result.
 */
function withoutCrypto(): Plugin {
  return {
    name: 'matrix-chat:without-crypto',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source === '@matrix-org/matrix-sdk-crypto-wasm') return noCrypto;
      const fromSdk = importer?.includes('/matrix-js-sdk/') ?? false;
      if (fromSdk && /(^|\/)rust-crypto\/index\.js$/.test(source)) return noCrypto;
      return null;
    },
  };
}

export default defineConfig({
  name: appId,
  plugins: [withoutCrypto(), thirdPartyLicenses()],
  build: {
    outDir: 'dist/web',
    emptyOutDir: true,
  },
});
