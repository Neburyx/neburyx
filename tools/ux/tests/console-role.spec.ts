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

/** The open invites and recovery links the person of the dialog issued: the counts are all the dialog takes from the answer. */
const issuedInvites = (context: BrowserContext, open: number, links = 0) =>
  context.route((url) => url.pathname === '/v1/admin/invites' && url.searchParams.has('issuedBy'), (route) => route.fulfill({ headers: HEADERS, json: { items: [], open: { value: open, quality: 'exact', scope: 'invites' }, openRecoveryLinks: { value: links, quality: 'exact', scope: 'links' }, olderNotShown: false, nextCursor: null } }));

test('asks before a role changes, and says what a refused change came to, by keyboard', async ({ context, page }, info) => {
  await signedInForInvites(context);
  await issuedInvites(context, 0);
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

  // the refusal is of the one Administrator
  const only = page.getByRole('combobox', { name: 'Role of Avery Quinn' });
  await only.focus();
  await only.selectOption('viewer');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Change role' })).toBeFocused();
  await page.keyboard.press('Enter');
  const refused = page.getByRole('alert').filter({ hasText: 'At least one active Administrator is required.' });
  await expect(refused).toBeVisible();
  await expect(only).toHaveValue('administrator');
  await expect(only).toHaveAttribute('aria-invalid', 'true');
  await expect(only).toBeFocused();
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

test('signs an Administrator who demotes themself out, with no error page', async ({ context, page }, info) => {
  await signedInForInvites(context);
  await issuedInvites(context, 1);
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
  await expect(dialog).toContainText('The open invites you made will end (1 now).');
  await expectInsideViewport(page, { dialog });
  if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/50-demote-${info.project.name}-${page.viewportSize()?.width}.png` });
  await dialog.getByRole('button', { name: 'Change role' }).click();
  await expect(page).toHaveURL(/\/signin$/);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
});

test('asks before an account is disabled or enabled, and shows what is stored, by keyboard', async ({ context, page }, info) => {
  await signedInForInvites(context);
  await issuedInvites(context, 2, 1);
  let status: 'active' | 'disabled' = 'active';
  const sent: unknown[] = [];
  await context.route((url) => /\/(?:disable|enable)$/u.test(url.pathname), (route) => {
    status = route.request().url().endsWith('/disable') ? 'disabled' : 'active';
    sent.push(route.request().postDataJSON());
    return route.fulfill({ headers: HEADERS, json: { version: sent.length + 1 } });
  });
  await context.route((url) => url.pathname === '/v1/admin/users', (route) => route.fulfill({ headers: HEADERS, json: { mode: 'user_based', items: [{ id: '0198c0de-0000-7000-8000-00000000000b', name: 'Jordan Pike', email: 'jordan.pike@example.test', role: 'investigator', status, lastActiveAt: null, signInName: 'jordan.pike', locked: false, breakGlass: false, version: sent.length + 1, sources: [] }], total: { value: 1, quality: 'exact', scope: 'users' }, openInvites: 0, nextCursor: null } }));
  await page.goto('/admin/users');
  const shot = async (name: string) => {
    if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/${name}-${info.project.name}-${page.viewportSize()?.width}.png` });
  };
  const button = page.getByRole('button', { name: 'Actions for Jordan Pike' });
  await button.focus();
  await expectFocusVisible(page);
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu', { name: 'Actions for Jordan Pike' });
  await expect(menu.getByRole('menuitem', { name: 'Issue password-reset link' })).toBeFocused();
  await page.keyboard.press('End');
  await expect(menu.getByRole('menuitem', { name: 'Disable' })).toBeFocused();
  await expectInsideViewport(page, { menu });
  // inside the window is not enough: the table's box must not cut the item off
  const item = menu.getByRole('menuitem', { name: 'Disable' });
  expect(await item.evaluate((node) => {
    const box = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(box.left + box.width / 2, box.bottom - 2));
  })).toBe(true);
  expect(await page.locator('.admin-user-list').evaluate((list) => list.scrollTop)).toBe(0);
  await shot('46-menu');
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Disable Jordan Pike?' });
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await expect(dialog).toContainText('The open invites and recovery links they made will end (2 invites, 1 recovery link now).');
  await expectInsideViewport(page, { dialog });
  await shot('50-disable');
  await page.keyboard.press('Escape');
  await expect(button).toBeFocused();
  expect(sent).toEqual([]);

  await page.keyboard.press('Enter');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'Jordan Pike is disabled.' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Disabled', exact: true })).toBeVisible();
  // one line: the word must not break inside its pill in the narrow column
  expect((await page.getByText('Disabled', { exact: true }).boundingBox())?.height).toBeLessThan(32);
  await shot('46-disabled');
  await expect(button).toBeFocused();
  // the address breaks after @ or a dot only, the headings not at all, and the row's two controls stand apart
  const email = page.locator('.admin-user-email').first();
  expect(await email.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  for (const heading of await page.locator('.admin-user-list thead th').all()) expect((await heading.boundingBox())?.height).toBeLessThan(48);
  const select = page.getByRole('combobox', { name: 'Role of Jordan Pike' });
  expect((await select.boundingBox())?.width).toBe(130);
  const view = await page.getByRole('button', { name: 'View access of Jordan Pike' }).boundingBox();
  expect(((await button.boundingBox())?.x ?? 0) - ((view?.x ?? 0) + (view?.width ?? 0))).toBeGreaterThanOrEqual(8);
  expect(await page.locator('.admin-user-list').evaluate((list) => list.scrollWidth <= list.clientWidth)).toBe(true);

  await page.keyboard.press('Enter');
  await shot('46-menu-enable');
  await page.keyboard.press('Enter');
  const enabling = page.getByRole('dialog', { name: 'Enable Jordan Pike?' });
  await shot('enable');
  await enabling.getByRole('button', { name: 'Enable' }).press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'Jordan Pike is enabled.' })).toBeVisible();
  expect(sent).toEqual([{ expectedVersion: 1 }, { expectedVersion: 2 }]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

for (const open of [0, 2]) {
  test(`says how many open invites end with another Administrator's role: ${open}`, async ({ context, page }, info) => {
    await signedInForInvites(context);
    await issuedInvites(context, open);
    // two Administrators: the signed-in one, and the one whose role is changed
    const admin = (last: string, name: string) => ({ id: `0198c0de-0000-7000-8000-0000000000${last}`, name, email: `${name.toLowerCase().replace(' ', '.')}@example.test`, role: 'administrator', status: 'active', lastActiveAt: null, signInName: name.toLowerCase().replace(' ', '.'), locked: false, breakGlass: false, version: 1, sources: [] });
    await context.route((url) => url.pathname === '/v1/admin/users', (route) => route.fulfill({ headers: HEADERS, json: { mode: 'user_based', items: [admin('0a', 'Avery Quinn'), admin('0b', 'Jordan Pike')], total: { value: 2, quality: 'exact', scope: 'users' }, openInvites: open, nextCursor: null } }));
    await page.goto('/admin/users');
    await page.getByRole('combobox', { name: 'Role of Jordan Pike' }).selectOption('investigator');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(open === 0 ? 'They have no open invites or recovery links to end.' : 'The open invites they made will end (2 now).');
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/50-demote-other-${open}-${info.project.name}-${page.viewportSize()?.width}.png` });
  });
}

test('asks before a password-reset link is issued, and shows it once, by keyboard', async ({ context, page }, info) => {
  await signedInForInvites(context);
  const link = `https://graph.example.test/recover#t=${'k'.repeat(43)}`;
  let sent = 0;
  await context.route((url) => url.pathname.endsWith('/reset-password'), (route) => {
    sent += 1;
    return route.fulfill({ headers: HEADERS, json: { link, expiresAt: '2026-11-03T10:30:00.000Z' } });
  });
  await context.route((url) => url.pathname.endsWith('/reset-mfa'), (route) => route.fulfill({ headers: HEADERS, json: { link, expiresAt: '2026-11-03T10:30:00.000Z' } }));
  await page.goto('/admin/users');
  const shot = async (name: string) => {
    if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/${name}-${info.project.name}-${page.viewportSize()?.width}.png` });
  };
  const button = page.getByRole('button', { name: 'Actions for Taylor Reed' });
  const ask = async () => {
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menuitem', { name: 'Issue password-reset link' })).toBeFocused();
    await page.keyboard.press('Enter');
  };
  await ask();
  const dialog = page.getByRole('dialog', { name: 'Issue a password-reset link?' });
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await expectInsideViewport(page, { dialog });
  await shot('50-password-link');
  await page.keyboard.press('Escape');
  await expect(button).toBeFocused();
  expect(sent).toBe(0);

  // the other link asks in its own words, and Cancel sends nothing
  await button.focus();
  await page.keyboard.press('Enter');
  // a key sent before the menu has its focus is lost
  await expect(page.getByRole('menuitem', { name: 'Issue password-reset link' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  const authenticator = page.getByRole('dialog', { name: 'Issue an authenticator-reset link?' });
  await expect(authenticator.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await expectInsideViewport(page, { authenticator });
  await shot('50-authenticator-link');
  await page.keyboard.press('Escape');
  await expect(button).toBeFocused();

  await ask();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  const made = page.getByRole('dialog', { name: 'Password-reset link issued' });
  await expect(made.getByRole('textbox', { name: 'One-time link' })).toBeFocused();
  await expect(made.getByRole('textbox', { name: 'One-time link' })).toHaveValue(link);
  await expectInsideViewport(page, { made });
  await shot('password-link-issued');
  await page.keyboard.press('Escape');
  await expect(made).toBeVisible();
  await made.getByRole('button', { name: 'Done' }).press('Enter');
  await expect(made).toHaveCount(0);
  await expect(button).toBeFocused();
  expect(await page.content()).not.toContain('k'.repeat(43));
  expect(sent).toBe(1);

  await page.keyboard.press('Enter');
  const first = page.getByRole('menuitem', { name: 'Issue password-reset link' });
  // the list is read again once the link is done with, and an item chosen before that read ends starts nothing
  await expect(first).not.toContainText('Not until the list is read again.');
  // a key sent before the menu has its focus is lost
  await expect(first).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(authenticator.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  const second = page.getByRole('dialog', { name: 'Authenticator-reset link issued' });
  await expect(second.getByRole('textbox', { name: 'One-time link' })).toHaveValue(link);
  await expectInsideViewport(page, { second });
  await shot('authenticator-link-issued');
  await second.getByRole('button', { name: 'Done' }).press('Enter');
  await expect(second).toHaveCount(0);
});

test('offers a link to a locked person, and says what a link that was not issued came to', async ({ context, page }, info) => {
  await signedInForInvites(context);
  await context.route((url) => url.pathname === '/v1/admin/users', (route) => route.fulfill({ headers: HEADERS, json: { mode: 'user_based', items: [{ id: '0198c0de-0000-7000-8000-00000000000b', name: 'Jordan Pike', email: 'jordan.pike@example.test', role: 'investigator', status: 'active', lastActiveAt: null, signInName: 'jordan.pike', locked: true, breakGlass: false, version: 1, sources: [] }], total: { value: 1, quality: 'exact', scope: 'users' }, openInvites: 0, nextCursor: null } }));
  const failed = (code: 'AUDIT_UNAVAILABLE' | 'CONFLICT', reason?: string) => {
    const { status, retryable, message } = ERROR_TABLE[code];
    const said = reason === 'key-mismatch' ? 'The host operator must check the key that protects authenticators. Nothing was changed.' : message;
    return { status, headers: HEADERS, json: { error: { code, message: said, retryable, traceId: 'ux', ...(reason === undefined ? {} : { details: { reason } }) } } };
  };
  const answers = [failed('AUDIT_UNAVAILABLE'), failed('CONFLICT', 'key-mismatch'), undefined];
  let sent = 0;
  await context.route((url) => url.pathname.endsWith('/reset-password'), (route) => {
    const answer = answers[sent];
    sent += 1;
    return answer === undefined ? route.abort() : route.fulfill(answer);
  });
  await page.goto('/admin/users');
  const shot = async (name: string) => {
    if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/${name}-${info.project.name}-${page.viewportSize()?.width}.png` });
  };
  const button = page.getByRole('button', { name: 'Actions for Jordan Pike' });
  const ask = async () => {
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menuitem', { name: 'Issue password-reset link' })).toBeFocused();
    await page.keyboard.press('Enter');
  };
  await expect(page.getByText('Locked', { exact: true })).toBeVisible();
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Issue password-reset link' })).toBeFocused();
  await shot('46-menu-locked');
  await page.keyboard.press('Escape');

  const dialog = page.getByRole('dialog', { name: 'Issue a password-reset link?' });
  await ask();
  await dialog.getByRole('button', { name: 'Issue link' }).press('Enter');
  await expect(dialog).toContainText('The record of this could not be kept, so nothing was done.');
  await expectInsideViewport(page, { dialog });
  await shot('link-not-recorded');
  await dialog.getByRole('button', { name: 'Retry' }).press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('alert').filter({ hasText: 'The host operator must check the key' })).toBeVisible();
  await shot('link-key-mismatch');

  await ask();
  await dialog.getByRole('button', { name: 'Issue link' }).press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('It is not known whether a password-reset link was made for Jordan Pike. A new one replaces it.')).toBeVisible();
  await shot('link-answer-lost');
  expect(sent).toBe(3);
});

test('keeps the row menu open on a pick while the list is read again, and takes the same item once it has been read', async ({ context, page }, info) => {
  await signedInForInvites(context);
  await issuedInvites(context, 0);
  let reads = 0;
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await context.route((url) => url.pathname === '/v1/admin/users', async (route) => {
    if ((reads += 1) > 1) await held;
    await route.fulfill({ headers: HEADERS, json: { mode: 'user_based', items: [{ id: '0198c0de-0000-7000-8000-00000000000b', name: 'Jordan Pike', email: 'jordan.pike@example.test', role: 'investigator', status: 'active', lastActiveAt: null, signInName: 'jordan.pike', locked: false, breakGlass: false, version: 1, sources: [] }], total: { value: 1, quality: 'exact', scope: 'users' }, openInvites: 0, nextCursor: null } });
  });
  await page.goto('/admin/users');
  const button = page.getByRole('button', { name: 'Actions for Jordan Pike' });
  await expect(button).toBeVisible();
  await page.getByRole('button', { name: 'Refresh users' }).click();
  await expect.poll(() => reads).toBe(2);
  await button.focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu', { name: 'Actions for Jordan Pike' });
  await expect(menu.getByRole('menuitem', { name: 'Issue password-reset link' })).toBeFocused();
  await page.keyboard.press('End');
  const item = menu.getByRole('menuitem', { name: 'Disable' });
  await expect(item).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(item).toBeFocused();
  await expect(item).toContainText('Not until the list is read again.');
  await expect(page.locator('[aria-live="polite"]').filter({ hasText: 'Not until the list is read again.' })).toHaveCount(1);
  await expectInsideViewport(page, { menu });
  // the reason goes under each name, and cuts none of them
  for (const label of await menu.locator('.menu-label').all()) expect(await label.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/menu-held-${info.project.name}-${page.viewportSize()?.width}.png` });

  release();
  await expect(item).not.toContainText('Not until the list is read again.');
  await expect(item).toBeFocused();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Disable Jordan Pike?' })).toBeVisible();
});
