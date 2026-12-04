import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/testing/benchmark/existing-database.benchmark.test.ts'],
    fileParallelism: false,
    testTimeout: 1_800_000,
  },
});
