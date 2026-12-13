import { defineConfig } from '@playwright/test';
import { AGENT_IMAGE, BENCHMARK, NARROW, ONLY_1280, patternOf, WIDE, WIDTH_DEPENDENT } from './src/widths.ts';

const UX_PORT = 4173;
const PRODUCTION_PORT = 4174;
const TWO_SOURCES_PORT = 4175;
const INSURANCE_PORT = 4176;
const serve = (folder: string, port: number, mode = '') => ({
  command: `node src/serve.ts ${folder} ${port} ${mode}`.trim(),
  url: `http://127.0.0.1:${port}/healthz`,
  // a server already on the port could be another checkout's build, so the run owns its servers and fails when the port is taken
  reuseExistingServer: false,
  timeout: 30_000,
});

/** The browser: the one Playwright installs, or an installed Chrome when `NEBURYX_UX_CHROME` names it. */
const chrome = process.env['NEBURYX_UX_CHROME'];

/** The address of a running image of the product: given, the agent-image project checks it in its own folder and no local server starts; absent, the project does not exist. */
const image = process.env['NEBURYX_UX_IMAGE_URL'];

/** Set where the identity specs run by another command (`pnpm test:identity`), so CI runs each spec once. */
const elsewhere = process.env['NBX_UX_WITHOUT_IDENTITY'] === '1' ? [/[/\\]identity-[^/\\]*\.spec\.ts$/] : [];

export default defineConfig({
  testDir: 'tests',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: process.env['CI'] === undefined ? 'list' : [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: `http://127.0.0.1:${UX_PORT}`,
    trace: 'retain-on-failure',
    launchOptions: chrome === undefined ? {} : { executablePath: chrome },
  },
  // with an image address only the check of that image runs, so a run never mixes the live check with the specs that need the local servers
  projects:
    image === undefined
      ? [
          // every spec at the wide size, except the benchmarks and the specs made for the narrow one; the lists are in src/widths.ts
          { name: WIDE, testIgnore: [/benchmark/, ...ONLY_1280.map(patternOf), ...elsewhere], use: { viewport: { width: 1440, height: 900 } } },
          { name: NARROW, testMatch: [...WIDTH_DEPENDENT, ...ONLY_1280].map(patternOf), testIgnore: elsewhere, use: { viewport: { width: 1280, height: 720 } } },
          // alone and last, so nothing else runs while a measurement is taken
          { name: BENCHMARK, testMatch: /benchmark/, dependencies: [WIDE, NARROW], use: { viewport: { width: 1280, height: 720 } } },
        ]
      : [{ name: AGENT_IMAGE, testDir: 'image-tests', timeout: 300_000, use: { baseURL: image, viewport: { width: 1440, height: 900 } } }],
  webServer: image !== undefined ? [] : [serve('../../apps/web/dist-ux', UX_PORT), serve('../../apps/web/dist', PRODUCTION_PORT), serve('../../apps/web/dist-ux', TWO_SOURCES_PORT, 'two-sources'), serve('../../apps/web/dist-ux', INSURANCE_PORT, 'insurance')],
});
