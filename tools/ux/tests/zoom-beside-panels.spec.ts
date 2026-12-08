import { expect, test, type Locator, type Page } from '@playwright/test';
import { boxOf, type Box } from './support/regions.ts';
import { canvasOf, openWithDraft } from './support/workspace.ts';

const EDGE = 16;
const RAISED = 60;
const SIDE_BY_SIDE = 8;
const STATUS = { ask: { available: true }, summary: { available: true }, assistant: { available: true, messageWords: 1000, model: 'claude-sonnet-5-5' }, agent: { available: true } };

const header = (page: Page) => page.getByRole('banner', { name: 'Investigation' });
const region = (page: Page) => page.locator('.canvas-region');
const zoom = (page: Page) => page.locator('.region-zoom-controls');
const toggles = (page: Page) => page.locator('.region-toggles');

const overlaps = (a: Box, b: Box): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

async function open(page: Page): Promise<void> {
  await page.context().route(
    (url) => url.pathname === '/v1/ai/status',
    (route) => route.fulfill({ json: STATUS }),
  );
  await page.context().route(
    (url) => /^\/v1\/assistant\/investigations\/[^/]+\/thread$/.test(url.pathname),
    (route) => route.fulfill({ json: { turns: [], earlierTurns: 0, previousThreadClearedAt: null } }),
  );
  await openWithDraft(page, ['AC-1', 'AC-2', 'AC-3'], (index) => ({ x: -index * 220, y: index * 110 }));
  await page.reload();
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '3');
}

/** The zoom controls are whole inside the canvas and cover none of the named boxes. */
async function expectClear(page: Page, named: Readonly<Record<string, Locator>>): Promise<void> {
  const own = await boxOf(zoom(page));
  const canvas = await boxOf(region(page));
  expect(own.x, 'zoom controls inside the canvas on the left').toBeGreaterThanOrEqual(canvas.x);
  expect(own.x + own.width, 'zoom controls inside the canvas on the right').toBeLessThanOrEqual(canvas.x + canvas.width + 0.5);
  for (const [name, other] of Object.entries(named)) expect(overlaps(own, await boxOf(other)), `zoom controls over ${name}`).toBe(false);
}

/** Where the zoom controls must stand once `panel` is open: 16 px left of it when it reaches down over their corner, in the corner when it ends above it; on the bottom line either way. */
async function expectPlacedBeside(page: Page, panel: Locator, home: Box): Promise<boolean> {
  const canvas = await boxOf(region(page));
  const reaches = async (): Promise<boolean> => {
    const box = await boxOf(panel);
    return box.y + box.height > home.y && box.x < home.x + home.width;
  };
  const wanted = async (): Promise<number> => ((await reaches()) ? (await boxOf(panel)).x - EDGE : home.x + home.width);
  await expect.poll(async () => (await boxOf(zoom(page))).x + home.width - (await wanted())).toBeCloseTo(0, 0);
  const after = await boxOf(zoom(page));
  expect(after.y + after.height, 'on the bottom line, 16 px above the canvas edge').toBeCloseTo(canvas.y + canvas.height - EDGE, 0);
  await expectClear(page, { panel, toggles: toggles(page) });
  return reaches();
}

const RIGHT_PANELS: ReadonlyArray<{ readonly button: string; readonly panel: (page: Page) => Locator }> = [
  { button: 'Assistant', panel: (page) => page.locator('.floating-panel:has(.assistant-panel)') },
  { button: 'Look for me', panel: (page) => page.locator('.floating-panel', { has: page.getByRole('region', { name: 'Look for me' }) }) },
];

test.describe('the zoom controls beside an open right-hand panel, with the table closed', () => {
  for (const { button, panel } of RIGHT_PANELS) {
    test(`stand 16 px left of ${button}, which reaches down over their corner, clear of it and of the toggles, and go back when it closes`, async ({ page }) => {
      await open(page);
      const home = await boxOf(zoom(page));
      const canvas = await boxOf(region(page));
      expect(home.x + home.width, 'with no panel, 16 px in from the right edge').toBeCloseTo(canvas.x + canvas.width - EDGE, 0);
      await header(page).getByRole('button', { name: button, exact: true }).click();
      await expect(panel(page)).toBeVisible();
      expect(await expectPlacedBeside(page, panel(page), home), `${button} reaches down over the corner`).toBe(true);
      await panel(page).getByRole('button', { name: 'Close', exact: true }).click();
      await expect(panel(page)).toHaveCount(0);
      await expect.poll(async () => (await boxOf(zoom(page))).x).toBeCloseTo(home.x, 0);
    });
  }

  test('stay in their corner beside Ask, which ends above them, and stand clear of the Legend, which ends above them at 1440 and reaches down over them at 1280', async ({ page }) => {
    await open(page);
    const home = await boxOf(zoom(page));
    await header(page).getByRole('button', { name: 'Ask', exact: true }).click();
    const ask = page.locator('.floating-panel:has(.ask-panel)');
    await expect(ask).toBeVisible();
    expect(await expectPlacedBeside(page, ask, home), 'Ask ends above the zoom controls').toBe(false);
    expect((await boxOf(zoom(page))).x, 'still in the corner').toBeCloseTo(home.x, 0);
    await ask.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(ask).toHaveCount(0);
    await page.getByRole('button', { name: 'Legend', exact: true }).click();
    const legend = page.getByRole('complementary', { name: 'Legend' });
    await expect(legend).toBeVisible();
    expect(await expectPlacedBeside(page, legend, home), 'the Legend reaches down over the zoom controls only at 1280').toBe(page.viewportSize()?.width === 1280);
  });

  test('stand clear of the inspector, whichever it does: in their corner while it ends above them, beside it when it reaches down over them', async ({ page }) => {
    await open(page);
    const home = await boxOf(zoom(page));
    await canvasOf(page).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    const inspector = page.locator('.floating-panel', { has: page.getByRole('tab', { name: 'Overview' }) });
    await expect(inspector).toBeVisible();
    await expectPlacedBeside(page, inspector, home);
  });

  test('rise above the toggles when a left panel and a right panel leave the two no room on one line (at 1280; at 1440 they keep the bottom line), and come down when the left panel closes', async ({
    page,
  }) => {
    await open(page);
    await header(page).getByRole('button', { name: 'Assistant', exact: true }).click();
    const assistant = page.locator('.floating-panel:has(.assistant-panel)');
    await expect(assistant).toBeVisible();
    await page.getByRole('button', { name: 'Filters', exact: true }).click();
    const filters = page.locator('.floating-panel', { has: page.getByRole('heading', { name: 'Filters', exact: true }) });
    await expect(filters).toBeVisible();
    const canvas = await boxOf(region(page));
    await expect.poll(async () => (await boxOf(zoom(page))).x + (await boxOf(zoom(page))).width).toBeCloseTo((await boxOf(assistant)).x - EDGE, 0);
    const own = await boxOf(zoom(page));
    const line = await boxOf(toggles(page));
    const crowded = own.x < line.x + line.width + SIDE_BY_SIDE && line.x < own.x + own.width;
    if (crowded) expect(own.y + own.height, 'raised above the toggles').toBeCloseTo(canvas.y + canvas.height - RAISED, 0);
    else expect(own.y + own.height, 'on the bottom line').toBeCloseTo(canvas.y + canvas.height - EDGE, 0);
    await expectClear(page, { Assistant: assistant, Filters: filters, toggles: toggles(page) });
    expect(crowded, 'no room on one line at 1280, room at 1440').toBe(page.viewportSize()?.width === 1280);
    await page.getByRole('button', { name: 'Filters', exact: true }).click();
    await expect(filters).toHaveCount(0);
    await expect.poll(async () => (await boxOf(zoom(page))).y + own.height).toBeCloseTo(canvas.y + canvas.height - EDGE, 0);
  });
});
