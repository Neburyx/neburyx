import { ERROR_TABLE } from '@neburyx/contracts';
import { expect, test, type BrowserContext } from '@playwright/test';
import { signedInForInvites } from './support/console-overview.ts';
import { expectFocusVisible } from './support/controls.ts';
import { expectInsideViewport } from './support/regions.ts';

const SHOTS = process.env['NBX_ROLE_SHOTS'];
const HEADERS = { 'x-neburyx-proof': 'proof-1' };

// a refusal that names a reason carries that reason's own sentence
const REASONS = { 'last-administrator': 'At least one active Administrator is required.', 'stale-version': 'This account changed since it was shown. Reload it and make your change again.' } as const;

const refusal = (code: 'CONFLICT' | 'UNAUTHENTICATED', reason?: keyof typeof REASONS) => {
  const { status, retryable } = ERROR_TABLE[code];
  const message = reason === undefined ? ERROR_TABLE[code].message : REASONS[reason];
  return { status, headers: HEADERS, json: { error: { code, message, retryable, traceId: 'ux', ...(reason === undefined ? {} : { details: { reason } }) } } };
};

/** Answers each role change with the next of `answers`, and keeps what was sent. */
async function roleChanges(context: BrowserContext, ...answers: ReturnType<typeof refusal>[]) {
  const sent: unknown[] = [];
  await context.route((url) => url.pathname.endsWith('/role'), (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill(answers[sent.length - 1] ?? { status: 200, headers: HEADERS, json: { version: 2 } });
  });
  return sent;
}

test('asks before a role changes, and says what a refused change came to, by keyboard', async ({ context, page }, info) => {
  await signedInForInvites(context);
  const sent = await roleChanges(context, refusal('CONFLICT', 'last-administrator'), refusal('CONFLICT', 'stale-version'));
  await page.goto('/admin/users');
  const shot = async (name: string) => {
    if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/${name}-${info.project.name}-${page.viewportSize()?.width}.png` });
  };
  const control = page.getByRole('combobox', { name: 'Role of Taylor Reed' });
  await control.focus();
  await expectFocusVisible(page);
  await shot('46-users');
  await control.selectOption('viewer');
  const dialog = page.getByRole('dialog', { name: 'Change the role of Taylor Reed?' });
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await expectInsideViewport(page, { dialog });
  await shot('50-role');
  await page.keyboard.press('Escape');
  await expect(control).toBeFocused();
  await expect(control).toHaveValue('investigator');
  expect(sent).toEqual([]);

  await control.selectOption('viewer');
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Change role' })).toBeFocused();
  await page.keyboard.press('Enter');
  const refused = page.getByRole('alert').filter({ hasText: 'At least one active Administrator is required.' });
  await expect(refused).toBeVisible();
  await expect(control).toHaveValue('investigator');
  await expect(control).toHaveAttribute('aria-invalid', 'true');
  await expect(control).toBeFocused();
  await expectInsideViewport(page, { refused });
  await shot('51-last-administrator');

  await control.selectOption('viewer');
  await dialog.getByRole('button', { name: 'Change role' }).press('Enter');
  const elsewhere = page.getByRole('alert').filter({ hasText: 'Changed elsewhere' });
  await expect(elsewhere).toBeVisible();
  await expectInsideViewport(page, { elsewhere });
  await shot('changed-elsewhere');
  await elsewhere.getByRole('button', { name: 'Reload' }).press('Enter');
  await expect(elsewhere).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test('signs an Administrator who demotes themself out, with no error page', async ({ context, page }) => {
  await signedInForInvites(context);
  let ended = false;
  // as the server does after the change: every read with the ended session is refused
  await context.route((url) => url.pathname === '/v1/me', (route) => (ended ? route.fulfill(refusal('UNAUTHENTICATED')) : route.fallback()));
  await context.route((url) => url.pathname.endsWith('/role'), (route) => {
    ended = true;
    return route.fulfill({ headers: HEADERS, json: { version: 2 } });
  });
  // the signed-in person of these fixtures is not one of the listed accounts, so the only row is made theirs
  await context.route((url) => url.pathname === '/v1/admin/users', (route) => route.fulfill(ended ? refusal('UNAUTHENTICATED') : { headers: HEADERS, json: { mode: 'user_based', items: [{ id: '0198c0de-0000-7000-8000-00000000000a', name: 'Avery Quinn', email: 'avery.quinn@example.test', role: 'administrator', status: 'active', lastActiveAt: null, signInName: 'avery.quinn', locked: false, breakGlass: false, version: 1, sources: [] }], total: { value: 1, quality: 'exact', scope: 'users' }, openInvites: 0, nextCursor: null } }));
  await page.goto('/admin/users');
  await page.getByRole('combobox', { name: 'Role of Avery Quinn' }).selectOption('viewer');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('You will be signed out.');
  await dialog.getByRole('button', { name: 'Change role' }).click();
  await expect(page).toHaveURL(/\/signin$/);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
});
