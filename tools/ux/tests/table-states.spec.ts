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
