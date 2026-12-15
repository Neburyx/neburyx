import { configDefaults, defineConfig } from 'vitest/config';

// Every identity test of the application, unit and Postgres ones together, one file at a time as the integration tests run.
export default defineConfig({
  test: {
    include: ['src/identity/**/*.test.ts'],
    // the kinds that need more than this command starts, and have jobs or commands of their own
    exclude: [...configDefaults.exclude, '**/*.neo4j.test.ts', '**/*.image.test.ts', '**/*.agentimage.test.ts', '**/*.compose.test.ts', '**/*.benchmark.test.ts', '**/*.render.test.ts', '**/*.keycloak.test.ts', '**/*.paths.test.ts'],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 240_000,
  },
});
