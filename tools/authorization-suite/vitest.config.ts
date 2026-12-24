import { defineConfig } from 'vitest/config';

// The runner's tests start test runs of their own, so each is given time.
export default defineConfig({ test: { environment: 'node', testTimeout: 60_000 } });
