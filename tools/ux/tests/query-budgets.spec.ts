import { ERROR_TABLE } from '@neburyx/contracts';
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
  await expect(history.getByRole('listitem').filter({ hasText: 'First saved version' }).first()).toBeFocused();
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

test('recovers by keyboard from an expired history and from a source that is gone', async ({ context, page }) => {
  await signedInForQueryBudgets(context);
  let gone = false;
  const refusal = (code: 'NOT_FOUND' | 'CURSOR_INVALIDATED') => ({ status: ERROR_TABLE[code].status, json: { error: { code, message: ERROR_TABLE[code].message, retryable: ERROR_TABLE[code].retryable, traceId: 'tr-ux' } } });
  await context.route((url) => url.pathname === '/v1/admin/policies/limits', (route) => {
    if (gone) return route.fulfill(refusal('NOT_FOUND'));
    return new URL(route.request().url()).searchParams.has('cursor') ? route.fulfill(refusal('CURSOR_INVALIDATED')) : route.fallback();
  });
  await page.goto('/admin/query-budgets');
  const history = page.getByRole('region', { name: 'Change history' });
  await history.getByRole('button', { name: 'Show older' }).focus();
  await page.keyboard.press('Enter');
  const reload = history.getByRole('button', { name: 'Reload history' });
  await expect(history).toContainText('The history must be reloaded.');
  await expect(reload).toBeFocused();
  await expectFocusVisible(page);
  gone = true;
  await page.keyboard.press('Enter');
  await expect(page.getByText('No sources granted')).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Limits for' })).toHaveCount(0);
});
