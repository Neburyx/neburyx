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

/** A pattern screen with a line under its title: the frame stands the cross at the middle of the two. */
test('stands the cross of a pattern screen at the middle of its title and the line under it', async ({ page }) => {
  await openOneEntity(page, SOURCE, 'AC-1');
  await page.getByRole('button', { name: 'Patterns', exact: true }).click();
  await page.locator('.floating-panel').getByRole('button', { name: 'New pattern' }).click();
  const panel = page.locator('.floating-panel');
  const [title, line, iconBox] = [await boxOf(panel.getByRole('heading', { level: 2 }).first()), await boxOf(panel.locator('.patterns-subhead')), await boxOf(panel.locator('.legend-close:visible .icon').first())];
  expect(iconBox.y + iconBox.height / 2 - (title.y + line.y + line.height) / 2, 'the cross from the middle of the two lines').toBeCloseTo(0, 0);
});

test('draws the heading row of the Expand relationships panel 20 high with the cross 3 below its top and flush right', async ({ page }) => {
  await page.route((url) => url.pathname === '/v1/graph/preview-expansion', async (route) => {
    const body = route.request().postDataJSON() as { sourceId: string; ref: { entityType: string; stableId: string } };
    await route.fulfill({ json: { ref: { sourceId: body.sourceId, ...body.ref }, total: { value: 40, quality: 'exact', scope: 'relationships' }, byType: [], byNeighborType: [], warnings: [], pageSize: 25, heavyOpThreshold: 500 } });
  });
  await openSample(page);
  await canvasOf(page).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  await page.keyboard.press('ContextMenu');
  await menuOf(page).first().getByRole('menuitem', { name: 'Expand with filters…', exact: true }).focus();
  await page.keyboard.press('Enter');
  const panel = page.getByRole('complementary', { name: 'Expand relationships' });
  await expect(panel).toBeVisible();
  const close = panel.locator('.legend-close').first();
  const [rowBox, iconBox] = [await boxOf(close.locator('xpath=..')), await boxOf(close.locator('.icon'))];
  expect([iconBox.width, iconBox.height], 'the cross').toEqual([14, 14]);
  expect(rowBox.height, 'the heading row').toBeGreaterThanOrEqual(20);
  expect(iconBox.y - rowBox.y, 'the cross below the top of the row').toBeCloseTo(3, 0);
  expect(rowBox.x + rowBox.width - (iconBox.x + iconBox.width), 'the cross from the right end of the row').toBeCloseTo(0, 0);
  expect((await boxOf(panel.getByRole('heading', { level: 2 }).first())).height, 'the title line').toBeCloseTo(20, 0);
});

/** The header of a selected entity has a caption above its title: the cross stands on the title's row, as on a plain header. */
test('keeps the cross of the captioned header of the Inspector on the title row and flush right', async ({ page }) => {
  await openSample(page);
  await canvasOf(page).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  const panel = page.getByRole('complementary', { name: 'Inspector' });
  await expect(panel.locator('.inspector-caption').first()).toBeVisible();
  const close = panel.locator('.legend-close').first();
  const [blockBox, iconBox, closeBox] = [await boxOf(close.locator('xpath=..')), await boxOf(close.locator('.icon')), await boxOf(close)];
  const [captionBox, titleBox] = [await boxOf(panel.locator('.inspector-caption').first()), await boxOf(panel.locator('.inspector-title').first())];
  expect(closeBox.height, 'the close box').toBeCloseTo(20, 0);
  expect(blockBox.y - (captionBox.y + captionBox.height), 'the title row below the caption').toBeCloseTo(12, 0);
  expect(iconBox.y - titleBox.y, 'the cross below the top of the title').toBeCloseTo(3, 0);
  expect(blockBox.x + blockBox.width - (iconBox.x + iconBox.width), 'the cross from the right end of the row').toBeCloseTo(0, 0);
  expect(titleBox.height, 'the title line').toBeCloseTo(20, 0);
});
