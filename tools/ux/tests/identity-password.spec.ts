import { ERROR_TABLE, INVALID_REQUEST_ENTRIES, type ErrorCode, type InvalidRequestReason } from '@neburyx/contracts';
import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';
import { readUnderAccess, withAccess } from './support/access.ts';
import { expectFocusVisible } from './support/controls.ts';
import { boxOf, expectInsideViewport } from './support/regions.ts';
import { canvasOf, openWithDraft, positions, tabTo } from './support/workspace.ts';

const PERSON = { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Avery Quinn', role: 'administrator', localAccount: true };
const IDS = ['AC-1', 'AC-2', 'AC-3'];
const CURRENT = 'synthetic old passphrase';
const NEXT = 'synthetic new passphrase';
const CODE = '246813';
const DONE = 'You were signed out on your other devices. This one stays signed in.';
const UNAVAILABLE = 'Sign-in is unavailable right now. Try again shortly.';

/** The sessions the server keeps: this browser's, whose proof is replaced by a change, and one of another device. */
interface Server {
  proof: string;
  /** False once this browser's session is revoked. */
  signedIn: boolean;
  otherDevice: boolean;
  /** How the next changes are answered; `undefined` accepts them. */
  refuse: { readonly status: number; readonly code: ErrorCode; readonly reason?: string } | 'cut' | undefined;
  readonly changes: unknown[];
  /** Single sign-on, where only the emergency account has a password of its own. */
  mode: 'user_based' | 'sso';
}

/** A refusal as the server words it: the client takes no other sentence. */
function refusal(route: Route, status: number, code: ErrorCode, reason?: string) {
  const { message, retryable } = code === 'INVALID_REQUEST' && reason !== undefined ? INVALID_REQUEST_ENTRIES[reason as InvalidRequestReason] : ERROR_TABLE[code];
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ error: { code, message, retryable, traceId: 'ux', ...(reason === undefined ? {} : { details: { reason } }) } }) });
}

const server = (): Server => ({ proof: 'proof-1', signedIn: true, otherDevice: true, refuse: undefined, changes: [], mode: 'user_based' });

/** Stands for a deployment where people sign in with a password, over the support server. */
async function browser(context: BrowserContext, state: Server, device: 'this' | 'other' = 'this'): Promise<void> {
  const live = () => (device === 'this' ? state.signedIn : state.otherDevice);
  // the routes registered later are asked first; whatever they leave is refused without a session
  await context.route((url) => url.pathname.startsWith('/v1/'), (route) => (live() ? route.fallback() : refusal(route, 401, 'UNAUTHENTICATED')));
  await readUnderAccess(context);
  await context.route((url) => url.pathname === '/v1/me', async (route) => {
    if (!live()) return refusal(route, 401, 'UNAUTHENTICATED');
    const response = await route.fetch();
    const body = (await response.json()) as { sources: object[] };
    return route.fulfill({ headers: { 'content-type': 'application/json', 'x-neburyx-proof': device === 'this' ? state.proof : 'other' }, body: JSON.stringify({ ...body, principal: PERSON, edition: 'enterprise', identityMode: state.mode, sources: withAccess(body.sources) }) });
  });
  await context.route((url) => url.pathname === '/v1/auth/sign-in', (route) => route.fulfill({ headers: { 'content-type': 'application/json', 'x-neburyx-proof': 'before' }, body: JSON.stringify({ identityMode: state.mode, organization: 'Example Bank (synthetic)', syntheticData: true }) }));
  await context.route((url) => url.pathname === '/v1/me/password', (route) => {
    if (!live()) return refusal(route, 401, 'UNAUTHENTICATED');
    if (route.request().headers()['x-neburyx-proof'] !== state.proof) return refusal(route, 403, 'ACCESS_DENIED');
    state.changes.push(route.request().postDataJSON());
    if (state.refuse === 'cut') return route.abort();
    if (state.refuse !== undefined) return refusal(route, state.refuse.status, state.refuse.code, state.refuse.reason);
    state.proof = 'proof-2';
    state.otherDevice = false;
    return route.fulfill({ status: 204 });
  });
}

const block = (page: Page) => page.getByRole('region', { name: 'Identity' }).getByRole('button', { name: /Avery Quinn/ });
const account = (page: Page) => page.getByRole('menuitem', { name: 'Account' });
const dialog = (page: Page) => page.getByRole('dialog');
const current = (page: Page) => dialog(page).getByLabel('Current password');
const next = (page: Page) => dialog(page).getByLabel('New password', { exact: true });
const repeat = (page: Page) => dialog(page).getByLabel('Repeat new password');
const firstDigit = (page: Page) => dialog(page).getByLabel('Digit 1 of 6');
const change = (page: Page) => dialog(page).getByRole('button', { name: 'Change password' });

async function openDialog(page: Page): Promise<void> {
  await block(page).focus();
  await page.keyboard.press('Enter');
  await expect(account(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(current(page)).toBeFocused();
}

/** Fills the form by keyboard alone, from the current password on. */
async function typeAll(page: Page, repeated = NEXT): Promise<void> {
  await expect(current(page)).toBeFocused();
  await page.keyboard.type(CURRENT);
  await tabTo(page, firstDigit(page));
  await page.keyboard.type(CODE);
  await tabTo(page, next(page));
  await page.keyboard.type(NEXT);
  await tabTo(page, repeat(page));
  await page.keyboard.type(repeated);
}

test('offers Account above Sign out and opens the dialog by keyboard, which Escape and Cancel close', async ({ page, context }) => {
  await browser(context, server());
  await page.goto('/');
  await block(page).focus();
  await page.keyboard.press('Enter');
  await expect(account(page)).toBeFocused();
  await expect(page.getByRole('menuitem')).toHaveText(['Account', 'Sign out']);
  await expectInsideViewport(page, { menu: page.locator('.identity-menu') });
  await expectFocusVisible(page);
  await page.keyboard.press('Enter');
  await expect(current(page)).toBeFocused();
  await expectInsideViewport(page, { dialog: dialog(page) });
  await expectFocusVisible(page);
  expect((await boxOf(dialog(page))).width).toBe(480);
  // the focus stays in the dialog, round the ends
  await page.keyboard.press('Shift+Tab');
  await expect(dialog(page).getByRole('button', { name: 'Close' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(change(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(block(page)).toBeFocused();

  await openDialog(page);
  await tabTo(page, dialog(page).getByRole('button', { name: 'Cancel' }));
  await page.keyboard.press('Enter');
  await expect(dialog(page)).toHaveCount(0);
  await expect(block(page)).toBeFocused();
});

test('opens over the workspace, which keeps its work', async ({ page, context }) => {
  await browser(context, server());
  await openWithDraft(page, IDS, (index) => ({ x: index * 100, y: index * 50 }));
  await page.reload();
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', String(IDS.length));
  const before = JSON.stringify(await positions(page));
  const initials = page.getByRole('button', { name: 'Avery Quinn' });
  await initials.click();
  await account(page).click();
  await expect(current(page)).toBeFocused();
  await expectInsideViewport(page, { dialog: dialog(page) });
  // keys that act on the graph do nothing behind the dialog
  await page.keyboard.type('f');
  await page.keyboard.press('Escape');
  await expect(initials).toBeFocused();
  expect(JSON.stringify(await positions(page))).toBe(before);
});

test('changes the password by keyboard, signs the other device out and keeps this one signed in', async ({ page, context, browser: chromium, baseURL }) => {
  const state = server();
  await browser(context, state);
  const elsewhere = await chromium.newContext({ baseURL });
  await browser(elsewhere, state, 'other');
  const other = await elsewhere.newPage();
  await other.goto('/');
  await expect(block(other)).toBeVisible();

  const said: string[] = [];
  page.on('console', (message) => said.push(message.text()));
  page.on('pageerror', (error) => said.push(error.message));
  await page.goto('/investigations');
  await openDialog(page);
  await typeAll(page);
  await page.keyboard.press('Enter');
  await expect(dialog(page).getByRole('status')).toHaveText(DONE);
  await expect(dialog(page).getByRole('heading')).toHaveText('Password changed');
  await expect(dialog(page).locator('button.secondary')).toBeFocused();
  await expectInsideViewport(page, { dialog: dialog(page) });
  await expectFocusVisible(page);
  expect(state.changes).toEqual([{ currentPassword: CURRENT, code: CODE, newPassword: NEXT }]);

  const kept = await page.evaluate(() => JSON.stringify([window.localStorage, window.sessionStorage, window.location.href, window.history.state]));
  for (const secret of [CURRENT, NEXT, CODE]) expect(`${kept} ${said.join(' ')}`).not.toContain(secret);

  await page.keyboard.press('Enter');
  await expect(dialog(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/investigations$/);
  await expect(block(page)).toBeFocused();

  await other.reload();
  await expect(other).toHaveURL(/\/signin$/);
  await elsewhere.close();
});

test('lets a change another tab had on its way land after the password change, with the new proof', async ({ page, context }) => {
  const state = server();
  await browser(context, state);
  const id = await openWithDraft(page, IDS, (index) => ({ x: index * 100, y: index * 50 }));
  const tab = await context.newPage();
  await tab.goto(`/explore/${id}`);
  await expect(canvasOf(tab)).toHaveAttribute('data-drawn-entities', String(IDS.length));
  const writes: { proof: string | undefined; status: number }[] = [];
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  await tab.route((url) => /\/draft$/.test(url.pathname), async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback();
    const proof = route.request().headers()['x-neburyx-proof'];
    if (writes.length === 0) await held;
    // a write sent with the session the change replaced is turned away
    const status = proof === state.proof ? 200 : 401;
    writes.push({ proof, status });
    return status === 200 ? route.fallback() : refusal(route, 401, 'UNAUTHENTICATED');
  });
  const sent = tab.waitForRequest((request) => request.method() === 'PUT' && /\/draft$/.test(new URL(request.url()).pathname));
  await canvasOf(tab).focus();
  await tab.keyboard.press('Enter');
  await tab.keyboard.press('Space');
  await tab.keyboard.press('ArrowRight');
  await sent;

  await page.goto('/');
  await openDialog(page);
  await typeAll(page);
  await page.keyboard.press('Enter');
  await expect(dialog(page).getByRole('status')).toHaveText(DONE);
  release();

  await expect.poll(() => writes).toEqual([
    { proof: 'proof-1', status: 401 },
    { proof: 'proof-2', status: 200 },
  ]);
  await expect(tab).toHaveURL(new RegExp(`/explore/${id}$`));
  await expect(canvasOf(tab)).toBeVisible();

  // a session revoked afterwards still reaches the notice, once
  state.signedIn = false;
  await tab.keyboard.press('ArrowRight');
  await expect(tab).toHaveURL(/\/signin$/);
  await expect(tab.getByText('Your session ended.')).toHaveCount(1);
});

test('gives a second tab the new proof before it next needs one', async ({ page, context }) => {
  const state = server();
  await browser(context, state);
  const id = await openWithDraft(page, IDS, (index) => ({ x: index * 100, y: index * 50 }));
  const tab = await context.newPage();
  await tab.goto(`/explore/${id}`);
  await expect(canvasOf(tab)).toHaveAttribute('data-drawn-entities', String(IDS.length));
  const writes: (string | undefined)[] = [];
  await tab.route((url) => /\/draft$/.test(url.pathname), (route) => {
    if (route.request().method() === 'PUT') writes.push(route.request().headers()['x-neburyx-proof']);
    return route.fallback();
  });

  await page.goto('/');
  await openDialog(page);
  await typeAll(page);
  const heard = tab.waitForResponse((response) => new URL(response.url()).pathname === '/v1/me');
  await page.keyboard.press('Enter');
  await expect(dialog(page).getByRole('status')).toHaveText(DONE);
  await (await heard).finished();

  await canvasOf(tab).focus();
  await tab.keyboard.press('Enter');
  await tab.keyboard.press('Space');
  await tab.keyboard.press('ArrowRight');
  await expect.poll(() => writes).toEqual(['proof-2']);
});

test('sends nothing where the two new passwords differ, and says so', async ({ page, context }) => {
  const state = server();
  await browser(context, state);
  await page.goto('/');
  await openDialog(page);
  await typeAll(page, 'another synthetic passphrase');
  await page.keyboard.press('Enter');
  await expect(dialog(page).getByText('The two passwords do not match.')).toBeVisible();
  await expect(repeat(page)).toBeFocused();
  expect(state.changes).toEqual([]);
});

test('says under its field what was refused, and moves the focus there', async ({ page, context }) => {
  const state = server();
  await browser(context, state);
  await page.goto('/');
  await openDialog(page);
  await typeAll(page);
  state.refuse = { status: 400, code: 'INVALID_REQUEST', reason: 'code-not-correct' };
  await page.keyboard.press('Enter');
  await expect(dialog(page).getByText('That code is not correct. Enter the newest code from your authenticator.')).toBeVisible();
  await expect(firstDigit(page)).toBeFocused();
  await expect(firstDigit(page)).toHaveValue('');
  await page.keyboard.type(CODE);
  state.refuse = { status: 400, code: 'INVALID_REQUEST', reason: 'password-not-correct' };
  await page.keyboard.press('Enter');
  await expect(dialog(page).getByText('The current password is not correct.')).toBeVisible();
  await expect(current(page)).toBeFocused();
  await expectInsideViewport(page, { dialog: dialog(page) });
  await expectFocusVisible(page);
});

for (const [name, refuse, line] of [
  ['a locked account', { status: 429, code: 'RATE_LIMITED', reason: 'locked' }, 'Too many attempts. Try again later.'],
  ['a busy server', { status: 429, code: 'RATE_LIMITED', reason: 'busy' }, UNAVAILABLE],
  ['an audit record that cannot be written', { status: 503, code: 'AUDIT_UNAVAILABLE' }, UNAVAILABLE],
  ['a lost connection', 'cut', UNAVAILABLE],
  ['a fault of the server', { status: 500, code: 'INTERNAL_ERROR' }, UNAVAILABLE],
] as const) {
  test(`says ${name} above the fields and stays signed in`, async ({ page, context }) => {
    const state = server();
    state.refuse = refuse;
    await browser(context, state);
    await page.goto('/');
    await openDialog(page);
    await typeAll(page);
    await page.keyboard.press('Enter');
    await expect(dialog(page).getByRole('alert').filter({ hasText: line })).toBeVisible();
    await expect(dialog(page).locator('[aria-invalid="true"]')).toHaveCount(0);
    await expect(firstDigit(page)).toHaveValue('');
    await expect(current(page)).toHaveValue(CURRENT);
    await expect(page).toHaveURL(/\/$/);
    await expectInsideViewport(page, { dialog: dialog(page) });
    await expectFocusVisible(page);
  });
}

test('says a change too soon after the last above the fields, for the emergency account with single sign-on, and stays signed in', async ({ page, context }) => {
  const state = server();
  state.mode = 'sso';
  state.refuse = { status: 429, code: 'RATE_LIMITED', reason: 'throttled' };
  await browser(context, state);
  await page.goto('/');
  await openDialog(page);
  await typeAll(page);
  await page.keyboard.press('Enter');
  await expect(dialog(page).getByRole('alert').filter({ hasText: 'Too many attempts. Try again in a few seconds.' })).toBeVisible();
  await expect(dialog(page).locator('[aria-invalid="true"]')).toHaveCount(0);
  await expect(firstDigit(page)).toHaveValue('');
  await expect(current(page)).toHaveValue(CURRENT);
  await expect(page).toHaveURL(/\/$/);
  await expectInsideViewport(page, { dialog: dialog(page) });
  await expectFocusVisible(page);
});

test('leaves for sign-in, saying the session ended, where it had ended as the change was sent', async ({ page, context }) => {
  const state = server();
  await browser(context, state);
  await page.goto('/');
  await openDialog(page);
  await typeAll(page);
  state.signedIn = false;
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/signin$/);
  await expect(page.getByText('Your session ended.')).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
});
