import { expect, test, type Page, type Route } from '@playwright/test';
import { drawer, entity, opened, tab } from './support/fixture-shape.ts';
import { INSURANCE_ORIGIN, INSURANCE_SOURCE } from './support/states.ts';
import { tableSets } from './support/table-sets.ts';
import { menuOf } from './support/workspace.ts';

/** The whole table by keyboard and screen reader: the Tab order of the drawer, the Columns tool, the grid's keys, the names and states a screen reader reads, and the focus kept through scrolling and changes. */

const grid = (page: Page) => drawer(page).locator('[aria-rowcount]');
const focusedName = (page: Page): Promise<string> => page.evaluate(() => {
  const active = document.activeElement;
  if (active === null) return '';
  const label = active.getAttribute('aria-label') ?? (active.getAttribute('aria-labelledby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join(' ').trim();
  const role = active.getAttribute('role') ?? (active.tagName === 'INPUT' ? 'textbox' : active.tagName.toLowerCase());
  return `${role}:${label === '' ? (active.textContent ?? '').trim().slice(0, 40) : label}`;
});

test.describe('the table by keyboard and screen reader', () => {
  test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  test('goes through the drawer in one Tab order, each stop named, the grid one stop, and back with Shift+Tab', async ({ page }) => {
    const shape = await opened(page);
    await drawer(page).getByRole('textbox', { name: 'Search rows' }).fill(`${shape.fixture.toLowerCase()}-1`);
    await tab(page, 'Entities').focus();
    const stops: string[] = [];
    for (let at = 0; at < 6; at += 1) {
      await page.keyboard.press('Tab');
      stops.push(await focusedName(page));
    }
    expect(stops.slice(0, 5)).toEqual(['button:Close table', 'button:Clear all filters and search', `button:Group by: None▾`, 'textbox:Search rows', 'button:Clear the search']);
    expect(stops[5]).toMatch(/^row:|^gridcell:|^rowheader:/);
    for (const expected of ['button:Clear the search', 'textbox:Search rows', 'button:Group by: None▾']) {
      await page.keyboard.press('Shift+Tab');
      expect(await focusedName(page)).toBe(expected);
    }
  });

  test('opens the Columns menu from its tool, moves inside it and gives the focus back to the tool on Esc', async ({ page }) => {
    await opened(page);
    const tool = page.getByRole('group', { name: 'Tools' }).getByRole('button', { name: 'Table columns' });
    await tool.focus();
    await page.keyboard.press('Enter');
    const menu = page.getByRole('dialog', { name: 'Columns' });
    await expect(menu.getByRole('checkbox', { name: 'Type' })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(menu.getByRole('button', { name: 'Close Columns' })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(tool).toBeFocused();
    await expect(menu).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(menu.getByRole('button', { name: 'Close Columns' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(tool).toBeFocused();
  });

  test('moves through rows, cells and headings by the arrows, Home and End; opens a row\'s menu by Shift+F10 and closes it to the row by Esc; selects all by the chord', async ({ page }) => {
    await opened(page);
    const first = grid(page).locator('[role="row"][data-row="0"]');
    await first.focus();
    await page.keyboard.press('End');
    await expect(grid(page).locator('[role="row"][data-row="8"]')).toBeFocused();
    await page.keyboard.press('Home');
    await expect(first).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(first.locator('[data-column="0"]')).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(grid(page).locator('[data-heading="0"]')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowLeft');
    await expect(first).toBeFocused();
    const selected = async (): Promise<number> => grid(page).locator('[role="row"][aria-selected="true"]').count();
    await page.keyboard.press('Space');
    expect(await selected()).toBe(1);
    await page.keyboard.press('ControlOrMeta+Space');
    expect(await selected()).toBe(1);
    await page.keyboard.press('Shift+F10');
    await expect(menuOf(page).first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menuOf(page)).toHaveCount(0);
    await expect(first).toBeFocused();
    await page.keyboard.press('ControlOrMeta+a');
    await expect(drawer(page).locator('.table-synced')).toHaveText(`${9} selected`);
  });

  test('is a grid with the rows counted, and while grouped a treegrid whose lines are renumbered after a fold, group rows at level 1', async ({ page }) => {
    await opened(page);
    await expect(grid(page)).toHaveAttribute('role', 'grid');
    await expect(grid(page)).toHaveAttribute('aria-rowcount', '10');
    await drawer(page).getByRole('button', { name: /^Group by: / }).click();
    await page.getByRole('menu', { name: 'Group by' }).getByRole('menuitemradio', { name: /^Type/ }).click();
    await expect(grid(page)).toHaveAttribute('role', 'treegrid');
    await expect(grid(page)).toHaveAttribute('aria-rowcount', '13');
    const group = grid(page).locator('[data-group]').first();
    await group.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(group).toHaveAttribute('aria-expanded', 'false');
    await expect(grid(page)).toHaveAttribute('aria-rowcount', '10');
    const indexes = await grid(page).locator('.table-rows [role="row"]').evaluateAll((rows) => rows.map((line) => `${line.getAttribute('aria-rowindex')}/${line.getAttribute('aria-level')}`));
    expect(indexes.map((entry) => Number(entry.split('/')[0]))).toEqual(indexes.map((_, at) => at + 2));
    expect(indexes[0]).toBe('2/1');
    await page.keyboard.press('ArrowRight');
    await expect(group).toHaveAttribute('aria-expanded', 'true');
  });

  test('names a sorted heading, an active filter\'s funnel and the no-match state as their features say', async ({ page }) => {
    await opened(page);
    const heading = drawer(page).getByRole('columnheader', { name: /^Entity/ });
    await heading.getByRole('button').first().click();
    await expect(heading).toHaveAttribute('aria-sort', 'ascending');
    await expect(page.locator('.table-sort-status')).toHaveText('Sorted by Entity, ascending.');
    await drawer(page).getByRole('columnheader', { name: /^Type/ }).getByRole('button', { name: /^Filter Type/ }).click();
    await page.locator('.table-filter').getByRole('checkbox').first().check();
    await page.keyboard.press('Escape');
    await expect(drawer(page).getByRole('button', { name: 'Filter Type, active' })).toBeVisible();
    await drawer(page).getByRole('textbox', { name: 'Search rows' }).fill('no row holds this');
    await expect(drawer(page).getByText('No rows match the search and filters.')).toBeVisible();
    expect((await tableSets(page)).listed).toEqual([]);
  });

  test('reaches the first and last of 5,000 rows from anywhere, and the focused row keeps the focus and follows its aria-rowindex through a scroll and a change of the rows', async ({ page }) => {
    test.setTimeout(180_000);
    await page.goto('/dev/fixture?rows=4880');
    await page.getByRole('button', { name: /^banking-demo/ }).first().click();
    await page.getByRole('button', { name: 'Load for the table' }).click();
    await page.getByRole('link', { name: 'Open Explore' }).click();
    await page.locator('.table-toggle').click({ timeout: 90_000 });
    await page.locator('.canvas-region').evaluate((element) => { element.style.display = 'none'; });
    await expect(grid(page)).toHaveAttribute('aria-rowcount', '5001');
    await grid(page).locator('[role="row"][data-row="0"]').focus();
    await page.keyboard.press('End');
    await expect(page.locator(':focus')).toHaveAttribute('aria-rowindex', '5001');
    await page.keyboard.press('Home');
    await expect(page.locator(':focus')).toHaveAttribute('aria-rowindex', '2');
    await page.keyboard.press('PageDown');
    await page.keyboard.press('PageDown');
    const item = await page.locator(':focus').getAttribute('data-item');
    await drawer(page).locator('.table-body').evaluate((body) => { body.scrollTop = body.scrollHeight / 2; });
    await expect(page.locator(':focus')).toHaveAttribute('data-item', item ?? '');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowDown');
    await expect(page.locator(':focus')).toHaveAttribute('data-item', item ?? '');
    const listed = (await tableSets(page)).listed;
    expect(listed).toHaveLength(5000);
    // a search changes the rows; the grid's one Tab stop follows the held row to its new place
    const stable = JSON.parse(item ?? '[]').at(-1) as string;
    await drawer(page).getByRole('textbox', { name: 'Search rows' }).fill(stable.slice(0, -1));
    const narrowed = (await tableSets(page)).listed;
    expect(narrowed.length).toBeLessThan(listed.length);
    expect(narrowed.indexOf(item ?? '')).not.toBe(listed.indexOf(item ?? ''));
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(page.locator(':focus')).toHaveAttribute('data-item', item ?? '');
    await expect(page.locator(':focus')).toHaveAttribute('aria-rowindex', String(narrowed.indexOf(item ?? '') + 2));
  });

  test('keeps the focus on its row while rows arrive from an expand, placed before it by the sort, its aria-rowindex following it', async ({ page }) => {
    const shape = await opened(page);
    const exact = (value: number) => ({ value, quality: 'exact', scope: 'relationships' });
    // two entities of type B that the Entity sort places before every fixture row, each linked to A2 by the first relationship type
    const arrived = [1, 2].map((index) => ({ ref: { sourceId: shape.sourceId, entityType: shape.b, stableId: `0-arrived-${index}` }, display: { title: `${shape.labelOf.get(shape.b) ?? shape.b} 0-arrived-${index}`, type: shape.b }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } }));
    const from = { sourceId: shape.sourceId, entityType: shape.a, stableId: `${shape.fixture.toLowerCase()}-2` };
    const links = arrived.map((node, at) => ({ ref: { sourceId: shape.sourceId, type: shape.first.type, from: shape.a, to: shape.b, stableId: `arrived-${at}` }, from, to: node.ref, type: shape.first.type, direction: 'from-to', semantics: 'stored', properties: [], evidenceRefs: [], qualityFlags: [] }));
    await page.route((url) => url.pathname === '/v1/graph/preview-expansion', (route) => route.fulfill({ json: { ref: from, total: exact(2), byType: [], byNeighborType: [{ entityType: shape.b, count: exact(2) }], warnings: [], pageSize: 25, heavyOpThreshold: 500 } }));
    const held: Route[] = [];
    await page.route((url) => url.pathname === '/v1/graph/expand', (route) => void held.push(route));
    await drawer(page).getByRole('columnheader', { name: /^Entity/ }).getByRole('button').first().click();
    const rowOf = (item: string) => grid(page).locator(`[role="row"][data-item="${item.replaceAll('"', '\\"')}"]`);
    const expanded = rowOf(entity(shape, shape.a, 2));
    await expanded.click();
    await expanded.press('Shift+F10');
    await menuOf(page).first().getByRole('menuitem', { name: /^Expand/ }).first().click();
    await expect.poll(() => held.length).toBeGreaterThan(0);
    // while the expand is under way the focus moves to a row of type C, which the sort (by type, then title) places after the arriving rows of type B
    const key = entity(shape, shape.c, 2);
    const row = rowOf(key);
    await row.focus();
    await expect(row).toBeFocused();
    const before = (await tableSets(page)).listed;
    for (const route of held.splice(0)) {
      const body = route.request().postDataJSON() as { neighborTypes?: string[] };
      await route.fulfill({ json: { ref: from, pageSize: 25, nodes: arrived, edges: links, pages: (body.neighborTypes ?? [shape.b]).map((neighborType) => ({ neighborType, returned: neighborType === shape.b ? 2 : 0, hasMore: false, matchingTotal: { value: neighborType === shape.b ? 2 : 0, quality: 'exact', scope: 'expand:page' } })), warnings: [] } });
    }
    await expect.poll(async () => (await tableSets(page)).listed.length).toBe(before.length + 2);
    const after = (await tableSets(page)).listed;
    expect(after.indexOf(key)).toBe(before.indexOf(key) + 2);
    await expect(row).toBeFocused();
    await expect(row).toHaveAttribute('aria-rowindex', String(after.indexOf(key) + 2));
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowUp');
    await expect(row).toBeFocused();
  });

  test('reaches the scope line\'s Undo of Show only these from the grid by Shift+Tab alone, and undoes the step by Enter', async ({ page }) => {
    await opened(page);
    const first = grid(page).locator('[role="row"][data-row="0"]');
    await first.focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Shift+Space');
    await page.keyboard.press('Shift+F10');
    await menuOf(page).first().getByRole('menuitem', { name: /^Show only these/ }).focus();
    await page.keyboard.press('Enter');
    const undo = page.locator('.graph-scope').getByRole('button', { name: 'Undo Show only these' });
    await expect(undo).toBeVisible();
    expect((await tableSets(page)).listed).toHaveLength(2);
    await grid(page).locator('[role="row"][data-row="0"]').focus();
    const passed: string[] = [];
    for (let step = 0; step < 40 && !(await undo.evaluate((button) => button === document.activeElement)); step += 1) {
      await page.keyboard.press('Shift+Tab');
      passed.push(await focusedName(page));
    }
    await expect(undo, `Shift+Tab from the grid passed ${JSON.stringify(passed)}`).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(undo).toHaveCount(0);
    expect((await tableSets(page)).listed).toHaveLength(9);
  });

  test('on the insurance pack\'s own source, names its types and headings from that profile', async ({ page }) => {
    const shape = await opened(page, 'T1', INSURANCE_ORIGIN, INSURANCE_SOURCE);
    const types = await grid(page).locator('[role="row"][data-item] [data-column="1"]').allTextContents();
    expect(new Set(types)).toEqual(new Set([shape.a, shape.b, shape.c].map((type) => shape.labelOf.get(type) ?? type)));
    await expect(grid(page).locator(`[role="row"][data-item="${entity(shape, shape.a, 1).replaceAll('"', '\\"')}"] [role="rowheader"]`)).toHaveText(`${shape.labelOf.get(shape.a) ?? shape.a} ${shape.fixture.toLowerCase()}-1`);
    await page.request.post(`${INSURANCE_ORIGIN}/__support/reset`);
  });
});
