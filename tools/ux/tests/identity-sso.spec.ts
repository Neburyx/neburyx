import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { meResponseSchema, ssoLoginRequestSchema } from '@neburyx/contracts';
import { withAccess } from './support/access.ts';
import { expectFocusVisible } from './support/controls.ts';
import { expectInsideViewport } from './support/regions.ts';

interface Person {
  readonly id: string;
  readonly displayName: string;
  readonly role: 'investigator' | null;
}

const PERSON: Person = { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Maya Chen', role: null };
const INVESTIGATOR: Person = { ...PERSON, role: 'investigator' };
const AT_PROVIDER = '/provider-stand-in';
const reference = (number: number) => `tr-0198c0de-0000-7000-8000-00000000000${number}`;

interface Deployment {
  /** Who the browser's session is; `undefined` when nobody is signed in. */
  person: Person | undefined;
  /** The person holds no grant: `/v1/me` lists no source. */
  noSource: boolean;
  /** The outcome the next starts answer with; without one they send the browser away. */
  outcome: 'timeout' | 'busy' | undefined;
  starts: number;
  readonly returnPaths: (string | undefined)[];
  readonly asked: string[];
}

/** Stands for a deployment with single sign-on, over the support server. */
async function deployment(context: BrowserContext): Promise<Deployment> {
  const state: Deployment = { person: undefined, noSource: false, outcome: undefined, starts: 0, returnPaths: [], asked: [] };
  context.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith('/v1/')) state.asked.push(pathname);
  });
  // the server says in the page itself that people sign in here
  await context.route((url) => !url.pathname.startsWith('/v1/'), async (route) => {
    if (route.request().resourceType() !== 'document') return route.fallback();
    if (new URL(route.request().url()).pathname === AT_PROVIDER) return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Provider</title><h1>The identity provider</h1>' });
    const response = await route.fetch();
    return route.fulfill({ response, body: (await response.text()).replace('</head>', '<meta name="neburyx-identity" content="sso" /></head>') });
  });
  await context.route((url) => url.pathname === '/v1/me', async (route) => {
    if (state.person === undefined) return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.', retryable: false, traceId: 'ux' } }) });
    const response = await route.fetch();
    const body = meResponseSchema.parse(await response.json());
    return route.fulfill({ headers: { 'content-type': 'application/json', 'x-neburyx-proof': 'session' }, body: JSON.stringify({ ...body, principal: state.person, edition: 'enterprise', identityMode: 'sso', sources: state.noSource ? [] : withAccess(body.sources) }) });
  });
  await context.route((url) => url.pathname === '/v1/auth/sign-in', (route) => route.fulfill({ headers: { 'content-type': 'application/json', 'x-neburyx-proof': 'before' }, body: JSON.stringify({ identityMode: 'sso', organization: 'Example Bank (synthetic)', syntheticData: true }) }));
  await context.route((url) => url.pathname === '/v1/auth/oidc/login', (route) => {
    state.returnPaths.push(ssoLoginRequestSchema.parse(route.request().postDataJSON()).returnPath);
    state.starts += 1;
    const body = state.outcome === undefined ? { outcome: 'redirect', authorizationUrl: new URL(AT_PROVIDER, route.request().url()).href } : { outcome: state.outcome, traceId: reference(state.starts) };
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
  });
  await context.route((url) => url.pathname === '/v1/auth/logout', (route) => {
    state.person = undefined;
    return route.fulfill({ status: 204 });
  });
  await context.route((url) => url.pathname === '/v1/auth/oidc/logout', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Provider</title><h1>Signed out at the provider</h1>' }));
  return state;
}

const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });
const proceed = (page: Page) => page.getByRole('button', { name: 'Continue with single sign-on' });
const parts = (page: Page) => ({ panel: page.locator('.auth-panel'), statement: page.locator('.auth-statement') });

test('sends a signed-out person to the provider by keyboard, for the page they asked for', async ({ page, context }) => {
  const state = await deployment(context);
  await page.goto('/sources');
  await expect(page).toHaveURL(/\/signin$/);
  await expect(proceed(page)).toBeFocused();
  await expect(page.getByText('Example Bank (synthetic)')).toBeVisible();
  await expect(page.getByText('Enterprise', { exact: true })).toHaveCount(0);
  await expectInsideViewport(page, parts(page));
  await expectFocusVisible(page);
  expect(state.asked.filter((path) => path !== '/v1/me' && path !== '/v1/auth/sign-in')).toEqual([]);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`${AT_PROVIDER}$`));
  expect(state.returnPaths).toEqual(['/sources']);
});

for (const [outcome, title] of [['failed', 'Sign-in did not complete'], ['timeout', 'Identity provider timed out'], ['busy', 'Sign-in is unavailable right now']] as const) {
  test(`says what the return from the provider said (${outcome}), and tries again by keyboard`, async ({ page, context }) => {
    const state = await deployment(context);
    state.outcome = 'timeout';
    await page.goto(`/signin?outcome=${outcome}&traceId=${reference(0)}`);
    await expect(heading(page, title)).toBeVisible();
    await expect(page.getByText(reference(0))).toBeVisible();
    await expect(page).toHaveURL(/\/signin$/);
    await expect(page.getByText('Not signed in.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try again' })).toBeFocused();
    await expectInsideViewport(page, parts(page));
    await expectFocusVisible(page);
    await page.keyboard.press('Enter');
    await expect(page.getByText(reference(1))).toBeVisible();
    await expect(page.getByText(reference(0))).toHaveCount(0);
    await page.reload();
    await expect(proceed(page)).toBeFocused();
  });
}

test('shows a person with no role who they are, asks for nothing else and signs out by keyboard', async ({ page, context }) => {
  const state = await deployment(context);
  state.person = PERSON;
  await page.goto('/investigations');
  await expect(heading(page, 'Signed in · no role')).toBeVisible();
  await expect(page.getByText('Maya Chen')).toBeVisible();
  await expect(page.getByText('Example Bank (synthetic)')).toBeVisible();
  await expect(page.getByRole('navigation')).toHaveCount(0);
  await expectInsideViewport(page, parts(page));
  expect(state.asked.filter((path) => !/^\/v1\/(me$|auth\/)/.test(path))).toEqual([]);
  const signOut = page.getByRole('button', { name: 'Sign out' });
  await expect(signOut).toBeFocused();
  await expectFocusVisible(page);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/v1\/auth\/oidc\/logout$/);
  expect(state.person).toBeUndefined();
});

test('shows a person with no source who they are, asks for nothing else and signs out by keyboard, and the application once they have one', async ({ page, context }) => {
  const state = await deployment(context);
  state.person = INVESTIGATOR;
  state.noSource = true;
  await page.goto('/sources');
  await expect(heading(page, 'Signed in · no source access')).toBeVisible();
  await expect(page.getByText('No source grant. Contact your organization administrator to request access.')).toBeVisible();
  await expect(page.getByText('Maya Chen · Investigator')).toBeVisible();
  await expect(page.getByText('Example Bank (synthetic)')).toBeVisible();
  await expect(page.getByRole('navigation')).toHaveCount(0);
  await expectInsideViewport(page, parts(page));
  expect(state.asked.filter((path) => !/^\/v1\/(me$|auth\/)/.test(path))).toEqual([]);
  state.noSource = false;
  await page.reload();
  await expect(page.getByRole('navigation').first()).toBeVisible();
  state.noSource = true;
  await page.reload();
  const signOut = page.getByRole('button', { name: 'Sign out' });
  await expect(signOut).toBeFocused();
  await expectFocusVisible(page);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/v1\/auth\/oidc\/logout$/);
  expect(state.person).toBeUndefined();
});

test('says on this page that a session ended while working', async ({ page, context }) => {
  const state = await deployment(context);
  state.person = INVESTIGATOR;
  await page.goto('/investigations');
  await expect(page.getByRole('region', { name: 'Identity' }).getByRole('button', { name: /Maya Chen/ })).toBeVisible();
  await context.route((url) => url.pathname === '/v1/investigations', (route) => route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.', retryable: false, traceId: 'ux' } }) }));
  state.person = undefined;
  await page.getByRole('link', { name: 'Sources' }).click();
  await page.getByRole('link', { name: 'Investigations' }).click();
  await expect(page).toHaveURL(/\/signin$/);
  await expect(page.getByText('Your session ended.')).toBeVisible();
  await expect(proceed(page)).toBeFocused();
  await expectInsideViewport(page, parts(page));
  await expectFocusVisible(page);
});
