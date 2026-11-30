import { expect, test, type Locator, type Page } from '@playwright/test';
import { boxOf } from './support/regions.ts';
import { canvasOf, openSample, tabTo } from './support/workspace.ts';

const drawer = (page: Page): Locator => page.getByRole('region', { name: 'Table', exact: true });
const grid = (page: Page): Locator => drawer(page).getByRole('grid');
const heading = (page: Page, name: string): Locator => grid(page).getByRole('columnheader', { name: new RegExp(`^${name.replace(/[()]/g, '\\$&')}`) });
const funnel = (page: Page, name: string): Locator => heading(page, name).getByRole('button', { name: new RegExp(`^Filter ${name.replace(/[()]/g, '\\$&')}`) });
const search = (page: Page): Locator => drawer(page).getByRole('textbox', { name: 'Search rows' });
const clearAll = (page: Page): Locator => drawer(page).locator('.table-tabs, .table-controls-row').getByRole('button', { name: 'Clear all filters and search' });
const count = (page: Page): Locator => drawer(page).locator('.table-count');
const popover = (page: Page): Locator => page.locator('.table-filter');
const listed = async (page: Page): Promise<number> => Number(await grid(page).getAttribute('aria-rowcount')) - 1;
const ACCENT = 'rgb(82, 100, 167)';

/** Every request the page makes to the API from now on. */
function apiCalls(page: Page): string[] {
  const calls: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/v1/')) calls.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  return calls;
}

/** A word of the first row's title, which some rows hold and others do not. */
async function firstWord(page: Page): Promise<string> {
  const title = (await grid(page).locator('[role="row"][data-row="0"] [role="rowheader"]').textContent()) ?? '';
  return title.trim().split(/\s+/).at(-1) ?? title;
}

async function openTable(page: Page, query = '?dock=none'): Promise<void> {
  await openSample(page, query);
  await page.locator('.table-toggle').click();
  await expect(drawer(page)).toBeVisible();
}

test.describe('the table search and filters at 1440', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('narrow the rows, count them against the shown rows, and change neither the canvas nor anything asked of the API', async ({ page }) => {
    await openTable(page);
    const calls = apiCalls(page);
    const drawn = await canvasOf(page).getAttribute('data-drawn-entities');
    const shown = await listed(page);
    await search(page).fill(await firstWord(page));
    const left = await listed(page);
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(shown);
    await expect(count(page)).toHaveText(`${left} of ${shown} loaded rows`);
    await funnel(page, 'Type').click();
    await popover(page).getByRole('checkbox').first().check();
    await expect(funnel(page, 'Type')).toHaveAttribute('aria-label', 'Filter Type, active');
    await page.keyboard.press('Escape');
    await clearAll(page).click();
    await expect(search(page)).toBeFocused();
    expect(await listed(page)).toBe(shown);
    await expect(count(page)).toHaveCount(0);
    expect(await canvasOf(page).getAttribute('data-drawn-entities')).toBe(drawn);
    expect(calls).toEqual([]);
  });

  test('hold the count, Clear all and the search to the right of the tab strip as drawn', async ({ page }) => {
    await openTable(page);
    await search(page).fill(await firstWord(page));
    const open = await boxOf(drawer(page));
    const tabs = await boxOf(drawer(page).getByRole('tab', { selected: true }));
    const field = await boxOf(search(page));
    const clear = await boxOf(clearAll(page));
    const counted = await boxOf(count(page));
    const groupBy = await boxOf(drawer(page).getByRole('button', { name: /^Group by: / }));
    expect(open.x + open.width - (field.x + field.width)).toBeCloseTo(16, 0);
    expect(field.width).toBeCloseTo(240, 0);
    expect(field.height).toBeCloseTo(28, 0);
    // the field stands on the tab strip's middle, with the tabs
    expect(field.y + field.height / 2 - (tabs.y + tabs.height / 2)).toBeCloseTo(0, 0);
    // the button reaches a pixel past its words on each side, for its ring; the words stand 12 px after the count and 16 px before Group by, which stands 16 px before the field
    expect(groupBy.x - (clear.x + clear.width)).toBeCloseTo(15, 0);
    expect(groupBy.width).toBeCloseTo(180, 0);
    expect(field.x - (groupBy.x + groupBy.width)).toBeCloseTo(16, 0);
    expect(clear.x - (counted.x + counted.width)).toBeCloseTo(11, 0);
  });

  test('open a popover above its heading, 4 px clear of the heading row, its left edge 8 px before the label, with the focus on its first control', async ({ page }) => {
    await openTable(page);
    await funnel(page, 'Entity').click();
    await expect(popover(page).getByRole('textbox', { name: 'Contains' })).toBeFocused();
    // the first column's popover is held 16 px inside the drawer
    expect((await boxOf(popover(page))).x - (await boxOf(drawer(page))).x).toBeCloseTo(16, 0);
    await page.keyboard.press('Escape');
    await funnel(page, 'Key property').click();
    await expect(popover(page).getByRole('textbox', { name: 'Contains' })).toBeFocused();
    const box = await boxOf(popover(page));
    const row = await boxOf(grid(page).locator('.table-row-head'));
    const label = await boxOf(heading(page, 'Key property').locator('.table-sort-label'));
    expect(row.y - (box.y + box.height)).toBeCloseTo(4, 0);
    expect(box.x - label.x).toBeCloseTo(-8, 0);
    expect(box.width).toBeCloseTo(232, 0);
    // a focused field takes the accent border, 2 px in all
    const field = popover(page).getByRole('textbox', { name: 'Contains' });
    expect(await field.evaluate((element) => [getComputedStyle(element).borderTopColor, getComputedStyle(element).outlineColor, getComputedStyle(element).outlineWidth])).toEqual([ACCENT, ACCENT, '1px']);
  });

  test('walk the keyboard path: the strip in its order, the funnel from its label by the arrows, the popover and back', async ({ page }) => {
    await openTable(page);
    await search(page).fill(await firstWord(page));
    const close = drawer(page).getByRole('button', { name: 'Close table' });
    await tabTo(page, close);
    await page.keyboard.press('Tab');
    await expect(clearAll(page)).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(drawer(page).getByRole('button', { name: /^Group by: / })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(search(page)).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(drawer(page).getByRole('button', { name: 'Clear the search' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(search(page)).toBeFocused();
    await expect(search(page)).toHaveValue('');
    const first = grid(page).locator('[role="row"][data-row="0"]');
    await tabTo(page, first);
    await page.keyboard.press('ArrowUp');
    await expect(heading(page, 'Entity')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(funnel(page, 'Entity')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(popover(page).getByRole('textbox', { name: 'Contains' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(popover(page).getByRole('button', { name: 'Clear' })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(funnel(page, 'Entity')).toBeFocused();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    await expect(popover(page)).toHaveCount(0);
    await expect(funnel(page, 'Entity')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(heading(page, 'Type')).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(funnel(page, 'Entity')).toBeFocused();
  });

  test('leave the search text as it is when Esc is pressed in the field', async ({ page }) => {
    await openTable(page);
    await search(page).fill('kept');
    await search(page).press('Escape');
    await expect(search(page)).toHaveValue('kept');
  });

  test('close a popover on a press outside, with the focus where the press put it', async ({ page }) => {
    await openTable(page);
    await funnel(page, 'Type').click();
    await expect(popover(page)).toBeVisible();
    await search(page).click();
    await expect(popover(page)).toHaveCount(0);
    await expect(search(page)).toBeFocused();
  });

  test('keep the row count and row numbers with the listed rows, and show the no-match words when none is left', async ({ page }) => {
    await openTable(page);
    await search(page).fill('nothing holds these words');
    await expect(grid(page)).toHaveAttribute('aria-rowcount', '1');
    await expect(drawer(page).locator('.table-no-match')).toContainText('No rows match the search and filters.');
    await drawer(page).locator('.table-no-match').getByRole('button', { name: 'Clear all filters and search' }).click();
    await expect(search(page)).toBeFocused();
    await expect(grid(page).locator('[role="row"][data-row="0"]')).toHaveAttribute('aria-rowindex', '2');
  });
});

test.describe('the table controls in a drawer under 1100 px', () => {
  test.use({ viewport: { width: 912, height: 900 } });

  test('open a popover from a funnel that stands right against the pinned last column, and keep it open', async ({ page }) => {
    await openTable(page);
    await expect(drawer(page).locator('.table-body')).toHaveAttribute('data-sideways', '');
    // the table is scrolled so the Key property funnel's right edge meets the pinned Inspect column, as a focus scroll can leave it
    await funnel(page, 'Key property').evaluate((button) => {
      const body = button.closest<HTMLElement>('.table-body');
      const last = button.closest('[role="row"]')?.lastElementChild;
      if (body === null || last === null || last === undefined) return;
      body.scrollLeft += button.getBoundingClientRect().right - last.getBoundingClientRect().left + 0.4;
    });
    await funnel(page, 'Key property').click();
    await expect(popover(page).getByRole('textbox', { name: 'Contains' })).toBeFocused();
  });

  test('close a popover whose funnel the table scrolls under its fixed first column, with the focus on that column\'s heading', async ({ page }) => {
    await openTable(page);
    await expect(drawer(page).locator('.table-body')).toHaveAttribute('data-sideways', '');
    await funnel(page, 'Type').click();
    await expect(popover(page)).toBeVisible();
    await drawer(page).locator('.table-body').evaluate((body) => {
      body.scrollLeft = 200;
    });
    await expect(popover(page)).toHaveCount(0);
    await expect(heading(page, 'Type')).toBeFocused();
  });

  test('stand on their own 40 px row under the tab strip, held right, and the headings keep their funnels', async ({ page }) => {
    await openTable(page);
    await search(page).fill(await firstWord(page));
    const open = await boxOf(drawer(page));
    const tabs = await boxOf(drawer(page).locator('.table-tabs'));
    const row = await boxOf(drawer(page).locator('.table-controls-row'));
    const field = await boxOf(search(page));
    const head = await boxOf(grid(page).locator('.table-row-head'));
    expect(open.width).toBeCloseTo(856, 0);
    expect(row.y).toBeCloseTo(tabs.y + tabs.height, 0);
    expect(row.height).toBeCloseTo(40, 0);
    expect(field.y).toBeCloseTo(row.y, 0);
    expect(field.x - open.x).toBeCloseTo(600, 0);
    expect(head.y).toBeGreaterThanOrEqual(row.y + row.height - 0.5);
    await expect(funnel(page, 'Entity')).toBeVisible();
  });
});
