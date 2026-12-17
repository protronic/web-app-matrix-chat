import {defineConfig} from '@opencloud-eu/extension-sdk';
import {appId} from './src/app.ts';

export default defineConfig({
  name: appId,
  build: {
    outDir: 'dist/web',
    emptyOutDir: true,
  },
});
