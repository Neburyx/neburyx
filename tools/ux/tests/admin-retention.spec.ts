import { expect, test } from '@playwright/test';
import { signedInForAiPrivacy } from './support/console-overview.ts';

test('the audit retention is shortened only after it is saved and confirmed, by keyboard', async ({ page, context }) => {
  await signedInForAiPrivacy(context);
  const sent: unknown[] = [];
  await context.route((url) => url.pathname === '/v1/admin/settings/retention.audit_days', (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: { days: 90, origin: 'console', saved: 90, savedUnreadable: false, version: 2, changeable: true, asOf: '2026-12-30T10:00:00.000Z' } });
  });
  await page.goto('/admin/ai-privacy');
  const list = page.getByRole('combobox', { name: 'Audit events' });
  await expect(list).toHaveValue('365');
  await list.selectOption('90');
  expect(sent).toEqual([]);

  const save = page.getByRole('button', { name: 'Save changes' });
  await save.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Keep audit events for 90 days?' });
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(list).toBeFocused();
  expect(sent).toEqual([]);

  await save.click();
  await dialog.getByRole('button', { name: 'Shorten retention' }).click();
  await expect(list).toBeFocused();
  await expect(save).toBeHidden();
  expect(sent).toEqual([{ value: 90, expectedVersion: 1 }]);
});
