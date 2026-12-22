import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: 'test/build.ts',
    setupFiles: 'test/config-home.ts',
    hookTimeout: 60_000,
  },
});
