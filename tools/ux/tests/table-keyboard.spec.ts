import { expandRequestSchema, sourceProfileSchema } from '@neburyx/contracts';
import { expect, test, type Page, type Route } from '@playwright/test';
import { makeFixture } from '../src/support-fixtures.ts';
import { drawer, entity, opened, tab } from './support/fixture-shape.ts';
import { INSURANCE_ORIGIN, INSURANCE_SOURCE } from './support/states.ts';
import { expectSameKeys, tableSets } from './support/table-sets.ts';
import { menuOf } from './support/workspace.ts';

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
      const body = expandRequestSchema.parse(route.request().postDataJSON());
      await route.fulfill({ json: { ref: from, pageSize: 25, nodes: arrived, edges: links, pages: body.neighborTypes.map((neighborType) => ({ neighborType, returned: neighborType === shape.b ? 2 : 0, hasMore: false, matchingTotal: { value: neighborType === shape.b ? 2 : 0, quality: 'exact', scope: 'expand:page' } })), warnings: [] } });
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

  test('opens a data row\'s menu by the context-menu key and closes it to the row by Esc; Ctrl or ⌘+Enter and Shift+Enter do nothing, Enter inspects', async ({ page }) => {
    const shape = await opened(page);
    const row = grid(page).locator('[role="row"][data-row="0"]');
    await row.focus();
    await page.keyboard.press('ContextMenu');
    await expect(menuOf(page).first()).toBeVisible();
    await expect(menuOf(page).first().getByRole('menuitem').first()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menuOf(page)).toHaveCount(0);
    await expect(row).toBeFocused();
    // the menu selected the first row; the chords are tried on the second, which nothing has opened yet
    await page.keyboard.press('ArrowDown');
    const second = grid(page).locator('[role="row"][data-row="1"]');
    await expect(second).toBeFocused();
    const inspector = page.getByRole('complementary', { name: 'Inspector' }).getByRole('heading', { name: (await second.locator('[role="rowheader"]').textContent()) ?? '' });
    await expect(inspector).toHaveCount(0);
    const selected = () => grid(page).locator('[role="row"][aria-selected="true"]').evaluateAll((rows) => rows.map((line) => line.getAttribute('data-item')));
    const before = await selected();
    for (const chord of ['ControlOrMeta+Enter', 'Shift+Enter']) {
      await page.keyboard.press(chord);
      await expect(second).toBeFocused();
      expect(await selected(), chord).toEqual(before);
      await expect(inspector, chord).toHaveCount(0);
    }
    await page.keyboard.press('Enter');
    await expect(inspector).toBeVisible();
    expect(shape.a).not.toBe('');
  });

  test('takes the drill\'s bar into the Tab order: Shift+Tab from the grid passes Show all, Back, then every stop to the tab, each named; Back by Enter returns to the row', async ({ page }) => {
    await opened(page);
    const row = grid(page).locator('[role="row"][data-row="0"]');
    const key = (await row.getAttribute('data-item')) ?? '';
    const name = (await row.locator('.table-link').first().textContent()) ?? '';
    await row.focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await expect(drawer(page).locator('.table-drill-bar')).toBeVisible();
    await expect(tab(page, 'Relationships')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator(':focus')).toHaveAttribute('role', /row|gridcell|rowheader/);
    const stops: string[] = [];
    for (let step = 0; step < 6; step += 1) {
      await page.keyboard.press('Shift+Tab');
      stops.push(await focusedName(page));
    }
    // the Relationships tab has no search or filter of its own yet, so Clear all and the search's × are not stops
    expect(stops.slice(0, 5)).toEqual(['button:Show all relationships', `button:Back to ${name} in Entities`, 'textbox:Search rows', 'button:Group by: None▾', 'button:Close table']);
    expect(stops[5]).toMatch(/^tab:Relationships/);
    for (let step = 0; step < 4; step += 1) await page.keyboard.press('Tab');
    expect(await focusedName(page)).toBe(`button:Back to ${name} in Entities`);
    await page.keyboard.press('Enter');
    await expect(tab(page, 'Entities')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator(':focus')).toHaveAttribute('data-item', key);
  });

  test('opens each kind of column filter by the keyboard: Right arrow to the funnel, Enter puts the focus inside, Esc gives it back to the funnel, which then reads active', async ({ page }) => {
    const shape = await opened(page);
    await grid(page).locator('[role="row"][data-row="0"]').focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowUp');
    await expect(grid(page).locator('[data-heading="0"]')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    expect(await focusedName(page)).toBe('button:Filter Entity');
    await page.keyboard.press('Enter');
    await expect(page.locator('.table-filter')).toBeVisible();
    await expect(page.locator(':focus')).toHaveJSProperty('tagName', 'INPUT');
    await page.keyboard.type(`${shape.fixture.toLowerCase()}-1`);
    await page.keyboard.press('Escape');
    await expect(page.locator('.table-filter')).toHaveCount(0);
    expect(await focusedName(page)).toBe('button:Filter Entity, active');
    await expect.poll(async () => (await tableSets(page)).listed.length).toBe(3);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    expect(await focusedName(page)).toBe('button:Filter Type');
    await page.keyboard.press('Enter');
    await expect(page.locator(':focus')).toHaveAttribute('type', 'checkbox');
    await page.keyboard.press('Space');
    await page.keyboard.press('Escape');
    expect(await focusedName(page)).toBe('button:Filter Type, active');
    await expect.poll(async () => (await tableSets(page)).listed.length).toBe(1);
    for (let step = 0; step < 4 && !(await focusedName(page)).startsWith('button:Filter Last observed'); step += 1) await page.keyboard.press('ArrowRight');
    expect(await focusedName(page)).toMatch(/^button:Filter Last observed/);
    await page.keyboard.press('Enter');
    await expect(page.locator(':focus')).toHaveJSProperty('tagName', 'INPUT');
    await page.keyboard.press('Escape');
    expect(await focusedName(page)).toMatch(/^button:Filter Last observed(?!.*, active$)/);
  });

  test('opens a number column\'s filter by the keyboard: Right arrow to its funnel, Enter into Minimum, a range typed and applied, Esc back to the funnel, which reads active', async ({ page }) => {
    const shape = await opened(page);
    const profile = sourceProfileSchema.parse(await (await page.request.get(`/v1/sources/${shape.sourceId}/profile`)).json());
    const fixture = makeFixture(shape.fixture, shape.sourceId, profile, false);
    const typeA = profile.entityTypes.find((entry) => entry.type === shape.a);
    // a number property of A that no one masks, and the value A1 holds in it
    const first = fixture.loadedNodes.find((node) => node.ref.entityType === shape.a && node.ref.stableId === `${shape.fixture.toLowerCase()}-1`);
    const finite = (value: unknown): value is number => Number.isFinite(value);
    const chosen = first?.properties.find((property) => finite(property.value) && !property.masked && !(typeA?.pii ?? []).includes(property.key));
    if (chosen === undefined || !finite(chosen.value)) throw new Error('A1 holds no plain number on this pack');
    const value = chosen.value;
    const label = typeA?.propertyDisplay?.[chosen.key]?.label ?? chosen.key;
    const unit = typeA?.propertyDisplay?.[chosen.key]?.unit;
    const heading = unit === undefined ? label : `${label} (${unit})`;
    // the rows whose value for the property is exactly A1's: the range is that one value
    const expected = fixture.loadedNodes.filter((node) => node.properties.some((property) => property.key === chosen.key && property.value === value)).map((node) => JSON.stringify(['node', shape.sourceId, node.ref.entityType, node.ref.stableId]));
    // the range keeps some rows and drops others
    expect(expected.length).toBeGreaterThan(0);
    expect(expected.length).toBeLessThan(fixture.loadedNodes.length);
    const tool = page.getByRole('group', { name: 'Tools' }).getByRole('button', { name: 'Table columns' });
    await tool.click();
    const menu = page.getByRole('dialog', { name: 'Columns' });
    await menu.locator('.table-columns-properties li').filter({ has: page.locator('.table-columns-label', { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) }).getByRole('checkbox').check();
    await page.keyboard.press('Escape');
    await grid(page).locator('[role="row"][data-row="0"]').focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowUp');
    const funnel = `button:Filter ${heading}`;
    for (let step = 0; step < 24 && (await focusedName(page)) !== funnel; step += 1) await page.keyboard.press('ArrowRight');
    expect(await focusedName(page)).toBe(funnel);
    await page.keyboard.press('Enter');
    const popover = page.locator('.table-filter');
    await expect(popover.getByRole('textbox', { name: 'Minimum' })).toBeFocused();
    await expect(popover.getByRole('textbox', { name: 'Maximum' })).toHaveCount(1);
    await page.keyboard.type(String(value));
    await page.keyboard.press('Tab');
    await expect(popover.getByRole('textbox', { name: 'Maximum' })).toBeFocused();
    await page.keyboard.type(String(value));
    await page.keyboard.press('Tab');
    await expect.poll(async () => (await tableSets(page)).listed.length).toBe(expected.length);
    expectSameKeys((await tableSets(page)).listed, expected, 'the number range');
    await page.keyboard.press('Escape');
    await expect(popover).toHaveCount(0);
    expect(await focusedName(page)).toBe(`${funnel}, active`);
  });

  test('says an export ready and an export refused in the table\'s polite status, the menu\'s buttons named', async ({ page }) => {
    await opened(page);
    const said = page.locator('p.visually-hidden[aria-live="polite"]').filter({ hasText: /Export|export/ });
    const tool = page.getByRole('group', { name: 'Tools' }).getByRole('button', { name: 'Table columns' });
    await tool.focus();
    await page.keyboard.press('Enter');
    const menu = page.getByRole('dialog', { name: 'Columns' });
    await menu.getByRole('button', { name: /^Export table \(CSV\)/ }).focus();
    await page.keyboard.press('Enter');
    await expect(menu.getByRole('button', { name: 'Download CSV' })).toBeVisible();
    await expect(said).toHaveText('Export ready · 9 of 9 loaded rows');
    await expect(page.getByRole('alert')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.request.post('/__support/export-mode', { data: { mode: 'large' } });
    await page.request.post('/__support/reset');
    await opened(page);
    await page.request.post('/__support/export-mode', { data: { mode: 'large' } });
    await tool.focus();
    await page.keyboard.press('Enter');
    await menu.getByRole('button', { name: /^Export table \(CSV\)/ }).focus();
    await page.keyboard.press('Enter');
    await expect(said).toHaveText(/^Too large to export/);
    await expect(menu.getByRole('button', { name: 'Download CSV' })).toHaveCount(0);
  });

  test('is a treegrid while grouped: group rows at level 1 with their counts and members at level 2, consecutive indices; Space on a group row folds it and selects nothing, Shift+F10 and the menu key open nothing there', async ({ page }) => {
    await opened(page);
    await drawer(page).getByRole('button', { name: /^Group by: / }).click();
    await page.getByRole('menu', { name: 'Group by' }).getByRole('menuitemradio', { name: /^Type/ }).click();
    await expect(grid(page)).toHaveAttribute('role', 'treegrid');
    const lines = await grid(page).locator('.table-rows [role="row"]').evaluateAll((rows) => rows.map((line) => ({ group: line.hasAttribute('data-group'), level: line.getAttribute('aria-level'), index: Number(line.getAttribute('aria-rowindex')), selected: line.getAttribute('aria-selected'), count: line.querySelector('.table-group-count')?.textContent ?? '' })));
    expect(lines).toHaveLength(12);
    expect(lines.map((line) => line.index)).toEqual(lines.map((_, at) => at + 2));
    expect(lines.filter((line) => line.group).map((line) => line.level)).toEqual(['1', '1', '1']);
    expect(lines.filter((line) => !line.group).every((line) => line.level === '2')).toBe(true);
    expect(lines.filter((line) => line.group).map((line) => line.count)).toEqual(['3 loaded rows', '3 loaded rows', '3 loaded rows']);
    expect(lines.filter((line) => line.group).every((line) => line.selected === null)).toBe(true);
    const group = grid(page).locator('[data-group]').first();
    await group.focus();
    for (const key of ['Shift+F10', 'ContextMenu']) {
      await page.keyboard.press(key);
      await expect(menuOf(page), key).toHaveCount(0);
    }
    await page.keyboard.press('Space');
    await expect(group).toHaveAttribute('aria-expanded', 'false');
    await expect(grid(page).locator('[role="row"][aria-selected="true"]')).toHaveCount(0);
    await expect(grid(page)).toHaveAttribute('aria-rowcount', '10');
  });

  test.describe('Copy IDs by its key', () => {
    test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

    test('copies the selected rows\' IDs from the grid, said in the canvas\'s polite status; in Search rows the chords select and copy the field\'s text and leave the rows alone', async ({ page }) => {
      const shape = await opened(page);
      const first = grid(page).locator('[role="row"][data-row="0"]');
      await first.focus();
      await page.keyboard.press('Space');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Shift+Space');
      await page.keyboard.press('ControlOrMeta+c');
      await expect(page.locator('[aria-live="polite"]').filter({ hasText: 'Copied 2 IDs' })).toHaveCount(1);
      await expect(page.getByRole('alert')).toHaveCount(0);
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      for (const index of [1, 2]) expect(copied).toContain(`${shape.fixture.toLowerCase()}-${index}`);
      const search = drawer(page).getByRole('textbox', { name: 'Search rows' });
      await search.fill('field text');
      await search.focus();
      await page.keyboard.press('ControlOrMeta+a');
      expect(await search.evaluate((field) => [(field as HTMLInputElement).selectionStart, (field as HTMLInputElement).selectionEnd])).toEqual([0, 10]);
      await expect(drawer(page).locator('.table-synced')).toHaveText(/^2 selected/);
      await page.keyboard.press('ControlOrMeta+c');
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('field text');
    });

    test('says a refused copy as an alert', async ({ page }) => {
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('refused')), readText: () => Promise.resolve('') }, configurable: true });
      });
      await opened(page);
      await grid(page).locator('[role="row"][data-row="0"]').focus();
      await page.keyboard.press('Space');
      await page.keyboard.press('ControlOrMeta+c');
      await expect(page.getByRole('alert').filter({ hasText: 'Could not copy' })).toHaveText('Could not copy. Nothing was copied.');
    });
  });

  test('on the insurance pack\'s own source, names its types and headings from that profile', async ({ page }) => {
    const shape = await opened(page, 'T1', INSURANCE_ORIGIN, INSURANCE_SOURCE);
    const types = await grid(page).locator('[role="row"][data-item] [data-column="1"]').allTextContents();
    expect(new Set(types)).toEqual(new Set([shape.a, shape.b, shape.c].map((type) => shape.labelOf.get(type) ?? type)));
    await expect(grid(page).locator(`[role="row"][data-item="${entity(shape, shape.a, 1).replaceAll('"', '\\"')}"] [role="rowheader"]`)).toHaveText(`${shape.labelOf.get(shape.a) ?? shape.a} ${shape.fixture.toLowerCase()}-1`);
    await page.request.post(`${INSURANCE_ORIGIN}/__support/reset`);
  });
});
