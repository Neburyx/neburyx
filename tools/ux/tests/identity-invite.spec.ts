import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { expectFocusVisible } from './support/controls.ts';
import { APPROXIMATE, boxOf, expectBox, expectInsideViewport } from './support/regions.ts';

const TOKEN = 'synthetic-invite-token-'.padEnd(43, 'x');
const PASSWORD = 'synthetic passphrase for tests';
const KEY = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const NEXT_KEY = 'KRUGS4ZANFXW2YLTKRUGS4ZANFXW2YLT';
const REDEEM = '/v1/auth/local/links/redeem';
const DEAD = 'This invite has expired or was already used. Ask your administrator for a new invite.';
const UNAVAILABLE = 'Sign-in is unavailable right now. Try again shortly.';

interface Deployment {
  /** What the next calls are refused with; the rest succeed. */
  opening: Array<'dead' | 'down' | 'proof'>;
  finishing: Array<'dead' | 'code' | 'lapsed' | 'common' | 'proof'>;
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
  'enrolment-expired': 'This setup timed out. Scan the new code, then enter the newest code from your authenticator.',
  'password-too-common': 'This password is too common. Choose another one.',
} as const;

const refusal = (code: keyof typeof REFUSALS, reason?: keyof typeof REASONS) => ({ status: REFUSALS[code][0], contentType: 'application/json', body: JSON.stringify({ error: { code, message: reason === undefined ? REFUSALS[code][1] : REASONS[reason], retryable: false, traceId: 'ux', ...(reason === undefined ? {} : { details: { reason } }) } }) });

/** Stands for a deployment that has issued one invite, over the support server. */
async function deployment(context: BrowserContext): Promise<Deployment> {
  const state: Deployment = { opening: [], finishing: [], asked: [] };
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
    if (sent.code === undefined) {
      const refused = state.opening.shift();
      if (refused === 'dead') return route.fulfill(refusal('NOT_FOUND'));
      if (refused === 'down') return route.fulfill({ status: 502, body: '' });
      if (refused === 'proof') return route.fulfill(refusal('ACCESS_DENIED'));
      const key = openings++ === 0 ? KEY : NEXT_KEY;
      return route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ purpose: 'invite', role: 'investigator', expiresAt: '2027-01-02T03:04:05.000Z', authenticator: { key, uri: `otpauth://totp/Neburyx:ada.reed?secret=${key}&issuer=Neburyx` }, ticket: `ticket-${openings}` }),
      });
    }
    const refused = state.finishing.shift();
    if (refused === 'dead') return route.fulfill(refusal('NOT_FOUND'));
    if (refused === 'code') return route.fulfill(refusal('INVALID_REQUEST', 'code-not-correct'));
    if (refused === 'lapsed') return route.fulfill(refusal('INVALID_REQUEST', 'enrolment-expired'));
    if (refused === 'proof') return route.fulfill(refusal('ACCESS_DENIED'));
    if (refused === 'common') return route.fulfill(refusal('INVALID_REQUEST', 'password-too-common'));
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
  };
}

const invite = (page: Page) => page.goto(`/invite#t=${TOKEN}`);
const finish = (page: Page) => page.getByRole('button', { name: 'Finish' });

/** Both passwords and the code, by the keyboard alone, from the first field. */
async function fill(page: Page, code: string): Promise<void> {
  await expect(page.getByLabel('Password', { exact: true })).toBeFocused();
  await page.keyboard.type(PASSWORD);
  await page.keyboard.press('Tab');
  await page.keyboard.type(PASSWORD);
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Digit 1 of 6')).toBeFocused();
  await page.keyboard.type(code);
}

const parts = (page: Page) => ({ panel: page.locator('.auth-panel'), statement: page.locator('.auth-statement') });

/** Walks on with Tab until the focus is there. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let step = 0; step < 20; step += 1) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error('NOT_REACHED_BY_TAB');
}

/** The panel of the joining form and its badge are where the frames of this window's size draw them. */
async function expectAsDrawn(page: Page): Promise<void> {
  const tall = page.viewportSize()?.height === 900;
  const panel = tall ? { x: 796, y: 152, width: 520 } : { x: 679, y: 39, width: 520 };
  await expectBox('panel', page.locator('.auth-panel'), panel);
  const heading = await boxOf(page.getByRole('heading', { level: 1 }));
  await expectBox('badge', page.getByText('Synthetic data'), { x: panel.x, y: heading.y + heading.height + 8 });
}

test('joins from the link with the keyboard, asking for two things and keeping no secret', async ({ page, context }) => {
  const state = await deployment(context);
  const seen = listenTo(page);
  await invite(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Join Example Bank (synthetic)' })).toBeVisible();
  await expect(page).toHaveURL(/\/invite$/);
  await expect(page.getByRole('img', { name: 'QR code of the authenticator key' })).toBeVisible();
  await expectInsideViewport(page, parts(page));
  await expectFocusVisible(page);
  await expectAsDrawn(page);
  await fill(page, '123456');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Your account is ready' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeFocused();
  await expectInsideViewport(page, parts(page));
  await expectFocusVisible(page);
  // this state's frame has its panel in the middle
  const ready = await boxOf(page.locator('.auth-panel'));
  expect(Math.abs(ready.y + ready.height / 2 - (page.viewportSize()?.height ?? 0) / 2)).toBeLessThanOrEqual(APPROXIMATE);
  expect([...new Set(state.asked)].sort()).toEqual([REDEEM, '/v1/auth/sign-in'].sort());
  // the address that was opened, before the token was taken out of it, is the only place the token was
  for (const secret of [PASSWORD, KEY, 'ticket-1', TOKEN]) expect(`${await seen.kept()}${seen.said()}`).not.toContain(secret);
  for (const secret of [PASSWORD, KEY, 'ticket-1', TOKEN]) expect(seen.addresses()).not.toContain(secret);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});

test('says what to fix after a wrong code and a common password, and gives a new key after a setup that timed out', async ({ page, context }) => {
  const state = await deployment(context);
  state.finishing = ['code', 'common', 'lapsed'];
  await invite(page);
  await fill(page, '000000');
  await page.keyboard.press('Enter');
  await expect(page.getByText('That code is not correct. Enter the newest code from your authenticator.')).toBeVisible();
  await expect(page.getByLabel('Digit 1 of 6')).toBeFocused();
  await expect(page.getByLabel('Digit 1 of 6')).toHaveValue('');
  await expectInsideViewport(page, parts(page));
  await expectFocusVisible(page);
  await page.keyboard.type('111111');
  await page.keyboard.press('Enter');
  await expect(page.getByText('This password is too common. Choose another one.')).toBeVisible();
  await expect(page.getByLabel('Password', { exact: true })).toBeFocused();
  await expectInsideViewport(page, parts(page));
  await expectFocusVisible(page);
  await tabTo(page, page.getByLabel('Digit 1 of 6'));
  await page.keyboard.type('222222');
  await page.keyboard.press('Enter');
  await expect(page.getByText('This setup timed out.')).toBeVisible();
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue(PASSWORD);
  await expect(page.getByLabel('Digit 1 of 6')).toBeFocused();
  await expectInsideViewport(page, parts(page));
  await expectFocusVisible(page);
  // with the notice the form still fits the taller window, so the space above it gave way
  if (page.viewportSize()?.height === 900) expect(await page.evaluate(() => document.documentElement.scrollHeight - document.documentElement.clientHeight)).toBe(0);
});

test('shows only that the invite is over, or how to go on, and offers another try when it cannot be opened', async ({ page, context }) => {
  const state = await deployment(context);
  state.opening = ['down', 'proof'];
  await invite(page);
  await expect(page.getByRole('alert').filter({ hasText: UNAVAILABLE })).toBeVisible();
  await expect(page.getByLabel('Password', { exact: true })).toHaveCount(0);
  await expectInsideViewport(page, parts(page));
  await tabTo(page, page.getByRole('button', { name: 'Try again' }));
  await expectFocusVisible(page);
  await page.keyboard.press('Enter');
  await expect(finish(page)).toBeVisible();

  await page.reload();
  await expect(page.getByText('Open your invite link again to continue.')).toBeVisible();
  await invite(page);
  await expect(finish(page)).toBeVisible();

  state.finishing = ['dead'];
  await fill(page, '123456');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: DEAD })).toBeVisible();
  await expect(page.getByLabel('Password', { exact: true })).toHaveCount(0);
  await expectInsideViewport(page, parts(page));

  const before = state.asked.length;
  await page.goto('/invite#t=short');
  await expect(page.getByRole('alert').filter({ hasText: DEAD })).toBeVisible();
  expect(state.asked.length).toBe(before);
});

test('keeps what was typed where a new setup cannot be read, and takes a truncated, overlong or unknown link as over', async ({ page, context }) => {
  const state = await deployment(context);
  state.finishing = ['lapsed'];
  await invite(page);
  await expect(finish(page)).toBeVisible();
  state.opening = ['down'];
  await fill(page, '123456');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: UNAVAILABLE })).toBeVisible();
  await expect(finish(page)).toBeDisabled();
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue(PASSWORD);
  await expectInsideViewport(page, parts(page));
  await expectFocusVisible(page);
  await tabTo(page, page.getByRole('button', { name: 'Try again' }));
  await page.keyboard.press('Enter');
  await expect(page.getByText('This setup timed out.')).toBeVisible();
  await expect(finish(page)).toBeEnabled();

  for (const altered of [TOKEN.slice(1), `${TOKEN}x`]) {
    await page.goto('about:blank');
    const before = state.asked.length;
    await page.goto(`/invite#t=${altered}`);
    await expect(page.getByRole('alert').filter({ hasText: DEAD })).toBeVisible();
    expect(state.asked.length).toBe(before);
  }

  state.opening = ['dead'];
  await page.goto('about:blank');
  await invite(page);
  await expect(page.getByRole('alert').filter({ hasText: DEAD })).toBeVisible();
});

test('reads the proof again where Finish refuses it, and gives a new key with the passwords kept', async ({ page, context }) => {
  const state = await deployment(context);
  state.finishing = ['proof'];
  await invite(page);
  await fill(page, '123456');
  await page.keyboard.press('Enter');
  await expect(page.getByText('This setup timed out.')).toBeVisible();
  await expect(page.locator('.invite-key')).toHaveText(NEXT_KEY.replace(/(.{4})(?=.)/g, '$1 '));
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue(PASSWORD);
  await expect(page.getByLabel('Digit 1 of 6')).toBeFocused();
  expect(state.asked.filter((path) => path === '/v1/auth/sign-in')).toHaveLength(2);
});

test('can be scrolled to every part in a window shorter and narrower than the form', async ({ page, context }) => {
  await deployment(context);
  await page.setViewportSize({ width: 400, height: 500 });
  await invite(page);
  await expect(finish(page)).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  // the panel is narrower than drawn, and only the gutter is above it
  await expectInsideViewport(page, { heading: page.getByRole('heading', { level: 1 }), badge: page.getByText('Synthetic data') });
  await expectBox('panel', page.locator('.auth-panel'), { x: 24, y: 24, width: 352 });
  await expect(page.getByRole('heading', { level: 1 })).toBeInViewport();
  await expect(page.getByText('Synthetic data')).toBeInViewport();
  await finish(page).scrollIntoViewIfNeeded();
  await expect(finish(page)).toBeInViewport();
});
