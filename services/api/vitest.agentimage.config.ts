import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.agentimage.test.ts'],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 3_600_000,
  },
});
