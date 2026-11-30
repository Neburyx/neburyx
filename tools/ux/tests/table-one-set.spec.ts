import { expect, test, type Page } from '@playwright/test';
import { canvasSet, expectSameKeys, tableSets } from './support/table-sets.ts';
import { INSURANCE_ORIGIN, INSURANCE_SOURCE, openFixture, type FixtureName } from './support/states.ts';
import { canvasOf, menuOf } from './support/workspace.ts';

/**
 * The table and the canvas hold one set under every cause alone: the keys are stated by hand from the fixture's shape (`src/support-fixtures.ts`), never by the product's rules.
 * The shape, with every name read from the served profile: three entities of each of the types A, B and C, where the profile's first relationship type with stable IDs runs
 * from A to B and the second relationship type from A to C; on the first, A1→B1, A2→B1 and A3→B2; on the second, A1→C1 and A2→C2.
 */

interface Row {
  readonly type: string;
  readonly from: string;
  readonly to: string;
  readonly aggregate: boolean;
  readonly stableIdProperty: string | null;
  readonly observedAt: string | null;
}
interface Shape {
  readonly sourceId: string;
  readonly fixture: FixtureName;
  readonly a: string;
  readonly b: string;
  readonly c: string;
  readonly first: Row;
  readonly second: Row;
  readonly labelOf: ReadonlyMap<string, string>;
}

async function shapeOf(page: Page, origin: string, sourceId: string, fixture: FixtureName): Promise<Shape> {
  const profile = (await (await page.request.get(`${origin}/v1/sources/${sourceId}/profile`)).json()) as { entityTypes: { type: string; displayName: string }[]; relationshipTypes: Row[] };
  const stored = profile.relationshipTypes.filter((row) => !row.aggregate && row.stableIdProperty !== null && row.from !== row.to);
  const [first] = stored;
  const second = stored[1] ?? profile.relationshipTypes.find((row) => row.aggregate && row.from !== row.to && row.type !== first?.type);
  if (first === undefined || second === undefined || second.from !== first.from) throw new Error('the profile has not the shape these checks state');
  return { sourceId, fixture, a: first.from, b: first.to, c: second.to, first, second, labelOf: new Map(profile.entityTypes.map((entry) => [entry.type, entry.displayName])) };
}

const entity = (shape: Shape, type: string, index: number): string => JSON.stringify(['node', shape.sourceId, type, `${shape.fixture.toLowerCase()}-${index}`]);
/** The first relationship type's relationship at the fixture's place `at`: 1 to 3. */
const firstLink = (shape: Shape, at: number): string => JSON.stringify(['edge', shape.sourceId, 'stored', shape.first.type, shape.first.from, shape.first.to, `${shape.fixture.toLowerCase()}-${shape.first.type.toLowerCase()}-${at}`]);
/** The second relationship type's relationship from A`from` to C`from`: stored at the places 4 and 5, or an aggregate. */
const secondLink = (shape: Shape, from: number): string =>
  shape.second.aggregate
    ? JSON.stringify(['edge', shape.sourceId, 'aggregate', shape.second.type, entity(shape, shape.a, from), entity(shape, shape.c, from)])
    : JSON.stringify(['edge', shape.sourceId, 'stored', shape.second.type, shape.second.from, shape.second.to, `${shape.fixture.toLowerCase()}-${shape.second.type.toLowerCase()}-${from + 3}`]);

const all = (shape: Shape): { entities: string[]; relationships: string[] } => ({
  entities: [shape.a, shape.b, shape.c].flatMap((type) => [1, 2, 3].map((index) => entity(shape, type, index))),
  relationships: [firstLink(shape, 1), firstLink(shape, 2), firstLink(shape, 3), secondLink(shape, 1), secondLink(shape, 2)],
});

const drawer = (page: Page) => page.getByRole('region', { name: 'Table', exact: true });
const tab = (page: Page, name: 'Entities' | 'Relationships') => drawer(page).getByRole('tab', { name: new RegExp(`^${name}`) });
const scope = (page: Page) => page.locator('.graph-scope p');

/** One set on both sides: the canvas's, each tab's listing, the tabs' counts, the toggle's and the scope line's "n shown" (V3, no table narrowing). */
async function expectOneSet(page: Page, expected: { readonly entities: readonly string[]; readonly relationships: readonly string[] }, what: string): Promise<void> {
  await expect.poll(async () => (await canvasSet(page)).entities.length, { message: `${what}: the canvas` }).toBe(expected.entities.length);
  const shown = await canvasSet(page);
  expectSameKeys(shown.entities, expected.entities, `${what}: canvas entities`);
  expectSameKeys(shown.relationships, expected.relationships, `${what}: canvas relationships`);
  await tab(page, 'Entities').click();
  expectSameKeys((await tableSets(page)).listed, expected.entities, `${what}: the Entities tab`);
  await tab(page, 'Relationships').click();
  expectSameKeys((await tableSets(page)).listed, expected.relationships, `${what}: the Relationships tab`);
  await tab(page, 'Entities').click();
  await expect(tab(page, 'Entities')).toHaveText(`Entities ${expected.entities.length}`);
  await expect(tab(page, 'Relationships')).toHaveText(`Relationships ${expected.relationships.length}`);
  await expect(page.locator('.table-toggle')).toContainText(`${expected.entities.length}`);
  await expect(scope(page).filter({ hasText: / shown/ }).first()).toContainText(`${expected.entities.length} shown`);
}

async function opened(page: Page, fixture: FixtureName = 'T1', origin = '', sourceId = 'banking-demo'): Promise<Shape> {
  await openFixture(page, fixture, { origin, sourceId });
  await page.locator('.table-toggle').click();
  return shapeOf(page, origin, sourceId, fixture);
}

const filtersButton = (page: Page) => page.getByRole('group', { name: 'Tools' }).getByRole('button', { name: 'Filters' });
const without = (keys: readonly string[], gone: readonly string[]): string[] => keys.filter((key) => !gone.includes(key));

/** The relationships the fixture's shape states, as the pairs of entities they join. */
const joined = (shape: Shape): readonly (readonly [string, string])[] => [
  [entity(shape, shape.a, 1), entity(shape, shape.b, 1)],
  [entity(shape, shape.a, 2), entity(shape, shape.b, 1)],
  [entity(shape, shape.a, 3), entity(shape, shape.b, 2)],
  [entity(shape, shape.a, 1), entity(shape, shape.c, 1)],
  [entity(shape, shape.a, 2), entity(shape, shape.c, 2)],
];

/** Selects the row of an entity in the table and runs a row action from its menu. */
async function rowAction(page: Page, key: string, action: string): Promise<void> {
  const row = drawer(page).locator(`[role="row"][data-item="${key.replaceAll('"', '\\"')}"]`);
  await row.click();
  await row.press('Shift+F10');
  await menuOf(page).first().getByRole('menuitem', { name: new RegExp(`^${action}`) }).click();
}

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

  test('a collapsed canvas group: its shown members are rows, and the relationships inside it and behind a merged line too', async ({ page }) => {
    const shape = await opened(page, 'T3');
    const before = await canvasSet(page);
    await page.getByRole('group', { name: 'Tools' }).getByRole('button', { name: 'Group loaded nodes' }).click();
    const panel = page.locator('.group-panel');
    await panel.getByRole('radio', { name: 'Entity type' }).click();
    await panel.getByRole('button', { name: 'Collapse all' }).click();
    await page.keyboard.press('Escape');
    await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '0');
    await expectOneSet(page, { entities: before.entities, relationships: before.relationships }, 'collapsed groups');
    expect(shape.a).not.toBe(shape.b);
  });

  test('source-only relationships are rows that say what they are; a relationship with an end not loaded is not a row', async ({ page }) => {
    const shape = await opened(page, 'T4');
    await tab(page, 'Relationships').click();
    const listed = (await tableSets(page)).listed;
    expect(listed.some((key) => key.includes('"aggregate"') || key.includes('"derived"'))).toBe(true);
    await expect(drawer(page).getByRole('grid')).toContainText(/Aggregate · \d+ members · exact|Rule-derived/);
    await page.request.post('/__support/reset');
    const ended = await opened(page, 'T5');
    const set = all(ended);
    // the last relationship of the set lost its far end
    await expectOneSet(page, { entities: without(set.entities, [entity(ended, ended.c, 2)]), relationships: without(set.relationships, [secondLink(ended, 2)]) }, 'an end not loaded');
    expect(shape.sourceId).toBe(ended.sourceId);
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

  test('a time window: a relationship observed a millisecond before its edge leaves both sides, the ones on and after it stay', async ({ page }) => {
    const shape = await opened(page, 'T2');
    await filtersButton(page).click();
    await page.getByRole('combobox', { name: / · UTC$/ }).selectOption('Dates (UTC)');
    await page.getByRole('textbox', { name: 'From (UTC date)' }).fill('2026-10-05');
    await page.getByRole('textbox', { name: 'To (UTC date)' }).fill('2026-10-31');
    await page.keyboard.press('Tab');
    await expect.poll(async () => (await canvasSet(page)).relationships.includes(firstLink(shape, 1))).toBe(false);
    const shown = await canvasSet(page);
    expect(shown.relationships).toEqual(expect.arrayContaining([firstLink(shape, 2), firstLink(shape, 3)]));
    await expectOneSet(page, shown, 'time window');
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
    await canvasOf(page).focus();
    await page.keyboard.press('Enter');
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
