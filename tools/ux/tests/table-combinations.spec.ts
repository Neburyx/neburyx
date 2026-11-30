import { expect, test, type Page } from '@playwright/test';
import { all, drawer, entity, expectOneSet, filtersButton, firstLink, opened, rowAction, scope, secondLink, tab, without, type Shape } from './support/fixture-shape.ts';
import { INSURANCE_ORIGIN, INSURANCE_SOURCE } from './support/states.ts';
import { canvasSet, expectSameKeys, tableSets } from './support/table-sets.ts';
import { menuOf } from './support/workspace.ts';

/** Pairs of causes and the sequences in which order changes the result: after every step the keys stated by hand from the fixture's shape hold on both sides. */

const typeOff = async (page: Page, shape: Shape, type: string): Promise<void> => {
  if (!(await page.getByRole('group', { name: 'Entity types' }).isVisible())) await filtersButton(page).click();
  await page.getByRole('group', { name: 'Entity types' }).getByRole('button', { name: new RegExp(`^${shape.labelOf.get(type) ?? type}`) }).click();
};
const relationshipTypeOff = async (page: Page, type: string): Promise<void> => {
  if (!(await page.getByRole('group', { name: 'Relationship types' }).isVisible())) await filtersButton(page).click();
  const types = page.getByRole('group', { name: 'Relationship types' });
  if ((await types.getByRole('checkbox').count()) === 0) await types.locator('.filter-select').click();
  await types.getByRole('checkbox', { name: type, exact: true }).click();
};
const search = (page: Page) => drawer(page).getByRole('textbox', { name: 'Search rows' });
const groupByType = async (page: Page): Promise<void> => {
  await drawer(page).getByRole('button', { name: /^Group by: / }).click();
  await page.getByRole('menu', { name: 'Group by' }).getByRole('menuitemradio', { name: /^Type/ }).click();
};
const row = (page: Page, key: string) => drawer(page).locator(`[role="row"][data-item="${key.replaceAll('"', '\\"')}"]`);
const listed = async (page: Page): Promise<readonly string[]> => (await tableSets(page)).listed;

/** Every row of the B type, and of the C type. */
const ofType = (shape: Shape, type: string): string[] => [1, 2, 3].map((index) => entity(shape, type, index));

test.describe('the table and the canvas under pairs of causes', () => {
  test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  test('two canvas causes: an entity-type filter with Hide, then with a relationship-type filter', async ({ page }) => {
    const shape = await opened(page);
    await typeOff(page, shape, shape.b);
    await rowAction(page, entity(shape, shape.a, 1), 'Hide');
    await expectOneSet(page, { entities: without(all(shape).entities, [...ofType(shape, shape.b), entity(shape, shape.a, 1)]), relationships: [secondLink(shape, 2)] }, 'type filter and Hide');
    await relationshipTypeOff(page, shape.second.type);
    await expectOneSet(page, { entities: without(all(shape).entities, [...ofType(shape, shape.b), entity(shape, shape.a, 1)]), relationships: [] }, 'and a relationship-type filter');
  });

  test('a canvas and a table cause: a type filter with the search, then with grouping and a fold; the count line counts against the canvas\'s rows', async ({ page }) => {
    const shape = await opened(page);
    await typeOff(page, shape, shape.b);
    await search(page).fill(`${shape.fixture.toLowerCase()}-1`);
    expectSameKeys(await listed(page), [entity(shape, shape.a, 1), entity(shape, shape.c, 1)], 'type filter and search');
    await expect(drawer(page).locator('.table-count')).toHaveText('2 of 6 loaded rows');
    expectSameKeys((await canvasSet(page)).entities, without(all(shape).entities, ofType(shape, shape.b)), 'the canvas under the search');
    await search(page).fill('');
    await groupByType(page);
    await drawer(page).locator('[data-group]').first().click();
    const sets = await tableSets(page);
    expectSameKeys(sets.listed, without(all(shape).entities, ofType(shape, shape.b)), 'type filter and grouping: listed');
    expect(sets.drawn).toHaveLength(3);
  });

  test('a canvas and a table cause: Hide with a drill, the drill listing the entity\'s shown relationships', async ({ page }) => {
    const shape = await opened(page);
    await rowAction(page, entity(shape, shape.b, 1), 'Hide');
    await row(page, entity(shape, shape.a, 2)).locator('.table-link').click();
    await expect(tab(page, 'Relationships')).toHaveAttribute('aria-selected', 'true');
    expectSameKeys(await listed(page), [secondLink(shape, 2)], 'Hide and a drill');
  });

  test('two table causes: the search with a sort, then with a values filter; one removed leaves the other\'s rows, none left the canvas\'s', async ({ page }) => {
    const shape = await opened(page);
    await search(page).fill(`${shape.fixture.toLowerCase()}-2`);
    const sortButton = drawer(page).getByRole('columnheader', { name: /^Entity/ }).getByRole('button').first();
    await sortButton.click();
    await sortButton.click();
    const searched = [shape.a, shape.b, shape.c].map((type) => entity(shape, type, 2));
    expectSameKeys(await listed(page), searched, 'search and sort');
    await drawer(page).getByRole('columnheader', { name: /^Type/ }).getByRole('button', { name: /^Filter Type/ }).click();
    await page.locator('.table-filter').getByRole('checkbox', { name: new RegExp(`^${shape.labelOf.get(shape.a) ?? shape.a}`) }).check();
    await page.keyboard.press('Escape');
    expectSameKeys(await listed(page), [entity(shape, shape.a, 2)], 'search, sort and a values filter');
    await search(page).fill('');
    expectSameKeys(await listed(page), ofType(shape, shape.a), 'the filter left alone');
    await drawer(page).getByRole('button', { name: 'Clear all filters and search' }).click();
    expectSameKeys(await listed(page), all(shape).entities, 'none left: the canvas set');
    await expect(drawer(page).locator('.table-count')).toHaveCount(0);
  });

  test('(sequence) a filter added while grouped and folded: the folded group\'s rows stay listed but not drawn, the rest follow the filter', async ({ page }) => {
    const shape = await opened(page);
    await groupByType(page);
    const groups = drawer(page).locator('[data-group]');
    const named = await groups.evaluateAll((found) => found.map((group) => group.querySelector('.table-group-name')?.textContent ?? ''));
    await groups.nth(named.indexOf(shape.labelOf.get(shape.a) ?? shape.a)).click();
    await typeOff(page, shape, shape.b);
    const sets = await tableSets(page);
    expectSameKeys(sets.listed, without(all(shape).entities, ofType(shape, shape.b)), 'grouped, folded, then filtered: listed');
    expectSameKeys(sets.drawn, ofType(shape, shape.c), 'grouped, folded, then filtered: drawn');
  });

  test('(sequence) Show only these that leaves out the drill\'s entity ends the drill with its message bar', async ({ page }) => {
    const shape = await opened(page);
    await row(page, entity(shape, shape.a, 1)).locator('.table-link').click();
    await expect(tab(page, 'Relationships')).toHaveAttribute('aria-selected', 'true');
    await tab(page, 'Entities').click();
    await row(page, entity(shape, shape.b, 1)).click();
    await row(page, entity(shape, shape.b, 1)).press('Shift+F10');
    await menuOf(page).first().getByRole('menuitem', { name: /^Show only these/ }).click();
    await tab(page, 'Relationships').click();
    await expect(drawer(page).locator('.table-bar').filter({ hasText: 'is no longer shown' })).toBeVisible();
    await expectOneSet(page, { entities: [entity(shape, shape.b, 1)], relationships: [] }, 'after Show only these');
  });

  test('(sequence) a filter added after Show only these, then its Undo: the filter stays, the step\'s entities come back', async ({ page }) => {
    const shape = await opened(page);
    const kept = [entity(shape, shape.a, 1), entity(shape, shape.b, 1)];
    await row(page, kept[0] ?? '').click();
    await row(page, kept[1] ?? '').click({ modifiers: ['Shift'] });
    await row(page, kept[1] ?? '').press('Shift+F10');
    await menuOf(page).first().getByRole('menuitem', { name: /^Show only these/ }).click();
    await expectOneSet(page, { entities: kept, relationships: [firstLink(shape, 1)] }, 'Show only these');
    await typeOff(page, shape, shape.b);
    await expectOneSet(page, { entities: [entity(shape, shape.a, 1)], relationships: [] }, 'then a type filter');
    await page.locator('.graph-scope').getByRole('button', { name: 'Undo Show only these' }).click();
    await expectOneSet(page, { entities: without(all(shape).entities, ofType(shape, shape.b)), relationships: [secondLink(shape, 1), secondLink(shape, 2)] }, 'then its Undo');
    await expect(scope(page).filter({ hasText: 'hidden by Show only these' })).toHaveCount(0);
  });

  test('on the insurance pack\'s own source, a type filter with each table control', async ({ page }) => {
    const shape = await opened(page, 'T1', INSURANCE_ORIGIN, INSURANCE_SOURCE);
    await typeOff(page, shape, shape.b);
    await search(page).fill(`${shape.fixture.toLowerCase()}-1`);
    expectSameKeys(await listed(page), [entity(shape, shape.a, 1), entity(shape, shape.c, 1)], 'insurance: type filter and search');
    await search(page).fill('');
    await groupByType(page);
    expectSameKeys((await tableSets(page)).drawn, without(all(shape).entities, ofType(shape, shape.b)), 'insurance: type filter and grouping');
    await page.request.post(`${INSURANCE_ORIGIN}/__support/reset`);
  });
});
