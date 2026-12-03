import { expect, test } from '@playwright/test';
import { drawer, entity, opened } from './support/fixture-shape.ts';

const inspector = (page: import('@playwright/test').Page) => page.getByRole('complementary', { name: 'Inspector' });

test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

// The support server answers the inspector's reads from the fixture as the API does, so a screen of a plainly opened inspector shows no failure that a real server would not give.
test('the inspector of an entity of a plainly opened fixture reads its rule-derived neighbors and coverage without a failure', async ({ page }) => {
  const shape = await opened(page, 'T1');
  const answered = (path: string) => page.waitForResponse((response) => new URL(response.url()).pathname === path && response.request().method() === 'POST');
  const derived = answered('/v1/graph/derived-neighbors');
  const coverage = answered('/v1/graph/coverage');
  await drawer(page).locator(`[role="row"][data-item="${entity(shape, shape.a, 1).replaceAll('"', '\\"')}"]`).click();
  await expect(inspector(page)).toBeVisible();
  expect((await derived).status()).toBe(200);
  expect((await coverage).status()).toBe(200);
  const ends = inspector(page).getByRole('region', { name: 'Sourced relationship ends' });
  // every rule-derived row shows a count once the run is answered, in place of the failure line it showed when the run was refused
  const derivedRows = ends.getByRole('group', { name: /rule-derived/ });
  await expect(derivedRows.first()).toBeVisible();
  for (const row of await derivedRows.all()) await expect(row).toHaveText(/· \d+ · rule-derived/);
  await expect(page.getByText('The answer was not in the form expected.')).toHaveCount(0);
  await expect(inspector(page).getByRole('alert')).toHaveCount(0);
});
