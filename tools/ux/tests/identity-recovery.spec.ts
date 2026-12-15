import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { expectFocusVisible } from './support/controls.ts';
import { APPROXIMATE, boxOf, expectBox, expectInsideViewport } from './support/regions.ts';

const TOKEN = 'synthetic-recovery-token-'.padEnd(43, 'x');
const PASSWORD = 'synthetic passphrase for tests';
const CURRENT = 'synthetic current passphrase';
const CODE = '482913';
const KEY = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const NEXT_KEY = 'KRUGS4ZANFXW2YLTKRUGS4ZANFXW2YLT';
const REDEEM = '/v1/auth/local/links/redeem';
const DEAD = 'This link has expired or was already used. Ask your administrator for a new link.';
const UNAVAILABLE = 'Sign-in is unavailable right now. Try again shortly.';

type Purpose = 'password_reset' | 'mfa_reset' | 'invite';

interface Deployment {
  purpose: Purpose;
  /** What the next calls are refused with; the rest succeed. */
  opening: Array<'dead' | 'down' | 'proof'>;
  finishing: Array<'dead' | 'code' | 'password' | 'lapsed' | 'common' | 'proof'>;
  /** The paths under `/v1` that were asked for. */
  readonly asked: string[];
}

// a trace, a video or a picture of a failed step would keep the token and what was typed
test.use({ trace: 'off', video: 'off', screenshot: 'off' });

// the client takes a refusal only with the message and the status the error table gives its code
const REFUSALS = {
  NOT_FOUND: [404, 'Not found.'],
  UNAUTHENTICATED: [401, 'Sign in to continue.'],
  ACCESS_DENIED: [403, 'You do not have access to this.'],
  INVALID_REQUEST: [400, 'The request is not valid.'],
} as const;

// a refusal that names a reason carries that reason's own message
const REASONS = {
  'code-not-correct': 'That code is not correct. Enter the newest code from your authenticator.',
  'password-not-correct': 'The current password is not correct.',
  'enrolment-expired': 'This setup timed out. Scan the new code, then enter the newest code from your authenticator.',
  'password-too-common': 'This password is too common. Choose another one.',
} as const;

const refusal = (code: keyof typeof REFUSALS, reason?: keyof typeof REASONS) => ({ status: REFUSALS[code][0], contentType: 'application/json', body: JSON.stringify({ error: { code, message: reason === undefined ? REFUSALS[code][1] : REASONS[reason], retryable: false, traceId: 'ux', ...(reason === undefined ? {} : { details: { reason } }) } }) });

/** Stands for a deployment that has issued one link, over the support server. */
async function deployment(context: BrowserContext, purpose: Purpose): Promise<Deployment> {
  const state: Deployment = { purpose, opening: [], finishing: [], asked: [] };
  let openings = 0;
  context.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith('/v1/')) state.asked.push(pathname);
  });
  // the server says in the page itself that people sign in here
  await context.route((url) => !url.pathname.startsWith('/v1/'), async (route) => {
    if (route.request().resourceType() !== 'document') return route.fallback();
    const response = await route.fetch();
    return route.fulfill({ response, body: (await response.text()).replace('</head>', '<meta name="neburyx-identity" content="user_based" /></head>') });
  });
  await context.route((url) => url.pathname === '/v1/me', (route) => route.fulfill(refusal('UNAUTHENTICATED')));
  await context.route((url) => url.pathname === '/v1/auth/sign-in', (route) => route.fulfill({ headers: { 'content-type': 'application/json', 'x-neburyx-proof': 'before' }, body: JSON.stringify({ identityMode: 'user_based', organization: 'Example Bank (synthetic)', syntheticData: true }) }));
  await context.route((url) => url.pathname === REDEEM, (route) => {
    const sent = route.request().postDataJSON() as { code?: string };
    if (route.request().headers()['x-neburyx-proof'] !== 'before') return route.fulfill(refusal('ACCESS_DENIED'));
    const expiresAt = '2027-01-02T03:04:05.000Z';
    if (sent.code === undefined) {
      const refused = state.opening.shift();
      if (refused === 'dead') return route.fulfill(refusal('NOT_FOUND'));
      if (refused === 'down') return route.fulfill({ status: 502, body: '' });
      if (refused === 'proof') return route.fulfill(refusal('ACCESS_DENIED'));
      const key = openings++ === 0 ? KEY : NEXT_KEY;
      const setup = { authenticator: { key, uri: `otpauth://totp/Neburyx:ada.reed?secret=${key}&issuer=Neburyx` }, ticket: `ticket-${openings}` };
      const opened = state.purpose === 'password_reset' ? { purpose: state.purpose, expiresAt } : state.purpose === 'mfa_reset' ? { purpose: state.purpose, expiresAt, ...setup } : { purpose: state.purpose, role: 'viewer', expiresAt, ...setup };
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify(opened) });
    }
    const refused = state.finishing.shift();
    if (refused === 'dead') return route.fulfill(refusal('NOT_FOUND'));
    if (refused === 'code') return route.fulfill(refusal('INVALID_REQUEST', 'code-not-correct'));
    if (refused === 'password') return route.fulfill(refusal('INVALID_REQUEST', 'password-not-correct'));
    if (refused === 'lapsed') return route.fulfill(refusal('INVALID_REQUEST', 'enrolment-expired'));
    if (refused === 'common') return route.fulfill(refusal('INVALID_REQUEST', 'password-too-common'));
    if (refused === 'proof') return route.fulfill(refusal('ACCESS_DENIED'));
    return route.fulfill({ status: 204 });
  });
  return state;
}

/** What a page keeps for a script, what it says on the console, and the addresses it asks for. */
function listenTo(page: Page) {
  const said: string[] = [];
  const addresses: string[] = [];
  page.on('console', (message) => said.push(message.text()));
  page.on('pageerror', (error) => said.push(error.message));
  page.on('request', (request) => addresses.push(request.url()));
  return {
    kept: () => page.evaluate(() => JSON.stringify([window.localStorage, window.sessionStorage, window.history.state, window.location.href])),
    said: () => said.join(),
    addresses: () => addresses.join(),
    origins: () => [...new Set(addresses.map((address) => new URL(address).origin))],
  };
}

const recover = (page: Page) => page.goto(`/recover#t=${TOKEN}`);
const parts = (page: Page) => ({ panel: page.locator('.auth-panel'), statement: page.locator('.auth-statement') });
const digitOne = (page: Page) => page.getByLabel('Digit 1 of 6');

/** Walks on with Tab until the focus is there. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let step = 0; step < 20; step += 1) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error('NOT_REACHED_BY_TAB');
}

/** The panel is where the frames of this window's size draw it: of the drawn width, and in the middle of the right column. */
async function expectAsDrawn(page: Page): Promise<void> {
  const tall = page.viewportSize()?.height === 900;
  const panel = await boxOf(page.locator('.auth-panel'));
  await expectBox('panel', page.locator('.auth-panel'), { x: tall ? 856 : 739, width: 400 });
  expect(Math.abs(panel.y + panel.height / 2 - (page.viewportSize()?.height ?? 0) / 2)).toBeLessThanOrEqual(APPROXIMATE);
}

async function expectNothingKept(seen: ReturnType<typeof listenTo>, secrets: readonly string[]): Promise<void> {
  const held = `${await seen.kept()}${seen.said()}`;
  for (const secret of secrets) {
    expect(held).not.toContain(secret);
    expect(seen.addresses()).not.toContain(secret);
  }
}

test('resets the password from the link with the keyboard, asking for two things and keeping no secret', async ({ page, context }) => {
  const state = await deployment(context, 'password_reset');
  const seen = listenTo(page);
  await recover(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Reset your password' })).toBeVisible();
  await expect(page).toHaveURL(/\/recover$/);
  await expect(digitOne(page)).toBeFocused();
  await expectInsideViewport(page, parts(page));
  await expectFocusVisible(page);
  await expectAsDrawn(page);
  await page.keyboard.type(CODE);
  await page.keyboard.press('Tab');
  await page.keyboard.type(PASSWORD);
  await page.keyboard.press('Tab');
  await page.keyboard.type(PASSWORD);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Your password was reset' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeFocused();
  await expectInsideViewport(page, parts(page));
  await expectFocusVisible(page);
  await expectAsDrawn(page);
  expect([...new Set(state.asked)].sort()).toEqual([REDEEM, '/v1/auth/sign-in'].sort());
  expect(seen.origins()).toEqual([new URL(page.url()).origin]);
  await expectNothingKept(seen, [PASSWORD, CODE, TOKEN]);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});

test('replaces the authenticator from the link with the keyboard, keeping no secret', async ({ page, context }) => {
  const state = await deployment(context, 'mfa_reset');
  const seen = listenTo(page);
  await recover(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Set up a new authenticator' })).toBeVisible();
  await expect(page.getByRole('img', { name: 'QR code of the authenticator key' })).toBeVisible();
  await expect(page.getByLabel('Current password')).toBeFocused();
  await expectInsideViewport(page, parts(page));
  await expectFocusVisible(page);
  await expectAsDrawn(page);
  await page.keyboard.type(CURRENT);
  await page.keyboard.press('Tab');
  await expect(digitOne(page)).toBeFocused();
  await page.keyboard.type(CODE);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Your authenticator was replaced' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeFocused();
  await expectInsideViewport(page, parts(page));
  await expectFocusVisible(page);
  expect([...new Set(state.asked)].sort()).toEqual([REDEEM, '/v1/auth/sign-in'].sort());
  expect(seen.origins()).toEqual([new URL(page.url()).origin]);
  await expectNothingKept(seen, [CURRENT, CODE, KEY, 'ticket-1', TOKEN]);
});

test('says what to fix after a wrong code and a common password', async ({ page, context }) => {
  const state = await deployment(context, 'password_reset');
  state.finishing = ['code', 'common'];
  await recover(page);
  await expect(digitOne(page)).toBeFocused();
  await page.keyboard.type('000000');
  await page.keyboard.press('Tab');
  await page.keyboard.type(PASSWORD);
  await page.keyboard.press('Tab');
  await page.keyboard.type(PASSWORD);
  await page.keyboard.press('Enter');
  await expect(page.getByText('That code is not correct. Enter the newest code from your authenticator.')).toBeVisible();
  await expect(digitOne(page)).toBeFocused();
  await expect(digitOne(page)).toHaveValue('');
  await expectInsideViewport(page, parts(page));
  await expectFocusVisible(page);
  await page.keyboard.type('111111');
  await page.keyboard.press('Enter');
  await expect(page.getByText('This password is too common. Choose another one.')).toBeVisible();
  await expect(page.getByLabel('New password', { exact: true })).toBeFocused();
  await expectInsideViewport(page, parts(page));
  await expectFocusVisible(page);
});

test('says a wrong current password under its field and gives a new key after a setup that timed out', async ({ page, context }) => {
  const state = await deployment(context, 'mfa_reset');
  state.finishing = ['password', 'lapsed'];
  await recover(page);
  await expect(page.getByLabel('Current password')).toBeFocused();
  await page.keyboard.type(CURRENT);
  await page.keyboard.press('Tab');
  await expect(digitOne(page)).toBeFocused();
  await page.keyboard.type('000000');
  await page.keyboard.press('Enter');
  await expect(page.getByText('The current password is not correct.')).toBeVisible();
  await expect(page.getByLabel('Current password')).toBeFocused();
  await expectInsideViewport(page, parts(page));
  await expectFocusVisible(page);
  await page.keyboard.press('Tab');
  await expect(digitOne(page)).toBeFocused();
  await page.keyboard.type('111111');
  await page.keyboard.press('Enter');
  await expect(page.getByText('This setup timed out.')).toBeVisible();
  await expect(page.locator('.invite-key')).toHaveText(NEXT_KEY.replace(/(.{4})(?=.)/g, '$1 '));
  await expect(page.getByLabel('Current password')).toHaveValue(CURRENT);
  await expect(digitOne(page)).toBeFocused();
  await expectInsideViewport(page, parts(page));
  await expectFocusVisible(page);
});

test('reads the proof again where the reset is refused for it, and sends the same once more', async ({ page, context }) => {
  const state = await deployment(context, 'password_reset');
  state.finishing = ['proof'];
  await recover(page);
  await expect(digitOne(page)).toBeFocused();
  await page.keyboard.type('123456');
  await page.getByLabel('New password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Repeat new password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Reset password' }).click();
  await expect(page.getByRole('heading', { name: 'Your password was reset' })).toBeVisible();
  expect(state.asked.filter((path) => path === '/v1/auth/sign-in')).toHaveLength(2);
});

test('shows only that the link is over, or how to go on, and offers another try when it cannot be opened', async ({ page, context }) => {
  const state = await deployment(context, 'password_reset');
  state.opening = ['down', 'proof'];
  await recover(page);
  await expect(page.getByRole('alert').filter({ hasText: UNAVAILABLE })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Account recovery' })).toBeVisible();
  await expectInsideViewport(page, parts(page));
  await tabTo(page, page.getByRole('button', { name: 'Try again' }));
  await expectFocusVisible(page);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Reset password' })).toBeVisible();

  await page.reload();
  await expect(page.getByText('Open your link again to continue.')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Account recovery' })).toBeVisible();
  await expect(page.locator('form')).toHaveCount(0);
  await expectInsideViewport(page, parts(page));

  state.opening = ['dead'];
  await page.goto('about:blank');
  await recover(page);
  await expect(page.getByRole('alert').filter({ hasText: DEAD })).toBeVisible();
  await expect(page.locator('form')).toHaveCount(0);
  await expectInsideViewport(page, parts(page));

  const before = state.asked.length;
  await page.goto('about:blank');
  await page.goto('/recover#t=short');
  await expect(page.getByRole('alert').filter({ hasText: DEAD })).toBeVisible();
  expect(state.asked.length).toBe(before);
});

test('takes an invite link as over on the recovery page, and a recovery link as over on the invite page', async ({ page, context }) => {
  const state = await deployment(context, 'invite');
  await recover(page);
  await expect(page.getByRole('alert').filter({ hasText: DEAD })).toBeVisible();

  state.purpose = 'password_reset';
  await page.goto(`/invite#t=${TOKEN}`);
  await expect(page.getByRole('alert').filter({ hasText: 'This invite has expired or was already used.' })).toBeVisible();
  await expect(page.locator('form')).toHaveCount(0);
});
