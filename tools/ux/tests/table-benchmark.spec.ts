import { cpus } from 'node:os';
import { expect, test, type Page } from '@playwright/test';
import { profileFrom } from '../src/profile.ts';
import { PHYSICS_DRAG_THRESHOLD, shortfalls, type MeasuredRun } from '../src/rates.ts';

// the table's target is the renderer decision's laptop figures (a hypothesis until measured on more machines); on the runner it is held to the one measured floor there is, the physics drag's
const THRESHOLD = PHYSICS_DRAG_THRESHOLD[profileFrom(process.env)];
const REFRESH_MS = 1000 / 60;
const FIXTURE_ENTITIES = 120;
const SCROLL_FRAMES = 240;
const SCROLL_STEP = 90;

test.setTimeout(600_000);

async function openLargeTable(page: Page, rows: number): Promise<void> {
  await page.goto(`/dev/fixture?rows=${rows - FIXTURE_ENTITIES}`);
  await page.getByRole('button', { name: /^banking-demo/ }).first().click();
  await page.getByRole('button', { name: 'Load for the table' }).click();
  await page.getByRole('link', { name: 'Open Explore' }).click();
  await page.locator('.table-toggle').click({ timeout: 300_000 });
  await expect(page.getByRole('region', { name: 'Table' }).getByRole('grid')).toHaveAttribute('aria-rowcount', String(rows + 1));
}

/** Scrolls the table by a step each frame, as a fast wheel does, and gives the length of each frame. */
async function scrolled(page: Page): Promise<MeasuredRun & { readonly frames: number }> {
  const lengths = await page.locator('.table-body').evaluate(
    (element, { count, step }) =>
      new Promise<number[]>((resolve) => {
        const frames: number[] = [];
        let last: number | undefined;
        const tick = (now: number): void => {
          if (last !== undefined) frames.push(now - last);
          last = now;
          if (frames.length >= count) return resolve(frames);
          element.scrollTop += step;
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    { count: SCROLL_FRAMES, step: SCROLL_STEP },
  );
  // a frame lasts a whole number of 60 Hz refreshes, so its length is counted in refreshes
  const refreshes = lengths.map((frame) => Math.max(1, Math.round(frame / REFRESH_MS))).sort((a, b) => a - b);
  const at = (share: number): number => refreshes[Math.floor(share * (refreshes.length - 1))] ?? 60;
  return { frames: lengths.length, medianFps: 60 / at(0.5), p5Fps: 60 / at(0.95) };
}

/**
 * Scrolls a table of `rows` rows at 4x CPU throttle. `alone` takes the canvas off the page first, so the figure is the table's own cost: with thousands of entities loaded the canvas
 * redraws each of them every frame, also with the table closed, which is far outside the size the canvas is made for. The figure with the canvas shown is recorded beside it.
 */
async function measured(page: Page, rows: number, canvas: 'alone' | 'in the app'): Promise<MeasuredRun> {
  await openLargeTable(page, rows);
  if (canvas === 'alone') await page.locator('.canvas-region').evaluate((element) => { element.style.display = 'none'; });
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await page.waitForTimeout(1000);
  const run = await scrolled(page);
  process.stdout.write(`benchmark table ${JSON.stringify({ rows, canvas, ...run, cpu: cpus()[0]?.model ?? 'unknown', threshold: THRESHOLD })}\n`);
  return run;
}

test('scrolling a table of 5,000 rows holds the frame rate threshold, by the table’s own cost', async ({ page }) => {
  const run = await measured(page, 5000, 'alone');
  expect(shortfalls([run], THRESHOLD), `the scroll fell below ${JSON.stringify(THRESHOLD)}: ${JSON.stringify(run)}`).toEqual([]);
});

// recorded, not gates: they show where the page and the table bend
for (const [rows, canvas] of [[5000, 'in the app'], [20_000, 'alone'], [20_000, 'in the app']] as const) {
  test(`records the scroll of a table of ${rows} rows, ${canvas}`, async ({ page }) => {
    const run = await measured(page, rows, canvas);
    expect(run.medianFps).toBeGreaterThan(0);
  });
}
