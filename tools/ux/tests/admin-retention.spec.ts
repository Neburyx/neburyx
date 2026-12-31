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

test('the restore window and the export retention are saved from their own rows, without a confirmation', async ({ page, context }) => {
  await signedInForAiPrivacy(context);
  const sent: [string, unknown][] = [];
  await context.route((url) => url.pathname.startsWith('/v1/admin/settings/retention.'), (route) => {
    const key = new URL(route.request().url()).pathname.split('/').at(-1) ?? '';
    const body = route.request().postDataJSON() as { value: number };
    sent.push([key, body]);
    return route.fulfill({ json: { days: body.value, origin: 'console', saved: body.value, savedUnreadable: false, version: 2, changeable: true } });
  });
  await page.goto('/admin/ai-privacy');
  for (const [name, value] of [['Deleted investigations', '7'], ['Exports', '30']] as const) {
    await page.getByRole('combobox', { name }).selectOption(value);
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByRole('button', { name: 'Save changes' })).toBeHidden();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
  expect(sent).toEqual([
    ['retention.deleted_investigations_days', { value: 7, expectedVersion: 1 }],
    ['retention.exports_days', { value: 30, expectedVersion: 1 }],
  ]);
});

test('keeping chats is saved at once, and going back to clearing them is confirmed, by keyboard', async ({ page, context }) => {
  await signedInForAiPrivacy(context);
  const sent: unknown[] = [];
  await context.route((url) => url.pathname === '/v1/admin/settings/retention.assistant_threads', (route) => {
    const body = route.request().postDataJSON() as { value: string; expectedVersion: number };
    sent.push(body);
    return route.fulfill({ json: { rule: body.value, origin: 'console', saved: body.value, savedUnreadable: false, version: body.expectedVersion + 1, changeable: true } });
  });
  await page.goto('/admin/ai-privacy');
  const list = page.getByRole('combobox', { name: 'Assistant threads' });
  const save = page.getByRole('button', { name: 'Save changes' });
  await expect(list).toHaveValue('clear');
  const applies = page.getByText('Chats are kept only for investigations closed while this is chosen.');
  await list.selectOption('keep');
  await expect(applies).toBeVisible();
  await save.click();
  await expect(applies).toBeVisible();
  await expect(save).toBeHidden();

  await list.selectOption('clear');
  await expect(applies).toBeHidden();
  await save.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Clear assistant chats at a close?' });
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(list).toBeFocused();
  expect(sent).toHaveLength(1);

  await save.click();
  await dialog.getByRole('button', { name: 'Delete kept chats' }).click();
  await expect(list).toBeFocused();
  await expect(save).toBeHidden();
  expect(sent).toEqual([{ value: 'keep', expectedVersion: 1 }, { value: 'clear', expectedVersion: 2 }]);
});
