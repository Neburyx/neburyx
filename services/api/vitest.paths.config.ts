import { defineConfig } from 'vitest/config';

// Sign-in and sign-out in a real browser against the real application; run by hand once per epic, never by another command or CI.
export default defineConfig({
  test: {
    include: ['src/**/*.paths.test.ts'],
    fileParallelism: false,
    testTimeout: 180_000,
    hookTimeout: 600_000,
  },
});
