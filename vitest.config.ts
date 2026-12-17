import {defineConfig} from 'vitest/config';

// Unit tests cover logic that does not need Vue or a DOM and run in plain
// Node. The views are covered by the browser test in tests/harness instead.
export default defineConfig({
  test: {
    include: ['tests/unit/**/*.spec.ts'],
    environment: 'node',
    clearMocks: true,
  },
});
