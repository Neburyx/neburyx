import { expect, test, type Locator, type Page } from '@playwright/test';
import { canvasOf, openSample, tabTo } from './support/workspace.ts';

const drawer = (page: Page): Locator => page.getByRole('region', { name: 'Table', exact: true });
const grid = (page: Page): Locator => drawer(page).getByRole('grid');
const heading = (page: Page, name: string): Locator => grid(page).getByRole('columnheader', { name: new RegExp(`^${name.replace(/[()]/g, '\\$&')}`) });
const sortStatus = (page: Page): Locator => page.locator('.table-sort-status');
const tab = (page: Page, name: 'Entities' | 'Relationships'): Promise<void> => drawer(page).getByRole('tab', { name: new RegExp(`^${name}`) }).click();
// a heading also holds its column's filter funnel, named "Filter …"
const SORT_BUTTON = { name: /^(?!Filter )/ };
const COLLATOR = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

/** Every request the page makes to the API from now on. */
function apiCalls(page: Page): string[] {
  const calls: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/v1/')) calls.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  return calls;
}

/** The text of one column in the rows drawn, in their order. */
const columnTexts = (page: Page, name: string): Promise<string[]> =>
  heading(page, name).evaluate((cell) => {
    const at = cell.getAttribute('data-heading');
    const rows = [...(cell.closest('[role="grid"]')?.querySelectorAll('.table-rows [role="row"]') ?? [])].sort((a, b) => Number(a.getAttribute('aria-rowindex')) - Number(b.getAttribute('aria-rowindex')));
    return rows.map((row) => row.querySelector(`[data-column="${at}"]`)?.textContent ?? '');
  });

async function openTable(page: Page): Promise<void> {
  await openSample(page, '?dock=none');
  await page.locator('.table-toggle').click();
  await expect(drawer(page)).toBeVisible();
}

for (const [tabName, columns] of [
  ['Entities', ['Entity', 'Type', 'Key property', 'Last observed']],
  ['Relationships', ['Relationship', 'From', 'To', 'Origin', 'Last observed']],
] as const) {
  test(`sorts each column of the ${tabName} tab both ways and back, announcing each step and asking the API for nothing`, async ({ page }) => {
    await openTable(page);
    await tab(page, tabName);
    const calls = apiCalls(page);
    for (const column of columns) {
      const loaded = await columnTexts(page, column);
      const button = heading(page, column).getByRole('button', SORT_BUTTON);
      await button.click();
      await expect(heading(page, column)).toHaveAttribute('aria-sort', 'ascending');
      await expect(sortStatus(page)).toHaveText(new RegExp(`^Sorted by .+, ascending\\.$`));
      await button.click();
      await expect(heading(page, column)).toHaveAttribute('aria-sort', 'descending');
      await button.click();
      await expect(heading(page, column)).not.toHaveAttribute('aria-sort', /.+/);
      await expect(sortStatus(page)).toHaveText('Sort removed. Rows are in loaded order.');
      expect(await columnTexts(page, column)).toEqual(loaded);
    }
    expect(calls).toEqual([]);
  });
}

test('orders the Entity column by its titles, numbers within them read as numbers, the same way the drawn rows read', async ({ page }) => {
  await openTable(page);
  const titles = await columnTexts(page, 'Entity');
  await heading(page, 'Entity').getByRole('button', SORT_BUTTON).click();
  expect(await columnTexts(page, 'Entity')).toEqual([...titles].sort(COLLATOR.compare));
  await heading(page, 'Entity').getByRole('button', SORT_BUTTON).click();
  expect(await columnTexts(page, 'Entity')).toEqual([...titles].sort(COLLATOR.compare).reverse());
});

test('sorts by keyboard: the heading is reached from the grid, Enter and Space cycle, the state is read back, and Down reaches the first row of the order', async ({ page }) => {
  await openTable(page);
  const first = grid(page).locator('[role="row"][data-row="0"]');
  await tabTo(page, first);
  await page.keyboard.press('ArrowUp');
  await expect(heading(page, 'Entity')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(heading(page, 'Entity')).toHaveAttribute('aria-sort', 'ascending');
  await expect(sortStatus(page)).toHaveText('Sorted by Entity, ascending.');
  await page.keyboard.press('Space');
  await expect(heading(page, 'Entity')).toHaveAttribute('aria-sort', 'descending');
  await expect(heading(page, 'Entity')).toBeFocused();
  const titles = await columnTexts(page, 'Entity');
  // Down from a heading keeps its column, so it reaches the first row's Entity cell
  const cell = first.locator('[data-column="0"]');
  await page.keyboard.press('ArrowDown');
  await expect(cell).toBeFocused();
  await expect(cell).toHaveText(titles[0] ?? '');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(cell).toBeFocused();
});

test('offers no sort on a column of personal data once the mask is on, and says "masked" in its heading', async ({ page }) => {
  await page.goto('/banking-demo/entity/customer/pii-1');
  await expect(page).toHaveURL(/\/explore\/[0-9a-f-]{36}$/);
  await expect(canvasOf(page)).toBeVisible();
  await page.locator('.table-toggle').click();
  await page.getByRole('group', { name: 'Tools' }).getByRole('button', { name: 'Table columns' }).click();
  await page.getByRole('dialog', { name: 'Columns' }).getByRole('checkbox', { name: /^fullName/ }).click();
  await page.keyboard.press('Escape');
  await expect(heading(page, 'fullName').getByRole('button', SORT_BUTTON)).toBeVisible();
  await canvasOf(page).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await inspector.getByRole('tab', { name: 'Properties' }).click();
  await inspector.getByRole('switch', { name: 'Mask sensitive values' }).click();
  await expect(heading(page, 'fullName')).toHaveText('fullNamemasked');
  await expect(heading(page, 'fullName').getByRole('button', SORT_BUTTON)).toHaveCount(0);
  await heading(page, 'fullName').focus();
  await page.keyboard.press('Enter');
  await expect(heading(page, 'fullName')).not.toHaveAttribute('aria-sort', /.+/);
});

test('draws no keyboard ring on a heading sorted by a mouse press, even after a key was the last thing pressed, and keeps the focus in the heading', async ({ page }) => {
  await openTable(page);
  await canvasOf(page).focus();
  await page.keyboard.press('Escape');
  await heading(page, 'Type').getByRole('button', SORT_BUTTON).click();
  await expect(heading(page, 'Type')).toHaveAttribute('aria-sort', 'ascending');
  expect(await heading(page, 'Type').evaluate((cell) => cell.contains(document.activeElement) && !cell.matches(':focus-visible') && !(document.activeElement?.matches(':focus-visible') ?? false))).toBe(true);
  // a key pressed now rings the whole heading, not the button inside it
  await page.keyboard.press('Enter');
  await expect(heading(page, 'Type')).toHaveAttribute('aria-sort', 'descending');
  expect(await heading(page, 'Type').evaluate((cell) => ({ ringed: cell.matches(':focus-visible, :has(:focus-visible)'), heading: getComputedStyle(cell).outlineStyle, button: getComputedStyle(cell.querySelector('.table-sort') ?? cell).outlineStyle }))).toEqual({ ringed: true, heading: 'solid', button: 'none' });
  await page.keyboard.press('ArrowDown');
  await expect(grid(page).locator('[role="row"][data-row="0"] [data-column="1"]')).toBeFocused();
});
