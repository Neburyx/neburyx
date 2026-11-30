import { expect, test, type Locator, type Page } from '@playwright/test';
import { boxOf, styleOf } from './support/regions.ts';
import { canvasOf, drawing, openSample, openWithDraft, tabTo } from './support/workspace.ts';

const toggle = (page: Page): Locator => page.locator('.table-toggle');
const drawer = (page: Page): Locator => page.getByRole('region', { name: 'Table', exact: true });
const dataRows = (page: Page): Locator => drawer(page).locator('[role="row"][data-row]');
const menu = (page: Page): Locator => page.getByRole('menu');
const item = (page: Page, name: string | RegExp): Locator => menu(page).getByRole('menuitem', { name });
const bar = (page: Page): Locator => page.getByRole('toolbar', { name: 'Selection actions' });
const scope = (page: Page): Locator => page.getByRole('group', { name: 'Graph scope' });
const css = async (target: Locator, property: string): Promise<string | undefined> => (await styleOf(target, [property]))[property];
const pick = (row: Locator): Locator => row.locator('[data-column="1"]');

/** The menu as it reads, with a line where parts are divided. */
const reads = (page: Page): Promise<string[]> => menu(page).locator('[role="menuitem"], [role="separator"]').evaluateAll((parts) => parts.map((part) => (part.getAttribute('role') === 'separator' ? '—' : (part.textContent ?? ''))));

async function openTable(page: Page, query: string): Promise<void> {
  await openSample(page, query);
  await toggle(page).click();
  await expect(drawer(page)).toBeVisible();
  await page.mouse.move(0, 0);
}

async function openAccounts(page: Page): Promise<void> {
  await openWithDraft(page, ['AC-1', 'AC-2', 'AC-3'], (index) => ({ x: -index * 200, y: index * 120 }));
  await page.reload();
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '3');
  await page.waitForLoadState('networkidle');
  await toggle(page).click();
  await page.mouse.move(0, 0);
}

/** What an action leaves and asks for: the scope lines, the drawn entities and the reads sent. */
async function outcome(page: Page, act: () => Promise<void>): Promise<{ scope: string; drawn: string | null; rows: number; asked: string[] }> {
  await openAccounts(page);
  await pick(dataRows(page).nth(0)).click();
  await pick(dataRows(page).nth(1)).click({ modifiers: ['Shift'] });
  await page.waitForLoadState('networkidle');
  const asked: string[] = [];
  const record = (request: { method(): string; url(): string }): void => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith('/v1') && !pathname.endsWith('/draft')) asked.push(`${request.method()} ${pathname}`);
  };
  page.on('request', record);
  await act();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(500);
  page.off('request', record);
  return { scope: await scope(page).innerText(), drawn: await canvasOf(page).getAttribute('data-drawn-entities'), rows: await dataRows(page).count(), asked: asked.sort() };
}

test.describe('the actions of a table row', () => {
  for (const name of ['Hide', 'Pin', 'Expand', 'Find paths between', 'Show only these', 'Compare']) {
    test(`does with ${name} from a row what the selection bar does, and asks the same`, async ({ page }) => {
      const byRow = await outcome(page, async () => {
        await pick(dataRows(page).nth(0)).click({ button: 'right' });
        await item(page, new RegExp(`^${name}`)).click();
      });
      const byBar = await outcome(page, () => bar(page).getByRole('button', { name: new RegExp(`^${name}`) }).click());
      expect(byRow).toEqual(byBar);
    });
  }

  test('keeps canvas, table and scope lines together through Show only these and its Undo', async ({ page }) => {
    await openAccounts(page);
    await pick(dataRows(page).nth(0)).click({ button: 'right' });
    await item(page, 'Show only these').click();
    await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '1');
    await expect(dataRows(page)).toHaveCount(1);
    await expect(scope(page).locator('p').nth(2)).toHaveText('2 entities hidden by Show only these · Undo · Show 2');
    await expect(scope(page).getByRole('button', { name: /^Show \d/ })).toHaveCount(1);
    await scope(page).getByRole('button', { name: 'Undo Show only these' }).click();
    await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '3');
    await expect(dataRows(page)).toHaveCount(3);
    await expect(scope(page).locator('p')).toHaveCount(2);
  });

  test('counts the step’s entities as hidden from view, with Show, after a reload', async ({ page }) => {
    await openAccounts(page);
    const id = page.url().split('/').pop() ?? '';
    await pick(dataRows(page).nth(0)).click({ button: 'right' });
    await item(page, 'Show only these').click();
    await expect(scope(page).locator('p')).toHaveCount(3);
    const storedHidden = async (): Promise<number> => {
      const body = (await (await page.request.get(`/v1/investigations/${id}`)).json()) as { draft: { layout: { nodes: { hidden: boolean }[] } } };
      return body.draft.layout.nodes.filter((node) => node.hidden).length;
    };
    await expect.poll(storedHidden, { message: 'the autosave stored what the step hid', timeout: 20_000 }).toBe(2);
    await page.reload();
    await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '1');
    await expect(scope(page).locator('p')).toHaveCount(2);
    await expect(scope(page).locator('p').nth(0)).toContainText('2 hidden from view · Show 2');
    await toggle(page).click();
    await expect(dataRows(page)).toHaveCount(1);
    await scope(page).getByRole('button', { name: /^Show 2/ }).click();
    await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '3');
    await expect(dataRows(page)).toHaveCount(3);
  });

  test('keeps only the kept member’s group of collapsed groups, and Undo brings every group back', async ({ page }) => {
    await openSample(page);
    await page.getByRole('group', { name: 'Tools' }).getByRole('button', { name: 'Group loaded nodes' }).click();
    const panel = page.locator('.group-panel');
    await panel.getByRole('radio', { name: 'Entity type' }).click();
    await panel.getByRole('button', { name: 'Collapse all' }).click();
    await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '0');
    const cards = async (): Promise<number> => (await drawing(page)).cards.length;
    await expect.poll(cards).toBeGreaterThan(1);
    const groups = await cards();
    await toggle(page).click();
    await expect(dataRows(page)).toHaveCount(10);
    await pick(dataRows(page).nth(0)).click({ button: 'right' });
    await item(page, 'Show only these').click();
    await expect(dataRows(page)).toHaveCount(1);
    await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '0');
    await expect(scope(page).locator('p').nth(2)).toHaveText('9 entities hidden by Show only these · Undo · Show 9');
    // a group with no kept member is not drawn
    await expect.poll(cards).toBe(1);
    await scope(page).getByRole('button', { name: 'Undo Show only these' }).click();
    await expect(dataRows(page)).toHaveCount(10);
    await expect.poll(cards).toBe(groups);
  });

  test('opens and acts by the keyboard alone, and copies the IDs to the clipboard', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await openAccounts(page);
    await tabTo(page, drawer(page).getByRole('tab', { selected: true }));
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(dataRows(page).nth(0)).toBeFocused();
    await page.keyboard.press('Space');
    await page.keyboard.press('ControlOrMeta+c');
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('AC-');
    const one = await page.evaluate(() => navigator.clipboard.readText());
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Shift+F10');
    await expect(menu(page)).toBeVisible();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).not.toBe(one);
    expect((await page.evaluate(() => navigator.clipboard.readText())).split('\n')).toHaveLength(3);
    await expect(drawer(page).getByRole('status').first()).toContainText('Copied 3 IDs');
    await page.keyboard.press('p');
    await expect(bar(page).getByRole('button', { name: 'Unpin' })).toBeVisible();
    await page.keyboard.press('Delete');
    await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '0');
  });

  test('draws the menus at the size of their frames', async ({ page }) => {
    await openTable(page, '?compare=on&evidence=on');
    await pick(dataRows(page).nth(0)).click({ button: 'right' });
    await expect(menu(page)).toBeVisible();
    expect((await reads(page)).map((part) => part.replace(/(⌘C|Ctrl\+C|↵|⌫|Del|E|P)$/, ''))).toEqual(['Show relationships', '—', 'Inspect', '—', 'Expand', 'Find paths between', 'Pin', 'Hide', 'Show only these', '—', 'Copy ID']);
    expect((await boxOf(menu(page))).height).toBeGreaterThanOrEqual(289);
    expect((await boxOf(menu(page))).height).toBeLessThanOrEqual(293);
    expect((await boxOf(menu(page))).width).toBeCloseTo(248, 0);
    expect(await css(menu(page), 'border-top-left-radius')).toBe('8px');
    await page.keyboard.press('Escape');

    await pick(dataRows(page).nth(1)).click({ modifiers: ['Shift'] });
    await pick(dataRows(page).nth(1)).click({ button: 'right' });
    await expect(menu(page).locator('.menu-header-title')).toHaveText('2 selected');
    await expect(item(page, /^Compare/)).toBeVisible();
    await page.keyboard.press('Escape');

    await drawer(page).getByRole('tab', { name: /^Relationships/ }).click();
    await pick(dataRows(page).nth(0)).click({ button: 'right' });
    await expect(item(page, 'Why is this relationship here?')).toBeVisible();
    await expect(menu(page).getByRole('menuitem', { name: /^Highlight endpoints/ })).toHaveCount(0);
    expect((await boxOf(menu(page))).width).toBeCloseTo(248, 0);
  });

  test('shows a refusal of the bar in its box under the bar', async ({ page }) => {
    await openTable(page, '?compare=on');
    await pick(dataRows(page).nth(0)).click();
    await drawer(page).getByRole('tab', { name: /^Relationships/ }).click();
    await pick(dataRows(page).nth(0)).click({ modifiers: ['Shift'] });
    await bar(page).getByRole('button', { name: /^Compare/ }).click();
    const refusal = bar(page).locator('.selection-refusal');
    await expect(refusal).toBeVisible();
    const [box, over] = [await boxOf(refusal), await boxOf(bar(page))];
    expect(box.width).toBeCloseTo(380, 0);
    expect(box.height).toBeCloseTo(32, 0);
    expect(box.y - (over.y + over.height)).toBeCloseTo(8, 0);
    expect(Math.abs(box.x + box.width / 2 - (over.x + over.width / 2))).toBeLessThan(1);
    expect(await css(refusal, 'background-color')).toBe('rgb(255, 243, 215)');
    expect(await css(refusal, 'color')).toBe('rgb(153, 97, 13)');
  });
});
