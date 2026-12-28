import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { localMfaRequestSchema, meResponseSchema } from '@neburyx/contracts';
import { readUnderAccess, withAccess } from './support/access.ts';
import { expectFocusVisible } from './support/controls.ts';
import { expectInsideViewport } from './support/regions.ts';
import { canvasOf, grabbablePoint, openWithDraft, tabTo } from './support/workspace.ts';

const PERSON = { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Emergency administrator', role: 'administrator', localAccount: true };
const NAME = 'emergency.admin';
const PASSWORD = 'synthetic passphrase for tests';
const CHALLENGE = 'q'.repeat(43);
const FAILED = 'Sign-in failed. Check your details and try again.';
const UNAVAILABLE = 'Sign-in is unavailable right now. Try again shortly.';
const FEW_SECONDS = 'Too many attempts. Try again in a few seconds.';
const IDS = ['AC-1', 'AC-2', 'AC-3'];

interface Deployment {
  signedIn: boolean;
  /** The next password step is answered once with this, and the next code step likewise. */
  refuse: { login?: 'throttled' | 'busy' | 'denied'; mfa?: 'throttled' | 'denied' };
  /** How many password steps were refused as outside the allowed addresses, and kept so until set to 0. */
  alwaysDenied: boolean;
  /** The paths under `/v1` that were asked for. */
  readonly asked: string[];
}

// a trace, a video or a picture of a failed step would keep what was typed and sent
test.use({ trace: 'off', video: 'off', screenshot: 'off' });

const refusal = (code: string, message: string, more: object = {}) => JSON.stringify({ error: { code, message, retryable: false, traceId: 'ux', ...more } });

/** Stands for a deployment where people sign in at a provider and the emergency account has a password of its own, over the support server. */
async function deployment(context: BrowserContext, mode: 'sso' | 'user_based' = 'sso'): Promise<Deployment> {
  const state: Deployment = { signedIn: false, refuse: {}, alwaysDenied: false, asked: [] };
  context.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith('/v1/')) state.asked.push(pathname);
  });
  await readUnderAccess(context);
  // the routes registered later are asked first; whatever they leave is refused without a session
  await context.route((url) => url.pathname.startsWith('/v1/'), (route) => (state.signedIn ? route.fallback() : route.fulfill({ status: 401, contentType: 'application/json', body: refusal('UNAUTHENTICATED', 'Sign in to continue.') })));
  await context.route((url) => !url.pathname.startsWith('/v1/'), async (route) => {
    if (route.request().resourceType() !== 'document') return route.fallback();
    const response = await route.fetch();
    return route.fulfill({ response, body: (await response.text()).replace('</head>', `<meta name="neburyx-identity" content="${mode}" /></head>`) });
  });
  await context.route((url) => url.pathname === '/v1/me', async (route) => {
    if (!state.signedIn) return route.fulfill({ status: 401, contentType: 'application/json', body: refusal('UNAUTHENTICATED', 'Sign in to continue.') });
    const response = await route.fetch();
    const body = meResponseSchema.parse(await response.json());
    return route.fulfill({ headers: { 'content-type': 'application/json', 'x-neburyx-proof': 'session' }, body: JSON.stringify({ ...body, principal: PERSON, edition: 'enterprise', identityMode: mode, sources: withAccess(body.sources) }) });
  });
  await context.route((url) => url.pathname === '/v1/auth/sign-in', (route) =>
    route.fulfill({ headers: { 'content-type': 'application/json', 'x-neburyx-proof': 'before' }, body: JSON.stringify({ identityMode: mode, organization: 'Example Bank (synthetic)', syntheticData: true }) }),
  );
  await context.route((url) => url.pathname === '/v1/auth/local/login', (route) => {
    const { login } = state.refuse;
    if (state.alwaysDenied || login === 'denied') {
      if (login === 'denied') state.refuse.login = undefined;
      return route.fulfill({ status: 403, contentType: 'application/json', body: refusal('ACCESS_DENIED', 'You do not have access to this.') });
    }
    state.refuse.login = undefined;
    if (login === 'throttled') return route.fulfill({ status: 429, contentType: 'application/json', body: refusal('RATE_LIMITED', 'Too many requests. Try again shortly.', { retryable: true, details: { retryAfterMs: 10_000 } }) });
    if (login === 'busy') return route.fulfill({ status: 429, contentType: 'application/json', body: refusal('RATE_LIMITED', 'The server is busy. Try again shortly.', { retryable: true, details: { reason: 'busy', retryAfterMs: 5000 } }) });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ challenge: CHALLENGE }) });
  });
  await context.route((url) => url.pathname === '/v1/auth/local/mfa', (route) => {
    const { mfa } = state.refuse;
    state.refuse.mfa = undefined;
    if (mfa === 'throttled') return route.fulfill({ status: 429, contentType: 'application/json', body: refusal('RATE_LIMITED', 'Too many requests. Try again shortly.', { retryable: true, details: { retryAfterMs: 10_000 } }) });
    if (mfa === 'denied') return route.fulfill({ status: 403, contentType: 'application/json', body: refusal('ACCESS_DENIED', 'You do not have access to this.') });
    const { code } = localMfaRequestSchema.parse(route.request().postDataJSON());
    if (code !== '123456') return route.fulfill({ status: 400, contentType: 'application/json', body: refusal('INVALID_REQUEST', FAILED, { details: { reason: 'sign-in-failed' } }) });
    state.signedIn = true;
    return route.fulfill({ status: 204 });
  });
  await context.route((url) => url.pathname === '/v1/auth/logout', (route) => {
    state.signedIn = false;
    return route.fulfill({ status: 204 });
  });
  return state;
}

const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });
const kept = (page: Page) => page.evaluate(() => JSON.stringify([window.localStorage, window.sessionStorage, window.history.state, window.location.href]));
const providerPaths = (state: Deployment) => state.asked.filter((path) => path.startsWith('/v1/auth/oidc/'));

/** The name and the password by keyboard, over whatever the fields hold, and Enter on Continue. */
async function passwordStep(page: Page): Promise<void> {
  await page.getByLabel('Sign-in name').focus();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type(NAME);
  await page.keyboard.press('Tab');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type(PASSWORD);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Continue' })).toBeFocused();
  await page.keyboard.press('Enter');
}

async function openMenu(page: Page): Promise<void> {
  await page.getByRole('button', { name: /Emergency administrator/ }).first().focus();
  await page.keyboard.press('Enter');
}

async function codeStep(page: Page, code = '123456'): Promise<void> {
  await expect(page.getByLabel('Digit 1 of 6')).toBeFocused();
  await page.keyboard.type(code);
  await page.keyboard.press('Enter');
}

test('draws frame 44 at its address, with its warning and no way to single sign-on, and nothing of what is typed stays in the browser', async ({ page, context }) => {
  const state = await deployment(context);
  await page.goto('/signin/local');
  await expect(heading(page, 'Emergency sign-in')).toBeVisible();
  await expect(page.getByText('For the emergency administrator only. Use it when single sign-on is unavailable.')).toBeVisible();
  await expect(page.getByText('Every sign-in here is recorded in the audit log and shown to administrators.')).toBeVisible();
  await expect(page.getByText('Step 1 of 2. A one-time code follows.')).toBeVisible();
  await expect(page.getByRole('button', { name: /single sign-on/i })).toHaveCount(0);
  await expect(page.getByText(/managed by your organization/)).toHaveCount(0);
  await expectInsideViewport(page, { card: page.locator('.auth-plain-card') });
  await page.getByLabel('Sign-in name').focus();
  await expectFocusVisible(page);
  const before = await kept(page);
  await page.keyboard.type(NAME);
  await page.keyboard.press('Tab');
  await page.keyboard.type(PASSWORD);
  expect(await kept(page)).toBe(before);
  expect(state.asked.filter((path) => path.startsWith('/v1/auth/local/'))).toEqual([]);
});

test('is reached by no link: the sign-in page with single sign-on offers none to it', async ({ page, context }) => {
  await deployment(context);
  await page.goto('/signin');
  await expect(page.getByRole('button', { name: 'Continue with single sign-on' })).toBeVisible();
  await expect(page.locator('a[href*="signin/local"]')).toHaveCount(0);
  expect(await page.content()).not.toContain('signin/local');
});

test('is no page where people have a password of their own: sign-in shows in its place', async ({ page, context }) => {
  const state = await deployment(context, 'user_based');
  await page.goto('/signin/local');
  await expect(heading(page, 'Sign in')).toBeVisible();
  await expect(page).toHaveURL(/\/signin$/);
  expect(state.asked.filter((path) => path.startsWith('/v1/auth/local/'))).toEqual([]);
});

test('goes to the code step of frame 44a, which keeps its title and warning, and back', async ({ page, context }) => {
  await deployment(context);
  await page.goto('/signin/local');
  await passwordStep(page);
  await expect(page.getByLabel('Digit 1 of 6')).toBeFocused();
  await expect(heading(page, 'Emergency sign-in')).toBeVisible();
  await expect(page.getByText('Every sign-in here is recorded in the audit log and shown to administrators.')).toBeVisible();
  await expect(page.getByText('Step 2 of 2. Open your authenticator app and type the 6-digit code.')).toBeVisible();
  await expectInsideViewport(page, { card: page.locator('.auth-plain-card') });
  await expectFocusVisible(page);
  await tabTo(page, page.getByRole('button', { name: 'Back to the sign-in name and password' }));
  await expectFocusVisible(page);
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Sign-in name')).toBeFocused();
});

test('signs in with a code, opens the application, and the menu offers Account and Sign out', async ({ page, context }) => {
  const state = await deployment(context);
  await page.goto('/signin/local');
  await passwordStep(page);
  await codeStep(page);
  await expect(page).toHaveURL(/\/$/);
  await openMenu(page);
  await expect(page.getByRole('menuitem')).toHaveText(['Account', 'Sign out']);
  await expectInsideViewport(page, { menu: page.locator('.identity-menu') });
  await expectFocusVisible(page);
  expect(providerPaths(state)).toEqual([]);
});

test('signs out to its own page and never asks the identity provider, which may be down', async ({ page, context }) => {
  const state = await deployment(context);
  await page.goto('/signin/local');
  await passwordStep(page);
  await codeStep(page);
  await openMenu(page);
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Sign out' })).toBeFocused();
  await expectFocusVisible(page);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/signin\/local$/);
  await expect(heading(page, 'Emergency sign-in')).toBeVisible();
  await expectInsideViewport(page, { card: page.locator('.auth-plain-card') });
  await expectFocusVisible(page);
  expect(providerPaths(state)).toEqual([]);
});

test('tells another tab of the browser, which goes to the same page', async ({ page, context }) => {
  const state = await deployment(context);
  await page.goto('/signin/local');
  await passwordStep(page);
  await codeStep(page);
  await expect(page).toHaveURL(/\/$/);
  const other = await context.newPage();
  await other.goto('/');
  await expect(other.getByRole('button', { name: /Emergency administrator/ }).first()).toBeVisible();
  await page.getByRole('button', { name: /Emergency administrator/ }).first().click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(other).toHaveURL(/\/signin\/local$/);
  expect(providerPaths(state)).toEqual([]);
});

test('says that a session revoked during work has ended, at its own page, with no call to the identity provider', async ({ page, context }) => {
  const state = await deployment(context);
  state.signedIn = true;
  await openWithDraft(page, IDS, (index) => ({ x: index * 100, y: index * 50 }));
  await page.reload();
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', String(IDS.length));
  const node = await grabbablePoint(page);
  const from = page.url();
  page.on('dialog', (dialog) => void dialog.accept());
  state.signedIn = false;
  await page.mouse.move(node.x, node.y);
  await page.mouse.down();
  await page.mouse.move(node.x + 60, node.y + 40, { steps: 5 });
  await page.mouse.up();
  await expect(page).toHaveURL(/\/signin\/local$/);
  await expect(page.getByText('Your session ended.')).toBeVisible();
  await expect(page.getByText('Sign in again to continue.')).toBeVisible();
  await expect(heading(page, 'Emergency sign-in')).toBeVisible();
  await expectInsideViewport(page, { card: page.locator('.auth-plain-card') });
  await expectFocusVisible(page);
  // signing in again opens the work that was open
  await passwordStep(page);
  await codeStep(page);
  await expect(page).toHaveURL(from);
  expect(providerPaths(state)).toEqual([]);
});

test('says that sign-in failed, for a wrong code and for an address it does not allow, and starts again at the password step', async ({ page, context }) => {
  const state = await deployment(context);
  await page.goto('/signin/local');
  await passwordStep(page);
  await codeStep(page, '000000');
  await expect(page.getByRole('alert').filter({ hasText: FAILED })).toBeVisible();
  await expect(page.getByLabel('Sign-in name')).toHaveValue('');
  state.alwaysDenied = true;
  await passwordStep(page);
  await expect(page.getByRole('alert').filter({ hasText: FAILED })).toBeVisible();
  await expect(page.getByLabel('Sign-in name')).toHaveValue('');
  await expect(page.getByLabel('Password')).toHaveValue('');
  await expectInsideViewport(page, { card: page.locator('.auth-plain-card') });
  await expectFocusVisible(page);
});

test('asks to wait a few seconds between the password and Continue at the password step, clearing the password and keeping the name (frame 44c)', async ({ page, context }) => {
  const state = await deployment(context);
  await page.goto('/signin/local');
  state.refuse.login = 'throttled';
  await passwordStep(page);
  const line = page.getByRole('alert').filter({ hasText: FEW_SECONDS });
  await expect(line).toBeVisible();
  await expect(page.getByLabel('Password')).toHaveValue('');
  await expect(page.getByLabel('Sign-in name')).toHaveValue(NAME);
  const box = async (locator: ReturnType<Page['locator']>) => {
    const found = await locator.boundingBox();
    if (found === null) throw new Error('not on the page');
    return found;
  };
  const [password, notice, continueButton] = await Promise.all([box(page.getByLabel('Password')), box(line), box(page.getByRole('button', { name: 'Continue' }))]);
  expect(notice.y).toBeGreaterThan(password.y + password.height);
  expect(continueButton.y).toBeGreaterThan(notice.y + notice.height);
  await expectInsideViewport(page, { card: page.locator('.auth-plain-card') });
  await expectFocusVisible(page);
});

test('asks to wait a few seconds under the code at the code step, which stays, with the code cleared (frame 44b)', async ({ page, context }) => {
  const state = await deployment(context);
  await page.goto('/signin/local');
  await passwordStep(page);
  state.refuse.mfa = 'throttled';
  await codeStep(page);
  await expect(page.getByRole('alert').filter({ hasText: FEW_SECONDS })).toBeVisible();
  await expect(page.getByLabel('Digit 1 of 6')).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await expectInsideViewport(page, { card: page.locator('.auth-plain-card') });
  await expectFocusVisible(page);
});

test('says that sign-in is unavailable when the server is busy', async ({ page, context }) => {
  const state = await deployment(context);
  await page.goto('/signin/local');
  state.refuse.login = 'busy';
  await passwordStep(page);
  await expect(page.getByRole('alert').filter({ hasText: UNAVAILABLE })).toBeVisible();
  await expectInsideViewport(page, { card: page.locator('.auth-plain-card') });
  await expectFocusVisible(page);
});
