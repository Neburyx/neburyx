import { expect, test, type Page } from '@playwright/test';
import { CANVAS_CAUSES, PAIRS, TABLE_CAUSES, type CanvasCause, type TableCause } from '../src/pair-matrix.ts';
import { all, drawer, entity, expectOneSet, filtersButton, firstLink, joined, opened, rowAction, scope, secondLink, tab, without, type Shape } from './support/fixture-shape.ts';
import { INSURANCE_ORIGIN, INSURANCE_SOURCE } from './support/states.ts';
import { canvasSet, expectSameKeys, tableSets } from './support/table-sets.ts';
import { canvasOf, menuOf } from './support/workspace.ts';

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

interface TableView {
  readonly listed: readonly string[];
  readonly drawn: readonly string[];
  /** The Relationships tab's listing while the drill holds. */
  readonly drilled?: readonly string[];
  readonly counted: boolean;
}

/** Each table cause: what it does to the Entities tab, from the rows the canvas shows. Column filter: types A and C; search: the first of each type; fold: C's group; drill: A1. */
const TABLE: Record<TableCause, { readonly apply: (page: Page, shape: Shape) => Promise<void>; readonly narrows: (shape: Shape, view: TableView, shown: Keys) => TableView }> = {
  'column filter': {
    apply: async (page, shape) => {
      await drawer(page).getByRole('columnheader', { name: /^Type/ }).getByRole('button', { name: /^Filter Type/ }).click();
      for (const type of [shape.a, shape.c]) await page.locator('.table-filter').getByRole('checkbox', { name: new RegExp(`^${escaped(labelOf(shape, type))}`) }).check();
      await page.keyboard.press('Escape');
    },
    narrows: (shape, view) => {
      const kept = (key: string): boolean => ![...ofType(shape, shape.b)].includes(key);
      return { ...view, listed: view.listed.filter(kept), drawn: view.drawn.filter(kept), counted: true };
    },
  },
  search: {
    apply: (page, shape) => search(page).fill(`${shape.fixture.toLowerCase()}-1`),
    narrows: (shape, view) => {
      const firsts = [shape.a, shape.b, shape.c].map((type) => entity(shape, type, 1));
      return { ...view, listed: view.listed.filter((key) => firsts.includes(key)), drawn: view.drawn.filter((key) => firsts.includes(key)), counted: true };
    },
  },
  sort: {
    apply: async (page) => {
      const heading = drawer(page).getByRole('columnheader', { name: /^Entity/ });
      await heading.getByRole('button').first().click();
      await expect(heading).toHaveAttribute('aria-sort', 'ascending');
    },
    narrows: (_shape, view) => view,
  },
  'grouping with a fold': {
    apply: async (page, shape) => {
      await groupByType(page);
      await foldGroup(page, labelOf(shape, shape.c));
    },
    narrows: (shape, view) => ({ ...view, drawn: view.drawn.filter((key) => !ofType(shape, shape.c).includes(key)) }),
  },
  drill: {
    apply: async (page, shape) => {
      await row(page, entity(shape, shape.a, 1)).locator('.table-link').click();
      await expect(tab(page, 'Relationships')).toHaveAttribute('aria-selected', 'true');
    },
    narrows: (shape, view, shown) => ({ ...view, drilled: shown.relationships.filter((key) => [firstLink(shape, 1), secondLink(shape, 1)].includes(key)) }),
  },
};

/** Checks the table against its view: the drill's listing first, then, back on the Entities tab, the listed and drawn keys and the count line. */
async function expectTable(page: Page, view: TableView, shown: Keys, what: string): Promise<void> {
  if (view.drilled !== undefined) {
    expectSameKeys((await tableSets(page)).listed, view.drilled, `${what}: the drill's relationships`);
    await drawer(page).getByRole('button', { name: /^Back to / }).click();
    await expect(tab(page, 'Entities')).toHaveAttribute('aria-selected', 'true');
  }
  const sets = await tableSets(page);
  expectSameKeys(sets.listed, view.listed, `${what}: listed`);
  expectSameKeys(sets.drawn, view.drawn, `${what}: drawn`);
  const count = drawer(page).locator('.table-count');
  if (view.counted) await expect(count).toHaveText(`${view.listed.length} of ${shown.entities.length} loaded rows`);
  else await expect(count).toHaveCount(0);
}

const fresh = (shown: Keys): TableView => ({ listed: shown.entities, drawn: shown.entities, counted: false });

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
        await CANVAS[other as CanvasCause].apply(page, shape);
        await expectOneSet(page, shownUnder(shape, [one as CanvasCause, other as CanvasCause]), `${one} + ${other}`);
        return;
      }
      const canvasCauses = canvasOne ? [one as CanvasCause] : [];
      const tableCauses = [one, other].filter((cause): cause is TableCause => (TABLE_CAUSES as readonly string[]).includes(cause));
      for (const cause of canvasCauses) await CANVAS[cause].apply(page, shape);
      const shown = shownUnder(shape, canvasCauses);
      await expectOneSet(page, shown, canvasCauses.join(' + ') || 'no canvas cause');
      const lines = await scope(page).allTextContents();
      let view = fresh(shown);
      for (const cause of tableCauses) {
        await TABLE[cause].apply(page, shape);
        view = TABLE[cause].narrows(shape, view, shown);
      }
      const canvas = await canvasSet(page);
      expectSameKeys(canvas.entities, shown.entities, `${one} + ${other}: the canvas's entities`);
      expectSameKeys(canvas.relationships, shown.relationships, `${one} + ${other}: the canvas's relationships`);
      expect(await scope(page).allTextContents(), 'a table cause changes no scope line').toEqual(lines);
      await expectTable(page, view, shown, `${one} + ${other}`);
    });
  }
});

test.describe('ordered sequences, the stated keys after every step', () => {
  test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  test('(sequence) the mask on after a column filter: the filter on the type stays, the keys stay', async ({ page }) => {
    const shape = await opened(page);
    const shown = all(shape);
    await TABLE['column filter'].apply(page, shape);
    const filtered = TABLE['column filter'].narrows(shape, fresh(shown), shown);
    await expectTable(page, filtered, shown, 'column filter');
    await CANVAS.mask.apply(page, shape);
    await expect.poll(async () => (await canvasSet(page)).entities.length, { message: 'the canvas under the mask' }).toBe(shown.entities.length);
    expectSameKeys((await canvasSet(page)).entities, shown.entities, 'the canvas under the mask');
    await expectTable(page, filtered, shown, 'then the mask');
  });

  test('(sequence) Show only these that leaves out the drill\'s entity ends the drill with its message bar', async ({ page }) => {
    const shape = await opened(page);
    await TABLE.drill.apply(page, shape);
    expectSameKeys((await tableSets(page)).listed, [firstLink(shape, 1), secondLink(shape, 1)], 'the drill');
    await showOnly(page, [entity(shape, shape.b, 1)]);
    await tab(page, 'Relationships').click();
    await expect(drawer(page).locator('.table-bar').filter({ hasText: 'is no longer shown' })).toBeVisible();
    await expectOneSet(page, { entities: [entity(shape, shape.b, 1)], relationships: [] }, 'after Show only these');
  });

  test('(sequence) an entity-type filter that leaves out the drill\'s entity ends the drill with its message bar', async ({ page }) => {
    const shape = await opened(page);
    await TABLE.drill.apply(page, shape);
    expectSameKeys((await tableSets(page)).listed, [firstLink(shape, 1), secondLink(shape, 1)], 'the drill');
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
    await TABLE.sort.apply(page, shape);
    const seconds = [shape.a, shape.b, shape.c].map((type) => entity(shape, type, 2));
    expectSameKeys((await tableSets(page)).listed, seconds, 'search and sort');
    await TABLE['column filter'].apply(page, shape);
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
      const lines = await scope(page).allTextContents();
      await TABLE[cause].apply(page, shape);
      expectSameKeys((await canvasSet(page)).entities, shown.entities, `insurance: the canvas under the ${cause}`);
      expect(await scope(page).allTextContents()).toEqual(lines);
      await expectTable(page, TABLE[cause].narrows(shape, fresh(shown), shown), shown, `insurance: entity-type filter + ${cause}`);
    });
  }
});
