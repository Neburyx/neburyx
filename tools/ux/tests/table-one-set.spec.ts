import { expect, test } from '@playwright/test';
import { all, drawer, entity, expectOneSet, filtersButton, firstLink, joined, opened, rowAction, scope, secondLink, tab, without } from './support/fixture-shape.ts';
import { INSURANCE_ORIGIN, INSURANCE_SOURCE } from './support/states.ts';
import { canvasSet, expectSameKeys, tableSets } from './support/table-sets.ts';
import { canvasOf, drawing, menuOf } from './support/workspace.ts';

test.describe('the table and the canvas hold one set under each cause alone', () => {
  test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  test('with no cause: every loaded entity and relationship, on both sides', async ({ page }) => {
    const shape = await opened(page);
    await expectOneSet(page, all(shape), 'no cause');
  });

  test('an entity-type filter: the type and its relationships leave both sides', async ({ page }) => {
    const shape = await opened(page);
    await filtersButton(page).click();
    await page.getByRole('group', { name: 'Entity types' }).getByRole('button', { name: new RegExp(`^${shape.labelOf.get(shape.b) ?? shape.b}`) }).click();
    const set = all(shape);
    await expectOneSet(page, { entities: without(set.entities, [1, 2, 3].map((index) => entity(shape, shape.b, index))), relationships: [secondLink(shape, 1), secondLink(shape, 2)] }, 'type filter');
  });

  test('Hide: the hidden entity and its relationships leave both sides, and the scope line counts it', async ({ page }) => {
    const shape = await opened(page);
    await rowAction(page, entity(shape, shape.a, 1), 'Hide');
    const set = all(shape);
    await expectOneSet(page, { entities: without(set.entities, [entity(shape, shape.a, 1)]), relationships: without(set.relationships, [firstLink(shape, 1), secondLink(shape, 1)]) }, 'Hide');
    await expect(scope(page).first()).toContainText('1 hidden');
  });

  test('Show only these: the kept entities on both sides, and the step\'s line counts what it removed', async ({ page }) => {
    const shape = await opened(page);
    const kept = [entity(shape, shape.a, 1), entity(shape, shape.b, 1)];
    const row = (key: string) => drawer(page).locator(`[role="row"][data-item="${key.replaceAll('"', '\\"')}"]`);
    await row(kept[0] ?? '').click();
    await row(kept[1] ?? '').click({ modifiers: ['Shift'] });
    await row(kept[1] ?? '').press('Shift+F10');
    await menuOf(page).first().getByRole('menuitem', { name: /^Show only these/ }).click();
    await expectOneSet(page, { entities: kept, relationships: [firstLink(shape, 1)] }, 'Show only these');
    await expect(page.locator('.graph-scope')).toContainText('7 entities hidden by Show only these');
  });

  test('collapsed canvas groups: their members are rows, and the relationship inside a card and those behind a merged line are rows too', async ({ page }) => {
    const shape = await opened(page, 'T3');
    if (shape.inside === undefined) throw new Error('T3 has no relationship inside one type on this pack');
    const set = all(shape);
    await expectOneSet(page, { entities: set.entities, relationships: [...set.relationships, shape.inside] }, 'T3 before grouping');
    await page.getByRole('group', { name: 'Tools' }).getByRole('button', { name: 'Group loaded nodes' }).click();
    const panel = page.locator('.group-panel');
    await panel.getByRole('radio', { name: 'Entity type' }).click();
    await panel.getByRole('button', { name: 'Collapse all' }).click();
    await page.keyboard.press('Escape');
    await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '0');
    const cards = (await drawing(page)).cards;
    expect(cards.flatMap((card) => card.inside)).toEqual([shape.inside]);
    await expectOneSet(page, { entities: set.entities, relationships: [...set.relationships, shape.inside] }, 'collapsed groups');
  });

  test('source-only relationships are rows that say what they are: an aggregate with its member count and a rule-derived one', async ({ page }) => {
    await opened(page, 'T4');
    await tab(page, 'Relationships').click();
    const listed = (await tableSets(page)).listed;
    expect(listed.filter((key) => key.includes('"aggregate"')).length).toBeGreaterThan(0);
    expect(listed.filter((key) => key.includes('"derived"')).length).toBeGreaterThan(0);
    await expect(drawer(page).getByRole('grid')).toContainText(/Aggregate · \d+ members · exact/);
    await expect(drawer(page).getByRole('grid')).toContainText('Rule-derived');
  });

  test('a relationship with an end not loaded is not a row, and the "not loaded" remainder the canvas draws for it is not one either', async ({ page }) => {
    const ended = await opened(page, 'T5');
    const set = all(ended);
    // the last relationship of the set lost its far end, C2
    const shown = { entities: without(set.entities, [entity(ended, ended.c, 2)]), relationships: without(set.relationships, [secondLink(ended, 2)]) };
    await expectOneSet(page, shown, 'an end not loaded');
    // opening A2's Expand panel touches it and holds its preview, which counts the end not loaded, so the canvas draws a remainder for it
    await canvasOf(page).focus();
    await page.keyboard.press('Enter');
    for (let step = 0; step < 14 && (await canvasOf(page).getAttribute('data-focused-element')) !== entity(ended, ended.a, 2); step += 1) await page.keyboard.press('Tab');
    await page.keyboard.press('ContextMenu');
    await menuOf(page).first().getByRole('menuitem', { name: 'Expand by type', exact: true }).click();
    await expect(page.getByRole('complementary', { name: 'Expand relationships' })).toBeVisible();
    await expect.poll(async () => (await drawing(page)).remainders.length).toBeGreaterThan(0);
    const remainders = (await drawing(page)).remainders.map((remainder) => remainder.id);
    expect((await tableSets(page)).listed.filter((key) => remainders.includes(key))).toEqual([]);
    await expectOneSet(page, shown, 'with the remainder drawn');
  });

  test('table-only causes change no canvas key and no scope line; the count line appears with the search and a filter, every row matching included', async ({ page }) => {
    const shape = await opened(page);
    const set = all(shape);
    const lines = await scope(page).allTextContents();
    const search = drawer(page).getByRole('textbox', { name: 'Search rows' });
    // every row's title holds the fixture's name
    await search.fill(shape.fixture.toLowerCase());
    await expect(drawer(page).locator('.table-count')).toHaveText(`${set.entities.length} of ${set.entities.length} loaded rows`);
    expectSameKeys((await canvasSet(page)).entities, set.entities, 'the canvas under the search');
    await search.fill(`${shape.fixture.toLowerCase()}-1`);
    expectSameKeys((await tableSets(page)).listed, [shape.a, shape.b, shape.c].map((type) => entity(shape, type, 1)), 'the search');
    expect(await scope(page).allTextContents()).toEqual(lines);
    await search.fill('');
    await drawer(page).getByRole('button', { name: /^Group by: / }).click();
    await page.getByRole('menu', { name: 'Group by' }).getByRole('menuitemradio', { name: /^Type/ }).click();
    await expect(drawer(page).locator('.table-count')).toHaveCount(0);
    const firstGroup = drawer(page).locator('[data-group]').first();
    await firstGroup.click();
    const grouped = await tableSets(page);
    expectSameKeys(grouped.listed, set.entities, 'grouped and folded: listed');
    expect(grouped.drawn.length).toBe(set.entities.length - 3);
    expectSameKeys(grouped.carried, grouped.drawn, 'carried against drawn', true);
    expectSameKeys((await canvasSet(page)).entities, set.entities, 'the canvas while grouped');
    expect(await scope(page).allTextContents()).toEqual(lines);
  });

  test('a relationship-type filter: its relationships leave both sides, the entities stay', async ({ page }) => {
    const shape = await opened(page);
    await filtersButton(page).click();
    const types = page.getByRole('group', { name: 'Relationship types' });
    await types.locator('.filter-select').click();
    await types.getByRole('checkbox', { name: shape.first.type, exact: true }).click();
    await expectOneSet(page, { entities: all(shape).entities, relationships: [secondLink(shape, 1), secondLink(shape, 2)] }, 'relationship-type filter');
  });

  test('a time window: relationships observed a millisecond before its start and on or after its end leave both sides, the ones on its start and just before its end stay', async ({ page }) => {
    const shape = await opened(page, 'T2');
    await filtersButton(page).click();
    await page.getByRole('combobox', { name: / · UTC$/ }).selectOption('Dates (UTC)');
    await page.getByRole('textbox', { name: 'From (UTC date)' }).fill('2026-10-05');
    await page.getByRole('textbox', { name: 'To (UTC date)' }).fill('2026-10-31');
    await page.keyboard.press('Tab');
    // places 1 to 3 meet the start (1 ms before, on, 1 ms after), places 6 to 8 the end at 00:00 of 1 November (1 ms before, on, 1 ms after); the end is not in the window
    const inWindow = [firstLink(shape, 2), firstLink(shape, 3), firstLink(shape, 6), secondLink(shape, 1), secondLink(shape, 2)];
    await expectOneSet(page, { entities: all(shape).entities, relationships: inWindow }, 'time window');
  });

  test('neighbourhood focus: the focused entity and its neighbours on both sides, and the scope line counts the rest as outside focus', async ({ page }) => {
    const shape = await opened(page);
    await canvasOf(page).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    const focused = (await canvasOf(page).getAttribute('data-focused-element')) ?? '';
    await page.keyboard.press('ContextMenu');
    await menuOf(page).first().getByRole('menuitem', { name: 'Focus neighborhood' }).click();
    const touching = joined(shape).map(([from, to]) => from === focused || to === focused);
    const near = [...new Set([focused, ...joined(shape).filter((_, at) => touching[at] === true).flat()])];
    const relationships = all(shape).relationships.filter((_, at) => touching[at] === true);
    await expectOneSet(page, { entities: near, relationships }, 'focus');
    await expect(scope(page).first()).toContainText('outside focus');
  });

  test('the mask: the same keys on both sides, read again under the mask', async ({ page }) => {
    const shape = await opened(page);
    // from an entity whose data no policy masks: one masked by policy holds the switch on
    await canvasOf(page).focus();
    await page.keyboard.press('Enter');
    for (let step = 0; step < 12 && (await canvasOf(page).getAttribute('data-focused-element')) !== entity(shape, shape.a, 1); step += 1) await page.keyboard.press('Tab');
    await page.keyboard.press('Space');
    const inspector = page.getByRole('complementary', { name: 'Inspector' });
    await inspector.getByRole('tab', { name: 'Properties' }).click();
    await inspector.getByRole('switch', { name: 'Mask sensitive values' }).click();
    await expect(inspector.getByRole('switch', { name: 'Mask sensitive values' })).toBeChecked();
    await expect(drawer(page).getByRole('grid')).not.toHaveAttribute('aria-busy', 'true');
    await expectOneSet(page, all(shape), 'the mask');
  });

  test('a sort and a drill are table-only: the canvas and the scope lines stay, no count line, the drill bar counts the entity\'s relationships', async ({ page }) => {
    const shape = await opened(page);
    const lines = await scope(page).allTextContents();
    await drawer(page).getByRole('columnheader', { name: /^Entity/ }).getByRole('button').first().click();
    const sorted = await tableSets(page);
    expectSameKeys(sorted.listed, all(shape).entities, 'sorted');
    await expect(drawer(page).locator('.table-count')).toHaveCount(0);
    await drawer(page).locator(`[role="row"][data-item="${entity(shape, shape.a, 1).replaceAll('"', '\\"')}"] .table-link`).click();
    await expect(tab(page, 'Relationships')).toHaveAttribute('aria-selected', 'true');
    expectSameKeys((await tableSets(page)).listed, [firstLink(shape, 1), secondLink(shape, 1)], 'the drill');
    await expect(drawer(page).locator('.table-drill-bar')).toContainText('2 of 5');
    await expect(drawer(page).locator('.table-count')).toHaveCount(0);
    expectSameKeys((await canvasSet(page)).entities, all(shape).entities, 'the canvas under the drill');
    expect(await scope(page).allTextContents()).toEqual(lines);
  });

  test('every type filtered out on the canvas: the table says so and offers the canvas\'s reset, with no row', async ({ page }) => {
    const shape = await opened(page);
    await filtersButton(page).click();
    for (const type of [shape.a, shape.b, shape.c]) await page.getByRole('group', { name: 'Entity types' }).getByRole('button', { name: new RegExp(`^${shape.labelOf.get(type) ?? type}`) }).click();
    await expect(drawer(page).getByText('No rows: every loaded entity is filtered out on the canvas.')).toBeVisible();
    await expect(drawer(page).getByRole('button', { name: 'Reset filters' })).toBeVisible();
    expect((await tableSets(page)).listed).toEqual([]);
  });

  test('on the insurance pack\'s own source, the set and an entity-type filter hold the same way', async ({ page }) => {
    const shape = await opened(page, 'T1', INSURANCE_ORIGIN, INSURANCE_SOURCE);
    await expectOneSet(page, all(shape), 'insurance: no cause');
    await filtersButton(page).click();
    await page.getByRole('group', { name: 'Entity types' }).getByRole('button', { name: new RegExp(`^${shape.labelOf.get(shape.b) ?? shape.b}`) }).click();
    const set = all(shape);
    await expectOneSet(page, { entities: without(set.entities, [1, 2, 3].map((index) => entity(shape, shape.b, index))), relationships: [secondLink(shape, 1), secondLink(shape, 2)] }, 'insurance: type filter');
    await page.request.post(`${INSURANCE_ORIGIN}/__support/reset`);
  });
});
