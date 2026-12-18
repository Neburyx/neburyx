import { DATA_CLASSES } from '@neburyx/contracts';
import { expect, test, type Page } from '@playwright/test';
import { all, drawer, entity, expectOneSet, filtersButton, firstLink, opened, rowAction, secondLink, tab, without, type Shape } from './support/fixture-shape.ts';
import { chooseFirstValue, expectScope, fixtureOf, rowOf, selectOnCanvas, snapshot, type ScopeParts } from './support/one-set-causes.ts';
import { INSURANCE_ORIGIN, INSURANCE_SOURCE } from './support/states.ts';
import { canvasSet, expectSameKeys, tableSets } from './support/table-sets.ts';
import { canvasOf, drawing, menuOf } from './support/workspace.ts';

const NO_CAUSE = { entities: 9, relationships: 5, shown: 9 } as const;
const types = (shape: Shape): readonly string[] => [shape.a, shape.b, shape.c];
const ofType = (shape: Shape, type: string): string[] => [1, 2, 3].map((index) => entity(shape, type, index));

async function typeOff(page: Page, shape: Shape, type: string): Promise<void> {
  await page.getByRole('group', { name: 'Entity types' }).getByRole('button', { name: new RegExp(`^${shape.labelOf.get(type) ?? type}`) }).click();
}

async function relationshipTypeOff(page: Page, type: string): Promise<void> {
  const group = page.getByRole('group', { name: 'Relationship types' });
  await group.locator('.filter-select').click();
  await group.getByRole('checkbox', { name: type, exact: true }).click();
  await page.keyboard.press('Escape');
}

async function timeWindow(page: Page, from: string, to: string): Promise<void> {
  await page.getByRole('combobox', { name: / · UTC$/ }).selectOption('Dates (UTC)');
  await page.getByRole('textbox', { name: 'From (UTC date)' }).fill(from);
  await page.getByRole('textbox', { name: 'To (UTC date)' }).fill(to);
  await page.keyboard.press('Tab');
}

async function focusOn(page: Page, key: string): Promise<void> {
  await selectOnCanvas(page, key);
  await page.keyboard.press('ContextMenu');
  await menuOf(page).first().getByRole('menuitem', { name: 'Focus neighborhood' }).click();
}

async function maskOn(page: Page, shape: Shape): Promise<void> {
  // from an entity whose data no policy masks: one masked by policy holds the switch on
  await selectOnCanvas(page, entity(shape, shape.a, 1));
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await inspector.getByRole('tab', { name: 'Properties' }).click();
  await inspector.getByRole('switch', { name: 'Mask sensitive values' }).click();
  await expect(inspector.getByRole('switch', { name: 'Mask sensitive values' })).toBeChecked();
  await expect(drawer(page).getByRole('grid')).not.toHaveAttribute('aria-busy', 'true');
}

async function rowMenu(page: Page, keys: readonly string[], action: string): Promise<void> {
  const [first, ...rest] = keys;
  await rowOf(page, first ?? '').click();
  for (const key of rest) await rowOf(page, key).click({ modifiers: ['Shift'] });
  await rowOf(page, keys.at(-1) ?? '').press('Shift+F10');
  await menuOf(page).first().getByRole('menuitem', { name: new RegExp(`^${action}`) }).click();
}

async function canvasReset(page: Page): Promise<void> {
  await filtersButton(page).click();
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await filtersButton(page).click();
}

interface CanvasCause {
  readonly name: string;
  readonly fixture?: 'T2';
  readonly run: (page: Page, shape: Shape) => Promise<void>;
  readonly entities: (shape: Shape) => string[];
  readonly relationships: (shape: Shape) => string[];
  readonly scope: ScopeParts;
}

/**
 * The canvas causes alone, with the keys and scope parts each leaves, stated from the fixture: A1→B1, A2→B1, A3→B2 on the first type (places 1 to 3), A1→C1 and A2→C2 on the
 * second (4 and 5); entity 1 of a type holds the first value of each kind and the relationship at place 3 the first value of its properties.
 */
const CANVAS_CAUSES: readonly CanvasCause[] = [
  { name: 'no cause', run: async () => undefined, entities: (shape) => all(shape).entities, relationships: (shape) => all(shape).relationships, scope: NO_CAUSE },
  {
    name: 'an entity-type filter: the type and its relationships leave both sides',
    run: async (page, shape) => {
      await filtersButton(page).click();
      await typeOff(page, shape, shape.b);
    },
    entities: (shape) => without(all(shape).entities, ofType(shape, shape.b)),
    relationships: (shape) => [secondLink(shape, 1), secondLink(shape, 2)],
    scope: { ...NO_CAUSE, filtered: 3, shown: 6 },
  },
  {
    name: 'a relationship-type filter: its relationships leave both sides, the entities stay',
    run: async (page, shape) => {
      await filtersButton(page).click();
      await relationshipTypeOff(page, shape.first.type);
    },
    entities: (shape) => all(shape).entities,
    relationships: (shape) => [secondLink(shape, 1), secondLink(shape, 2)],
    scope: NO_CAUSE,
  },
  {
    name: 'a canvas filter on an entity property: the type\'s entities without the chosen value and their relationships leave both sides',
    run: async (page) => {
      await filtersButton(page).click();
      await chooseFirstValue(page, 0);
    },
    entities: (shape) => without(all(shape).entities, [entity(shape, shape.a, 2), entity(shape, shape.a, 3)]),
    relationships: (shape) => [firstLink(shape, 1), secondLink(shape, 1)],
    scope: { ...NO_CAUSE, filtered: 2, shown: 7 },
  },
  {
    name: 'a canvas filter on a relationship property: the relationships without the chosen value leave both sides, and B1, whose every relationship they are, with them',
    run: async (page, shape) => {
      await filtersButton(page).click();
      const labels = await page.getByRole('button', { name: / · property filter/ }).evaluateAll((found) => found.map((button) => document.getElementById((button.getAttribute('aria-labelledby') ?? '').split(' ')[0] ?? '')?.textContent ?? ''));
      const at = labels.findIndex((label) => label.startsWith(`${shape.first.type} `));
      if (at < 0) throw new Error(`no relationship property filter among ${JSON.stringify(labels)}`);
      await chooseFirstValue(page, at);
    },
    // places 1 and 2 are out and are all of B1's relationships, so B1 is filtered out as the time window filters an entity
    entities: (shape) => without(all(shape).entities, [entity(shape, shape.b, 1)]),
    relationships: (shape) => [firstLink(shape, 3), secondLink(shape, 1), secondLink(shape, 2)],
    scope: { ...NO_CAUSE, filtered: 1, shown: 8 },
  },
  {
    name: 'a time window: relationships observed a millisecond before its start and on or after its end leave both sides, the ones on its start and just before its end stay',
    fixture: 'T2',
    run: async (page) => {
      await filtersButton(page).click();
      // places 1 to 3 meet the start (1 ms before, on, 1 ms after), places 6 to 8 the end at 00:00 of 1 November (1 ms before, on, 1 ms after); the end is not in the window
      await timeWindow(page, '2026-10-05', '2026-10-31');
    },
    entities: (shape) => all(shape).entities,
    // the second type's relationships are inside the window, or aggregates with no time, which the window does not judge
    relationships: (shape) => [firstLink(shape, 2), firstLink(shape, 3), firstLink(shape, 6), secondLink(shape, 1), secondLink(shape, 2)],
    scope: { entities: 9, relationships: 8, shown: 9 },
  },
  {
    name: 'Hide: the hidden entity and its relationships leave both sides, and the scope line counts it',
    run: async (page, shape) => rowAction(page, entity(shape, shape.a, 1), 'Hide'),
    entities: (shape) => without(all(shape).entities, [entity(shape, shape.a, 1)]),
    relationships: (shape) => without(all(shape).relationships, [firstLink(shape, 1), secondLink(shape, 1)]),
    scope: { ...NO_CAUSE, hiddenByHand: 1, shown: 8 },
  },
  {
    name: 'neighbourhood focus on A1: A1, B1 and C1 and their two relationships on both sides, the other six outside focus',
    run: async (page, shape) => focusOn(page, entity(shape, shape.a, 1)),
    entities: (shape) => [entity(shape, shape.a, 1), entity(shape, shape.b, 1), entity(shape, shape.c, 1)],
    relationships: (shape) => [firstLink(shape, 1), secondLink(shape, 1)],
    scope: { ...NO_CAUSE, outsideFocus: 6, shown: 3 },
  },
  {
    name: 'the mask: the same keys on both sides, read again under the mask',
    run: maskOn,
    entities: (shape) => all(shape).entities,
    relationships: (shape) => all(shape).relationships,
    scope: NO_CAUSE,
  },
];

const PACKS = [
  { pack: 'banking', origin: '', sourceId: 'banking-demo' },
  { pack: 'insurance', origin: INSURANCE_ORIGIN, sourceId: INSURANCE_SOURCE },
] as const;

for (const { pack, origin, sourceId } of PACKS) {
  test.describe(`on the ${pack} pack, the table and the canvas hold one set under each canvas cause alone`, () => {
    test.afterEach(async ({ page }) => void (await page.request.post(`${origin}/__support/reset`)));

    for (const cause of CANVAS_CAUSES) {
      test(cause.name, async ({ page }) => {
        const shape = await opened(page, cause.fixture ?? 'T1', origin, sourceId);
        await cause.run(page, shape);
        await expectOneSet(page, { entities: cause.entities(shape), relationships: cause.relationships(shape) }, `${pack}: ${cause.name}`);
        await expectScope(page, cause.scope, `${pack}: ${cause.name}`);
      });
    }
  });
}

test.describe('the table and the canvas hold one set under each cause alone', () => {
  test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  test('Show only these: the kept entities on both sides, and the step\'s line counts what it removed', async ({ page }) => {
    const shape = await opened(page);
    const kept = [entity(shape, shape.a, 1), entity(shape, shape.b, 1)];
    await rowMenu(page, kept, 'Show only these');
    await expectOneSet(page, { entities: kept, relationships: [firstLink(shape, 1)] }, 'Show only these');
    await expectScope(page, { ...NO_CAUSE, step: 7, shown: 2 }, 'Show only these');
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
    await expectScope(page, { entities: 9, relationships: 6, shown: 9 }, 'collapsed groups');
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
    await expectScope(page, { entities: 8, relationships: 5, shown: 8, notDrawn: 1 }, 'an end not loaded');
    // opening A2's Expand panel touches it and holds its preview, which counts a relationship not loaded, so the canvas draws a remainder for it
    await selectOnCanvas(page, entity(ended, ended.a, 2));
    await page.keyboard.press('ContextMenu');
    await menuOf(page).first().getByRole('menuitem', { name: 'Expand with filters…', exact: true }).click();
    await expect(page.getByRole('complementary', { name: 'Expand relationships' })).toBeVisible();
    await expect.poll(async () => (await drawing(page)).remainders.length).toBeGreaterThan(0);
    const remainders = (await drawing(page)).remainders.map((remainder) => remainder.id);
    expect((await tableSets(page)).listed.filter((key) => remainders.includes(key))).toEqual([]);
    await expectOneSet(page, shown, 'with the remainder drawn');
  });

  test('table-only causes change no canvas key and no scope line; the count line appears with the search, every row matching included, and not while grouped', async ({ page }) => {
    const shape = await opened(page);
    const set = all(shape);
    const search = drawer(page).getByRole('textbox', { name: 'Search rows' });
    // every row's title holds the fixture's name
    await search.fill(shape.fixture.toLowerCase());
    await expect(drawer(page).locator('.table-count')).toHaveText(`${set.entities.length} of ${set.entities.length} loaded rows`);
    expectSameKeys((await canvasSet(page)).entities, set.entities, 'the canvas under the search');
    await search.fill(`${shape.fixture.toLowerCase()}-1`);
    expectSameKeys((await tableSets(page)).listed, types(shape).map((type) => entity(shape, type, 1)), 'the search');
    await expectScope(page, NO_CAUSE, 'the search');
    await search.fill('');
    await drawer(page).getByRole('button', { name: /^Group by: / }).click();
    await page.getByRole('menu', { name: 'Group by' }).getByRole('menuitemradio', { name: /^Type/ }).click();
    await expect(drawer(page).locator('.table-count')).toHaveCount(0);
    await drawer(page).locator('[data-group]').first().click();
    const grouped = await tableSets(page);
    expectSameKeys(grouped.listed, set.entities, 'grouped and folded: listed');
    // the first group is type A's, folded: its three rows are listed and neither drawn nor carried
    expectSameKeys(grouped.drawn, without(set.entities, ofType(shape, shape.a)), 'grouped and folded: drawn');
    expectSameKeys(grouped.carried, grouped.drawn, 'carried against drawn', true);
    expectSameKeys((await canvasSet(page)).entities, set.entities, 'the canvas while grouped');
    await expectScope(page, NO_CAUSE, 'grouped and folded');
  });

  test('rows selected inside a folded group stay listed and selected: the group row counts them, the tab strip says they are not listed, nothing is drawn or carried for them, and unfolding brings them back', async ({ page }) => {
    const shape = await opened(page);
    const set = all(shape);
    await drawer(page).getByRole('button', { name: /^Group by: / }).click();
    await page.getByRole('menu', { name: 'Group by' }).getByRole('menuitemradio', { name: /^Type/ }).click();
    const typeCell = (key: string) => drawer(page).locator(`[role="row"][data-item="${key.replaceAll('"', '\\"')}"] [data-column="1"]`);
    await typeCell(entity(shape, shape.a, 1)).click();
    await typeCell(entity(shape, shape.a, 2)).click({ modifiers: ['Shift'] });
    const status = drawer(page).locator('.table-synced');
    await expect(status).toHaveText('2 selected');
    // the first group is type A's
    const group = drawer(page).locator('[data-group]').first();
    await expect(group.locator('.table-group-count')).toHaveText('3 loaded rows');
    await group.locator('.table-group-name').click();
    await expect(group).toHaveAttribute('aria-expanded', 'false');
    await expect(group.locator('.table-group-count')).toHaveText('3 loaded rows · 2 selected');
    await expect(status).toHaveText('2 selected · 2 not listed');
    // no count line while grouped: nothing narrows the listing
    await expect(drawer(page).locator('.table-count')).toHaveCount(0);
    const folded = await tableSets(page);
    expectSameKeys(folded.listed, set.entities, 'folded with a selection: listed');
    expectSameKeys(folded.drawn, without(set.entities, ofType(shape, shape.a)), 'folded with a selection: drawn');
    expectSameKeys(folded.carried, folded.drawn, 'folded with a selection: carried', true);
    const selectedOnCanvas = async (): Promise<string[]> => (await drawing(page)).nodes.filter((node) => node.selected).map((node) => node.id);
    expectSameKeys(await selectedOnCanvas(), [entity(shape, shape.a, 1), entity(shape, shape.a, 2)], 'the canvas keeps the selection while folded');
    await expectScope(page, NO_CAUSE, 'folded with a selection');
    await group.locator('.table-group-name').click();
    await expect(group).toHaveAttribute('aria-expanded', 'true');
    await expect(group.locator('.table-group-count')).toHaveText('3 loaded rows');
    await expect(status).toHaveText('2 selected');
    expectSameKeys((await tableSets(page)).drawn, set.entities, 'unfolded: drawn');
    expectSameKeys(
      await drawer(page).locator('[role="row"][aria-selected="true"]').evaluateAll((rows) => rows.map((row) => (row as HTMLElement).dataset['item'] ?? '')),
      [entity(shape, shape.a, 1), entity(shape, shape.a, 2)],
      'unfolded: the selected rows',
    );
  });

  test('each kind of column filter alone lists the stated rows, says "n of 9 loaded rows", and changes no canvas key and no scope line', async ({ page }) => {
    const shape = await opened(page);
    const fixture = await fixtureOf(page, shape);
    const set = all(shape);
    // the first type and property that hold a kind of value, read from the fixture
    const columnOf = (kind: string): { readonly type: string; readonly key: string; readonly heading: string } => {
      for (const type of types(shape)) {
        const key = fixture.nodes.find((held) => held.ref.entityType === type)?.properties.find((property) => property.dataClass === kind)?.key;
        if (key !== undefined) return { type, key, heading: fixture.profile.entityTypes.find((entry) => entry.type === type)?.propertyDisplay?.[key]?.label ?? key };
      }
      throw new Error(`no ${kind} property on this pack`);
    };
    const [text, figure, boolean, date, dateTime] = DATA_CLASSES.slice(0, 5).map(columnOf);
    if (text === undefined || figure === undefined || date === undefined || dateTime === undefined || boolean === undefined) throw new Error('a kind is missing');
    await page.getByRole('group', { name: 'Tools' }).getByRole('button', { name: 'Table columns' }).click();
    const menu = page.getByRole('dialog', { name: 'Columns' });
    for (const { key } of [text, figure, date, dateTime, boolean]) await menu.locator('.table-columns-properties li').filter({ has: page.locator('.table-columns-label', { hasText: new RegExp(`^${key}$`) }) }).getByRole('checkbox').check();
    await page.keyboard.press('Escape');
    const funnel = async (heading: string) => {
      const cell = drawer(page).getByRole('columnheader', { name: new RegExp(`^${heading}`) });
      await cell.evaluate((element) => element.scrollIntoView({ block: 'nearest', inline: 'center' }));
      await cell.locator('.table-funnel').click();
      return page.locator('.table-filter');
    };
    const expectNarrowed = async (expected: readonly string[], what: string) => {
      await page.keyboard.press('Escape');
      expectSameKeys((await tableSets(page)).listed, expected, what);
      await expect(drawer(page).locator('.table-count'), what).toHaveText(`${expected.length} of 9 loaded rows`);
      expectSameKeys((await canvasSet(page)).entities, set.entities, `${what}: the canvas`);
      await expectScope(page, NO_CAUSE, what);
      await drawer(page).getByRole('button', { name: 'Clear all filters and search' }).click();
      await expect(drawer(page).locator('.table-count')).toHaveCount(0);
    };
    const one = (column: { readonly type: string }, ...indexes: number[]) => indexes.map((index) => entity(shape, column.type, index));

    await (await funnel('Entity')).getByRole('textbox').fill(`${shape.fixture.toLowerCase()}-2`);
    await expectNarrowed(types(shape).map((type) => entity(shape, type, 2)), 'a text filter on Entity');

    await (await funnel('Type')).getByRole('checkbox', { name: new RegExp(`^${shape.labelOf.get(shape.b) ?? shape.b}`) }).check();
    await expectNarrowed(ofType(shape, shape.b), 'a values filter on Type');

    await (await funnel(text.heading)).getByRole('checkbox', { name: /^alpha/ }).check();
    await expectNarrowed(one(text, 1), 'a values filter on a text property');

    await (await funnel(boolean.heading)).getByRole('checkbox', { name: /^true/ }).check();
    await expectNarrowed(one(boolean, 1), 'a values filter on a true-or-false property');

    // 1250.5 and 9007199254740993 are at least 1,000; 0 is not, and rows with no value are left out
    await (await funnel(figure.heading)).getByRole('textbox', { name: 'Minimum' }).fill('1000');
    await expectNarrowed(one(figure, 1, 2), 'a range of numbers');

    await (await funnel(date.heading)).getByRole('textbox', { name: 'From' }).fill('2026-10-02');
    await expectNarrowed(one(date, 2), 'a date range');

    await (await funnel(dateTime.heading)).getByRole('textbox', { name: 'From' }).fill('2026-10-02');
    await expectNarrowed(one(dateTime, 2), 'a date and time range');

    // an entity's last observed time is its latest loaded relationship's: places 1 to 5 on 2, 3, 4, 5 and 1 October at 12:00, so A1 and C1 on the 5th, A3 and B2 on the 4th
    const lastObserved = await funnel('Last observed');
    await lastObserved.getByRole('textbox', { name: 'From' }).fill('2026-10-04');
    await lastObserved.getByRole('textbox', { name: 'To' }).fill('2026-10-05');
    await expectNarrowed([entity(shape, shape.a, 1), entity(shape, shape.a, 3), entity(shape, shape.b, 2), entity(shape, shape.c, 1)], 'a range on Last observed');
  });

  test('a sort and a drill are table-only: the canvas and the scope lines stay, no count line, the drill bar counts the entity\'s relationships', async ({ page }) => {
    const shape = await opened(page);
    await drawer(page).getByRole('columnheader', { name: /^Entity/ }).getByRole('button').first().click();
    expectSameKeys((await tableSets(page)).listed, all(shape).entities, 'sorted');
    await expect(drawer(page).locator('.table-count')).toHaveCount(0);
    await expectScope(page, NO_CAUSE, 'sorted');
    await rowOf(page, entity(shape, shape.a, 1)).locator('.table-link').click();
    await expect(tab(page, 'Relationships')).toHaveAttribute('aria-selected', 'true');
    expectSameKeys((await tableSets(page)).listed, [firstLink(shape, 1), secondLink(shape, 1)], 'the drill');
    await expect(drawer(page).locator('.table-drill-bar')).toContainText('2 of 5');
    await expect(drawer(page).locator('.table-count')).toHaveCount(0);
    expectSameKeys((await canvasSet(page)).entities, all(shape).entities, 'the canvas under the drill');
    await expectScope(page, NO_CAUSE, 'the drill');
  });
});

interface EmptyState {
  readonly name: string;
  readonly tab: 'Entities' | 'Relationships';
  readonly reach: (page: Page, shape: Shape) => Promise<void>;
  readonly sentence: string;
  readonly controls: readonly string[];
  readonly control: string;
  readonly canvas: (page: Page) => Promise<void>;
  readonly after: (shape: Shape) => { readonly entities: readonly string[]; readonly relationships: readonly string[] };
}

/** The empty states by each cause alone and by two at once, with the control the case presses and the canvas's own control for the same step. */
const EMPTY: readonly EmptyState[] = [
  {
    name: 'every type filtered out',
    tab: 'Entities',
    reach: async (page, shape) => {
      await filtersButton(page).click();
      for (const type of types(shape)) await typeOff(page, shape, type);
      await filtersButton(page).click();
    },
    sentence: 'No rows: every loaded entity is filtered out on the canvas.',
    controls: ['Reset filters'],
    control: 'Reset filters',
    canvas: canvasReset,
    after: all,
  },
  {
    name: 'neighbourhood focus on C3, which has no relationship',
    tab: 'Relationships',
    reach: async (page, shape) => focusOn(page, entity(shape, shape.c, 3)),
    sentence: 'No rows: neighborhood focus leaves no loaded relationship on the canvas.',
    controls: ['Leave focus'],
    control: 'Leave focus',
    canvas: async (page) => page.locator('.graph-scope').getByRole('button', { name: 'Leave focus' }).click(),
    after: all,
  },
  {
    name: 'every entity hidden',
    tab: 'Entities',
    reach: async (page, shape) => rowMenu(page, all(shape).entities, 'Hide'),
    sentence: 'No rows: every loaded entity is hidden on the canvas.',
    controls: ['Show 9'],
    control: 'Show 9',
    canvas: async (page) => page.locator('.graph-scope').getByRole('button', { name: 'Show 9 hidden entities' }).click(),
    after: all,
  },
  {
    name: 'Show only these keeping B1 and C1, which share no relationship',
    tab: 'Relationships',
    reach: async (page, shape) => rowMenu(page, [entity(shape, shape.b, 1), entity(shape, shape.c, 1)], 'Show only these'),
    sentence: 'No rows: Show only these has hidden every loaded relationship on the canvas.',
    controls: ['Undo'],
    control: 'Undo',
    canvas: async (page) => page.locator('.graph-scope').getByRole('button', { name: 'Undo Show only these' }).click(),
    after: all,
  },
  {
    name: 'A hidden and B and C filtered out, both at once',
    tab: 'Entities',
    reach: async (page, shape) => {
      await rowMenu(page, ofType(shape, shape.a), 'Hide');
      await filtersButton(page).click();
      await typeOff(page, shape, shape.b);
      await typeOff(page, shape, shape.c);
      await filtersButton(page).click();
    },
    sentence: 'No rows: every loaded entity is hidden or filtered out on the canvas.',
    controls: ['Reset filters', 'Show 3'],
    control: 'Show 3',
    canvas: async (page) => page.locator('.graph-scope').getByRole('button', { name: 'Show 3 hidden entities' }).click(),
    // A is back; B and C stay filtered out, so no relationship is drawn
    after: (shape) => ({ entities: ofType(shape, shape.a), relationships: [] }),
  },
  {
    name: 'Show only these keeping A1 and B1, then B filtered out, both at once',
    tab: 'Relationships',
    reach: async (page, shape) => {
      await rowMenu(page, [entity(shape, shape.a, 1), entity(shape, shape.b, 1)], 'Show only these');
      await filtersButton(page).click();
      await typeOff(page, shape, shape.b);
      await filtersButton(page).click();
    },
    sentence: 'No rows: every loaded relationship is hidden or filtered out on the canvas.',
    controls: ['Reset filters', 'Undo'],
    control: 'Reset filters',
    canvas: canvasReset,
    // B is back under the step, which still keeps only A1 and B1
    after: (shape) => ({ entities: [entity(shape, shape.a, 1), entity(shape, shape.b, 1)], relationships: [firstLink(shape, 1)] }),
  },
];

const sentence = (page: Page) => drawer(page).locator('.table-empty-text');
const controls = (page: Page) => drawer(page).locator('.table-empty-controls button');

test.describe('the empty states by cause', () => {
  test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  for (const state of EMPTY) {
    test(`${state.name}: the sentence, exactly the controls that fit, and the table's control doing what the canvas's does`, async ({ page }) => {
      let shape = await opened(page);
      await state.reach(page, shape);
      await tab(page, state.tab).click();
      expect((await tableSets(page)).listed).toEqual([]);
      await expect(sentence(page)).toHaveText(state.sentence);
      await expect(controls(page)).toHaveText([...state.controls]);
      await controls(page).filter({ hasText: new RegExp(`^${state.control}$`) }).click();
      await expectOneSet(page, state.after(shape), `${state.name}: after the table's ${state.control}`);
      const byTable = await snapshot(page);

      await page.request.post('/__support/reset');
      shape = await opened(page);
      await state.reach(page, shape);
      await state.canvas(page);
      expect(await snapshot(page), `${state.name}: the canvas's own control leaves the same`).toEqual(byTable);
    });
  }
});

test('with nothing loaded, the drawer says so on both tabs, with its hint and no control to undo a cause', async ({ page }) => {
  await page.request.post('/__support/reset');
  await page.goto('/explore');
  await expect(canvasOf(page)).toBeVisible();
  await page.locator('.table-toggle').click();
  for (const name of ['Entities', 'Relationships'] as const) {
    await tab(page, name).click();
    await expect(tab(page, name)).toHaveText(`${name} 0`);
    const empty = drawer(page).locator('.table-empty');
    await expect(empty.locator('.table-empty-text')).toHaveText('Nothing is loaded yet.');
    await expect(empty.locator('.table-empty-hint')).toHaveText('Search for an entity or open a saved view. Rows appear as items load.');
    await expect(empty.getByRole('button')).toHaveCount(0);
    // the grid keeps its heading row and lists nothing
    await expect(drawer(page).locator('[aria-rowcount]')).toHaveAttribute('aria-rowcount', '1');
    await expect(drawer(page).locator('[role="row"][data-item]')).toHaveCount(0);
    expect((await tableSets(page)).listed).toEqual([]);
  }
});
