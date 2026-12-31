import { expect, test } from '@playwright/test';
import { signedInForAdminSources, signedInForQueryBudgets } from './support/console-overview.ts';
import { expectFocusVisible } from './support/controls.ts';
import { expectInsideViewport } from './support/regions.ts';

test('opens Query budgets by keyboard and reads the limits with no way to change them', async ({ context, page }) => {
  await signedInForQueryBudgets(context);
  await page.goto('/admin');
  const entry = page.getByRole('navigation', { name: 'Administration' }).getByRole('link', { name: 'Query budgets' });
  await entry.focus();
  await expect(entry).toBeFocused();
  await expectFocusVisible(page);
  await page.keyboard.press('Enter');
  const title = page.getByRole('heading', { level: 1, name: 'Query budgets' });
  await expect(title).toBeFocused();
  const picker = page.getByRole('combobox', { name: 'Limits for' });
  const card = page.getByRole('region', { name: 'Limits for' });
  await expect(card).toContainText('Product ceiling 10 s · Source ceiling 8 s');
  await expect(card).toContainText('Heavy-operation warning threshold');
  await expect(card.locator('input, button')).toHaveCount(0);
  await page.keyboard.press('Tab');
  await expect(picker).toBeFocused();
  const history = page.getByRole('region', { name: 'Change history' });
  await expect(history.getByRole('listitem').filter({ hasText: 'v3' })).toContainText('Timeout 5 s → 8 s');
  const older = history.getByRole('button', { name: 'Show older' });
  await page.keyboard.press('Tab');
  await expect(older).toBeFocused();
  await expectFocusVisible(page);
  await page.keyboard.press('Enter');
  await expect(history).toContainText('First saved version');
  await expect(older).toHaveCount(0);
  await expectInsideViewport(page, { title, card });
});

test('reaches the limits of the source selected in Sources', async ({ context, page }) => {
  await signedInForAdminSources(context);
  await signedInForQueryBudgets(context);
  await page.goto('/admin/sources');
  await page.locator('.source-inspector').getByRole('link', { name: 'Query budgets' }).click();
  await expect(page).toHaveURL(/\/admin\/query-budgets$/);
  await expect(page.getByRole('combobox', { name: 'Limits for' })).toBeVisible();
});
