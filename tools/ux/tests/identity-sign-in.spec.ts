import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';
import { localMfaRequestSchema, meResponseSchema } from '@neburyx/contracts';
import { withAccess } from './support/access.ts';
import { expectFocusVisible } from './support/controls.ts';
import { expectInsideViewport } from './support/regions.ts';

const PERSON = { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Avery Quinn', role: 'administrator' };
const NAME = 'avery.quinn';
const PASSWORD = 'synthetic passphrase for tests';
const CHALLENGE = 'q'.repeat(43);
const FAILED = 'Sign-in failed. Check your details and try again.';
const UNAVAILABLE = 'Sign-in is unavailable right now. Try again shortly.';

interface Deployment {
  signedIn: boolean;
  down: boolean;
  /** The next step whose proof is refused, once. */
  lapsed: 'login' | 'mfa' | undefined;
  /** The limit the next password step is refused by, once: one on the name or the address, or the one on everyone. */
  limited: 'name' | 'everyone' | undefined;
  /** The paths under `/v1` that were asked for. */
  readonly asked: string[];
}

// a trace, a video or a picture of a failed step would keep what was typed and sent
test.use({ trace: 'off', video: 'off', screenshot: 'off' });

const refusal = (code: string, message: string, more: object = {}) => JSON.stringify({ error: { code, message, retryable: false, traceId: 'ux', ...more } });

/** Stands for a deployment where people sign in with a name, a password and a code, over the support server. */
async function deployment(context: BrowserContext): Promise<Deployment> {
  const state: Deployment = { signedIn: false, down: false, lapsed: undefined, limited: undefined, asked: [] };
  const lapsed = (route: Route) => {
    state.lapsed = undefined;
    return route.fulfill({ status: 403, contentType: 'application/json', body: refusal('ACCESS_DENIED', 'You do not have access to this.') });
  };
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
  await context.route((url) => url.pathname === '/v1/me', async (route) => {
    if (!state.signedIn) return route.fulfill({ status: 401, contentType: 'application/json', body: refusal('UNAUTHENTICATED', 'Sign in to continue.') });
    const response = await route.fetch();
    const body = meResponseSchema.parse(await response.json());
    return route.fulfill({ headers: { 'content-type': 'application/json', 'x-neburyx-proof': 'session' }, body: JSON.stringify({ ...body, principal: PERSON, edition: 'enterprise', identityMode: 'user_based', sources: withAccess(body.sources) }) });
  });
  await context.route((url) => url.pathname === '/v1/auth/sign-in', (route) => route.fulfill({ headers: { 'content-type': 'application/json', 'x-neburyx-proof': 'before' }, body: JSON.stringify({ identityMode: 'user_based', organization: 'Example Bank (synthetic)', syntheticData: true }) }));
  await context.route((url) => url.pathname === '/v1/auth/local/login', (route) => {
    if (state.down) return route.fulfill({ status: 502, body: '' });
    if (state.lapsed === 'login') return lapsed(route);
    const { limited } = state;
    state.limited = undefined;
    if (limited === 'name') return route.fulfill({ status: 429, contentType: 'application/json', body: refusal('RATE_LIMITED', 'Too many requests. Try again shortly.', { retryable: true, details: { retryAfterMs: 30_000 } }) });
    if (limited === 'everyone') return route.fulfill({ status: 429, contentType: 'application/json', body: refusal('RATE_LIMITED', 'The server is busy. Try again shortly.', { retryable: true, details: { reason: 'busy', retryAfterMs: 30_000 } }) });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ challenge: CHALLENGE }) });
  });
  await context.route((url) => url.pathname === '/v1/auth/local/mfa', (route) => {
    if (state.down) return route.fulfill({ status: 502, body: '' });
    if (state.lapsed === 'mfa') return lapsed(route);
    const { code } = localMfaRequestSchema.parse(route.request().postDataJSON());
    if (code !== '123456') return route.fulfill({ status: 400, contentType: 'application/json', body: refusal('INVALID_REQUEST', FAILED, { details: { reason: 'sign-in-failed' } }) });
    state.signedIn = true;
    return route.fulfill({ status: 204 });
  });
  return state;
}

const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });
const kept = (page: Page) => page.evaluate(() => JSON.stringify([window.localStorage, window.sessionStorage, window.history.state, window.location.href]));

async function passwordStep(page: Page): Promise<void> {
  await expect(page.getByLabel('Sign-in name')).toBeFocused();
  await page.keyboard.type(NAME);
  await page.keyboard.press('Tab');
  await page.keyboard.type(PASSWORD);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Continue' })).toBeFocused();
  await page.keyboard.press('Enter');
}

async function typeCode(page: Page, code: string): Promise<void> {
  await expect(page.getByLabel('Digit 1 of 6')).toBeFocused();
  await page.keyboard.type(code);
  await page.keyboard.press('Enter');
}

/** Everything a page shows of itself to a script, to the console and to the network's address. */
function listenTo(page: Page): () => Promise<string> {
  const said: string[] = [];
  page.on('console', (message) => said.push(message.text()));
  page.on('pageerror', (error) => said.push(error.message));
  page.on('request', (request) => said.push(request.url()));
  return async () => `${await kept(page)}${said.join()}`;
}

test('signs in with the keyboard and opens the address that was asked for, keeping no secret', async ({ page, context }) => {
  const state = await deployment(context);
  const seen = listenTo(page);
  await page.goto('/sources');
  await expect(heading(page, 'Sign in')).toBeVisible();
  await expect(page).toHaveURL(/\/signin$/);
  await expect(page.getByText('Example Bank (synthetic)')).toBeVisible();
  expect(state.asked.filter((path) => path !== '/v1/me' && path !== '/v1/auth/sign-in')).toEqual([]);
  await expectInsideViewport(page, { panel: page.locator('.auth-panel'), statement: page.locator('.auth-statement') });
  await passwordStep(page);
  await expect(heading(page, 'Enter your code')).toBeVisible();
  await expect(page.getByLabel('Digit 1 of 6')).toBeFocused();
  await expectFocusVisible(page);
  await expectInsideViewport(page, { panel: page.locator('.auth-panel'), statement: page.locator('.auth-statement') });
  for (const secret of [PASSWORD, CHALLENGE]) expect(await seen()).not.toContain(secret);
  await typeCode(page, '123456');
  await expect(page).toHaveURL(/\/sources$/);
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  for (const secret of [PASSWORD, CHALLENGE, '123456']) expect(await seen()).not.toContain(secret);
});

test('returns to the password step with one message after a wrong code, and says when sign-in is unavailable', async ({ page, context }) => {
  const state = await deployment(context);
  const seen = listenTo(page);
  await page.goto('/signin');
  await passwordStep(page);
  await typeCode(page, '000000');
  await expect(page.getByRole('alert')).toHaveText(FAILED);
  await expect(page.getByLabel('Sign-in name')).toHaveValue('');
  await expect(page.getByLabel('Password')).toHaveValue('');
  await expectInsideViewport(page, { panel: page.locator('.auth-panel'), statement: page.locator('.auth-statement') });
  await expectFocusVisible(page);
  state.down = true;
  await passwordStep(page);
  await expect(page.getByRole('alert')).toHaveText(UNAVAILABLE);
  for (const secret of [PASSWORD, CHALLENGE, '000000']) expect(await seen()).not.toContain(secret);
});

test('says to wait after a limit on the name, that sign-in is unavailable after the limit on everyone, and neither for a wrong code', async ({ page, context }) => {
  const state = await deployment(context);
  await page.goto('/signin');
  state.limited = 'name';
  await passwordStep(page);
  await expect(page.getByRole('alert')).toHaveText('Too many attempts. Try again in a minute.');
  await expect(page.getByLabel('Sign-in name')).not.toHaveValue('');
  await expect(page.getByLabel('Password')).toHaveValue('');
  await expectInsideViewport(page, { panel: page.locator('.auth-panel'), statement: page.locator('.auth-statement') });
  await expectFocusVisible(page);
  // the name stayed, so only the password is typed again
  const again = async (): Promise<void> => {
    const password = page.getByLabel('Password');
    for (let step = 0; step < 10 && !(await password.evaluate((element) => element === document.activeElement)); step += 1) await page.keyboard.press('Tab');
    await expect(password).toBeFocused();
    await page.keyboard.type(PASSWORD);
    await page.keyboard.press('Enter');
  };
  state.limited = 'everyone';
  await again();
  await expect(page.getByRole('alert')).toHaveText(UNAVAILABLE);
  // a locked account answers like any wrong code
  await again();
  await typeCode(page, '000000');
  await expect(page.getByRole('alert')).toHaveText(FAILED);
});

test('repeats the password step once after a lapsed proof, and returns from the code step when it lapses or the server is down', async ({ page, context }) => {
  const state = await deployment(context);
  await page.goto('/signin');
  state.lapsed = 'login';
  await passwordStep(page);
  await expect(heading(page, 'Enter your code')).toBeVisible();
  expect(state.asked.filter((path) => path === '/v1/auth/local/login')).toHaveLength(2);
  state.lapsed = 'mfa';
  await typeCode(page, '123456');
  await expect(page.getByRole('alert')).toHaveText(FAILED);
  await passwordStep(page);
  await expect(heading(page, 'Enter your code')).toBeVisible();
  state.down = true;
  await typeCode(page, '123456');
  await expect(page.getByRole('alert')).toHaveText(UNAVAILABLE);
  await expect(page.getByLabel('Sign-in name')).toBeFocused();
  await expect(page.getByLabel('Password')).toHaveValue('');
});

test('takes a pasted code, is walked with Tab, and shows nothing typed when the browser goes back to it', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await deployment(context);
  const seen = listenTo(page);
  await page.goto('/signin');
  await passwordStep(page);
  await expect(page.getByLabel('Digit 1 of 6')).toBeFocused();
  await page.evaluate(() => navigator.clipboard.writeText('123 456'));
  await page.keyboard.press('ControlOrMeta+v');
  await expect(page.getByLabel('Digit 6 of 6')).toHaveValue('6');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByLabel('Digit 6 of 6')).toBeFocused();
  // another page, then Back: the sign-in page comes back at its first step
  await page.goto('/signin?again');
  await page.goBack();
  await expect(page.getByLabel('Sign-in name')).toHaveValue('');
  await expect(page.getByLabel('Password')).toHaveValue('');
  await expect(page.getByLabel('Digit 1 of 6')).toHaveCount(0);
  for (const secret of [PASSWORD, CHALLENGE, '123456']) expect(await seen()).not.toContain(secret);
});

test('asks for nothing but who is there while that cannot be told', async ({ page, context }) => {
  const state = await deployment(context);
  await context.route((url) => url.pathname === '/v1/me', (route) => route.fulfill({ status: 502, body: '' }));
  await page.goto('/sources');
  await expect(page.getByRole('navigation')).toBeVisible();
  const again = page.getByRole('button', { name: /try again/i }).first();
  await expect(again).toBeVisible();
  for (let step = 0; step < 30 && !(await again.evaluate((element) => element === document.activeElement)); step += 1) await page.keyboard.press('Tab');
  await expect(again).toBeFocused();
  await expectInsideViewport(page, { navigation: page.getByRole('navigation'), again });
  await expectFocusVisible(page);
  expect(state.asked.filter((path) => path !== '/v1/me')).toEqual([]);
});
