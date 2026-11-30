import { cpus } from 'node:os';
import { expect, test, type Page } from '@playwright/test';
import { profileFrom } from '../src/profile.ts';
import { shortfalls, TABLE_RESPONSE_LIMIT_MS, TABLE_SCROLL_THRESHOLD, type MeasuredRun } from '../src/rates.ts';

const PROFILE = profileFrom(process.env);
const THRESHOLD = TABLE_SCROLL_THRESHOLD[PROFILE];
// how long the runner waits for the captions before it measures with what is painted: its job has a limit of its own, and its figures are recorded, not held
const RUNNER_CAPTION_WAIT_MS = 180_000;
const REFRESH_MS = 1000 / 60;
const FIXTURE_ENTITIES = 120;
const SCROLL_FRAMES = 240;
const SCROLL_STEP = 90;

test.setTimeout(600_000);

const QUIET_MS = 3000;

/** The canvas encodes one picture for each caption, a few in each frame, long after the entities are drawn. A measurement taken before it ends is of that work, so the encodings are counted from the first load on. */
async function countEncodings(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const counted = window as unknown as { encodings: number };
    counted.encodings = 0;
    const encode = HTMLCanvasElement.prototype.toDataURL;
    HTMLCanvasElement.prototype.toDataURL = function (...args) {
      counted.encodings += 1;
      return encode.apply(this, args);
    };
  });
}

/** Waits until no picture was encoded for a while, or the wait is over, and gives the number encoded. */
async function captionsPainted(page: Page, longest: number): Promise<number> {
  const count = (): Promise<number> => page.evaluate(() => (window as unknown as { encodings: number }).encodings);
  const end = Date.now() + longest;
  let before = await count();
  while (Date.now() < end) {
    await page.waitForTimeout(QUIET_MS);
    const now = await count();
    if (now === before) return now;
    before = now;
  }
  return before;
}

async function openLargeTable(page: Page, rows: number, ownValues = false): Promise<void> {
  await countEncodings(page);
  await page.goto(`/dev/fixture?rows=${rows - FIXTURE_ENTITIES}${ownValues ? '&values=own' : ''}`);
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

async function chooseCompact(page: Page): Promise<void> {
  await page.getByRole('group', { name: 'Tools' }).getByRole('button', { name: 'Table columns' }).click();
  await page.getByRole('dialog', { name: 'Columns' }).getByText('Compact', { exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('region', { name: 'Table' }).getByRole('grid')).toHaveAttribute('data-density', 'compact');
}

const showCanvas = (page: Page, shown: boolean): Promise<void> => page.locator('.canvas-region').evaluate((element, show) => { element.style.display = show ? '' : 'none'; }, shown);

/**
 * Scrolls a table of `rows` rows at 4x CPU throttle, once every caption is painted. The captions are painted with the canvas off the page, where each costs no redraw of the graph.
 * `alone` leaves it off, so the figure is the table's own cost; `in the app` puts it back first.
 */
async function measured(page: Page, rows: number, canvas: 'alone' | 'in the app', selection: 'none' | 'all' = 'none', density: 'comfortable' | 'compact' = 'comfortable'): Promise<MeasuredRun> {
  await openLargeTable(page, rows);
  if (selection === 'all') {
    await page.getByRole('region', { name: 'Table' }).locator('[role="row"][data-row="0"]').focus();
    await page.keyboard.press('ControlOrMeta+a');
    await expect(page.locator('.table-synced')).toHaveText(`${rows.toLocaleString('en-US')} selected`);
  }
  if (density === 'compact') await chooseCompact(page);
  await showCanvas(page, false);
  const captions = await captionsPainted(page, PROFILE === 'laptop' ? test.info().timeout : RUNNER_CAPTION_WAIT_MS);
  if (PROFILE === 'laptop') expect(captions, 'a caption for each entity').toBeGreaterThanOrEqual(rows);
  if (canvas === 'in the app') await showCanvas(page, true);
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await page.waitForTimeout(1000);
  const run = await scrolled(page);
  process.stdout.write(`benchmark table ${JSON.stringify({ rows, canvas, selection, density, ...run, captions, cpu: cpus()[0]?.model ?? 'unknown', threshold: THRESHOLD ?? 'none: recorded' })}\n`);
  return run;
}

test('scrolling a table of 5,000 rows with the canvas shown holds the frame rate threshold where one is set', async ({ page }) => {
  const run = await measured(page, 5000, 'in the app');
  expect(run.medianFps).toBeGreaterThan(0);
  if (THRESHOLD !== undefined) expect(shortfalls([run], THRESHOLD), `the scroll fell below ${JSON.stringify(THRESHOLD)}: ${JSON.stringify(run)}`).toEqual([]);
});

test('scrolling 5,000 selected rows with the canvas shown holds the same threshold where one is set', async ({ page }) => {
  const run = await measured(page, 5000, 'in the app', 'all');
  expect(run.medianFps).toBeGreaterThan(0);
  if (THRESHOLD !== undefined) expect(shortfalls([run], THRESHOLD), `the scroll fell below ${JSON.stringify(THRESHOLD)}: ${JSON.stringify(run)}`).toEqual([]);
});

// recorded, not gates: they show where the page and the table bend
for (const [rows, canvas] of [[5000, 'alone'], [20_000, 'alone'], [20_000, 'in the app']] as const) {
  test(`records the scroll of a table of ${rows} rows, ${canvas}`, async ({ page }) => {
    test.skip(rows > 5000 && PROFILE === 'runner', 'one measurement on the laptop is enough, and the runner has no time for it');
    const run = await measured(page, rows, canvas);
    expect(run.medianFps).toBeGreaterThan(0);
  });
}

test('records the scroll of a table of 5,000 rows in Compact, in the app', async ({ page }) => {
  const run = await measured(page, 5000, 'in the app', 'none', 'compact');
  expect(run.medianFps).toBeGreaterThan(0);
});

/** Each step from the loaded order: ascending, descending, then another column, so every step reorders the rows. */
const SORT_STEPS = [
  ['Entity', 'ascending'],
  ['Entity', 'descending'],
  ['Type', 'ascending'],
  ['Last observed', 'ascending'],
] as const;

/** Presses a heading's sort button and gives the time from the press to the next frame after the heading carries the new direction, which the rows are drawn in. */
async function timedSort(page: Page, column: string, direction: 'ascending' | 'descending'): Promise<number> {
  return page
    .getByRole('region', { name: 'Table' })
    .getByRole('columnheader', { name: new RegExp(`^${column}`) })
    .evaluate(
      (cell, wanted) =>
        new Promise<number>((resolve) => {
          const start = performance.now();
          cell.querySelector<HTMLElement>('.table-sort')?.click();
          const check = (): void => {
            if (cell.getAttribute('aria-sort') === wanted) requestAnimationFrame(() => resolve(performance.now() - start));
            else requestAnimationFrame(check);
          };
          check();
        }),
      direction,
    );
}

test('sorts a table of 5,000 rows with the canvas shown within the limit where one is set', async ({ page }) => {
  await openLargeTable(page, 5000);
  const captions = await captionsPainted(page, PROFILE === 'laptop' ? test.info().timeout : RUNNER_CAPTION_WAIT_MS);
  const limit = TABLE_RESPONSE_LIMIT_MS[PROFILE];
  const times: number[] = [];
  for (const [column, direction] of SORT_STEPS) times.push(await timedSort(page, column, direction));
  // the same changes at the frame-rate figures' 4x throttle, recorded and not held
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const throttled: number[] = [];
  for (const [column, direction] of SORT_STEPS) throttled.push(await timedSort(page, column, direction));
  process.stdout.write(`benchmark table sort ${JSON.stringify({ rows: 5000, times, throttled, captions, cpu: cpus()[0]?.model ?? 'unknown', limit: limit ?? 'none: recorded' })}\n`);
  if (limit !== undefined) for (const time of times) expect(time, `a sort took ${time} ms`).toBeLessThanOrEqual(limit);
});

/** Types into **Search rows** and gives the time from the keystroke to the next frame after the count reads the new figure, which the rows are drawn in. */
async function timedSearch(page: Page, text: string): Promise<number> {
  return page
    .getByRole('region', { name: 'Table' })
    .getByRole('textbox', { name: 'Search rows' })
    .evaluate(
      (field, typed) =>
        new Promise<number>((resolve) => {
          const input = field as HTMLInputElement;
          const count = (): string => document.querySelector('.table-count')?.textContent ?? '';
          const before = count();
          const start = performance.now();
          // the value is set as a keystroke sets it, so React reads the change
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, typed);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          const check = (): void => {
            if (count() !== before) requestAnimationFrame(() => resolve(performance.now() - start));
            else requestAnimationFrame(check);
          };
          check();
        }),
      text,
    );
}

/** Presses a heading's funnel and gives the time to the next frame after its values list is drawn, then the time to draw the list scrolled to its end. */
async function timedValues(page: Page, column: string): Promise<{ readonly open: number; readonly scrolled: number; readonly choices: number }> {
  const heading = page.getByRole('region', { name: 'Table' }).getByRole('columnheader', { name: new RegExp(`^${column}`) });
  // a funnel under the pinned last column cannot be pressed, and its popover closes, so the column is brought into view first
  await heading.evaluate((cell) => cell.scrollIntoView({ block: 'nearest', inline: 'center' }));
  return heading
    .evaluate(
      (cell) =>
        new Promise<{ open: number; scrolled: number; choices: number }>((resolve) => {
          const start = performance.now();
          cell.querySelector<HTMLElement>('.table-funnel')?.click();
          const list = (): HTMLElement | null => document.querySelector<HTMLElement>('.table-filter-values');
          const opened = (): void => {
            const box = list();
            if (box === null || box.querySelector('.table-filter-value') === null) {
              requestAnimationFrame(opened);
              return;
            }
            requestAnimationFrame(() => {
              const open = performance.now() - start;
              const choices = Math.round((box.querySelector<HTMLElement>('.table-filter-list')?.offsetHeight ?? 0) / 30);
              const from = performance.now();
              box.scrollTop = box.scrollHeight;
              box.dispatchEvent(new Event('scroll'));
              requestAnimationFrame(() => requestAnimationFrame(() => resolve({ open, scrolled: performance.now() - from, choices })));
            });
          };
          opened();
        }),
    );
}

test('narrows a table of 5,000 rows by the search and a values filter of 5,000 values with the canvas shown within the limit where one is set', async ({ page }) => {
  // 5,000 copies of the first type's entities, each with a value of its own in the first property the type lists past its state
  await openLargeTable(page, 5000 + FIXTURE_ENTITIES, true);
  const captions = await captionsPainted(page, PROFILE === 'laptop' ? test.info().timeout : RUNNER_CAPTION_WAIT_MS);
  const limit = TABLE_RESPONSE_LIMIT_MS[PROFILE];
  const menu = page.getByRole('group', { name: 'Tools' }).getByRole('button', { name: 'Table columns' });
  await menu.click();
  const property = page.getByRole('dialog', { name: 'Columns' }).locator('.table-columns-properties').getByRole('checkbox').first();
  const column = (await property.evaluate((box) => box.closest('li')?.querySelector('.table-columns-label')?.textContent ?? '')).trim();
  await property.check();
  await page.keyboard.press('Escape');
  const searches = [await timedSearch(page, 'fixture-00'), await timedSearch(page, 'fixture-001'), await timedSearch(page, '')];
  const values = await timedValues(page, column);
  // the popover is closed before the next opening is timed, so that one draws its own list
  await page.locator('.table-filter').getByRole('button', { name: 'Clear' }).focus();
  await page.keyboard.press('Escape');
  await expect(page.locator('.table-filter')).toHaveCount(0);
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const throttled = { searches: [await timedSearch(page, 'fixture-00'), await timedSearch(page, '')], values: await timedValues(page, column) };
  process.stdout.write(`benchmark table filters ${JSON.stringify({ rows: 5000 + FIXTURE_ENTITIES, searches, values, throttled, captions, cpu: cpus()[0]?.model ?? 'unknown', limit: limit ?? 'none: recorded' })}\n`);
  expect(values.choices).toBeGreaterThanOrEqual(5000);
  expect(throttled.values.choices).toBeGreaterThanOrEqual(5000);
  if (limit !== undefined) {
    for (const time of searches) expect(time, `a search took ${time} ms`).toBeLessThanOrEqual(limit);
    expect(values.open, `the values list took ${values.open} ms to open`).toBeLessThanOrEqual(limit);
    expect(values.scrolled, `the values list took ${values.scrolled} ms to scroll`).toBeLessThanOrEqual(limit);
  }
});

/** Chooses an option of **Group by** and gives the time from the choice to the next frame after the table carries the new grouping, which its lines are drawn in. */
async function timedGrouping(page: Page, option: RegExp): Promise<number> {
  await page.getByRole('region', { name: 'Table' }).getByRole('button', { name: /^Group by: / }).click();
  return page
    .getByRole('menu', { name: 'Group by' })
    .getByRole('menuitemradio', { name: option })
    .evaluate(
      (item) =>
        new Promise<number>((resolve) => {
          const grid = document.querySelector('.table-drawer [aria-rowcount]');
          const shape = (): string => `${grid?.getAttribute('role') ?? ''} ${grid?.getAttribute('aria-rowcount') ?? ''}`;
          const before = shape();
          const start = performance.now();
          (item as HTMLElement).click();
          const check = (): void => {
            if (shape() !== before) requestAnimationFrame(() => resolve(performance.now() - start));
            else requestAnimationFrame(check);
          };
          check();
        }),
    );
}

test('groups a table of 5,000 rows with the canvas shown within the limit where one is set, a group for each row too, and records the scroll while grouped', async ({ page }) => {
  // 5,000 copies of the first type's entities, each with a value of its own in the first property the type lists past its state: the worst case, a group for each row
  await openLargeTable(page, 5000 + FIXTURE_ENTITIES, true);
  const captions = await captionsPainted(page, PROFILE === 'laptop' ? test.info().timeout : RUNNER_CAPTION_WAIT_MS);
  const limit = TABLE_RESPONSE_LIMIT_MS[PROFILE];
  // the first property the menu offers is the one each copy holds a value of its own in
  await page.getByRole('region', { name: 'Table' }).getByRole('button', { name: /^Group by: / }).click();
  const property = (await page.getByRole('menu', { name: 'Group by' }).getByRole('menuitemradio').nth(2).textContent()) ?? '';
  await page.keyboard.press('Escape');
  const ownProperty = new RegExp(`^${property.replace(/[()]/g, '\\$&')}`);
  const times = { type: await timedGrouping(page, /^Type/), none: await timedGrouping(page, /^None/), own: await timedGrouping(page, ownProperty) };
  const lines = Number(await page.locator('.table-drawer [role="treegrid"]').getAttribute('aria-rowcount')) - 1;
  await timedGrouping(page, /^Type/);
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const throttled = { none: await timedGrouping(page, /^None/), type: await timedGrouping(page, /^Type/) };
  await page.waitForTimeout(1000);
  const scroll = await scrolled(page);
  process.stdout.write(`benchmark table groups ${JSON.stringify({ rows: 5000 + FIXTURE_ENTITIES, times, lines, throttled, scroll, captions, cpu: cpus()[0]?.model ?? 'unknown', limit: limit ?? 'none: recorded' })}\n`);
  expect(lines).toBeGreaterThanOrEqual(10_000);
  expect(scroll.medianFps).toBeGreaterThan(0);
  if (limit !== undefined) for (const [step, time] of Object.entries(times)) expect(time, `grouping by ${step} took ${time} ms`).toBeLessThanOrEqual(limit);
});
