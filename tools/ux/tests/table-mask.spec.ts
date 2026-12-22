import { sourceProfileSchema } from '@neburyx/contracts';
import { expect, test, type Page } from '@playwright/test';
import { all, drawer, entity, expectOneSet, firstLink, opened, rowAction, secondLink, tab, without, type Shape } from './support/fixture-shape.ts';
import { holdOrFail, INSURANCE_ORIGIN, INSURANCE_SOURCE, openFixture } from './support/states.ts';
import { expectSameKeys, tableSets } from './support/table-sets.ts';
import { PERSONAL_AMOUNT } from '../src/support-fixtures.ts';
import { canvasOf } from './support/workspace.ts';

/** The first personal property of a type, by the name its column shows. */
async function personalOf(page: Page, shape: Shape, type = shape.a, origin = ''): Promise<string> {
  const profile = sourceProfileSchema.parse(await (await page.request.get(`${origin}/v1/sources/${shape.sourceId}/profile`)).json());
  const entry = profile.entityTypes.find((candidate) => candidate.type === type);
  const key = entry?.pii[0];
  if (entry === undefined || key === undefined) throw new Error(`the type ${type} marks no personal data`);
  return entry.propertyDisplay?.[key]?.label ?? key;
}

const heading = (page: Page, name: string) => drawer(page).getByRole('columnheader', { name: new RegExp(`^${name}`) });
const sortStatus = (page: Page) => page.locator('.table-sort-status');
const groupStatus = (page: Page) => page.locator('.table-group-status');
const note = (page: Page) => drawer(page).locator('.table-note-bar');

async function showColumn(page: Page, name: string): Promise<void> {
  await page.getByRole('group', { name: 'Tools' }).getByRole('button', { name: 'Table columns' }).click();
  await page.getByRole('dialog', { name: 'Columns' }).getByRole('checkbox', { name: new RegExp(`^${name}`) }).check();
  await page.keyboard.press('Escape');
}

/** Turns the mask on from the inspector of an entity whose data no policy masks: one masked by policy holds the switch on. */
async function maskOn(page: Page, shape: Shape): Promise<void> {
  await canvasOf(page).focus();
  await page.keyboard.press('Enter');
  for (let step = 0; step < 12 && (await canvasOf(page).getAttribute('data-focused-element')) !== entity(shape, shape.a, 1); step += 1) await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await inspector.getByRole('tab', { name: 'Properties' }).click();
  await inspector.getByRole('switch', { name: 'Mask sensitive values' }).click();
}

async function groupBy(page: Page, option: string): Promise<void> {
  await drawer(page).getByRole('button', { name: /^Group by: / }).click();
  await page.getByRole('menu', { name: 'Group by' }).getByRole('menuitemradio', { name: new RegExp(`^${option}`) }).click();
}

async function offered(page: Page): Promise<string[]> {
  await drawer(page).getByRole('button', { name: /^Group by: / }).click();
  const names = await page.getByRole('menu', { name: 'Group by' }).getByRole('menuitemradio').allTextContents();
  await page.keyboard.press('Escape');
  return names;
}

/** T1 again with the personal amount on the first type: the same keys, and a personal number with a unit that a group row summarises. */
async function withPersonalAmount(page: Page, masked?: 'one-row'): Promise<void> {
  await openFixture(page, 'T1', { personalAmount: true, maskedRow: masked === 'one-row' });
  await page.locator('.table-toggle').click();
}

/** The summary lines of the group row called `title`. */
const linesOf = (page: Page, title: string): Promise<string[]> =>
  drawer(page)
    .locator('[data-group]')
    .filter({ has: page.locator('.table-group-name', { hasText: new RegExp(`^${title}$`) }) })
    .locator('.table-group-line')
    .allTextContents();

const AMOUNT_LINE = `${PERSONAL_AMOUNT.label} (${PERSONAL_AMOUNT.unit})`;

test.describe('the mask under every table control', () => {
  test.afterEach(async ({ page }) => {
    await page.request.post('/__support/reset');
    await page.request.post(`${INSURANCE_ORIGIN}/__support/reset`);
  });

  test('drops a sort on personal data and says so as the read again starts, shows its reading state while held, and holds one set after', async ({ page }) => {
    const shape = await opened(page);
    const personal = await personalOf(page, shape);
    await rowAction(page, entity(shape, shape.a, 3), 'Hide');
    await showColumn(page, personal);
    await heading(page, personal).getByRole('button').first().click();
    await expect(heading(page, personal)).toHaveAttribute('aria-sort', 'ascending');
    const held = await holdOrFail(page, '/v1/graph/read-refs', 'hold');
    try {
      await maskOn(page, shape);
      await expect(sortStatus(page)).toContainText(`Sort by ${personal} removed`);
      await expect.poll(held.count).toBeGreaterThan(0);
      await expect(drawer(page).locator('.table-synced')).toHaveText('Reading again…');
    } finally {
      await held.undo();
    }
    await expect(heading(page, personal)).not.toHaveAttribute('aria-sort', /.+/);
    await expectOneSet(page, { entities: without(all(shape).entities, [entity(shape, shape.a, 3)]), relationships: without(all(shape).relationships, []).filter((key) => !key.includes(`${shape.fixture.toLowerCase()}-${shape.first.type.toLowerCase()}-3`)) }, 'after the read again');
  });

  test('drops a filter on personal data and a search that matched it, in one note, and a failed read again offers Try again, after which the drops stand', async ({ page }) => {
    const shape = await opened(page);
    const personal = await personalOf(page, shape);
    await rowAction(page, entity(shape, shape.a, 3), 'Hide');
    await showColumn(page, personal);
    await heading(page, personal).getByRole('button', { name: new RegExp(`^Filter ${personal}`) }).click();
    // the column's own kind of filter: a text field, or a list of its values
    const popover = page.locator('.table-filter');
    if ((await popover.getByRole('textbox', { name: 'Contains' }).count()) > 0) await popover.getByRole('textbox', { name: 'Contains' }).fill('a');
    else await popover.getByRole('checkbox').first().check();
    await page.keyboard.press('Escape');
    await drawer(page).getByRole('textbox', { name: 'Search rows' }).fill('Ana');
    const failed = await holdOrFail(page, '/v1/graph/read-refs', 'fail');
    try {
      await maskOn(page, shape);
      await expect(note(page)).toContainText('Masking is on, so');
      await expect(note(page)).toContainText(`the filter on ${personal}`);
      await expect(note(page)).toContainText('the search');
      await expect(drawer(page).getByRole('button', { name: 'Try again' })).toBeVisible();
    } finally {
      await failed.undo();
    }
    await drawer(page).getByRole('button', { name: 'Try again' }).click();
    await expect(drawer(page).getByRole('textbox', { name: 'Search rows' })).toHaveValue('');
    await expect(drawer(page).locator('.table-count')).toHaveCount(0);
    await expect(drawer(page).locator('.table-synced')).not.toHaveText('Reading again…');
    expectSameKeys((await tableSets(page)).listed, without(all(shape).entities, [entity(shape, shape.a, 3)]), 'after the retry');
    await expect(note(page)).toContainText(`the filter on ${personal}`);
  });

  test('drops a grouping by personal data in the note bar, and offers no grouping over it while the mask is on', async ({ page }) => {
    const shape = await opened(page);
    const personal = await personalOf(page, shape);
    await rowAction(page, entity(shape, shape.a, 3), 'Hide');
    await groupBy(page, personal);
    await maskOn(page, shape);
    await expect(note(page)).toContainText(`Masking is on, so the grouping by ${personal} was cleared.`);
    await expect(drawer(page).getByRole('button', { name: /^Group by: / })).toHaveText(/^Group by: None/);
    expect((await offered(page)).some((name) => name.startsWith(personal))).toBe(false);
  });

  test('drops a grouping by personal data as the read again starts, offers no grouping over it while the read is held, and after the read keeps the same keys', async ({ page }) => {
    const shape = await opened(page);
    const personal = await personalOf(page, shape);
    await rowAction(page, entity(shape, shape.a, 3), 'Hide');
    await groupBy(page, personal);
    const held = await holdOrFail(page, '/v1/graph/read-refs', 'hold');
    try {
      await maskOn(page, shape);
      await expect.poll(held.count).toBeGreaterThan(0);
      await expect(drawer(page).locator('.table-synced')).toHaveText('Reading again…');
      await expect(note(page)).toContainText(`Masking is on, so the grouping by ${personal} was cleared.`);
      await expect(drawer(page).getByRole('button', { name: /^Group by: / })).toHaveText(/^Group by: None/);
      expect((await offered(page)).some((name) => name.startsWith(personal))).toBe(false);
    } finally {
      await held.undo();
    }
    await expect(drawer(page).locator('.table-synced')).not.toHaveText('Reading again…');
    expectSameKeys((await tableSets(page)).listed, without(all(shape).entities, [entity(shape, shape.a, 3)]), 'after the read again');
  });

  test('with the mask on, a personal column offers no sort, no filter and no grouping, and masked titles stand after the others in a sort and match neither the search nor the title filter', async ({ page }) => {
    const shape = await opened(page, 'T1', INSURANCE_ORIGIN, INSURANCE_SOURCE);
    // the B type's title is built from its personal data, so its rows' titles carry the first personal names before the mask
    const named = entity(shape, shape.b, 1);
    await drawer(page).getByRole('textbox', { name: 'Search rows' }).fill('Ana');
    expectSameKeys((await tableSets(page)).listed, [named], 'the search before the mask');
    await drawer(page).getByRole('textbox', { name: 'Search rows' }).fill('');
    const personal = await personalOf(page, shape, shape.b, INSURANCE_ORIGIN);
    await maskOn(page, shape);
    await expect(drawer(page).locator('.table-synced')).not.toHaveText('Reading again…');
    await expect(drawer(page).locator(`[role="row"][data-item="${named.replaceAll('"', '\\"')}"] [role="rowheader"]`)).toHaveText(/•••/);
    await showColumn(page, personal);
    await expect(heading(page, personal)).toContainText('masked');
    expect(await heading(page, personal).locator('.table-sort').count()).toBe(0);
    expect(await heading(page, personal).locator('.table-funnel').count()).toBe(0);
    expect((await offered(page)).some((name) => name.startsWith(personal))).toBe(false);
    const masked = [1, 2, 3].map((index) => entity(shape, shape.b, index));
    const others = (direction: 'up' | 'down') => (direction === 'up' ? [shape.a, shape.c] : [shape.c, shape.a]).flatMap((type) => (direction === 'up' ? [1, 2, 3] : [3, 2, 1]).map((index) => entity(shape, type, index)));
    await heading(page, 'Entity').getByRole('button').first().click();
    await expect(heading(page, 'Entity')).toHaveAttribute('aria-sort', 'ascending');
    let listed = (await tableSets(page)).listed;
    expectSameKeys(listed.slice(0, 6), others('up'), 'ascending: the titles shown', true);
    expectSameKeys(listed.slice(6), masked, 'ascending: the masked titles last');
    await heading(page, 'Entity').getByRole('button').first().click();
    await expect(heading(page, 'Entity')).toHaveAttribute('aria-sort', 'descending');
    listed = (await tableSets(page)).listed;
    expectSameKeys(listed.slice(0, 6), others('down'), 'descending: the titles shown', true);
    expectSameKeys(listed.slice(6), masked, 'descending: the masked titles still last');
    for (const text of ['Ana', '•••']) {
      await drawer(page).getByRole('textbox', { name: 'Search rows' }).fill(text);
      expectSameKeys((await tableSets(page)).listed, [], `the search for ${text}`);
    }
    await drawer(page).getByRole('textbox', { name: 'Search rows' }).fill('');
    await heading(page, 'Entity').getByRole('button', { name: /^Filter Entity/ }).click();
    for (const text of ['Ana', '•••']) {
      await page.locator('.table-filter').getByRole('textbox', { name: 'Contains' }).fill(text);
      expectSameKeys((await tableSets(page)).listed, [], `the title filter for ${text}`);
    }
    await page.keyboard.press('Escape');
    await page.request.post(`${INSURANCE_ORIGIN}/__support/reset`);
  });

  test('with the mask on, masked end titles stand after the others in a sort by that end and match no search', async ({ page }) => {
    const shape = await opened(page, 'T1', INSURANCE_ORIGIN, INSURANCE_SOURCE);
    await tab(page, 'Relationships').click();
    // the first relationship type ends at B, whose titles are personal; the second ends at C
    await drawer(page).getByRole('textbox', { name: 'Search rows' }).fill('Ana');
    expectSameKeys((await tableSets(page)).listed, [firstLink(shape, 1), firstLink(shape, 2)], 'the search before the mask');
    await drawer(page).getByRole('textbox', { name: 'Search rows' }).fill('');
    await maskOn(page, shape);
    await expect(drawer(page).locator('.table-synced')).not.toHaveText('Reading again…');
    await tab(page, 'Relationships').click();
    const toB = [1, 2, 3].map((at) => firstLink(shape, at));
    await heading(page, 'To').getByRole('button').first().click();
    await expect(heading(page, 'To')).toHaveAttribute('aria-sort', 'ascending');
    let listed = (await tableSets(page)).listed;
    expectSameKeys(listed.slice(0, 2), [secondLink(shape, 1), secondLink(shape, 2)], 'ascending: the end titles shown', true);
    expectSameKeys(listed.slice(2), toB, 'ascending: the masked end titles last');
    await heading(page, 'To').getByRole('button').first().click();
    await expect(heading(page, 'To')).toHaveAttribute('aria-sort', 'descending');
    listed = (await tableSets(page)).listed;
    expectSameKeys(listed.slice(0, 2), [secondLink(shape, 2), secondLink(shape, 1)], 'descending: the end titles shown', true);
    expectSameKeys(listed.slice(2), toB, 'descending: the masked end titles still last');
    for (const text of ['Ana', '•••']) {
      await drawer(page).getByRole('textbox', { name: 'Search rows' }).fill(text);
      expectSameKeys((await tableSets(page)).listed, [], `the search for ${text}`);
    }
    await page.request.post(`${INSURANCE_ORIGIN}/__support/reset`);
  });

  test('a row masked by policy puts every row under the mask: no sort is offered over the personal column and no search finds a name', async ({ page }) => {
    const shape = await opened(page, 'T1', '', 'banking-demo', true);
    const personal = await personalOf(page, shape);
    await showColumn(page, personal);
    await expect(heading(page, personal)).toContainText('masked');
    expect(await heading(page, personal).locator('.table-sort, .table-funnel').count()).toBe(0);
    await expect(drawer(page)).not.toContainText('Ana Silva');
    await drawer(page).getByRole('textbox', { name: 'Search rows' }).fill('Silva');
    expectSameKeys((await tableSets(page)).listed, [], 'a search for a name another row held');
  });

  test('with masked values listed while the switch is off, offers no sort or grouping over them, and the masked row matches no search', async ({ page }) => {
    const shape = await opened(page, 'T1', '', 'banking-demo', 'one-row');
    const personal = await personalOf(page, shape);
    await showColumn(page, personal);
    await expect(heading(page, personal)).toContainText('masked');
    expect(await heading(page, personal).locator('.table-sort').count()).toBe(0);
    expect((await offered(page)).some((name) => name.startsWith(personal))).toBe(false);
    expect(await heading(page, personal).locator('.table-funnel').count()).toBe(0);
    await drawer(page).getByRole('textbox', { name: 'Search rows' }).fill('•••');
    expectSameKeys((await tableSets(page)).listed, [], 'the search for the mask');
  });

  test('with a masked title listed while the switch is off, the masked title stands last in a sort both ways and matches neither its old name, the mask nor the title filter', async ({ page }) => {
    const shape = await opened(page, 'T1', INSURANCE_ORIGIN, INSURANCE_SOURCE, 'one-row');
    const masked = entity(shape, shape.b, 3);
    await expect(drawer(page).locator(`[role="row"][data-item="${masked.replaceAll('"', '\\"')}"] [role="rowheader"]`)).toHaveText(/•••/);
    for (const direction of ['ascending', 'descending'] as const) {
      await heading(page, 'Entity').getByRole('button').first().click();
      await expect(heading(page, 'Entity')).toHaveAttribute('aria-sort', direction);
      expect((await tableSets(page)).listed.at(-1), direction).toBe(masked);
    }
    for (const text of ['Chen', '•••']) {
      await drawer(page).getByRole('textbox', { name: 'Search rows' }).fill(text);
      expectSameKeys((await tableSets(page)).listed, [], `the search for ${text}`);
    }
    await drawer(page).getByRole('textbox', { name: 'Search rows' }).fill('');
    await heading(page, 'Entity').getByRole('button', { name: /^Filter Entity/ }).click();
    await page.locator('.table-filter').getByRole('textbox', { name: 'Contains' }).fill('•••');
    expectSameKeys((await tableSets(page)).listed, [], 'the title filter for the mask');
    await page.keyboard.press('Escape');
    await page.request.post(`${INSURANCE_ORIGIN}/__support/reset`);
  });

  test('drops a grouping when clearing the search lets a masked row back into the listing, says why, and lists the row with its mask', async ({ page }) => {
    const shape = await opened(page, 'T1', '', 'banking-demo', 'one-row');
    const personal = await personalOf(page, shape);
    await showColumn(page, personal);
    await drawer(page).getByRole('textbox', { name: 'Search rows' }).fill(`${shape.fixture.toLowerCase()}-1`);
    await groupBy(page, personal);
    await drawer(page).getByRole('textbox', { name: 'Search rows' }).fill('');
    await expect(groupStatus(page)).toHaveText(`Grouping by ${personal} removed: its values are masked.`);
    expectSameKeys((await tableSets(page)).listed, all(shape).entities, 'every row back, the masked one with it');
    await expect(drawer(page).locator(`[role="row"][data-item="${entity(shape, shape.a, 3).replaceAll('"', '\\"')}"]`)).toContainText('•••');
    await expect(drawer(page).locator('.table-group-line')).toHaveCount(0);
  });

  test('drops a sort by personal data when showing a hidden entity lets a masked row back in, says why, and offers no filter or count over the column', async ({ page }) => {
    const shape = await opened(page, 'T1', '', 'banking-demo', 'one-row');
    const personal = await personalOf(page, shape);
    await showColumn(page, personal);
    // a sort over personal data is judged on the shown rows, so the masked row is hidden rather than searched away
    await rowAction(page, entity(shape, shape.a, 3), 'Hide');
    await heading(page, personal).getByRole('button').first().click();
    await expect(heading(page, personal)).toHaveAttribute('aria-sort', 'ascending');
    await page.locator('.graph-scope').getByRole('button', { name: /^Show 1 hidden/ }).click();
    await expect(sortStatus(page)).toHaveText(`Sort by ${personal} removed: its values are masked.`);
    await expect(heading(page, personal)).not.toHaveAttribute('aria-sort', /.+/);
    expectSameKeys((await tableSets(page)).listed, all(shape).entities, 'every row back');
    expect(await heading(page, personal).locator('.table-sort, .table-funnel').count()).toBe(0);
    await groupBy(page, 'Type');
    expect(await drawer(page).locator('.table-group-line').allTextContents()).not.toContainEqual(expect.stringContaining(personal));
  });

  test('summarises a personal number in its group row while the mask is off, by hand: sum 1,380.75, minimum 30, maximum 1,250.5 over 3 of 3; with the mask on the line and its figures are gone while the read again is held and after it, and back when it is off', async ({ page }) => {
    const shape = await opened(page);
    await withPersonalAmount(page);
    await showColumn(page, PERSONAL_AMOUNT.label);
    await groupBy(page, 'Type');
    const group = shape.labelOf.get(shape.a) ?? shape.a;
    // A1 1250.5, A2 30, A3 100.25
    await expect.poll(() => linesOf(page, group)).toContainEqual(`${AMOUNT_LINE}: sum 1,380.75 · min 30 · max 1,250.5 · 3 of 3 rows have a value`);
    const held = await holdOrFail(page, '/v1/graph/read-refs', 'hold');
    try {
      await maskOn(page, shape);
      await expect.poll(held.count).toBeGreaterThan(0);
      await expect(drawer(page).locator('.table-synced')).toHaveText('Reading again…');
      // the read again is said as it starts; a summary has no announcement of its own
      await expect(page.locator('[role="status"]').filter({ hasText: 'Reading again with masking on…' })).toHaveCount(1);
      // while the read under the mask is held the table draws no group and no summary, so the figures are not shown before it finishes
      await expect(drawer(page).locator('[data-group]')).toHaveCount(0);
      const whileHeld = await drawer(page).locator('.table-group-line').allTextContents();
      expect(whileHeld.filter((line) => line.includes(PERSONAL_AMOUNT.label) || line.includes('1,380.75') || line.includes('1,250.5'))).toEqual([]);
    } finally {
      await held.undo();
    }
    await expect(drawer(page).locator('.table-synced')).not.toHaveText('Reading again…');
    // after the read the groups are back, and the column has no line in any of them
    await expect(drawer(page).locator('[data-group]')).not.toHaveCount(0);
    expect((await drawer(page).locator('.table-group-line').allTextContents()).filter((line) => line.includes(PERSONAL_AMOUNT.label) || line.includes('1,380.75'))).toEqual([]);
    expectSameKeys((await tableSets(page)).listed, all(shape).entities, 'the rows under the mask');
    await page.getByRole('complementary', { name: 'Inspector' }).getByRole('switch', { name: 'Mask sensitive values' }).click();
    await expect.poll(() => linesOf(page, group)).toContainEqual(`${AMOUNT_LINE}: sum 1,380.75 · min 30 · max 1,250.5 · 3 of 3 rows have a value`);
  });

  test('with a masked personal number in a listed row, no group row summarises it; with that row searched away the others are summarised by hand, and the line drops when the row returns', async ({ page }) => {
    const shape = await opened(page);
    await withPersonalAmount(page, 'one-row');
    await showColumn(page, PERSONAL_AMOUNT.label);
    await groupBy(page, 'Type');
    const group = shape.labelOf.get(shape.a) ?? shape.a;
    // A3's amount is masked and listed: the column is summarised nowhere
    await expect(drawer(page).locator('[data-group]').first()).toBeVisible();
    expect((await drawer(page).locator('.table-group-line').allTextContents()).filter((line) => line.includes(PERSONAL_AMOUNT.label))).toEqual([]);
    const search = drawer(page).getByRole('textbox', { name: 'Search rows' });
    await search.fill(`${shape.fixture.toLowerCase()}-1`);
    expectSameKeys((await tableSets(page)).listed, [shape.a, shape.b, shape.c].map((type) => entity(shape, type, 1)), 'A3 searched away');
    await expect.poll(() => linesOf(page, group)).toContainEqual(`${AMOUNT_LINE}: sum 1,250.5 · min 1,250.5 · max 1,250.5 · 1 of 1 row has a value`);
    await search.fill('');
    expectSameKeys((await tableSets(page)).listed, all(shape).entities, 'A3 back');
    await expect.poll(async () => (await drawer(page).locator('.table-group-line').allTextContents()).filter((line) => line.includes(PERSONAL_AMOUNT.label))).toEqual([]);
  });
});
