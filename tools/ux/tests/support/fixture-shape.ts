import { sourceProfileSchema } from '@neburyx/contracts';
import { expect, type Page } from '@playwright/test';
import { countPattern } from '../../src/key-sets.ts';
import { canvasSet, expectSameKeys, expectWindowAgrees, tableSets } from './table-sets.ts';
import { openFixture, type FixtureName } from './states.ts';
import { menuOf } from './workspace.ts';

/**
 * The shape of the named fixtures, which the table checks state their keys by hand from (`src/support-fixtures.ts`), with every name read from the served profile: three
 * entities of each of the types A, B and C, where the profile's first relationship type with stable IDs runs from A to B and the second relationship type from A to C; on the
 * first, A1→B1, A2→B1 and A3→B2; on the second, A1→C1 and A2→C2.
 */
interface Row {
  readonly type: string;
  readonly from: string;
  readonly to: string;
  readonly aggregate: boolean;
  readonly stableIdProperty: string | null;
  readonly observedAt: string | null;
}
export interface Shape {
  readonly sourceId: string;
  readonly fixture: FixtureName;
  readonly a: string;
  readonly b: string;
  readonly c: string;
  readonly first: Row;
  readonly second: Row;
  readonly labelOf: ReadonlyMap<string, string>;
  /** T3's relationship between A1 and A2 of one type, wholly inside that type's card: stored where the pack maps one, else aggregate, else rule-derived. */
  readonly inside: string | undefined;
}

async function shapeOf(page: Page, origin: string, sourceId: string, fixture: FixtureName): Promise<Shape> {
  const profile = sourceProfileSchema.parse(await (await page.request.get(`${origin}/v1/sources/${sourceId}/profile`)).json());
  const stored = profile.relationshipTypes.filter((row) => !row.aggregate && row.stableIdProperty !== null && row.from !== row.to);
  const [first] = stored;
  const second = stored[1] ?? profile.relationshipTypes.find((row) => row.aggregate && row.from !== row.to && row.type !== first?.type);
  if (first === undefined || second === undefined || second.from !== first.from) throw new Error('the profile has not the shape these checks state');
  const types = [first.from, first.to, second.to];
  const own = (row: { readonly from: string; readonly to: string }): boolean => row.from === row.to && types.includes(row.from);
  const node = (type: string, index: number): string => JSON.stringify(['node', sourceId, type, `${fixture.toLowerCase()}-${index}`]);
  const storedRow = profile.relationshipTypes.find((row) => own(row) && !row.aggregate && row.stableIdProperty !== null);
  const aggregateRow = profile.relationshipTypes.find((row) => own(row) && row.aggregate);
  const rule = profile.derivedRules.find(own);
  const inside =
    storedRow !== undefined
      ? JSON.stringify(['edge', sourceId, 'stored', storedRow.type, storedRow.from, storedRow.to, `${fixture.toLowerCase()}-${storedRow.type.toLowerCase()}-9`])
      : aggregateRow !== undefined
        ? JSON.stringify(['edge', sourceId, 'aggregate', aggregateRow.type, node(aggregateRow.from, 1), node(aggregateRow.to, 2)])
        : rule === undefined
          ? undefined
          : JSON.stringify(['edge', sourceId, 'derived', rule.id, node(rule.from, 1), node(rule.to, 2)]);
  return { sourceId, fixture, a: first.from, b: first.to, c: second.to, first, second, labelOf: new Map(profile.entityTypes.map((entry) => [entry.type, entry.displayName])), inside: fixture === 'T3' ? inside : undefined };
}

export const entity = (shape: Shape, type: string, index: number): string => JSON.stringify(['node', shape.sourceId, type, `${shape.fixture.toLowerCase()}-${index}`]);
/** The first relationship type's relationship at the fixture's place `at`: 1 to 3. */
export const firstLink = (shape: Shape, at: number): string => JSON.stringify(['edge', shape.sourceId, 'stored', shape.first.type, shape.first.from, shape.first.to, `${shape.fixture.toLowerCase()}-${shape.first.type.toLowerCase()}-${at}`]);
/** The second relationship type's relationship from A`from` to C`from`: stored at the places 4 and 5, or an aggregate. */
export const secondLink = (shape: Shape, from: number): string =>
  shape.second.aggregate
    ? JSON.stringify(['edge', shape.sourceId, 'aggregate', shape.second.type, entity(shape, shape.a, from), entity(shape, shape.c, from)])
    : JSON.stringify(['edge', shape.sourceId, 'stored', shape.second.type, shape.second.from, shape.second.to, `${shape.fixture.toLowerCase()}-${shape.second.type.toLowerCase()}-${from + 3}`]);

export const all = (shape: Shape): { entities: string[]; relationships: string[] } => ({
  entities: [shape.a, shape.b, shape.c].flatMap((type) => [1, 2, 3].map((index) => entity(shape, type, index))),
  relationships: [firstLink(shape, 1), firstLink(shape, 2), firstLink(shape, 3), secondLink(shape, 1), secondLink(shape, 2)],
});

export const drawer = (page: Page) => page.getByRole('region', { name: 'Table', exact: true });
export const tab = (page: Page, name: 'Entities' | 'Relationships') => drawer(page).getByRole('tab', { name: new RegExp(`^${name}`) });
export const scope = (page: Page) => page.locator('.graph-scope p');

/** One set on both sides: the canvas's, each tab's listing, the tabs' counts, the toggle's and the scope line's "n shown", with no table narrowing. */
export async function expectOneSet(page: Page, expected: { readonly entities: readonly string[]; readonly relationships: readonly string[] }, what: string): Promise<void> {
  await expect.poll(async () => (await canvasSet(page)).entities.length, { message: `${what}: the canvas` }).toBe(expected.entities.length);
  const shown = await canvasSet(page);
  expectSameKeys(shown.entities, expected.entities, `${what}: canvas entities`);
  expectSameKeys(shown.relationships, expected.relationships, `${what}: canvas relationships`);
  for (const [name, keys] of [['Entities', expected.entities], ['Relationships', expected.relationships]] as const) {
    await tab(page, name).click();
    const sets = await tableSets(page);
    expectSameKeys(sets.listed, keys, `${what}: the ${name} tab, listed`);
    // with no table narrowing every listed row is a line, and the lines drawn are the window's, which the page's rows must match
    expectSameKeys(sets.lines, sets.listed, `${what}: the ${name} tab, lines`, true);
    const { start, end, kept } = sets.window;
    const inWindow = sets.lines.slice(start, end);
    expectSameKeys(sets.drawn, kept === undefined ? inWindow : kept < start ? [sets.lines[kept] ?? '', ...inWindow] : [...inWindow, sets.lines[kept] ?? ''], `${what}: the ${name} tab, drawn`, true);
    expectSameKeys(sets.carried, sets.drawn, `${what}: the ${name} tab, carried against drawn`, true);
    await expectWindowAgrees(page, sets);
  }
  await tab(page, 'Entities').click();
  await expect(tab(page, 'Entities')).toHaveText(`Entities ${expected.entities.length}`);
  await expect(tab(page, 'Relationships')).toHaveText(`Relationships ${expected.relationships.length}`);
  await expect(page.locator('.table-toggle')).toHaveText(new RegExp(`^Table · ${expected.entities.length}(?![\\d,])`));
  await expect(scope(page).filter({ hasText: / shown/ }).first()).toHaveText(countPattern(expected.entities.length, 'shown'));
}

export async function opened(page: Page, fixture: FixtureName = 'T1', origin = '', sourceId = 'banking-demo', maskedByPolicy = false, sourceState?: 'repointed' | 'removed'): Promise<Shape> {
  await openFixture(page, fixture, { origin, sourceId, maskedByPolicy, ...(sourceState === undefined ? {} : { sourceState }) });
  await page.locator('.table-toggle').click();
  return shapeOf(page, origin, sourceId, fixture);
}

export const filtersButton = (page: Page) => page.getByRole('group', { name: 'Tools' }).getByRole('button', { name: 'Filters' });
export const without = (keys: readonly string[], gone: readonly string[]): string[] => keys.filter((key) => !gone.includes(key));

/** The relationships the fixture's shape states, as the pairs of entities they join. */
export const joined = (shape: Shape): readonly (readonly [string, string])[] => [
  [entity(shape, shape.a, 1), entity(shape, shape.b, 1)],
  [entity(shape, shape.a, 2), entity(shape, shape.b, 1)],
  [entity(shape, shape.a, 3), entity(shape, shape.b, 2)],
  [entity(shape, shape.a, 1), entity(shape, shape.c, 1)],
  [entity(shape, shape.a, 2), entity(shape, shape.c, 2)],
];

/** Selects the row of an entity in the table and runs a row action from its menu. */
export async function rowAction(page: Page, key: string, action: string): Promise<void> {
  const row = drawer(page).locator(`[role="row"][data-item="${key.replaceAll('"', '\\"')}"]`);
  await row.click();
  await row.press('Shift+F10');
  await menuOf(page).first().getByRole('menuitem', { name: new RegExp(`^${action}`) }).click();
}

