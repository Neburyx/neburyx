import { expect, test, type Page } from '@playwright/test';
import { all, drawer, entity, expectOneSet, opened, rowAction, without, type Shape } from './support/fixture-shape.ts';
import { holdOrFail } from './support/states.ts';
import { tableSets } from './support/table-sets.ts';
import { canvasOf } from './support/workspace.ts';

/**
 * The mask wins over every table control: turned on, it drops a sort, a filter, the search and a grouping that name personal data as the read again starts, and offers none of
 * them over a masked value. The personal property is the first the A type marks as personal data, read from the profile; where a masked value must stand while the switch is
 * off, the fixture masks the third A entity's by policy.
 */

async function personalOf(page: Page, shape: Shape): Promise<string> {
  const profile = (await (await page.request.get(`/v1/sources/${shape.sourceId}/profile`)).json()) as { entityTypes: { type: string; pii: string[] }[] };
  const key = profile.entityTypes.find((entry) => entry.type === shape.a)?.pii[0];
  if (key === undefined) throw new Error('the A type marks no personal data');
  return key;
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

test.describe('the mask under every table control', () => {
  test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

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
    await expect.poll(async () => (await tableSets(page)).listed.length).toBe(all(shape).entities.length - 1);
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

  test('with masked values listed while the switch is off, offers no sort or grouping over them, and the masked row matches no search', async ({ page }) => {
    const shape = await opened(page, 'T1', '', 'banking-demo', true);
    const personal = await personalOf(page, shape);
    await showColumn(page, personal);
    await expect(heading(page, personal)).toContainText('masked');
    expect(await heading(page, personal).locator('.table-sort').count()).toBe(0);
    expect((await offered(page)).some((name) => name.startsWith(personal))).toBe(false);
    await drawer(page).getByRole('textbox', { name: 'Search rows' }).fill('•••');
    expect((await tableSets(page)).listed).toEqual([]);
  });

  test('drops a grouping when clearing the search lets a masked row back into the listing, says why, and lists the row with its mask', async ({ page }) => {
    const shape = await opened(page, 'T1', '', 'banking-demo', true);
    const personal = await personalOf(page, shape);
    await drawer(page).getByRole('textbox', { name: 'Search rows' }).fill(`${shape.fixture.toLowerCase()}-1`);
    await groupBy(page, personal);
    await drawer(page).getByRole('textbox', { name: 'Search rows' }).fill('');
    await expect(groupStatus(page)).toHaveText(`Grouping by ${personal} removed: its values are masked.`);
    expect((await tableSets(page)).listed).toContain(entity(shape, shape.a, 3));
  });
});
