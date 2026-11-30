import { expect, test } from '@playwright/test';
import { canvasSet, expectSameKeys, tableSets } from './support/table-sets.ts';
import { asViewer, changedSource, closedInvestigation, holdOrFail, INSURANCE_ORIGIN, INSURANCE_SOURCE, openFixture, type FixtureName } from './support/states.ts';

const FIXTURES: readonly FixtureName[] = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6'];

test.describe('the named states the table checks start from', () => {
  test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  for (const name of FIXTURES) {
    test(`open ${name} with its entities shown on the canvas and listed in the table, one set`, async ({ page }) => {
      await openFixture(page, name);
      await page.locator('.table-toggle').click();
      const shown = await canvasSet(page);
      expect(shown.entities.length).toBeGreaterThan(1);
      expectSameKeys((await tableSets(page)).listed, shown.entities, `${name}: the Entities tab against the canvas`);
    });
  }

  test('open T1 on the fourth server, whose one source is the insurance pack\'s own', async ({ page }) => {
    await openFixture(page, 'T1', { origin: INSURANCE_ORIGIN, sourceId: INSURANCE_SOURCE });
    await page.locator('.table-toggle').click();
    expect((await tableSets(page)).listed.length).toBeGreaterThan(1);
    await page.request.post(`${INSURANCE_ORIGIN}/__support/reset`);
  });
});

test('T6 on banking-demo: two loaded types give one property two units, so its column, its menu row and its group lines name no unit and sum nothing', async ({ page }) => {
  await openFixture(page, 'T6');
  const profile = (await (await page.request.get('/v1/sources/banking-demo/profile')).json()) as { entityTypes: { type: string; propertyDisplay?: Record<string, { unit?: string }> }[] };
  const units = profile.entityTypes.flatMap((entry) => Object.entries(entry.propertyDisplay ?? {}).flatMap(([key, display]) => (display.unit === 'u1' || display.unit === 'u2' ? [{ key, type: entry.type, unit: display.unit }] : [])));
  expect(units.map((entry) => entry.unit).sort()).toEqual(['u1', 'u2']);
  const key = units[0]?.key ?? '';
  expect(units.every((entry) => entry.key === key)).toBe(true);
  await page.locator('.table-toggle').click();
  await page.getByRole('group', { name: 'Tools' }).getByRole('button', { name: 'Table columns' }).click();
  const menu = page.getByRole('dialog', { name: 'Columns' });
  const item = menu.locator('.table-columns-properties li').filter({ has: page.locator('.table-columns-label', { hasText: new RegExp(`^${key}$`) }) });
  await expect(item).toHaveCount(1);
  await expect(item).not.toContainText(/u1|u2/);
  await item.getByRole('checkbox').check();
  await page.keyboard.press('Escape');
  const table = page.getByRole('region', { name: 'Table' });
  await expect(table.getByRole('columnheader', { name: new RegExp(`^${key}`) })).toHaveCount(1);
  expect(await table.getByRole('columnheader', { name: new RegExp(`^${key}`) }).textContent()).not.toMatch(/u1|u2/);
  await table.getByRole('button', { name: /^Group by: / }).click();
  await page.getByRole('menu', { name: 'Group by' }).getByRole('menuitemradio', { name: /^Type/ }).click();
  const lines = await table.locator('[data-group]').evaluateAll((rows, name) => rows.flatMap((row) => [...row.querySelectorAll('.table-group-line')].map((line) => line.textContent ?? '').filter((text) => text.startsWith(`${name}`))), key);
  // the type that does not list the property says so; the two that do count their values
  const counted = lines.filter((line) => line !== `${key}: not mapped for these rows`);
  expect(counted).toHaveLength(2);
  for (const line of counted) {
    expect(line).toMatch(new RegExp(`^${key}: \\d+ of \\d+ rows? (has|have) a value`));
    expect(line).not.toMatch(/sum|min|max|u1|u2/);
  }
  await page.request.post('/__support/reset');
});

test('opens an investigation whose source changed, read-only as the canvas reads it', async ({ page }) => {
  await page.request.post('/__support/reset');
  const id = await changedSource(page, 'repointed');
  const answered = (await (await page.request.get(`/v1/investigations/${id}`)).json()) as { investigation: { sourceState: string } };
  expect(answered.investigation.sourceState).toBe('repointed');
  await page.request.post('/__support/reset');
});

test.describe.serial('the helpers of a Viewer, a closed investigation and a held read', () => {
  let id = '';

  test('set their states and undo them', async ({ page }) => {
    id = await openFixture(page, 'T1');
    const viewer = await asViewer(page);
    const closed = await closedInvestigation(page, id);
    const held = await holdOrFail(page, '/v1/graph/read-refs', 'hold');
    try {
      await page.reload();
      await expect.poll(held.count).toBeGreaterThan(0);
    } finally {
      await held.undo();
      await closed.undo();
      await viewer.undo();
    }
  });

  test('leave nothing behind for the next test: the investigation open, no route, no read held', async ({ page }) => {
    const answered = (await (await page.request.get(`/v1/investigations/${id}`)).json()) as { investigation: { status: string } };
    expect(answered.investigation.status).toBe('open');
    await page.goto(`/explore/${id}`);
    await page.locator('.table-toggle').click();
    expect((await tableSets(page)).listed.length).toBeGreaterThan(1);
    const me = (await (await page.request.get('/v1/me')).json()) as { principal: { role: string } };
    expect(me.principal.role).not.toBe('viewer');
    await page.request.post('/__support/reset');
  });
});
