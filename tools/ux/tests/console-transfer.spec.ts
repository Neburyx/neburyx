import { ERROR_TABLE } from '@neburyx/contracts';
import { expect, test, type BrowserContext } from '@playwright/test';
import { signedInForInvites } from './support/console-overview.ts';
import { expectFocusVisible } from './support/controls.ts';
import { expectInsideViewport } from './support/regions.ts';

const SHOTS = process.env['NBX_TRANSFER_SHOTS'];
const HEADERS = { 'x-neburyx-proof': 'proof-1' };
const SIGNED_IN = '0198c0de-0000-7000-8000-00000000000a';

const account = (number: number, name: string, role: string, status = 'active') => ({ id: `0192f000-0000-7000-8000-${String(number).padStart(12, '0')}`, name, email: `${name.toLowerCase().replaceAll(' ', '.')}@example.test`, role, status, lastActiveAt: '2026-03-01T10:18:00.000Z', signInName: name.toLowerCase().replaceAll(' ', '.'), locked: false, breakGlass: false, version: 1, sources: [] });

/** One disabled account and two that can receive its investigations, one of them with a long name. */
async function directory(context: BrowserContext) {
  await signedInForInvites(context);
  // the first is the signed-in Administrator of the console's fixtures
  const items = [{ ...account(1, 'Avery Quinn', 'administrator'), id: SIGNED_IN }, account(2, 'Jordan Pike', 'investigator', 'disabled'), account(3, 'Maximiliana Featherstonehaugh-Vanterpool of the Regional Investigations Unit', 'investigator'), account(4, 'Maya Chen', 'investigator')];
  await context.route((url) => url.pathname === '/v1/admin/users', (route) => route.fulfill({ headers: HEADERS, json: { mode: 'user_based', items, total: { value: items.length, quality: 'exact', scope: 'users' }, openInvites: 0, nextCursor: null } }));
}

/** Answers each transfer with the next of `refusals`, then with success, and keeps what was sent. */
async function transfers(context: BrowserContext, ...refusals: ('AUDIT_UNAVAILABLE' | 'CONFLICT')[]) {
  const sent: unknown[] = [];
  await context.route((url) => url.pathname.endsWith('/transfer-investigations'), (route) => {
    sent.push(route.request().postDataJSON());
    const code = refusals[sent.length - 1];
    if (code === undefined) return route.fulfill({ status: 200, headers: HEADERS, json: { version: 2 } });
    const { status, retryable } = ERROR_TABLE[code];
    // a refusal that names a reason carries that reason's own sentence
    const message = code === 'CONFLICT' ? 'This account changed since it was shown. Reload it and make your change again.' : ERROR_TABLE[code].message;
    return route.fulfill({ status, headers: HEADERS, json: { error: { code, message, retryable, traceId: 'ux', ...(code === 'CONFLICT' ? { details: { reason: 'stale-version' } } : {}) } } });
  });
  return sent;
}

test('moves a disabled account’s investigations after it is asked, by keyboard', async ({ context, page }, info) => {
  await directory(context);
  const sent = await transfers(context, 'AUDIT_UNAVAILABLE');
  await page.goto('/admin/users');
  const shot = async (name: string) => {
    if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/${name}-${info.project.name}-${page.viewportSize()?.width}.png` });
  };
  const actions = page.getByRole('button', { name: 'Actions for Jordan Pike' });
  await actions.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem')).toHaveText(['Enable', 'Transfer investigations…']);
  await shot('46-menu');
  await page.getByRole('menuitem', { name: 'Transfer investigations…' }).press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Transfer investigations' });
  const transfer = dialog.getByRole('button', { name: 'Transfer', exact: true });
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await expect(transfer).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(actions).toBeFocused();
  expect(sent).toEqual([]);

  await page.keyboard.press('Enter');
  await page.getByRole('menuitem', { name: 'Transfer investigations…' }).press('Enter');
  const recipient = dialog.getByRole('combobox', { name: 'Move to' });
  await recipient.focus();
  await expectFocusVisible(page);
  await recipient.selectOption('0192f000-0000-7000-8000-000000000003');
  await expectInsideViewport(page, { dialog, recipient, transfer }, { bottom: true });
  await shot('50-transfer-long');
  await recipient.selectOption(SIGNED_IN);
  await expect(dialog.getByText('Jordan Pike’s investigations become yours', { exact: false })).toBeVisible();
  await expectInsideViewport(page, { dialog, transfer }, { bottom: true });
  await shot('50-transfer-self');
  await recipient.selectOption('0192f000-0000-7000-8000-000000000004');
  await expect(dialog.getByText('become yours', { exact: false })).toHaveCount(0);
  await shot('50-transfer');

  await transfer.press('Enter');
  await expect(dialog.getByRole('alert')).toContainText('docs/identity.md');
  await expectInsideViewport(page, { dialog }, { bottom: true });
  await dialog.getByRole('button', { name: 'Retry' }).press('Enter');
  await expect(page.getByText('Maya Chen now owns Jordan Pike’s investigations.')).toBeVisible();
  await expect(dialog).toHaveCount(0);
  expect(sent).toEqual(Array.from({ length: 2 }, () => ({ toUserId: '0192f000-0000-7000-8000-000000000004', expectedVersion: 1 })));
});

test('says that nothing was moved where the account changed, and reloads', async ({ context, page }) => {
  await directory(context);
  await transfers(context, 'CONFLICT');
  await page.goto('/admin/users');
  await page.getByRole('button', { name: 'Actions for Jordan Pike' }).click();
  await page.getByRole('menuitem', { name: 'Transfer investigations…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Transfer investigations' });
  await dialog.getByRole('combobox', { name: 'Move to' }).selectOption({ label: 'Maya Chen · maya.chen · Investigator' });
  await dialog.getByRole('button', { name: 'Transfer', exact: true }).click();
  const elsewhere = page.getByRole('alert').filter({ hasText: 'Nothing was moved.' });
  await expect(elsewhere).toBeVisible();
  await expectInsideViewport(page, { elsewhere });
  await elsewhere.getByRole('button', { name: 'Reload' }).press('Enter');
  await expect(elsewhere).toHaveCount(0);
});
