import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // the suites of the pinned libraries run in their own job through test:kit-contracts
    exclude: [...configDefaults.exclude, 'contracts/**'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
