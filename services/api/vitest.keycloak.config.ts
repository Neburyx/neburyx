import { defineConfig } from 'vitest/config';

// Single sign-on against a real identity provider in a container of its own; run by hand once per epic, never by another command or CI.
export default defineConfig({
  test: {
    include: ['src/**/*.keycloak.test.ts'],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 600_000,
  },
});
