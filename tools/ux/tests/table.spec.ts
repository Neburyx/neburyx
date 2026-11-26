import { expect, test, type Locator, type Page } from '@playwright/test';
import { boxOf, expectBox, styleOf, type Box } from './support/regions.ts';
import { canvasOf, openSample, tabTo } from './support/workspace.ts';

const RAIL = 56;
const HEADER = 48;
const EDGE = 16;
const DRAWER_LEAST = 173;

function size(page: Page): { readonly width: number; readonly height: number } {
  const viewport = page.viewportSize();
  if (viewport === null) throw new Error('NO_VIEWPORT');
  return viewport;
}

const toggle = (page: Page): Locator => page.locator('.table-toggle');
const drawer = (page: Page): Locator => page.getByRole('region', { name: 'Table' });
const dataRows = (page: Page): Locator => drawer(page).locator('[role="row"][data-row]');

async function openTable(page: Page, query = '?dock=none'): Promise<void> {
  await openSample(page, query);
  await toggle(page).click();
  await expect(drawer(page)).toBeVisible();
}

const overlaps = (a: Box, b: Box): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** None of the named boxes covers another. */
async function expectApart(page: Page, named: Readonly<Record<string, Locator>>): Promise<void> {
  const boxes = await Promise.all(Object.entries(named).map(async ([name, region]) => [name, await boxOf(region)] as const));
  for (const [at, [name, box]] of boxes.entries()) {
    for (const [other, otherBox] of boxes.slice(at + 1)) expect(overlaps(box, otherBox), `${name} ${JSON.stringify(box)} covers ${other} ${JSON.stringify(otherBox)}`).toBe(false);
  }
}

/** The height the frames give the drawer at each window height. */
const HEIGHTS: ReadonlyArray<{ readonly width: number; readonly height: number; readonly drawer: number }> = [
  { width: 1440, height: 900, drawer: 332 },
  { width: 1280, height: 900, drawer: 332 },
  { width: 1440, height: 760, drawer: 312 },
  { width: 1280, height: 720, drawer: 272 },
];

for (const frame of HEIGHTS) {
  test.describe(`the table drawer at ${frame.width} by ${frame.height}`, () => {
    test.use({ viewport: { width: frame.width, height: frame.height } });

    test('takes the bottom of the canvas at its width and height, with the toggles 16 px above it, and covers neither the tool strip nor the toggles', async ({ page }) => {
      await openTable(page);
      const top = frame.height - frame.drawer;
      await expectBox('drawer', drawer(page), { x: RAIL, y: top, width: frame.width - RAIL, height: frame.drawer });
      await expectBox('canvas region', page.locator('.canvas-region'), { y: HEADER, height: top - HEADER });
      await expectBox('table toggle', toggle(page), { x: RAIL + EDGE, y: top - EDGE - 36, height: 36 });
      await expectBox('tabs', drawer(page).locator('.table-tabs'), { y: top + 1, height: 39 });
      await expectBox('headings', drawer(page).locator('.table-row-head'), { y: top + 40 });
      await expectBox('headings', drawer(page).locator('.table-row-head'), { height: 28 });
      await expectBox('first row', dataRows(page).first(), { height: 35 });
      const strip = await boxOf(page.locator('.region-tool-strip'));
      const toggles = await boxOf(page.locator('.region-toggles'));
      expect(toggles.y - (strip.y + strip.height), 'room between the tool strip and the toggles').toBeGreaterThanOrEqual(EDGE - 0.5);
      expect(frame.drawer).toBeGreaterThanOrEqual(DRAWER_LEAST);
      await expectApart(page, { 'tool strip': page.locator('.region-tool-strip'), toggles: page.locator('.region-toggles'), zoom: page.locator('.region-zoom-controls'), drawer: drawer(page) });
    });
  });
}

test.describe('the table drawer', () => {
  test('sets the columns where the frame draws them, in the type and colours of the frame', async ({ page }) => {
    await openTable(page);
    const headings = drawer(page).getByRole('columnheader');
    for (const [at, x] of [16, 252, 412, 858].entries()) {
      const box = await boxOf(headings.nth(at));
      const padding = Number.parseFloat((await styleOf(headings.nth(at), ['padding-left']))['padding-left'] ?? '0');
      expect(box.x + padding, `heading ${at + 1}`).toBeCloseTo(RAIL + x, 0);
    }
    const styles = await styleOf(drawer(page).locator('.table-row-head'), ['background-color', 'color']);
    expect(styles).toEqual({ 'background-color': 'rgb(247, 248, 250)', color: 'rgb(74, 82, 97)' });
    expect(await styleOf(drawer(page), ['font-size', 'border-top-color'])).toEqual({ 'font-size': '12px', 'border-top-color': 'rgb(227, 230, 236)' });
    expect((await styleOf(drawer(page).getByRole('tab', { selected: true }), ['color', 'font-weight']))).toEqual({ color: 'rgb(82, 100, 167)', 'font-weight': '600' });
  });

  test('lists what the canvas draws through a type filter, hiding and focus, and asks the server nothing', async ({ page }) => {
    await openSample(page, '?dock=none');
    await page.waitForLoadState('networkidle');
    const asked: string[] = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname.startsWith('/v1')) asked.push(request.url());
    });
    await toggle(page).click();
    const drawn = async (): Promise<number> => Number(await canvasOf(page).getAttribute('data-drawn-entities'));
    const listed = async (): Promise<number> => (await drawer(page).getByRole('grid').getAttribute('aria-rowcount').then(Number)) - 1;
    expect(await listed()).toBe(await drawn());
    await drawer(page).locator('.table-body').evaluate((element) => element.scrollTo(0, 400));
    await page.getByRole('button', { name: 'Filters', exact: true }).click();
    const chip = page.getByRole('complementary', { name: 'Filters' }).getByRole('button', { pressed: true }).first();
    await chip.click();
    await expect.poll(listed).toBe(await drawn());
    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    await expect.poll(listed).toBe(10);
    await canvasOf(page).focus();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Delete');
    await expect(drawer(page).getByText('No rows: every loaded entity is hidden on the canvas.')).toBeVisible();
    await drawer(page).getByRole('button', { name: /^Show \d+$/ }).click();
    await expect.poll(listed).toBe(await drawn());
    await toggle(page).click();
    await expect(drawer(page)).toHaveCount(0);
    expect(asked).toEqual([]);
  });

  test('stands the empty states where the frames draw them under the headings', async ({ page }) => {
    await openTable(page);
    const top = async (selector: string): Promise<number> => (await boxOf(drawer(page).locator(selector))).y - (await boxOf(drawer(page))).y - 1;
    await canvasOf(page).focus();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Delete');
    expect(await top('.table-empty-text'), 'the sentence of a cause').toBeCloseTo(79, 0);
    expect(await top('.table-empty-controls button'), 'its control').toBeCloseTo(107, 0);
    await drawer(page).getByRole('tab', { name: /^Relationships/ }).click();
    await expect(drawer(page).getByText('No rows: every loaded relationship is hidden on the canvas.')).toBeVisible();
    expect(await top('.table-empty-text')).toBeCloseTo(79, 0);
  });

  test('is reached by the keyboard from the toggle to its rows, with a ring on what has the focus', async ({ page }) => {
    await openTable(page);
    await toggle(page).focus();
    await tabTo(page, dataRows(page).first());
    expect(await styleOf(dataRows(page).first(), ['outline-style', 'outline-width', 'outline-color'])).toEqual({ 'outline-style': 'solid', 'outline-width': '2px', 'outline-color': 'rgb(82, 100, 167)' });
    await page.keyboard.press('End');
    await expect(drawer(page).locator('[role="row"][aria-rowindex="11"]')).toBeFocused();
    await expect(drawer(page).locator('[role="row"][aria-rowindex="11"]')).toBeInViewport();
    await page.keyboard.press('ArrowRight');
    await expect(drawer(page).locator('[role="row"][aria-rowindex="11"] [role="rowheader"]')).toBeFocused();
  });

  test('keeps the toggles right of an open left panel and the zoom control left of a right-hand one, and covers nothing', async ({ page }) => {
    await openTable(page, '?dock=none');
    await page.getByRole('button', { name: 'Filters', exact: true }).click();
    await page.getByRole('button', { name: 'Legend' }).click();
    const filters = page.getByRole('complementary', { name: 'Filters' });
    const legend = page.getByRole('complementary', { name: 'Legend' });
    const top = (await boxOf(drawer(page))).y;
    for (const panel of [filters, legend]) {
      await expect.poll(async () => (await boxOf(panel)).y + (await boxOf(panel)).height).toBeLessThanOrEqual(top - EDGE + 0.5);
    }
    await expect.poll(async () => (await boxOf(toggle(page))).x).toBeCloseTo((await boxOf(filters)).x + (await boxOf(filters)).width + EDGE, 0);
    const zoom = await boxOf(page.locator('.region-zoom-controls'));
    expect(zoom.x + zoom.width).toBeCloseTo((await boxOf(legend)).x - EDGE, 0);
    await expectApart(page, { filters, legend, toggles: page.locator('.region-toggles'), zoom: page.locator('.region-zoom-controls'), drawer: drawer(page) });
  });

  test('narrows beside a dock and then scrolls sideways with the first and last columns pinned', async ({ page }) => {
    await openTable(page, '');
    const { width } = size(page);
    const box = await boxOf(drawer(page));
    expect(box.width, 'the drawer is as wide as the canvas beside the dock').toBeCloseTo((await boxOf(page.locator('.canvas-region'))).width, 0);
    expect(box.width).toBeLessThan(width - RAIL);
    const body = drawer(page).locator('.table-body');
    const sideways = box.width < 1251;
    await expect(body).toHaveAttribute('data-sideways', sideways ? '' : /.*/, { timeout: sideways ? 5000 : 1 }).catch(() => expect(sideways).toBe(false));
    if (!sideways) return;
    const last = dataRows(page).first().locator('.table-cell-inspect');
    const first = dataRows(page).first().getByRole('rowheader');
    for (const left of [0, 600]) {
      await body.evaluate((element, x) => element.scrollTo(x, 0), left);
      await expectBox('pinned last', last, { x: box.x + box.width - 89, width: 89 }, 12);
      expect((await boxOf(first)).x, 'the first column stays').toBeCloseTo(box.x, 0);
    }
  });

  test('has room for 5,000 rows: the whole count, every row reached by key, and the focus kept through a scroll', async ({ page }) => {
    await page.goto('/dev/fixture?rows=4880');
    await page.getByRole('button', { name: /^banking-demo/ }).first().click();
    await page.getByRole('button', { name: 'Load for the table' }).click();
    await page.getByRole('link', { name: 'Open Explore' }).click();
    await toggle(page).click({ timeout: 60_000 });
    const grid = drawer(page).getByRole('grid');
    await expect(grid).toHaveAttribute('aria-rowcount', '5001');
    expect(await dataRows(page).count()).toBeLessThan(40);
    await dataRows(page).first().focus();
    await page.keyboard.press('End');
    await expect(drawer(page).locator('[role="row"][aria-rowindex="5001"]')).toBeFocused();
    await page.keyboard.press('Home');
    await expect(drawer(page).locator('[role="row"][aria-rowindex="2"]')).toBeFocused();
    await drawer(page).locator('.table-body').evaluate((element) => element.scrollTo(0, 60_000));
    await expect(drawer(page).locator('[role="row"][aria-rowindex="1716"]')).toBeInViewport();
    await expect(drawer(page).locator('[role="row"][aria-rowindex="2"]')).toBeFocused();
    expect(await dataRows(page).count()).toBeLessThan(40);
  });
});
