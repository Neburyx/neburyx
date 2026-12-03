import { expect, test, type Page } from '@playwright/test';
import { SOURCE } from './support/changed-source.ts';
import { boxOf } from './support/regions.ts';
import { canvasOf, menuOf, openOneEntity, openSample, screenOf } from './support/workspace.ts';

/** The heading rows of the panels that close with the 14 × 14 cross: each row is 20 high and the cross stands flush right, 3 below the top, as the frames draw it. */
const PANELS: readonly (readonly [string, (page: Page) => Promise<void>])[] = [
  ['Legend', async (page) => { await page.keyboard.press('l'); }],
  ['Search', async (page) => { await page.getByRole('button', { name: 'Search', exact: true }).click(); }],
  ['Patterns', async (page) => { await page.getByRole('button', { name: 'Patterns', exact: true }).click(); }],
  ['Paths', async (page) => { await page.getByRole('button', { name: 'Paths', exact: true }).click(); }],
];

/** Panels that open on the sample: the cross is measured against the heading row that holds the title. */
const SAMPLE_PANELS: readonly (readonly [string, string, (page: Page) => Promise<void>])[] = [
  ['Compare', '?compare=on', async (page) => {
    await canvasOf(page).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Space');
    await page.getByRole('toolbar', { name: 'Selection actions' }).getByRole('button', { name: /^Compare/ }).click();
  }],
  ['Relationship evidence', '?evidence=on', async (page) => {
    const [a, b] = [await screenOf(page, 'holder'), await screenOf(page, 'led-1')];
    await page.mouse.click((a.x + b.x) / 2, (a.y + b.y) / 2, { button: 'right' });
    await menuOf(page).getByRole('menuitem', { name: 'View supporting records' }).click();
  }],
];

const LABELS: Readonly<Record<string, string>> = { Compare: 'Compare', 'Relationship evidence': 'Relationship evidence' };

for (const [name, query, open] of SAMPLE_PANELS) {
  test(`draws the heading row of the ${name} panel 20 high with the cross 3 below its top and flush right`, async ({ page }) => {
    await openSample(page, query);
    await open(page);
    const close = page.getByRole('complementary', { name: LABELS[name] ?? name }).locator('.legend-close').first();
    await expect(close).toBeVisible();
    const [rowBox, iconBox] = [await boxOf(close.locator('xpath=..')), await boxOf(close.locator('.icon'))];
    expect(rowBox.height, 'the heading row').toBeCloseTo(20, 0);
    expect(iconBox.y - rowBox.y, 'the cross below the top of the row').toBeCloseTo(3, 0);
    expect(rowBox.x + rowBox.width - (iconBox.x + iconBox.width), 'the cross from the right end of the row').toBeCloseTo(0, 0);
  });
}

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
