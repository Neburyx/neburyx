import { expect, test, type Locator, type Page } from '@playwright/test';
import { boxOf } from './support/regions.ts';
import { canvasOf, openSample } from './support/workspace.ts';

const RAIL = 56;
const HEADER = 48;
const HEAD = 28;
const EXTRA_ROWS = 6;
/** The menu over the sample, ending at its footnote: 569 with a full property list (496, plus 73 for the copy and export actions and their divider), less the 94 px list plus the sample's one 26 px property row. */
const MENU_HEIGHT = 569 - 94 + 26;

const drawer = (page: Page): Locator => page.getByRole('region', { name: 'Table', exact: true });
const tool = (page: Page): Locator => page.getByRole('group', { name: 'Tools' }).getByRole('button', { name: 'Table columns' });
const menu = (page: Page): Locator => page.getByRole('dialog', { name: 'Columns' });
const headings = (page: Page): Promise<string[]> => drawer(page).getByRole('columnheader').allTextContents();

/** Every request the page makes to the API from now on. */
function apiCalls(page: Page): string[] {
  const calls: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/v1/')) calls.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  return calls;
}

async function openMenu(page: Page, query = '?dock=none'): Promise<void> {
  await openSample(page, query);
  await page.locator('.table-toggle').click();
  await expect(drawer(page)).toBeVisible();
  await tool(page).click();
  await expect(menu(page)).toBeVisible();
}

test.describe('the Columns menu at 1440 by 900', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('opens from the Table tool where the frame places it, and closes by the tool, ×, Esc and a press outside', async ({ page }) => {
    await openMenu(page);
    const box = await boxOf(menu(page));
    expect({ x: box.x, y: box.y, width: box.width, height: box.height }).toEqual({ x: RAIL + 1064, y: HEADER + 182, width: 280, height: MENU_HEIGHT });
    await expect(tool(page)).toHaveAttribute('aria-pressed', 'true');
    await tool(page).click();
    await expect(menu(page)).toBeHidden();
    await tool(page).click();
    await menu(page).getByRole('button', { name: 'Close Columns' }).click();
    await expect(menu(page)).toBeHidden();
    await expect(tool(page)).toBeFocused();
    await tool(page).click();
    await page.keyboard.press('Escape');
    await expect(menu(page)).toBeHidden();
    await expect(tool(page)).toBeFocused();
    await tool(page).click();
    await page.mouse.click(RAIL + 600, HEADER + 100);
    await expect(menu(page)).toBeHidden();
  });

  test('turns columns on and off and sets Compact rows, asking the API for nothing', async ({ page }) => {
    await openMenu(page);
    const calls = apiCalls(page);
    await menu(page).getByRole('checkbox', { name: 'Key property' }).click();
    expect(await headings(page)).not.toContain('Key property');
    await menu(page).getByRole('checkbox', { name: 'Source' }).click();
    await menu(page).getByRole('checkbox', { name: 'Neighbors (loaded)' }).click();
    expect((await headings(page)).slice(-3)).toEqual(['Source', 'Neighbors (loaded)', '']);
    await menu(page).getByText('Compact', { exact: true }).click();
    const rows = drawer(page).locator('[role="row"][data-row]');
    expect((await boxOf(rows.nth(0))).height).toBe(28);
    await page.getByRole('tab', { name: /^Relationships/ }).click();
    expect(await headings(page)).not.toContain('Source');
    await page.getByRole('tab', { name: /^Entities/ }).click();
    await page.keyboard.press('Escape');
    await page.locator('.table-toggle').click();
    await page.locator('.table-toggle').click();
    expect(await headings(page)).toContain('Source');
    expect(calls).toEqual([]);
  });
});

test.describe('the Columns menu from the keyboard at 1440 by 900', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('opens by Enter on the tool with the focus on Type, moves by Tab without closing, goes back to the tool by Shift+Tab from × and closes by Esc', async ({ page }) => {
    await openSample(page, '?dock=none');
    await page.locator('.table-toggle').click();
    await tool(page).focus();
    await page.keyboard.press('Enter');
    await expect(menu(page).getByRole('checkbox', { name: 'Type' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(menu(page).getByRole('checkbox', { name: 'Key property' })).toBeFocused();
    await page.keyboard.press('Space');
    expect(await headings(page)).not.toContain('Key property');
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(menu(page).getByRole('button', { name: 'Close Columns' })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(tool(page)).toBeFocused();
    await expect(menu(page)).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(menu(page).getByRole('button', { name: 'Close Columns' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu(page)).toBeHidden();
    await expect(tool(page)).toBeFocused();
  });
});

test.describe('where the Columns menu stands', () => {
  test('raised in a window too short for it at 182, so its foot stays 16 px above the bottom', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 640 });
    await openMenu(page);
    const box = await boxOf(menu(page));
    expect({ x: box.x, y: box.y, height: box.height }).toEqual({ x: 1280 - 40 - 280, y: 640 - 16 - MENU_HEIGHT, height: MENU_HEIGHT });
    expect(box.y).toBeLessThan(HEADER + 182);
  });

  test('at 182 still where it fits in a 1440 by 760 window, and raised just enough in a 1280 by 720 one', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openMenu(page);
    expect((await boxOf(menu(page))).y).toBe(Math.min(HEADER + 182, 720 - 16 - MENU_HEIGHT));
    await page.setViewportSize({ width: 1440, height: 760 });
    await openMenu(page);
    const box = await boxOf(menu(page));
    expect({ x: box.x, y: box.y, height: box.height }).toEqual({ x: RAIL + 1064, y: HEADER + 182, height: MENU_HEIGHT });
  });

  test('scrolls everything under its heading when even a raised menu does not fit, never closer than 16 px to the header', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 480 });
    await openMenu(page);
    const box = await boxOf(menu(page));
    expect({ y: box.y, height: box.height }).toEqual({ y: HEADER + 16, height: 480 - HEADER - 32 });
    const body = menu(page).locator('.table-columns-body');
    expect(await body.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
    await expect(menu(page).getByRole('heading', { name: 'Columns' })).toBeInViewport();
  });

  test('16 px left of the inspector at 1280 by 900', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openSample(page, '?dock=none');
    await page.locator('.table-toggle').click();
    await canvasOf(page).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    const inspector = page.getByRole('complementary', { name: 'Inspector' });
    await expect(inspector).toBeVisible();
    await tool(page).click();
    const box = await boxOf(menu(page));
    expect({ x: box.x, y: box.y }).toEqual({ x: RAIL + 592, y: HEADER + 182 });
    expect((await boxOf(inspector)).x - (box.x + box.width)).toBe(16);
  });

  test('16 px in from where the drawer ends beside a dock, at 1280 by 900', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openMenu(page, '');
    const box = await boxOf(menu(page));
    const table = await boxOf(drawer(page));
    expect(table.x + table.width - (box.x + box.width)).toBe(16);
    expect(box.y).toBe(HEADER + 182);
  });
});

test('draws only the window of a 5,000-row table in Compact, wherever it is scrolled', async ({ page }) => {
  test.setTimeout(600_000);
  await page.goto('/dev/fixture?rows=4880');
  await page.getByRole('button', { name: /^banking-demo/ }).first().click();
  await page.getByRole('button', { name: 'Load for the table' }).click();
  await page.getByRole('link', { name: 'Open Explore' }).click();
  await page.locator('.table-toggle').click({ timeout: 300_000 });
  const grid = drawer(page).getByRole('grid');
  await expect(grid).toHaveAttribute('aria-rowcount', '5001');
  await tool(page).click();
  await menu(page).getByText('Compact', { exact: true }).click();
  await page.keyboard.press('Escape');
  const body = page.locator('.table-body');
  const height = await body.evaluate((element) => element.clientHeight);
  const inView = Math.ceil((height - HEAD) / 28) + 1;
  for (const row of [0, 2500, 4999]) {
    await body.evaluate((element, top) => { element.scrollTop = top; }, row * 28);
    await expect(drawer(page).locator(`[role="row"][aria-rowindex="${row + 2}"]`)).toBeVisible();
    // the row that holds the grid's one tab stop stays drawn wherever the table is scrolled
    expect(await drawer(page).locator('[role="row"][data-row]').count()).toBeLessThanOrEqual(inView + EXTRA_ROWS * 2 + 1);
  }
});
