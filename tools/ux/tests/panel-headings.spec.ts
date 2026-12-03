import { expect, test, type Page } from '@playwright/test';
import { SOURCE } from './support/changed-source.ts';
import { boxOf } from './support/regions.ts';
import { openOneEntity } from './support/workspace.ts';

/** The heading rows of the panels that close with the 14 × 14 cross: each row is 20 high and the cross stands flush right, 3 below the top, as the frames draw it. */
const PANELS: readonly (readonly [string, (page: Page) => Promise<void>])[] = [
  ['Legend', async (page) => { await page.keyboard.press('l'); }],
  ['Search', async (page) => { await page.getByRole('button', { name: 'Search', exact: true }).click(); }],
  ['Patterns', async (page) => { await page.getByRole('button', { name: 'Patterns', exact: true }).click(); }],
  ['Paths', async (page) => { await page.getByRole('button', { name: 'Paths', exact: true }).click(); }],
];

for (const [name, open] of PANELS) {
  test(`draws the heading row of the ${name} panel 20 high with the cross 3 below its top and flush right`, async ({ page }) => {
    await openOneEntity(page, SOURCE, 'AC-1');
    await open(page);
    const close = page.locator('.floating-panel .legend-close:visible').first();
    await expect(close).toBeVisible();
    const row = close.locator('xpath=..');
    const icon = close.locator('.icon');
    const [rowBox, iconBox] = [await boxOf(row), await boxOf(icon)];
    expect(rowBox.height, 'the heading row').toBeCloseTo(20, 0);
    expect(iconBox.y - rowBox.y, 'the cross below the top of the row').toBeCloseTo(3, 0);
    expect(rowBox.x + rowBox.width - (iconBox.x + iconBox.width), 'the cross from the right end of the row').toBeCloseTo(0, 0);
    expect([iconBox.width, iconBox.height], 'the cross').toEqual([14, 14]);
  });
}
