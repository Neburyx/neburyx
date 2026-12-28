import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { linkCheckRequestSchema, meResponseSchema, ssoLoginRequestSchema, type LinkOutcome } from '@neburyx/contracts';
import { readUnderAccess, withAccess } from './support/access.ts';
import { expectFocusVisible } from './support/controls.ts';
import { expectInsideViewport } from './support/regions.ts';

const PERSON = { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Maya Chen', role: 'investigator' };
const SIGNATURE = 'a'.repeat(43);
const SIGNED = `/banking-demo/entity/account/AC-1?expires=1893456000&signature=${SIGNATURE}`;

interface Deployment {
  /** What the check of a link answers. */
  outcome: LinkOutcome;
  /** The bodies of the checks, and the opens asked for. */
  readonly checks: unknown[];
  opens: number;
}

/** Stands for a signed-in person of a deployment with single sign-on, over the support server. */
async function deployment(context: BrowserContext): Promise<Deployment> {
  const state: Deployment = { outcome: 'accepted', checks: [], opens: 0 };
  context.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/v1/investigations') state.opens += 1;
  });
  await context.route((url) => !url.pathname.startsWith('/v1/'), async (route) => {
    if (route.request().resourceType() !== 'document') return route.fallback();
    const response = await route.fetch();
    return route.fulfill({ response, body: (await response.text()).replace('</head>', '<meta name="neburyx-identity" content="sso" /></head>') });
  });
  await readUnderAccess(context);
  await context.route((url) => url.pathname === '/v1/me', async (route) => {
    const response = await route.fetch();
    const body = meResponseSchema.parse(await response.json());
    return route.fulfill({ headers: { 'content-type': 'application/json', 'x-neburyx-proof': 'session' }, body: JSON.stringify({ ...body, principal: PERSON, edition: 'enterprise', identityMode: 'sso', sources: withAccess(body.sources) }) });
  });
  await context.route((url) => url.pathname === '/v1/auth/links/verify', (route) => {
    state.checks.push(linkCheckRequestSchema.parse(route.request().postDataJSON()));
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ outcome: state.outcome }) });
  });
  return state;
}

const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });
const card = (page: Page) => page.locator('.auth-plain-card');
const home = (page: Page) => page.getByRole('button', { name: 'Go to Neburyx' });

const REFUSED = [
  { outcome: 'expired', title: 'This link has expired', text: 'Links to an investigation stop working after a time. Ask the person who sent it for a new link, or open the investigation from your list.' },
  { outcome: 'not-valid', title: 'This link is not valid', text: 'It may have been changed or copied only in part. Ask the person who sent it for the link again, or open the investigation from your list.' },
] as const;

for (const { outcome, title, text } of REFUSED) {
  test(`shows a link that ${outcome === 'expired' ? 'has expired' : 'is not valid'} as a card in the middle of the window, with nothing of the link and nothing opened`, async ({ page, context }, testInfo) => {
    const state = await deployment(context);
    state.outcome = outcome;
    await page.goto(SIGNED);
    await expect(heading(page, title)).toBeFocused();
    await expect(card(page)).toContainText(text);
    await expect(page.getByRole('navigation')).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText(/banking-demo|AC-1|account/);
    await expectInsideViewport(page, { card: card(page) }, { bottom: true });
    const size = page.viewportSize();
    const box = await card(page).boundingBox();
    if (size === null || box === null) throw new Error('the card has a box in a window');
    expect(box.width).toBe(460);
    expect(Math.abs(box.x + box.width / 2 - size.width / 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(box.y + box.height / 2 - size.height / 2)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: testInfo.outputPath(`link-${outcome}.png`) });
    expect(state.checks).toEqual([{ sourceId: 'banking-demo', entityType: 'account', stableId: 'AC-1', expires: '1893456000', signature: SIGNATURE }]);
    expect(state.opens).toBe(0);

    await page.keyboard.press('Tab');
    await expect(home(page)).toBeFocused();
    await expectFocusVisible(page);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/:\d+\/$/);
  });
}

test('checks a link before it opens it, and opens an accepted one', async ({ page, context }) => {
  const state = await deployment(context);
  await page.goto(SIGNED);
  await expect(page).toHaveURL(/\/explore\/[0-9a-f-]{36}$/);
  expect(state.checks).toHaveLength(1);
  expect(state.opens).toBe(1);
  await expectInsideViewport(page, { navigation: page.getByRole('navigation', { name: 'Workspace' }) });
  await page.keyboard.press('Tab');
  await expectFocusVisible(page);
});

test('shows a damaged link as not valid without asking anything of it', async ({ page, context }) => {
  const state = await deployment(context);
  await page.goto('/banking-demo/entity/account/AC-1?expires=1&expires=2');
  await expect(heading(page, 'This link is not valid')).toBeVisible();
  await expectInsideViewport(page, { card: card(page) }, { bottom: true });
  await page.keyboard.press('Tab');
  await expectFocusVisible(page);
  expect(state.checks).toEqual([]);
  expect(state.opens).toBe(0);
});

/** Stands for a deployment of one sign-in mode where nobody is signed in until the provider is visited. */
async function signedOut(context: BrowserContext, identityMode: 'sso' | 'user_based') {
  const state = { signedIn: false, returnPaths: [] as (string | undefined)[] };
  await context.route((url) => !url.pathname.startsWith('/v1/'), async (route) => {
    if (route.request().resourceType() !== 'document') return route.fallback();
    if (new URL(route.request().url()).pathname === '/provider-stand-in') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Provider</title><h1>The identity provider</h1>' });
    const response = await route.fetch();
    return route.fulfill({ response, body: (await response.text()).replace('</head>', `<meta name="neburyx-identity" content="${identityMode}" /></head>`) });
  });
  await context.route((url) => url.pathname === '/v1/me', async (route) => {
    if (!state.signedIn) return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.', retryable: false, traceId: 'ux' } }) });
    const response = await route.fetch();
    const body = meResponseSchema.parse(await response.json());
    return route.fulfill({ headers: { 'content-type': 'application/json', 'x-neburyx-proof': 'session' }, body: JSON.stringify({ ...body, principal: PERSON, edition: 'enterprise', identityMode, sources: withAccess(body.sources) }) });
  });
  await context.route((url) => url.pathname === '/v1/auth/sign-in', (route) => route.fulfill({ headers: { 'content-type': 'application/json', 'x-neburyx-proof': 'before' }, body: JSON.stringify({ identityMode, organization: 'Example Bank (synthetic)', syntheticData: true }) }));
  await context.route((url) => url.pathname === '/v1/auth/oidc/login', (route) => {
    state.returnPaths.push(ssoLoginRequestSchema.parse(route.request().postDataJSON()).returnPath);
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ outcome: 'redirect', authorizationUrl: new URL('/provider-stand-in', route.request().url()).href }) });
  });
  await context.route((url) => url.pathname === '/v1/auth/links/verify', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ outcome: 'expired' }) }));
  return state;
}

for (const { identityMode, action } of [{ identityMode: 'sso', action: 'Continue with single sign-on' }, { identityMode: 'user_based', action: 'Continue' }] as const) {
  test(`says above the ${identityMode} sign-in why it appeared, after a link, naming nothing of the link`, async ({ page, context }, testInfo) => {
    await signedOut(context, identityMode);
    await page.goto(SIGNED);
    const notice = page.getByRole('status').filter({ hasText: 'Sign in to open this link.' });
    await expect(notice).toContainText('After you sign in, you go to the page the link points to.');
    await expect(page.locator('body')).not.toContainText(/banking-demo|AC-1/);
    const button = page.getByRole('button', { name: action });
    await expectInsideViewport(page, { notice, action: button });
    const [above, below] = [await notice.boundingBox(), await button.boundingBox()];
    if (above === null || below === null) throw new Error('the notice and the action have boxes');
    expect(above.y + above.height).toBeLessThan(below.y);
    await expectFocusVisible(page);
    await page.screenshot({ path: testInfo.outputPath(`link-notice-${identityMode}.png`) });
  });
}

test('comes back from the provider to the start page and goes on to the link, which is checked then', async ({ page, context }) => {
  const state = await signedOut(context, 'sso');
  await page.goto(SIGNED);
  await page.getByRole('button', { name: 'Continue with single sign-on' }).click();
  await expect(page.getByRole('heading', { name: 'The identity provider' })).toBeVisible();
  expect(state.returnPaths).toHaveLength(1);
  const [returnPath] = state.returnPaths;
  expect(returnPath).toMatch(/^\/\?referral=[A-Za-z0-9_-]{22}$/);
  state.signedIn = true;
  await page.goto(returnPath ?? '/');
  await expect(heading(page, 'This link has expired')).toBeVisible();
  expect(page.url().endsWith(SIGNED)).toBe(true);
  await expectInsideViewport(page, { card: card(page) }, { bottom: true });
  await page.keyboard.press('Tab');
  await expectFocusVisible(page);
  // the value is taken once: the same address again is the start page
  await page.goto(returnPath ?? '/');
  await expect(page).toHaveURL(/:\d+\/$/);
});
