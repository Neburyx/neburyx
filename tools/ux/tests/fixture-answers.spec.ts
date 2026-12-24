import { expect, test } from '@playwright/test';
import { sourceProfileSchema } from '@neburyx/contracts';
import { drawer, entity, opened, scope } from './support/fixture-shape.ts';
import { asViewer } from './support/states.ts';

const inspector = (page: import('@playwright/test').Page) => page.getByRole('complementary', { name: 'Inspector' });

test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

// a screen of the harness must not carry a failure that a real server would not give
test('selecting an entity of a plainly opened fixture shows its rule-derived counts and the coverage of what was previewed, with no failure', async ({ page }) => {
  const shape = await opened(page, 'T1');
  const profile = sourceProfileSchema.parse(await (await page.request.get(`/v1/sources/${shape.sourceId}/profile`)).json());
  const rules = profile.derivedRules.filter((rule) => rule.from === shape.a);
  expect(rules.length).toBeGreaterThan(0);
  const coverage = scope(page).filter({ hasText: 'not yet retrieved' });
  await expect(coverage).toHaveText(/^\d+ shown · more not yet retrieved \(\d+ entities not yet counted\)$/);
  const shown = Number(/^(\d+) shown/.exec((await coverage.textContent()) ?? '')?.[1]);
  // no entity has been previewed yet, so coverage counts none of them
  await expect(coverage).toHaveText(`${shown} shown · more not yet retrieved (${shown} entities not yet counted)`);
  await drawer(page).locator(`[role="row"][data-item="${entity(shape, shape.a, 1).replaceAll('"', '\\"')}"]`).click();
  const ends = inspector(page).getByRole('region', { name: 'Sourced relationship ends' });
  for (const rule of rules) await expect(ends.getByRole('group', { name: new RegExp(`\\(${rule.id}\\)$`) })).toHaveText(/· 0 · rule-derived$/);
  await expect(ends.getByRole('group', { name: /rule-derived/ })).toHaveCount(rules.length);
  await expect(coverage).toHaveText(`${shown} shown · more not yet retrieved (${shown - 1} entities not yet counted)`);
  await expect(page.getByText('The answer was not in the form expected.')).toHaveCount(0);
});

test('a Viewer is shown the key properties, the neighbor counts and the rule-derived rows of a selected entity, with no failure', async ({ page }) => {
  await asViewer(page);
  const shape = await opened(page, 'T1');
  await expect(page.getByText('Your changes are not saved.', { exact: true })).toBeVisible();
  const profile = sourceProfileSchema.parse(await (await page.request.get(`/v1/sources/${shape.sourceId}/profile`)).json());
  const keys = profile.entityTypes.find((entry) => entry.type === shape.a)?.keyProperties ?? [];
  const rules = profile.derivedRules.filter((rule) => rule.from === shape.a);
  expect([keys.length > 0, rules.length > 0]).toEqual([true, true]);
  await drawer(page).locator(`[role="row"][data-item="${entity(shape, shape.a, 1).replaceAll('"', '\\"')}"]`).click();
  for (const key of keys) {
    const value = inspector(page).locator('.inspector-overview > dl .inspector-row').filter({ has: page.getByText(key, { exact: true }) }).locator('dd');
    await expect(value).toBeVisible();
    await expect(value).not.toHaveText('unavailable');
  }
  const ends = inspector(page).getByRole('region', { name: 'Sourced relationship ends' });
  await expect(ends.locator('dl .inspector-row')).toHaveText([`${shape.labelOf.get(shape.b)}1 · exact`, `${shape.labelOf.get(shape.c)}1 · exact`]);
  for (const rule of rules) await expect(ends.getByRole('group', { name: new RegExp(`\\(${rule.id}\\)$`) })).toHaveText(/· 0 · rule-derived$/);
  await expect(inspector(page).getByRole('alert')).toHaveCount(0);
  await expect(inspector(page).getByRole('button', { name: 'Retry' })).toHaveCount(0);
});
