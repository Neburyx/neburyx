import { readFile } from 'node:fs/promises';
import { exportRequestSchema, sourceProfileSchema, type ExportRequest, type GraphNode } from '@neburyx/contracts';
import { expect, test, type Page } from '@playwright/test';
import { parseCsv } from '../src/csv-read.ts';
import { makeFixture } from '../src/support-fixtures.ts';
import { all, drawer, entity, expectOneSet, firstLink, opened, rowAction, scope, secondLink, tab, without, type Shape } from './support/fixture-shape.ts';
import { tableSets } from './support/table-sets.ts';
import { menuOf } from './support/workspace.ts';

const row = (page: Page, key: string) => drawer(page).locator(`[role="row"][data-item="${key.replaceAll('"', '\\"')}"]`);
const menu = (page: Page) => page.getByRole('dialog', { name: 'Columns' });

async function openMenu(page: Page): Promise<void> {
  if ((await menu(page).count()) === 0) await page.getByRole('group', { name: 'Tools' }).getByRole('button', { name: 'Table columns' }).click();
  await expect(menu(page)).toBeVisible();
}

interface Exported {
  readonly request: ExportRequest;
  /** The file's "# " header lines, without the mark. */
  readonly header: readonly string[];
  readonly headings: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

/** Exports the open tab, downloads the file and reads it back: the create request as the contract parses it, and the file's header lines, heading row and rows. */
async function exported(page: Page): Promise<Exported> {
  await openMenu(page);
  const sent = page.waitForRequest((request) => request.method() === 'POST' && /\/v1\/investigations\/[^/]+\/exports$/.test(new URL(request.url()).pathname));
  await menu(page).getByRole('button', { name: /^Export table \(CSV\)/ }).click();
  const request = exportRequestSchema.parse(JSON.parse((await sent).postData() ?? '{}'));
  await expect(menu(page).getByText(/^Export ready · /)).toBeVisible();
  const download = page.waitForEvent('download');
  await menu(page).getByRole('button', { name: 'Download CSV' }).click();
  const lines = parseCsv(await readFile((await (await download).path()) ?? '', 'utf8'));
  await page.keyboard.press('Escape');
  const header = lines.filter((line) => line.length === 1 && (line[0] ?? '').startsWith('# ')).map((line) => (line[0] ?? '').slice(2));
  const [headings = [], ...rows] = lines.slice(header.length);
  return { request, header, headings, rows };
}

/** The six header lines of a file of `rows` rows of a tab, with the support server's fixed export time, no value masked. */
const headerOf = (shape: Shape, name: 'Entities' | 'Relationships', rows: number): readonly string[] => [
  `source: ${shape.sourceId}`,
  'exported time: 10 Nov 2026, 10:15:00 UTC',
  'scope: current view (partial)',
  `coverage: ${rows} shown · 0 not yet retrieved (exact)`,
  'masking: off',
  `table: ${name} · ${rows} ${rows === 1 ? 'row' : 'rows'}`,
];

const ENTITY_HEADINGS = ['Entity', 'Type', 'Key property', 'Last observed (UTC)'];
const ENTITY_COLUMNS = ['entity', 'type', 'keyProperty', 'lastObserved'];
const RELATIONSHIP_HEADINGS = ['Relationship', 'From', 'To', 'Origin', 'Last observed (UTC)'];
const RELATIONSHIP_COLUMNS = ['relationship', 'from', 'to', 'origin', 'lastObserved'];

/** The fixture observes the relationship at place n on day (n mod 5) + 1 of October 2026 at 12:00 UTC; the table writes it to the second. */
const observedAt = (place: number): string => `2026-10-0${(place % 5) + 1}T12:00:00Z`;

/** A key property's value as the table writes it: a number or date as given, a moment in UTC to the second. */
const valueText = (value: unknown): string => (typeof value === 'string' && /T\d\d:\d\d:\d\d\.000Z$/.test(value) ? value.replace('.000Z', 'Z') : String(value));

/** The entities' titles and key-property cells, stated from the fixture's own values under the served profile. */
async function cellsOf(page: Page, shape: Shape): Promise<{ readonly keyCell: (type: string, index: number) => string; readonly title: (type: string, index: number) => string }> {
  const profile = sourceProfileSchema.parse(await (await page.request.get(`/v1/sources/${shape.sourceId}/profile`)).json());
  const fixture = makeFixture(shape.fixture, shape.sourceId, profile, false);
  const nodeOf = (type: string, index: number): GraphNode | undefined => fixture.nodes.find((node) => node.ref.entityType === type && node.ref.stableId === `${shape.fixture.toLowerCase()}-${index}`);
  return {
    // the key properties the type lists, in their order, each value that is there, joined by " · "
    keyCell: (type, index) => {
      const keys = profile.entityTypes.find((entry) => entry.type === type)?.keyProperties ?? [];
      const properties = nodeOf(type, index)?.properties ?? [];
      return keys
        .flatMap((key) => {
          const value = properties.find((property) => property.key === key)?.value;
          return value === undefined || value === null || value === '' ? [] : [valueText(value)];
        })
        .join(' · ');
    },
    title: (type, index) => `${shape.labelOf.get(type) ?? type} ${shape.fixture.toLowerCase()}-${index}`,
  };
}

const entityRef = (shape: Shape, type: string, index: number) => ({ sourceId: shape.sourceId, entityType: type, stableId: `${shape.fixture.toLowerCase()}-${index}` });

interface Place {
  readonly place: number;
  readonly from: number;
  readonly to: number;
  readonly first: boolean;
}

/** The fixture's relationships by place: 1 to 3 of the first type (A1→B1, A2→B1, A3→B2), 4 and 5 of the second (A1→C1, A2→C2). */
const PLACES: readonly Place[] = [
  { place: 1, from: 1, to: 1, first: true },
  { place: 2, from: 2, to: 1, first: true },
  { place: 3, from: 3, to: 2, first: true },
  { place: 4, from: 1, to: 1, first: false },
  { place: 5, from: 2, to: 2, first: false },
];

const placeRef = (shape: Shape, place: Place) => {
  const row = place.first ? shape.first : shape.second;
  return { sourceId: shape.sourceId, type: row.type, from: row.from, to: row.to, stableId: `${shape.fixture.toLowerCase()}-${row.type.toLowerCase()}-${place.place}` };
};

test.describe('the export after Show only these and its Undo, on both tabs', () => {
  test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  test('names the kept rows in order and the file holds them, header, headings and every cell; after the Undo the set before the step, the entity hidden by hand still hidden, and a new export of it', async ({ page }) => {
    const shape = await opened(page);
    test.skip(shape.second.aggregate, 'the cells are stated for a pack whose second relationship type is stored');
    const cells = await cellsOf(page, shape);
    const label = (type: string): string => shape.labelOf.get(type) ?? type;
    // an entity's last observation is the latest of its loaded relationships, hidden ones included
    const lastOf = (type: string, index: number): string =>
      PLACES.filter((place) => (type === shape.a && place.from === index) || (type === (place.first ? shape.b : shape.c) && place.to === index))
        .map((place) => observedAt(place.place))
        .sort()
        .at(-1) ?? '';
    const relationshipCells = (place: Place): string[] => [place.first ? shape.first.type : shape.second.type, cells.title(shape.a, place.from), cells.title(place.first ? shape.b : shape.c, place.to), 'Stored', observedAt(place.place)];

    // A3 hidden by hand first: the Undo of the step must leave it hidden
    await rowAction(page, entity(shape, shape.a, 3), 'Hide');
    await row(page, entity(shape, shape.a, 1)).click();
    await row(page, entity(shape, shape.b, 1)).click({ modifiers: ['Shift'] });
    await row(page, entity(shape, shape.b, 1)).press('Shift+F10');
    await menuOf(page).first().getByRole('menuitem', { name: /^Show only these/ }).click();
    await expectOneSet(page, { entities: [entity(shape, shape.a, 1), entity(shape, shape.b, 1)], relationships: [firstLink(shape, 1)] }, 'Show only these');
    // eight were shown, one hidden by hand: the step removed six
    await expect(page.locator('.graph-scope')).toContainText('6 entities hidden by Show only these');

    const kept = await exported(page);
    expect(kept.request).toMatchObject({ kind: 'table-csv', format: 'csv', tab: 'entities', columns: ENTITY_COLUMNS, rows: [entityRef(shape, shape.a, 1), entityRef(shape, shape.b, 1)] });
    expect(kept.header).toEqual(headerOf(shape, 'Entities', 2));
    expect(kept.headings).toEqual(ENTITY_HEADINGS);
    // the column is the last observation among the loaded relationships, shown or not: A1 at places 1 and 4, B1 at 1 and 2
    expect(kept.rows).toEqual([
      [cells.title(shape.a, 1), label(shape.a), cells.keyCell(shape.a, 1), lastOf(shape.a, 1)],
      [cells.title(shape.b, 1), label(shape.b), cells.keyCell(shape.b, 1), lastOf(shape.b, 1)],
    ]);
    await tab(page, 'Relationships').click();
    const keptLinks = await exported(page);
    const [placeOne] = PLACES;
    if (placeOne === undefined) throw new Error('NO_PLACES');
    expect(keptLinks.request).toMatchObject({ kind: 'table-csv', format: 'csv', tab: 'relationships', columns: RELATIONSHIP_COLUMNS, rows: [placeRef(shape, placeOne)] });
    expect(keptLinks.header).toEqual(headerOf(shape, 'Relationships', 1));
    expect(keptLinks.headings).toEqual(RELATIONSHIP_HEADINGS);
    expect(keptLinks.rows).toEqual([relationshipCells(placeOne)]);
    await tab(page, 'Entities').click();

    await page.locator('.graph-scope').getByRole('button', { name: 'Undo Show only these' }).click();
    await expect(page.locator('.graph-scope')).not.toContainText('hidden by Show only these');
    const set = all(shape);
    await expectOneSet(page, { entities: without(set.entities, [entity(shape, shape.a, 3)]), relationships: without(set.relationships, [firstLink(shape, 3)]) }, 'after the Undo');
    await expect(scope(page).first()).toContainText('1 hidden');

    const shownPlaces = PLACES.filter((place) => place.place !== 3);
    const entities = [shape.a, shape.b, shape.c].flatMap((type) => [1, 2, 3].map((index) => [type, index] as const)).filter(([type, index]) => !(type === shape.a && index === 3));
    const undone = await exported(page);
    expect(undone.request).toMatchObject({ kind: 'table-csv', tab: 'entities', columns: ENTITY_COLUMNS, rows: entities.map(([type, index]) => entityRef(shape, type, index)) });
    expect(undone.header).toEqual(headerOf(shape, 'Entities', 8));
    expect(undone.headings).toEqual(ENTITY_HEADINGS);
    expect(undone.rows).toEqual(entities.map(([type, index]) => [cells.title(type, index), label(type), cells.keyCell(type, index), lastOf(type, index)]));
    await tab(page, 'Relationships').click();
    const undoneLinks = await exported(page);
    expect(undoneLinks.request).toMatchObject({ kind: 'table-csv', tab: 'relationships', columns: RELATIONSHIP_COLUMNS, rows: shownPlaces.map((place) => placeRef(shape, place)) });
    expect(undoneLinks.header).toEqual(headerOf(shape, 'Relationships', 4));
    expect(undoneLinks.headings).toEqual(RELATIONSHIP_HEADINGS);
    expect(undoneLinks.rows).toEqual(shownPlaces.map(relationshipCells));
  });

  test('with a column filter that drops rows and a folded group, the request and the file hold the carried rows only, in the drawn order, on both tabs, each fold of the Relationships tab\'s groups', async ({ page }) => {
    const shape = await opened(page);
    test.skip(shape.second.aggregate, 'the cells are stated for a pack whose second relationship type is stored');
    const cells = await cellsOf(page, shape);
    const label = (type: string): string => shape.labelOf.get(type) ?? type;
    // the Type filter keeps A and C, dropping B's three rows
    await drawer(page).getByRole('columnheader', { name: /^Type/ }).getByRole('button', { name: /^Filter Type/ }).click();
    for (const type of [shape.a, shape.c]) await page.locator('.table-filter').getByRole('checkbox', { name: new RegExp(`^${label(type)}`) }).check();
    await page.keyboard.press('Escape');
    await expect(drawer(page).locator('.table-count')).toHaveText('6 of 9 loaded rows');
    await drawer(page).getByRole('button', { name: /^Group by: / }).click();
    await page.getByRole('menu', { name: 'Group by' }).getByRole('menuitemradio', { name: /^Type/ }).click();
    const groups = drawer(page).locator('[data-group]');
    expect(await groups.evaluateAll((found) => found.map((group) => group.querySelector('.table-group-name')?.textContent ?? ''))).toEqual([label(shape.a), label(shape.c)]);
    // C folded: only A's rows are carried
    await groups.nth(1).click();
    expect((await tableSets(page)).carried).toEqual([1, 2, 3].map((index) => entity(shape, shape.a, index)));
    const file = await exported(page);
    expect(file.request).toMatchObject({ tab: 'entities', columns: ENTITY_COLUMNS, rows: [1, 2, 3].map((index) => entityRef(shape, shape.a, index)) });
    expect(file.header).toEqual(headerOf(shape, 'Entities', 3));
    expect(file.headings).toEqual(ENTITY_HEADINGS);
    // A1 is at places 1 and 4, A2 at 2 and 5, A3 at 3
    expect(file.rows).toEqual([
      [cells.title(shape.a, 1), label(shape.a), cells.keyCell(shape.a, 1), [observedAt(1), observedAt(4)].sort().at(-1)],
      [cells.title(shape.a, 2), label(shape.a), cells.keyCell(shape.a, 2), [observedAt(2), observedAt(5)].sort().at(-1)],
      [cells.title(shape.a, 3), label(shape.a), cells.keyCell(shape.a, 3), observedAt(3)],
    ]);

    // the Relationships tab: a Last observed range of 2 to 5 October drops place 5 (observed on 1 October); grouped by relationship, both types keep a group, and each is folded in turn
    await tab(page, 'Relationships').click();
    await drawer(page).getByRole('columnheader', { name: /^Last observed/ }).getByRole('button', { name: /^Filter Last observed/ }).click();
    await page.locator('.table-filter').getByRole('textbox', { name: 'From' }).fill('2026-10-02');
    await page.locator('.table-filter').getByRole('textbox', { name: 'To' }).fill('2026-10-05');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Escape');
    await expect(drawer(page).locator('.table-count')).toHaveText(/^4 of 5 /);
    const inRange = PLACES.filter((place) => place.place !== 5);
    expect((await tableSets(page)).listed).toEqual([firstLink(shape, 1), firstLink(shape, 2), firstLink(shape, 3), secondLink(shape, 1)]);
    await drawer(page).getByRole('button', { name: /^Group by: / }).click();
    await page.getByRole('menu', { name: 'Group by' }).getByRole('menuitemradio', { name: /^Relationship/ }).click();
    const linkGroups = drawer(page).locator('[data-group]');
    const names = await linkGroups.evaluateAll((found) => found.map((group) => group.querySelector('.table-group-name')?.textContent ?? ''));
    expect([...names].sort()).toEqual([shape.first.type, shape.second.type].sort());
    const groupOf = (type: string) => linkGroups.nth(names.indexOf(type));
    const cellsAt = (place: Place): string[] => [place.first ? shape.first.type : shape.second.type, cells.title(shape.a, place.from), cells.title(place.first ? shape.b : shape.c, place.to), 'Stored', observedAt(place.place)];
    for (const [folded, keptFirst] of [[shape.first.type, false], [shape.second.type, true]] as const) {
      await groupOf(folded).click();
      await expect(groupOf(folded)).toHaveAttribute('aria-expanded', 'false');
      const carried = inRange.filter((place) => place.first === keptFirst);
      expect((await tableSets(page)).carried, `${folded} folded`).toEqual(carried.map((place) => (place.first ? firstLink(shape, place.place) : secondLink(shape, place.from))));
      const links = await exported(page);
      expect(links.request).toMatchObject({ tab: 'relationships', columns: RELATIONSHIP_COLUMNS, rows: carried.map((place) => placeRef(shape, place)) });
      expect(links.header).toEqual(headerOf(shape, 'Relationships', carried.length));
      expect(links.headings).toEqual(RELATIONSHIP_HEADINGS);
      expect(links.rows).toEqual(carried.map(cellsAt));
      await groupOf(folded).click();
    }
  });

  test('(failure path) a size refusal downloads no file and says so', async ({ page }) => {
    await opened(page);
    // the reset after each case puts the export mode back
    await page.request.post('/__support/export-mode', { data: { mode: 'large' } });
    await openMenu(page);
    let downloaded = false;
    page.on('download', () => void (downloaded = true));
    await menu(page).getByRole('button', { name: /^Export table \(CSV\)/ }).click();
    await expect(menu(page).getByRole('button', { name: 'Download CSV' })).toHaveCount(0);
    await expect(menu(page).locator('.table-csv-message, [role="status"], [role="alert"]').filter({ hasText: /too large|limit/i }).first()).toBeVisible();
    expect(downloaded).toBe(false);
  });
});
