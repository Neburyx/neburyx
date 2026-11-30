import { expect, test, type Locator, type Page } from '@playwright/test';
import { boxOf, styleOf } from './support/regions.ts';
import { canvasOf, openSample, openWithDraft, screenOf, tabTo, zoomOf } from './support/workspace.ts';

const ACCENT = 'rgb(82, 100, 167)';
const DRILL_SURFACE = 'rgb(234, 237, 247)';
const GONE_SURFACE = 'rgb(255, 243, 215)';

const toggle = (page: Page): Locator => page.locator('.table-toggle');
const drawer = (page: Page): Locator => page.getByRole('region', { name: 'Table', exact: true });
const dataRows = (page: Page): Locator => drawer(page).locator('[role="row"][data-row]');
const tab = (page: Page, name: 'Entities' | 'Relationships'): Promise<void> => drawer(page).getByRole('tab', { name: new RegExp(`^${name}`) }).click();
const status = (page: Page): Locator => drawer(page).locator('.table-synced');
const said = (page: Page): Locator => drawer(page).getByRole('status').first();
const bar = (page: Page): Locator => drawer(page).locator('.table-drill-bar');
const link = (row: Locator, at = 0): Locator => row.locator('.table-link').nth(at);
const itemOf = (row: Locator): Promise<string> => row.getAttribute('data-item').then((key) => key ?? '');
const focusedItem = (page: Page): Promise<string> => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset['item'] ?? '');
const css = async (target: Locator, property: string): Promise<string | undefined> => (await styleOf(target, [property]))[property];
const tip = (page: Page, words: string): Locator => page.getByRole('tooltip').filter({ hasText: words });
const stableOf = (key: string): string => String((JSON.parse(key) as string[]).at(-1));

async function openTable(page: Page, query = '?dock=none'): Promise<void> {
  await openSample(page, query);
  await toggle(page).click();
  await expect(drawer(page)).toBeVisible();
  // the drawer opens under the pointer, which would show the tip of whatever name is there
  await page.mouse.move(0, 0);
}

/** How far an entity stands from the middle of what is left when each cover takes its own side of the canvas. */
async function offCentre(page: Page, key: string): Promise<number> {
  const canvas = await boxOf(canvasOf(page));
  const strip = await boxOf(page.locator('.region-tool-strip'));
  const right = (await page.locator('.floating-panel').count()) === 0 ? canvas.x + canvas.width : (await boxOf(page.locator('.floating-panel'))).x;
  const top = await Promise.all([page.locator('.graph-scope'), page.getByRole('toolbar', { name: 'Selection actions' })].map(async (cover) => ((await cover.count()) === 0 ? canvas.y : (await boxOf(cover)).y + (await boxOf(cover)).height)));
  const bottom = await Promise.all([page.locator('.region-toggles'), page.locator('.region-zoom-controls')].map(async (cover) => (await boxOf(cover)).y));
  const centre = { x: (strip.x + strip.width + right) / 2, y: (Math.max(...top) + Math.min(...bottom)) / 2 };
  const at = await screenOf(page, stableOf(key));
  return Math.max(Math.abs(at.x - centre.x), Math.abs(at.y - centre.y));
}

test.describe('the drill between the two tabs', () => {
  test('drills, reads, opens an end and comes back by the keyboard alone', async ({ page }) => {
    await openTable(page);
    const entity = await itemOf(dataRows(page).first());
    const name = (await link(dataRows(page).first()).textContent()) ?? '';
    await tabTo(page, drawer(page).getByRole('tab', { selected: true }));
    // the tab, ⌄, Group by, Search rows, then the table
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect.poll(() => focusedItem(page)).toBe(entity);
    await page.keyboard.press('ArrowRight');
    await expect(tip(page, `Show relationships of ${name}`)).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(bar(page).locator('.table-bar-sentence')).toContainText(`Relationships of ${name} · `);
    const listed = await dataRows(page).count();
    expect(listed).toBeGreaterThan(0);
    await expect(said(page)).toContainText(`Relationships of ${name}: ${listed} of `);
    await expect(status(page)).toHaveText('1 selected · 1 not listed');
    await expect.poll(() => focusedItem(page)).toBe(await itemOf(dataRows(page).first()));

    // the second column is From
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    const end = (await link(dataRows(page).first()).textContent()) ?? '';
    await expect(tip(page, `Open ${end} in Entities`)).toBeVisible();
    const zoom = await zoomOf(page);
    await page.keyboard.press('Enter');
    await expect(drawer(page).getByRole('tab', { selected: true })).toContainText('Entities');
    await expect(said(page)).toContainText(`${end} selected. 1 selected.`);
    const opened = await focusedItem(page);
    await expect(drawer(page).locator('[role="row"][aria-selected="true"]')).toHaveAttribute('data-item', opened);
    await expect.poll(() => offCentre(page, opened)).toBeLessThan(2);
    expect(await zoomOf(page)).toBe(zoom);

    await tabTo(page, drawer(page).getByRole('tab', { selected: true }));
    await page.keyboard.press('ArrowRight');
    await tabTo(page, bar(page).getByRole('button', { name: `Back to ${name} in Entities` }));
    expect(await css(bar(page).locator('.table-drill-back'), 'outline-color')).toBe(ACCENT);
    expect(await css(bar(page).locator('.table-drill-back'), 'outline-offset')).toBe('2px');
    await page.keyboard.press('Enter');
    await expect.poll(() => focusedItem(page)).toBe(entity);
    await expect(said(page)).toContainText(`${name} selected. 1 selected.`);

    await tab(page, 'Relationships');
    await expect(dataRows(page)).toHaveCount(listed);
    await tabTo(page, bar(page).getByRole('button', { name: 'Show all relationships' }));
    await page.keyboard.press('Enter');
    await expect(bar(page)).toHaveCount(0);
    await expect.poll(() => focusedItem(page)).toBe(await itemOf(dataRows(page).first()));
  });

  test('opens the row menus by pointer and by key, and gives the focus back to the row', async ({ page }) => {
    await openTable(page);
    const first = dataRows(page).first();
    const name = (await link(first).textContent()) ?? '';
    await first.locator('[data-column="1"]').click({ button: 'right' });
    const menu = page.getByRole('menu', { name });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitem')).toHaveText([/^Show relationships$/, /^Inspect↵$/, /^Expand/, /^Find paths between$/, /^Pin/, /^Hide/, /^Show only these$/, /^Copy ID/]);
    expect((await boxOf(menu)).width).toBeCloseTo(248, 0);
    expect((await boxOf(menu)).height).toBeGreaterThanOrEqual(289);
    expect((await boxOf(menu)).height).toBeLessThanOrEqual(293);
    await expect(menu.getByRole('menuitem').first()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(first).toBeFocused();
    await expect(first).toHaveAttribute('aria-selected', 'true');

    await page.keyboard.press('Shift+F10');
    await expect(menu).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(bar(page)).toBeVisible();

    await dataRows(page).first().focus();
    await page.keyboard.press('ContextMenu');
    const relationship = page.getByRole('menu');
    await expect(relationship.getByRole('menuitem')).toHaveCount(4);
    expect((await boxOf(relationship)).height).toBeGreaterThanOrEqual(168);
    expect((await boxOf(relationship)).height).toBeLessThanOrEqual(172);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(drawer(page).getByRole('tab', { selected: true })).toContainText('Entities');
    await expect(drawer(page).locator('[role="row"][aria-selected="true"]')).toHaveCount(1);
  });

  test('turns the bar of a hidden entity into a warning', async ({ page }) => {
    await openTable(page);
    const first = dataRows(page).first();
    const name = (await link(first).textContent()) ?? '';
    await link(first).click();
    await expect(bar(page)).toBeVisible();
    await tab(page, 'Entities');
    await dataRows(page).first().locator('[data-column="1"]').click();
    await canvasOf(page).focus();
    await page.keyboard.press('Delete');
    await tab(page, 'Relationships');
    const gone = drawer(page).locator('.table-gone-bar');
    await expect(gone.locator('.table-bar-sentence')).toContainText(`${name} is no longer shown`);
    expect(await css(gone, 'background-color')).toBe(GONE_SURFACE);
    expect((await boxOf(gone)).height).toBeCloseTo(32, 0);
    await gone.getByRole('button', { name: 'Dismiss the note about the entity' }).click();
    await expect(gone).toHaveCount(0);
    await expect.poll(() => focusedItem(page)).toBe(await itemOf(dataRows(page).first()));
  });

  test('asks the server only what a selection of the same entity asks', async ({ page }) => {
    await openWithDraft(page, ['AC-1', 'AC-2', 'AC-3'], (index) => ({ x: -index * 200, y: index * 120 }));
    const recorded = async (act: () => Promise<void>): Promise<string[]> => {
      await page.reload();
      await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '3');
      await page.waitForLoadState('networkidle');
      await toggle(page).click();
      const asked: string[] = [];
      const record = (request: { method(): string; url(): string }): void => {
        const { pathname } = new URL(request.url());
        // the draft is saved by what the canvas moves, which is not a read
        if (pathname.startsWith('/v1') && !pathname.endsWith('/draft')) asked.push(`${request.method()} ${pathname}`);
      };
      page.on('request', record);
      await act();
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(500);
      page.off('request', record);
      return asked.sort();
    };
    const drilled = await recorded(async () => {
      await link(dataRows(page).first()).click();
      await expect(bar(page)).toBeVisible();
      await bar(page).getByRole('button', { name: 'Show all relationships' }).click();
    });
    const selected = await recorded(() => dataRows(page).first().locator('[data-column="1"]').click());
    expect(drilled).toEqual(selected);
  });
});

/** The bar against its frames: one line of 32 in a wide drawer, two of 32 beside the comparison, the headings under it. */
for (const { width, beside, wide, lines } of [
  { width: 1440, beside: false, wide: 1384, lines: 1 },
  { width: 1280, beside: false, wide: 1224, lines: 1 },
  { width: 1280, beside: true, wide: 612, lines: 2 },
]) {
  test.describe(`the bar of a narrowing at ${width}${beside ? ' beside the comparison' : ''}`, () => {
    test.use({ viewport: { width, height: 900 } });

    test('stands over the headings as drawn, with both ways out inside the drawer', async ({ page }) => {
      await openTable(page, beside ? '?compare=on' : '?dock=none');
      if (beside) {
        await canvasOf(page).focus();
        await page.keyboard.press('ControlOrMeta+a');
        await page.getByRole('toolbar', { name: 'Selection actions' }).getByRole('button', { name: /^Compare/ }).click();
        await expect(page.getByRole('complementary', { name: 'Compare' })).toBeVisible();
      }
      await link(dataRows(page).first()).click();
      await expect(bar(page)).toBeVisible();
      await expect(bar(page)).toHaveAttribute('data-lines', String(lines));
      const open = await boxOf(drawer(page));
      const box = await boxOf(bar(page));
      // under 1100 px the search and count stand on their own row between the tab strip and the bar
      const controls = drawer(page).locator('.table-controls-row');
      const tabs = await boxOf((await controls.count()) > 0 ? controls : drawer(page).locator('.table-tabs'));
      const head = await boxOf(drawer(page).getByRole('columnheader').first());
      expect(open.width).toBeCloseTo(wide, 0);
      expect(box.height).toBeCloseTo(lines * 32, 0);
      expect(box.y).toBeCloseTo(tabs.y + tabs.height, 0);
      expect(head.y).toBeGreaterThanOrEqual(box.y + box.height - 0.5);
      expect(await css(bar(page), 'background-color')).toBe(DRILL_SURFACE);
      const back = await boxOf(bar(page).locator('.table-drill-back'));
      const all = await boxOf(bar(page).getByRole('button', { name: 'Show all relationships' }));
      const sentence = await boxOf(bar(page).locator('.table-bar-sentence'));
      expect(sentence.x - box.x).toBeCloseTo(16, 0);
      expect(box.x + box.width - (all.x + all.width)).toBeCloseTo(16, 0);
      if (lines === 1) {
        expect(back.x - (sentence.x + sentence.width)).toBeCloseTo(24, 0);
        expect(Math.abs(back.y - all.y)).toBeLessThan(1);
      } else {
        expect(back.x - box.x).toBeCloseTo(16, 0);
        expect(back.y).toBeGreaterThanOrEqual(box.y + 32);
      }
    });
  });
}
