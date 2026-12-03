import { expect, test } from '@playwright/test';
import { sourceProfileSchema } from '@neburyx/contracts';
import { drawer, entity, opened, scope } from './support/fixture-shape.ts';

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
