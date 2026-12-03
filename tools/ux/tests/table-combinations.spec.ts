import { DATA_CLASSES } from '@neburyx/contracts';
import { expect, test, type Page } from '@playwright/test';
import { CANVAS_CAUSES, COLUMN_FILTERS, PAIRS, TABLE_CAUSES, type CanvasCause, type ColumnFilter, type TableCause } from '../src/pair-matrix.ts';
import { all, drawer, entity, expectOneSet, filtersButton, firstLink, joined, opened, rowAction, scope, secondLink, tab, without, type Shape } from './support/fixture-shape.ts';
import { expectScope, fixtureOf, type ScopeParts } from './support/one-set-causes.ts';
import { INSURANCE_ORIGIN, INSURANCE_SOURCE } from './support/states.ts';
import { canvasSet, expectSameKeys, tableSets } from './support/table-sets.ts';
import { canvasOf, menuOf } from './support/workspace.ts';

const [, FIGURE, , DAY, MOMENT] = DATA_CLASSES;

interface Keys {
  readonly entities: readonly string[];
  readonly relationships: readonly string[];
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const labelOf = (shape: Shape, type: string): string => shape.labelOf.get(type) ?? type;
const ofType = (shape: Shape, type: string): string[] => [1, 2, 3].map((index) => entity(shape, type, index));
const row = (page: Page, key: string) => drawer(page).locator(`[role="row"][data-item="${key.replaceAll('"', '\\"')}"]`);
const search = (page: Page) => drawer(page).getByRole('textbox', { name: 'Search rows' });

async function openFilters(page: Page): Promise<void> {
  if (!(await page.getByRole('group', { name: 'Entity types' }).isVisible())) await filtersButton(page).click();
}

async function typeOff(page: Page, shape: Shape, type: string): Promise<void> {
  await openFilters(page);
  await page.getByRole('group', { name: 'Entity types' }).getByRole('button', { name: new RegExp(`^${escaped(labelOf(shape, type))}`) }).click();
}

async function relationshipTypeOff(page: Page, type: string): Promise<void> {
  await openFilters(page);
  const types = page.getByRole('group', { name: 'Relationship types' });
  if ((await types.getByRole('checkbox').count()) === 0) await types.locator('.filter-select').click();
  await types.getByRole('checkbox', { name: type, exact: true }).click();
  await page.keyboard.press('Escape');
}

/** Chooses one value in the canvas's property filter of a type or relationship type, the first block the Filters panel offers for it. */
async function propertyValue(page: Page, owner: string, value: string): Promise<void> {
  await openFilters(page);
  const block = new RegExp(`^${escaped(owner)} .+ · property filter`);
  await page.getByRole('button', { name: block }).first().click();
  await page.getByRole('group', { name: block }).first().getByRole('checkbox', { name: value, exact: true }).click();
  await page.keyboard.press('Escape');
}

/** Walks the canvas by key to an entity, as a person does, leaving the walk on it. */
async function walkTo(page: Page, key: string): Promise<void> {
  await canvasOf(page).focus();
  await page.keyboard.press('Enter');
  for (let step = 0; step < 30 && (await canvasOf(page).getAttribute('data-focused-element')) !== key; step += 1) await page.keyboard.press('Tab');
  await expect(canvasOf(page)).toHaveAttribute('data-focused-element', key);
}

async function groupByType(page: Page): Promise<void> {
  await drawer(page).getByRole('button', { name: /^Group by: / }).click();
  await page.getByRole('menu', { name: 'Group by' }).getByRole('menuitemradio', { name: /^Type/ }).click();
}

const foldGroup = async (page: Page, name: string): Promise<void> => drawer(page).locator('[data-group]').filter({ has: page.locator('.table-group-name', { hasText: new RegExp(`^${escaped(name)}$`) }) }).click();

async function showOnly(page: Page, keys: readonly string[]): Promise<void> {
  await tab(page, 'Entities').click();
  const [first, ...rest] = keys;
  await row(page, first ?? '').click();
  for (const key of rest) await row(page, key).click({ modifiers: ['ControlOrMeta'] });
  await row(page, keys.at(-1) ?? '').press('Shift+F10');
  await menuOf(page).first().getByRole('menuitem', { name: /^Show only these/ }).click();
}

/**
 * Each canvas cause: what it does, and the keys it removes, written from the fixture's shape. A relationship also leaves when one of its ends leaves, as the canvas draws
 * no line to an entity it does not show; nothing else is derived.
 */
const CANVAS: Record<CanvasCause, { readonly apply: (page: Page, shape: Shape) => Promise<void>; readonly removes: (shape: Shape) => Keys }> = {
  Hide: { apply: (page, shape) => rowAction(page, entity(shape, shape.a, 3), 'Hide'), removes: (shape) => ({ entities: [entity(shape, shape.a, 3)], relationships: [] }) },
  'entity-type filter': { apply: (page, shape) => typeOff(page, shape, shape.b), removes: (shape) => ({ entities: ofType(shape, shape.b), relationships: [] }) },
  'relationship-type filter': { apply: (page, shape) => relationshipTypeOff(page, shape.second.type), removes: (shape) => ({ entities: [], relationships: [secondLink(shape, 1), secondLink(shape, 2)] }) },
  // A's first property-filter block holds 1250.5 for A1, another number for A2 and 0 for A3: keeping 1250.5 keeps A1 alone of its type
  'entity property filter': { apply: (page, shape) => propertyValue(page, labelOf(shape, shape.a), '1250.5'), removes: (shape) => ({ entities: [entity(shape, shape.a, 2), entity(shape, shape.a, 3)], relationships: [] }) },
  // the first relationship type's places 1, 2 and 3 hold another number, 0 and 1250.5: keeping 1250.5 keeps place 3 alone of its type; B1, whose loaded relationships are places 1 and 2, has none left and leaves
  'relationship property filter': { apply: (page, shape) => propertyValue(page, shape.first.type, '1250.5'), removes: (shape) => ({ entities: [entity(shape, shape.b, 1)], relationships: [firstLink(shape, 1), firstLink(shape, 2)] }) },
  // T1's relationships are observed on 2, 3, 4 and 5 October (places 1 to 4) and 1 October (place 5); from 3 October, places 1 and 5 leave, and C2, whose only relationship is place 5
  'time window': {
    apply: async (page) => {
      await openFilters(page);
      await page.getByRole('combobox', { name: / · UTC$/ }).selectOption('Dates (UTC)');
      await page.getByRole('textbox', { name: 'From (UTC date)' }).fill('2026-10-03');
      await page.getByRole('textbox', { name: 'To (UTC date)' }).fill('2026-10-31');
      await page.keyboard.press('Tab');
    },
    removes: (shape) => ({ entities: [entity(shape, shape.c, 2)], relationships: [firstLink(shape, 1), secondLink(shape, 2)] }),
  },
  mask: {
    apply: async (page, shape) => {
      // from an entity whose data no policy masks: one masked by policy holds the switch on
      await walkTo(page, entity(shape, shape.a, 1));
      await page.keyboard.press('Space');
      await page.keyboard.press('Escape');
      const inspector = page.getByRole('complementary', { name: 'Inspector' });
      await inspector.getByRole('tab', { name: 'Properties' }).click();
      await inspector.getByRole('switch', { name: 'Mask sensitive values' }).click();
      await expect(inspector.getByRole('switch', { name: 'Mask sensitive values' })).toBeChecked();
      await expect(drawer(page).getByRole('grid')).not.toHaveAttribute('aria-busy', 'true');
    },
    removes: () => ({ entities: [], relationships: [] }),
  },
  // A1's neighbours are B1 and C1
  'neighbourhood focus': {
    apply: async (page, shape) => {
      await walkTo(page, entity(shape, shape.a, 1));
      await page.keyboard.press('ContextMenu');
      await menuOf(page).first().getByRole('menuitem', { name: 'Focus neighborhood' }).click();
    },
    removes: (shape) => ({ entities: [entity(shape, shape.a, 2), entity(shape, shape.a, 3), entity(shape, shape.b, 2), entity(shape, shape.b, 3), entity(shape, shape.c, 2), entity(shape, shape.c, 3)], relationships: [] }),
  },
  'collapsed canvas group': {
    apply: async (page) => {
      await page.getByRole('group', { name: 'Tools' }).getByRole('button', { name: 'Group loaded nodes' }).click();
      const panel = page.locator('.group-panel');
      await panel.getByRole('radio', { name: 'Entity type' }).click();
      await panel.getByRole('button', { name: 'Collapse all' }).click();
      await page.keyboard.press('Escape');
      await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '0');
    },
    removes: () => ({ entities: [], relationships: [] }),
  },
  'Show only these': {
    apply: (page, shape) => showOnly(page, [entity(shape, shape.a, 1), entity(shape, shape.c, 1)]),
    removes: (shape) => ({ entities: without(all(shape).entities, [entity(shape, shape.a, 1), entity(shape, shape.c, 1)]), relationships: [] }),
  },
};

/**
 * What two causes remove together beyond what each removes: the time window and a relationship property filter judge an entity's relationships together, so A2, whose
 * places 2 and 5 each fail one of them, has none left under both.
 */
const JOINTLY: readonly { readonly causes: readonly [CanvasCause, CanvasCause]; readonly removes: (shape: Shape) => Keys }[] = [
  { causes: ['relationship property filter', 'time window'], removes: (shape) => ({ entities: [entity(shape, shape.a, 2)], relationships: [] }) },
];

/** The fixture's set less what the causes remove, alone and together, and less each relationship with an end removed. */
function shownUnder(shape: Shape, causes: readonly CanvasCause[]): Keys {
  const together = JOINTLY.filter((joint) => joint.causes.every((cause) => causes.includes(cause))).map((joint) => joint.removes(shape));
  const removed = [...causes.map((cause) => CANVAS[cause].removes(shape)), ...together];
  const entities = without(all(shape).entities, removed.flatMap((keys) => keys.entities));
  const ends = joined(shape);
  const relationships = all(shape).relationships.filter((key, at) => !removed.some((keys) => keys.relationships.includes(key)) && (ends[at] ?? []).every((end) => entities.includes(end)));
  return { entities, relationships };
}

/**
 * The scope parts a set of canvas causes leaves, stated by hand per cause and put together by the scope lines' own split of the loaded entities, in which no entity falls in two parts: hidden by hand (Hide, and the entities
 * Show only these hid), outside focus (not counting those hidden by hand), hidden by filters (not counting either), and shown (the rest). Show only these hides the shown
 * entities it does not keep, so it comes last.
 */
function partsUnder(shape: Shape, causes: readonly CanvasCause[]): ScopeParts {
  const loaded = all(shape).entities;
  const byHand = causes.includes('Hide') ? [entity(shape, shape.a, 3)] : [];
  const focusNear = causes.includes('neighbourhood focus') ? [entity(shape, shape.a, 1), entity(shape, shape.b, 1), entity(shape, shape.c, 1)] : undefined;
  const filterCauses = causes.filter((cause) => FILTERS.includes(cause));
  const filterOut = new Set([...filterCauses.flatMap((cause) => CANVAS[cause].removes(shape).entities), ...JOINTLY.filter((joint) => joint.causes.every((cause) => causes.includes(cause))).flatMap((joint) => joint.removes(shape).entities)]);
  const outsideBefore = focusNear === undefined ? [] : loaded.filter((key) => !focusNear.includes(key) && !byHand.includes(key));
  const shownBefore = loaded.filter((key) => !byHand.includes(key) && !filterOut.has(key) && !outsideBefore.includes(key));
  const keptByStep = [entity(shape, shape.a, 1), entity(shape, shape.c, 1)];
  const step = causes.includes('Show only these') ? shownBefore.filter((key) => !keptByStep.includes(key)) : [];
  const hidden = [...byHand, ...step];
  const outside = focusNear === undefined ? [] : loaded.filter((key) => !focusNear.includes(key) && !hidden.includes(key));
  const filtered = [...filterOut].filter((key) => !hidden.includes(key) && !outside.includes(key));
  const shown = loaded.filter((key) => !hidden.includes(key) && !filterOut.has(key) && !outside.includes(key));
  return {
    entities: loaded.length,
    relationships: all(shape).relationships.length,
    shown: shown.length,
    ...(byHand.length === 0 ? {} : { hiddenByHand: byHand.length }),
    ...(focusNear === undefined ? {} : { outsideFocus: outside.length }),
    ...(filtered.length === 0 ? {} : { filtered: filtered.length }),
    ...(step.length === 0 ? {} : { step: step.length }),
  };
}

/** The canvas causes that filter: what they remove counts as hidden by filters. */
const FILTERS: readonly CanvasCause[] = ['entity-type filter', 'relationship-type filter', 'entity property filter', 'relationship property filter', 'time window'];

/** The table on its active tab: the listed and drawn keys and, while a filter or the search is set on that tab, the count line's "of" figure. */
interface View {
  readonly tab: 'Entities' | 'Relationships';
  readonly listed: readonly string[];
  readonly drawn: readonly string[];
  readonly of?: number;
}

const kept = (view: View, keep: readonly string[], of: number): View => ({ ...view, listed: view.listed.filter((key) => keep.includes(key)), drawn: view.drawn.filter((key) => keep.includes(key)), of });

/** A property column of a kind, the first of the fixture's types or relationship types that holds one: its key and the heading the drawer gives it. */
interface Column {
  readonly owner: string;
  readonly key: string;
  readonly heading: string;
}

interface Columns {
  readonly entity: (dataClass: string) => Column;
  readonly relationship: (dataClass: string) => Column;
}

async function columnsOf(page: Page, shape: Shape, origin = ''): Promise<Columns> {
  const fixture = await fixtureOf(page, shape, origin);
  const headingOf = (type: string, key: string): string => fixture.profile.entityTypes.find((entry) => entry.type === type)?.propertyDisplay?.[key]?.label ?? key;
  return {
    entity: (dataClass) => {
      for (const type of [shape.a, shape.b, shape.c]) {
        const key = fixture.nodes.find((held) => held.ref.entityType === type)?.properties.find((property) => property.dataClass === dataClass)?.key;
        if (key !== undefined) return { owner: type, key, heading: headingOf(type, key) };
      }
      throw new Error(`no entity property of class ${dataClass}`);
    },
    relationship: (dataClass) => {
      const key = fixture.edges.filter((edge) => edge.type === shape.first.type).flatMap((edge) => edge.properties).find((property) => property.dataClass === dataClass)?.key;
      if (key === undefined) throw new Error(`no relationship property of class ${dataClass}`);
      return { owner: shape.first.type, key, heading: key };
    },
  };
}

async function showColumn(page: Page, key: string): Promise<void> {
  await page.getByRole('group', { name: 'Tools' }).getByRole('button', { name: 'Table columns' }).click();
  const menu = page.getByRole('dialog', { name: 'Columns' });
  await menu.locator('.table-columns-properties li').filter({ has: page.locator('.table-columns-label', { hasText: new RegExp(`^${escaped(key)}$`) }) }).getByRole('checkbox').check();
  await page.keyboard.press('Escape');
}

async function funnel(page: Page, heading: string) {
  const cell = drawer(page).getByRole('columnheader', { name: new RegExp(`^${escaped(heading)}`) });
  await cell.evaluate((element) => element.scrollIntoView({ block: 'nearest', inline: 'center' }));
  await cell.locator('.table-funnel').click();
  return page.locator('.table-filter');
}

interface ColumnFilterCase {
  /** On the Entities tab. Entity 1 of a type holds the first value of each kind (1250.5, 1 October 2026, 1 October 09:40 UTC), entity 2 the second (9007199254740993, 3 October, 3 October 18:05:30 UTC), entity 3 none or 0. */
  readonly onEntities: { readonly apply: (page: Page, shape: Shape, columns: Columns) => Promise<void>; readonly keeps: (shape: Shape, columns: Columns) => readonly string[] };
  /** Inside a drill of A1, on the Relationships tab: A1's relationships are place 1 (to B1, observed 2 October at 12:00, the first type's number 9007199254740993) and place 4 (to C1, 5 October, no number). Absent for a kind no relationship column has. */
  readonly inDrill?: { readonly apply: (page: Page, shape: Shape, columns: Columns) => Promise<void>; readonly keeps: (shape: Shape) => readonly string[] };
}

const COLUMN: Record<ColumnFilter, ColumnFilterCase> = {
  'text filter': {
    onEntities: { apply: async (page, shape) => void (await (await funnel(page, 'Entity')).getByRole('textbox').fill(`${shape.fixture.toLowerCase()}-2`)), keeps: (shape) => [shape.a, shape.b, shape.c].map((type) => entity(shape, type, 2)) },
    inDrill: { apply: async (page, shape) => void (await (await funnel(page, 'To')).getByRole('textbox').fill(labelOf(shape, shape.b))), keeps: (shape) => [firstLink(shape, 1)] },
  },
  'values filter': {
    onEntities: {
      apply: async (page, shape) => {
        const filter = await funnel(page, 'Type');
        for (const type of [shape.a, shape.c]) await filter.getByRole('checkbox', { name: new RegExp(`^${escaped(labelOf(shape, type))}`) }).check();
      },
      keeps: (shape) => [...ofType(shape, shape.a), ...ofType(shape, shape.c)],
    },
    inDrill: { apply: async (page, shape) => void (await (await funnel(page, 'Relationship')).getByRole('checkbox', { name: new RegExp(`^${escaped(shape.first.type)}`) }).check()), keeps: (shape) => [firstLink(shape, 1)] },
  },
  'number filter': {
    // 1250.5 and 9007199254740993 are at least 1,000; 0 is not, and a row of a type without the property has no value and is left out
    onEntities: {
      apply: async (page, _shape, columns) => {
        const column = columns.entity(FIGURE);
        await showColumn(page, column.key);
        await (await funnel(page, column.heading)).getByRole('textbox', { name: 'Minimum' }).fill('1000');
      },
      keeps: (shape, columns) => [1, 2].map((index) => entity(shape, columns.entity(FIGURE).owner, index)),
    },
    inDrill: {
      apply: async (page, _shape, columns) => {
        const column = columns.relationship(FIGURE);
        await showColumn(page, column.key);
        await (await funnel(page, column.heading)).getByRole('textbox', { name: 'Minimum' }).fill('1000');
      },
      keeps: (shape) => [firstLink(shape, 1)],
    },
  },
  // no relationship property of these packs is a date as written, so this kind applies on the Entities tab alone
  'date filter': {
    onEntities: {
      apply: async (page, _shape, columns) => {
        const column = columns.entity(DAY);
        await showColumn(page, column.key);
        await (await funnel(page, column.heading)).getByRole('textbox', { name: 'From' }).fill('2026-10-02');
      },
      keeps: (shape, columns) => [entity(shape, columns.entity(DAY).owner, 2)],
    },
  },
  'date-and-time filter': {
    onEntities: {
      apply: async (page, _shape, columns) => {
        const column = columns.entity(MOMENT);
        await showColumn(page, column.key);
        await (await funnel(page, column.heading)).getByRole('textbox', { name: 'To' }).fill('2026-10-02');
      },
      keeps: (shape, columns) => [entity(shape, columns.entity(MOMENT).owner, 1)],
    },
    inDrill: { apply: async (page) => void (await (await funnel(page, 'Last observed')).getByRole('textbox', { name: 'To' }).fill('2026-10-03')), keeps: (shape) => [firstLink(shape, 1)] },
  },
};

/** The table controls other than column filters: on the Entities tab, and inside a drill of A1 on the Relationships tab. */
const OTHER: Record<Exclude<TableCause, ColumnFilter | 'drill'>, { readonly onEntities: { readonly apply: (page: Page, shape: Shape) => Promise<void>; readonly narrows: (shape: Shape, view: View, of: number) => View }; readonly inDrill: { readonly apply: (page: Page, shape: Shape) => Promise<void>; readonly narrows: (shape: Shape, view: View, of: number) => View } }> = {
  search: {
    onEntities: { apply: (page, shape) => search(page).fill(`${shape.fixture.toLowerCase()}-1`), narrows: (shape, view, of) => kept(view, [shape.a, shape.b, shape.c].map((type) => entity(shape, type, 1)), of) },
    // place 1's To is B1, whose title holds B's label; place 4's To is C1
    inDrill: { apply: (page, shape) => search(page).fill(labelOf(shape, shape.b)), narrows: (shape, view, of) => kept(view, [firstLink(shape, 1)], of) },
  },
  sort: {
    onEntities: { apply: (page) => sortBy(page, 'Entity'), narrows: (_shape, view) => view },
    inDrill: { apply: (page) => sortBy(page, 'Relationship'), narrows: (_shape, view) => view },
  },
  'grouping with a fold': {
    onEntities: {
      // A's group, which every cause and filter of the matrix leaves at least one row in
      apply: async (page, shape) => {
        await groupBy(page, /^Type/);
        await foldGroup(page, labelOf(shape, shape.a));
      },
      narrows: (shape, view) => ({ ...view, drawn: view.drawn.filter((key) => !ofType(shape, shape.a).includes(key)) }),
    },
    inDrill: {
      apply: async (page, shape) => {
        await groupBy(page, /^Relationship/);
        await foldGroup(page, shape.first.type);
      },
      narrows: (shape, view) => ({ ...view, drawn: view.drawn.filter((key) => key !== firstLink(shape, 1)) }),
    },
  },
};

async function sortBy(page: Page, column: string): Promise<void> {
  const heading = drawer(page).getByRole('columnheader', { name: new RegExp(`^${column}`) });
  await heading.getByRole('button').first().click();
  await expect(heading).toHaveAttribute('aria-sort', 'ascending');
}

async function groupBy(page: Page, option: RegExp): Promise<void> {
  await drawer(page).getByRole('button', { name: /^Group by: / }).click();
  await page.getByRole('menu', { name: 'Group by' }).getByRole('menuitemradio', { name: option }).click();
}

const isColumnFilter = (cause: TableCause): cause is ColumnFilter => (COLUMN_FILTERS as readonly string[]).includes(cause);

/** Drills from an entity's row: the Relationships tab lists the entity's shown relationships, with no count line of its own. */
async function drill(page: Page, shape: Shape, key: string, shown: Keys): Promise<View> {
  await row(page, key).locator('.table-link').click();
  await expect(tab(page, 'Relationships')).toHaveAttribute('aria-selected', 'true');
  const at = [entity(shape, shape.a, 1), entity(shape, shape.a, 2)].indexOf(key);
  const own = at === 0 ? [firstLink(shape, 1), secondLink(shape, 1)] : [firstLink(shape, 2), secondLink(shape, 2)];
  const listed = shown.relationships.filter((link) => own.includes(link));
  return { tab: 'Relationships', listed, drawn: listed };
}

/** One set after a step: the canvas's keys, every scope part, then the active tab's listed, drawn and carried keys and the count line. */
async function expectStep(page: Page, shape: Shape, causes: readonly CanvasCause[], view: View, what: string): Promise<void> {
  const shown = shownUnder(shape, causes);
  // a read again under the mask draws the canvas anew, so its entities are awaited before they are compared
  await expect.poll(async () => (await canvasSet(page)).entities.length, { message: `${what}: the canvas` }).toBe(shown.entities.length);
  const canvas = await canvasSet(page);
  expectSameKeys(canvas.entities, shown.entities, `${what}: the canvas's entities`);
  expectSameKeys(canvas.relationships, shown.relationships, `${what}: the canvas's relationships`);
  await expectScope(page, partsUnder(shape, causes), what);
  await expect(tab(page, view.tab), `${what}: the active tab`).toHaveAttribute('aria-selected', 'true');
  const sets = await tableSets(page);
  expectSameKeys(sets.listed, view.listed, `${what}: listed`);
  expectSameKeys(sets.drawn, view.drawn, `${what}: drawn`);
  expectSameKeys(sets.carried, sets.drawn, `${what}: carried against drawn`, true);
  const count = drawer(page).locator('.table-count');
  if (view.of === undefined) await expect(count, `${what}: no count line`).toHaveCount(0);
  else await expect(count, `${what}: the count line`).toHaveText(`${view.listed.length} of ${view.of} loaded rows`);
}

const UNCOUNTED = / \((\d+) entit(?:y|ies) not yet counted\)$/;
const withoutUncounted = (line: string): string => line.replace(UNCOUNTED, '');
const uncountedOf = (lines: readonly string[]): number => lines.reduce((sum, line) => sum + Number(UNCOUNTED.exec(line)?.[1] ?? 0), 0);

/** A table cause changes no scope line. A drill selects an entity, and its preview can let coverage count it, so how many entities are not yet counted may fall, never rise. */
async function expectScopeKept(page: Page, before: readonly string[]): Promise<void> {
  const after = await scope(page).allTextContents();
  expect(after.map(withoutUncounted), 'a table cause changes no scope line').toEqual(before.map(withoutUncounted));
  expect(uncountedOf(after), 'no entity becomes uncounted').toBeLessThanOrEqual(uncountedOf(before));
}

const entitiesView = (shown: Keys): View => ({ tab: 'Entities', listed: shown.entities, drawn: shown.entities });

/** A table cause on the Entities tab, from a view, giving the next view. */
async function onEntities(page: Page, shape: Shape, columns: Columns, cause: Exclude<TableCause, 'drill'>, view: View, shown: Keys): Promise<View> {
  const of = shown.entities.length;
  if (isColumnFilter(cause)) {
    await COLUMN[cause].onEntities.apply(page, shape, columns);
    await page.keyboard.press('Escape');
    return kept(view, COLUMN[cause].onEntities.keeps(shape, columns), of);
  }
  await OTHER[cause].onEntities.apply(page, shape);
  return OTHER[cause].onEntities.narrows(shape, view, view.of ?? of);
}

test.describe('every pair of causes, the canvas and the table one set after each step', () => {
  test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  for (const [one, other] of PAIRS) {
    const canvasOne = (CANVAS_CAUSES as readonly string[]).includes(one);
    const canvasOther = (CANVAS_CAUSES as readonly string[]).includes(other);
    test(`${one} + ${other}`, async ({ page }) => {
      const shape = await opened(page);
      if (canvasOne && canvasOther) {
        await CANVAS[one as CanvasCause].apply(page, shape);
        await expectOneSet(page, shownUnder(shape, [one as CanvasCause]), one);
        await expectScope(page, partsUnder(shape, [one as CanvasCause]), one);
        await CANVAS[other as CanvasCause].apply(page, shape);
        await expectOneSet(page, shownUnder(shape, [one as CanvasCause, other as CanvasCause]), `${one} + ${other}`);
        await expectScope(page, partsUnder(shape, [one as CanvasCause, other as CanvasCause]), `${one} + ${other}`);
        return;
      }
      const columns = await columnsOf(page, shape);
      const causes = canvasOne ? [one as CanvasCause] : [];
      for (const cause of causes) await CANVAS[cause].apply(page, shape);
      const shown = shownUnder(shape, causes);
      let view = entitiesView(shown);
      await expectStep(page, shape, causes, view, causes.join(' + ') || 'no canvas cause');
      const table = [one, other].filter((cause): cause is TableCause => (TABLE_CAUSES as readonly string[]).includes(cause));
      const lines = await scope(page).allTextContents();
      const [first, second] = table;
      if (second === 'drill' && first !== undefined && first !== 'drill') {
        // the other control applies inside the drill, on the Relationships tab; a kind no relationship column has applies on the Entities tab first, and the drill is then of an entity it keeps
        const inside = isColumnFilter(first) ? COLUMN[first].inDrill : OTHER[first].inDrill;
        if (inside === undefined) {
          view = await onEntities(page, shape, columns, first, view, shown);
          await expectStep(page, shape, causes, view, `${first}`);
          const target = view.listed.includes(entity(shape, shape.a, 1)) ? entity(shape, shape.a, 1) : entity(shape, shape.a, 2);
          const entities = view;
          view = await drill(page, shape, target, shown);
          await expectStep(page, shape, causes, view, `${first} + drill`);
          await drawer(page).getByRole('button', { name: /^Back to / }).click();
          await expectStep(page, shape, causes, entities, `${first} + drill, back`);
        } else {
          view = await drill(page, shape, entity(shape, shape.a, 1), shown);
          await expectStep(page, shape, causes, view, 'drill');
          await inside.apply(page, shape, columns);
          if (isColumnFilter(first)) await page.keyboard.press('Escape');
          const drilled = view.listed.length;
          view = isColumnFilter(first) ? kept(view, (COLUMN[first].inDrill?.keeps ?? (() => []))(shape), drilled) : OTHER[first].inDrill.narrows(shape, view, drilled);
          await expectStep(page, shape, causes, view, `drill + ${first}`);
          await drawer(page).getByRole('button', { name: /^Back to / }).click();
          await expectStep(page, shape, causes, entitiesView(shown), `drill + ${first}, back`);
        }
      } else {
        for (const cause of table) {
          if (cause === 'drill') {
            const entities = view;
            view = await drill(page, shape, entity(shape, shape.a, 1), shown);
            await expectStep(page, shape, causes, view, `${one} + drill`);
            await drawer(page).getByRole('button', { name: /^Back to / }).click();
            view = entities;
          } else view = await onEntities(page, shape, columns, cause, view, shown);
          await expectStep(page, shape, causes, view, `${one} + ${other}: after ${cause}`);
        }
      }
      await expectScopeKept(page, lines);
    });
  }
});

test.describe('ordered sequences, the stated keys after every step', () => {
  test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  test('(sequence) the mask on after a column filter: the filter on the type stays, the keys stay', async ({ page }) => {
    const shape = await opened(page);
    const shown = all(shape);
    const filtered = await onEntities(page, shape, await columnsOf(page, shape), 'values filter', entitiesView(shown), shown);
    await expectStep(page, shape, [], filtered, 'values filter');
    await CANVAS.mask.apply(page, shape);
    await expectStep(page, shape, ['mask'], filtered, 'then the mask');
  });

  test('(sequence) Show only these that leaves out the drill\'s entity ends the drill with its message bar', async ({ page }) => {
    const shape = await opened(page);
    await expectStep(page, shape, [], await drill(page, shape, entity(shape, shape.a, 1), all(shape)), 'the drill');
    await showOnly(page, [entity(shape, shape.b, 1)]);
    await tab(page, 'Relationships').click();
    await expect(drawer(page).locator('.table-bar').filter({ hasText: 'is no longer shown' })).toBeVisible();
    await expectOneSet(page, { entities: [entity(shape, shape.b, 1)], relationships: [] }, 'after Show only these');
  });

  test('(sequence) an entity-type filter that leaves out the drill\'s entity ends the drill with its message bar', async ({ page }) => {
    const shape = await opened(page);
    await expectStep(page, shape, [], await drill(page, shape, entity(shape, shape.a, 1), all(shape)), 'the drill');
    await typeOff(page, shape, shape.a);
    await expect(drawer(page).locator('.table-bar').filter({ hasText: 'is no longer shown' })).toBeVisible();
    await expectOneSet(page, { entities: [...ofType(shape, shape.b), ...ofType(shape, shape.c)], relationships: [] }, 'after the filter');
  });

  test('(sequence) a filter added while grouped and folded: the folded group\'s rows stay listed but not drawn, the rest follow the filter', async ({ page }) => {
    const shape = await opened(page);
    await groupByType(page);
    await foldGroup(page, labelOf(shape, shape.a));
    let sets = await tableSets(page);
    expectSameKeys(sets.listed, all(shape).entities, 'grouped and folded: listed');
    expectSameKeys(sets.drawn, [...ofType(shape, shape.b), ...ofType(shape, shape.c)], 'grouped and folded: drawn');
    await typeOff(page, shape, shape.b);
    sets = await tableSets(page);
    expectSameKeys(sets.listed, without(all(shape).entities, ofType(shape, shape.b)), 'then filtered: listed');
    expectSameKeys(sets.drawn, ofType(shape, shape.c), 'then filtered: drawn');
  });

  test('(sequence) a filter added after Show only these, then its Undo: the filter stays, the step\'s entities come back', async ({ page }) => {
    const shape = await opened(page);
    const kept = [entity(shape, shape.a, 1), entity(shape, shape.b, 1)];
    await showOnly(page, kept);
    await expectOneSet(page, { entities: kept, relationships: [firstLink(shape, 1)] }, 'Show only these');
    await typeOff(page, shape, shape.b);
    await expectOneSet(page, { entities: [entity(shape, shape.a, 1)], relationships: [] }, 'then a type filter');
    await page.locator('.graph-scope').getByRole('button', { name: 'Undo Show only these' }).click();
    await expectOneSet(page, { entities: without(all(shape).entities, ofType(shape, shape.b)), relationships: [secondLink(shape, 1), secondLink(shape, 2)] }, 'then its Undo');
    await expect(scope(page).filter({ hasText: 'hidden by Show only these' })).toHaveCount(0);
  });

  test('one table control removed while others remain leaves the others\' rows; none left, the canvas\'s', async ({ page }) => {
    const shape = await opened(page);
    await search(page).fill(`${shape.fixture.toLowerCase()}-2`);
    await sortBy(page, 'Entity');
    const seconds = [shape.a, shape.b, shape.c].map((type) => entity(shape, type, 2));
    expectSameKeys((await tableSets(page)).listed, seconds, 'search and sort');
    await COLUMN['values filter'].onEntities.apply(page, shape, await columnsOf(page, shape));
    await page.keyboard.press('Escape');
    expectSameKeys((await tableSets(page)).listed, [entity(shape, shape.a, 2), entity(shape, shape.c, 2)], 'search, sort and a values filter');
    await search(page).fill('');
    expectSameKeys((await tableSets(page)).listed, [...ofType(shape, shape.a), ...ofType(shape, shape.c)], 'the filter left alone');
    await drawer(page).getByRole('button', { name: 'Clear all filters and search' }).click();
    expectSameKeys((await tableSets(page)).listed, all(shape).entities, 'none left: the canvas set');
    await expect(drawer(page).locator('.table-count')).toHaveCount(0);
  });
});

test.describe('on the insurance pack\'s own source, an entity-type filter with each table control', () => {
  test.afterEach(async ({ page }) => void (await page.request.post(`${INSURANCE_ORIGIN}/__support/reset`)));

  for (const cause of TABLE_CAUSES) {
    test(`entity-type filter + ${cause}`, async ({ page }) => {
      const shape = await opened(page, 'T1', INSURANCE_ORIGIN, INSURANCE_SOURCE);
      const shown = shownUnder(shape, ['entity-type filter']);
      await CANVAS['entity-type filter'].apply(page, shape);
      await expectOneSet(page, shown, 'insurance: entity-type filter');
      await expectStep(page, shape, ['entity-type filter'], entitiesView(shown), 'insurance: entity-type filter');
      const lines = await scope(page).allTextContents();
      const view = cause === 'drill' ? await drill(page, shape, entity(shape, shape.a, 1), shown) : await onEntities(page, shape, await columnsOf(page, shape, INSURANCE_ORIGIN), cause, entitiesView(shown), shown);
      await expectStep(page, shape, ['entity-type filter'], view, `insurance: entity-type filter + ${cause}`);
      await expectScopeKept(page, lines);
    });
  }
});
