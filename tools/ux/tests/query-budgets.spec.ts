import { ERROR_TABLE } from '@neburyx/contracts';
import { expect, test } from '@playwright/test';
import { signedInForAdminSources, signedInForQueryBudgets } from './support/console-overview.ts';
import { expectFocusVisible } from './support/controls.ts';
import { expectInsideViewport } from './support/regions.ts';

test('opens Query budgets by keyboard and reads the limits and their history', async ({ context, page }) => {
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
  await expect(card).toContainText('Ceiling 500, the default; the configuration file can raise it');
  await page.keyboard.press('Tab');
  await expect(picker).toBeFocused();
  const history = page.getByRole('region', { name: 'Change history' });
  await expect(history.getByRole('listitem').filter({ hasText: 'v3' })).toContainText('Timeout 5 s → 8 s');
  const older = history.getByRole('button', { name: 'Show older' });
  // the eight fields and the two buttons come between the picker and the history
  for (let stop = 0; stop < 11; stop += 1) await page.keyboard.press('Tab');
  await expect(older).toBeFocused();
  await expectFocusVisible(page);
  await page.keyboard.press('Enter');
  await expect(history).toContainText('First saved version');
  await expect(older).toHaveCount(0);
  await expect(history.getByRole('listitem').filter({ hasText: 'First saved version' }).first()).toBeFocused();
  await title.scrollIntoViewIfNeeded();
  await expectInsideViewport(page, { title, card });
});

test('changes a limit by keyboard: an impossible value is not sent, and a saved one is read back', async ({ context, page }) => {
  const { writes } = await signedInForQueryBudgets(context);
  await page.goto('/admin/query-budgets');
  const card = page.getByRole('region', { name: 'Limits for' });
  const timeout = card.getByRole('textbox', { name: 'Request timeout' });
  await expect(timeout).toHaveValue('8');
  await timeout.fill('9');
  await expect(card).toContainText('Your unsaved value · was 8 s');
  await timeout.press('Enter');
  await expect(card).toContainText('Enter seconds from 0.001 to 8.');
  await expect(timeout).toBeFocused();
  await expectFocusVisible(page);
  expect(writes).toEqual([]);
  await timeout.fill('3.25');
  await timeout.press('Enter');
  await expect(card.getByRole('status')).toHaveText('Saved');
  await expect(timeout).toHaveValue('3.25');
  await expect(card).toContainText('Saved limits');
  await expect(card).not.toContainText('unsaved');
  expect(writes).toEqual([{ sourceId: expect.any(String), limits: { timeoutMs: 3250 }, expectedVersion: 3 }]);
  await card.getByRole('textbox', { name: 'Path results cap' }).fill('4');
  await card.getByRole('button', { name: 'Discard' }).press('Enter');
  await expect(card.getByRole('textbox', { name: 'Path results cap' })).toHaveValue('5');
  const save = card.getByRole('button', { name: 'Save changes' });
  await save.scrollIntoViewIfNeeded();
  await expectInsideViewport(page, { save }, { bottom: true });
});

test('keeps what one writer typed when another saved first, across their reload', async ({ context, page }) => {
  const { writes } = await signedInForQueryBudgets(context);
  await page.goto('/admin/query-budgets');
  const other = await context.newPage();
  await other.goto('/admin/query-budgets');
  const card = page.getByRole('region', { name: 'Limits for' });
  const cap = card.getByRole('textbox', { name: 'Path results cap' });
  await cap.fill('4');
  const theirs = other.getByRole('textbox', { name: 'Request timeout' });
  await theirs.fill('6');
  await theirs.press('Enter');
  await expect(other.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
  await page.bringToFront();
  await cap.press('Enter');
  const banner = card.getByRole('alert');
  await expect(banner).toContainText('Changed elsewhere');
  await expect(cap).toHaveValue('4');
  await expect(card.getByRole('button', { name: 'Save changes' })).toHaveAttribute('aria-disabled', 'true');
  const reload = banner.getByRole('button', { name: 'Reload' });
  await reload.focus();
  await expectFocusVisible(page);
  await reload.press('Enter');
  await expect(banner).toHaveCount(0);
  await expect(card.getByRole('textbox', { name: 'Request timeout' })).toHaveValue('6');
  await expect(cap).toHaveValue('4');
  await expect(card).toContainText('Your unsaved value · was 5');
  expect(writes).toHaveLength(2);
  await cap.press('Enter');
  await expect(card.getByRole('status')).toHaveText('Saved');
  expect(writes[2]).toEqual({ sourceId: expect.any(String), limits: { pathResultsCap: 4 }, expectedVersion: 4 });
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
