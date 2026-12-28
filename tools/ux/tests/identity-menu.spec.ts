import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { readUnderAccess, withAccess } from './support/access.ts';
import { expectFocusVisible } from './support/controls.ts';
import { boxOf, expectInsideViewport } from './support/regions.ts';
import { canvasOf, openWithDraft, positions } from './support/workspace.ts';

const PERSON = { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Avery Quinn', role: 'administrator' };
const OTHER = { id: '0198c0de-0000-7000-8000-00000000000b', displayName: 'Taylor Reed', role: 'investigator' };
const IDS = ['AC-1', 'AC-2', 'AC-3'];
const FAILED = 'Sign out did not work. Try again.';

interface Sessions {
  /** Who the browser's session is; `undefined` once it is ended. */
  person: typeof PERSON | undefined;
  /** The proof of the session as it is now; it changes when the token is replaced. */
  proof: string;
  /** The proofs of the sign-outs that were sent. */
  readonly signOuts: (string | undefined)[];
  failing: boolean;
}

const refusal = (code: string, message: string) => JSON.stringify({ error: { code, message, retryable: false, traceId: 'ux' } });

/** Stands for a deployment where people sign in: who is signed in, the organization and the sign-out, over the support server. */
async function signedIn(context: BrowserContext, identityMode: 'user_based' | 'sso' = 'user_based'): Promise<Sessions> {
  const sessions: Sessions = { person: PERSON, proof: 'proof-1', signOuts: [], failing: false };
  await readUnderAccess(context);
  await context.route((url) => url.pathname === '/v1/me', async (route) => {
    if (sessions.person === undefined) return route.fulfill({ status: 401, contentType: 'application/json', body: refusal('UNAUTHENTICATED', 'Sign in to continue.') });
    const response = await route.fetch();
    const body = (await response.json()) as { sources: object[] };
    return route.fulfill({ headers: { 'content-type': 'application/json', 'x-neburyx-proof': sessions.proof }, body: JSON.stringify({ ...body, principal: sessions.person, edition: 'enterprise', identityMode, sources: withAccess(body.sources) }) });
  });
  await context.route((url) => url.pathname === '/v1/auth/sign-in', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ identityMode, organization: 'Example Bank (synthetic)', syntheticData: true }) }));
  await context.route((url) => url.pathname === '/v1/auth/logout', (route) => {
    const proof = route.request().headers()['x-neburyx-proof'];
    sessions.signOuts.push(proof);
    if (sessions.failing) return route.fulfill({ status: 500, contentType: 'application/json', body: refusal('INTERNAL_ERROR', 'Something went wrong. Quote the trace ID if you contact support.') });
    if (proof !== sessions.proof) return route.fulfill({ status: 403, contentType: 'application/json', body: refusal('ACCESS_DENIED', 'You do not have access to this.') });
    sessions.person = undefined;
    return route.fulfill({ status: 204 });
  });
  return sessions;
}

const block = (page: Page) => page.getByRole('region', { name: 'Identity' }).getByRole('button', { name: /Avery Quinn/ });
const signOut = (page: Page) => page.getByRole('menuitem', { name: 'Sign out' });
const storageEntries = (page: Page) => page.evaluate(() => window.localStorage.length + window.sessionStorage.length);

test('shows who is signed in, opens the menu above the block by keyboard and returns focus on Escape', async ({ page, context }) => {
  await signedIn(context);
  await page.goto('/');
  await expect(block(page)).toContainText('Administrator');
  await expect(block(page)).toContainText('Example Bank (synthetic)');
  await expect(page.getByText('Local workspace')).toHaveCount(0);
  await expect(page.getByText('No sign-in')).toHaveCount(0);
  await block(page).focus();
  await page.keyboard.press('Enter');
  await expect(signOut(page)).toBeFocused();
  await expect(page.getByRole('menuitem')).toHaveCount(1);
  const menu = page.locator('.identity-menu');
  const [menuBox, blockBox] = [await boxOf(menu), await boxOf(block(page))];
  expect(menuBox.width).toBe(178);
  expect(menuBox.x).toBe(blockBox.x + 8);
  expect(Math.round(blockBox.y - (menuBox.y + menuBox.height))).toBe(8);
  await expectInsideViewport(page, { menu });
  await expectFocusVisible(page);
  // one item: the arrows go round to it
  for (const key of ['ArrowDown', 'ArrowUp']) {
    await page.keyboard.press(key);
    await expect(signOut(page)).toBeFocused();
  }
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(block(page)).toBeFocused();
});

test('shows the initials on the workspace rail, whose menu stands beside it inside the window', async ({ page, context }) => {
  await signedIn(context);
  await openWithDraft(page, IDS, (index) => ({ x: index * 100, y: index * 50 }));
  await page.reload();
  const initials = page.getByRole('button', { name: 'Avery Quinn' });
  await expect(initials).toHaveText('AQ');
  await initials.click();
  await expect(signOut(page)).toBeFocused();
  const menu = page.locator('.identity-menu');
  // the organization is its own read: measured only when the menu is whole
  await expect(menu).toContainText('Avery Quinn');
  await expect(menu).toContainText('Administrator');
  await expect(menu).toContainText('Example Bank (synthetic)');
  await expectInsideViewport(page, { menu });
  const viewport = page.viewportSize();
  const box = await boxOf(menu);
  expect({ x: box.x, width: box.width, height: box.height, fromBottom: (viewport?.height ?? 0) - box.y - box.height }).toEqual({ x: 64, width: 232, height: 120, fromBottom: 16 });
  await expect(signOut(page)).toHaveCSS('color', 'rgb(37, 41, 50)');
  // a press on the name takes the focus off the item; Escape below must still close the menu
  await menu.getByText('Avery Quinn').click();
  await expect(initials).toHaveCSS('border-top-width', '2px');
  await expect(initials).toHaveCSS('border-top-left-radius', '10px');
  await page.keyboard.press('Escape');
  await expect(initials).toBeFocused();
  await expect(initials).toHaveCSS('border-top-width', '0px');
});

test('opens the menu on the workspace rail by keyboard, inside the window, and closes it with Escape', async ({ page, context }) => {
  await signedIn(context);
  await openWithDraft(page, IDS, (index) => ({ x: index * 100, y: index * 50 }));
  await page.reload();
  const initials = page.getByRole('button', { name: 'Avery Quinn' });
  await initials.focus();
  await page.keyboard.press('Enter');
  await expect(signOut(page)).toBeFocused();
  await expectInsideViewport(page, { menu: page.locator('.identity-menu') });
  await expectFocusVisible(page);
  await page.keyboard.press('Escape');
  await expect(page.locator('.identity-menu')).toHaveCount(0);
  await expect(initials).toBeFocused();
});

test('keeps the rail menu inside the window where a sign-out did not work', async ({ page, context }) => {
  const sessions = await signedIn(context);
  sessions.failing = true;
  await openWithDraft(page, IDS, (index) => ({ x: index * 100, y: index * 50 }));
  await page.reload();
  await page.getByRole('button', { name: 'Avery Quinn' }).click();
  await signOut(page).click();
  await expect(page.getByRole('alert').filter({ hasText: FAILED })).toBeVisible();
  const menu = page.locator('.identity-menu');
  await expect(menu).toContainText('Example Bank (synthetic)');
  await expectInsideViewport(page, { menu });
  expect((await boxOf(menu)).height).toBe(166);
});

test('keeps Sign out inside a short window where the organization name is long', async ({ page, context }) => {
  await signedIn(context);
  await context.route((url) => url.pathname === '/v1/auth/sign-in', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ identityMode: 'user_based', organization: 'Example '.repeat(37).trim(), syntheticData: true }) }));
  await openWithDraft(page, IDS, (index) => ({ x: index * 100, y: index * 50 }));
  await page.reload();
  await page.setViewportSize({ width: page.viewportSize()?.width ?? 1280, height: 240 });
  await page.getByRole('button', { name: 'Avery Quinn' }).click();
  const menu = page.locator('.identity-menu');
  await expect(menu).toContainText('Example Example');
  await expectInsideViewport(page, { menu });
  await expect(signOut(page)).toBeInViewport();
  const details = menu.locator('.identity-menu-person');
  expect(await details.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
  await page.keyboard.press('ArrowDown');
  await expect(signOut(page)).toBeFocused();
  expect(await details.evaluate((node) => node.scrollTop)).toBe(0);
  await page.keyboard.press('PageDown');
  await expect.poll(() => details.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  await page.keyboard.press('PageUp');
  await expect.poll(() => details.evaluate((node) => node.scrollTop)).toBe(0);
});

test('says that a sign-out did not work and keeps the person signed in', async ({ page, context }) => {
  const sessions = await signedIn(context);
  sessions.failing = true;
  await page.goto('/');
  await block(page).focus();
  await page.keyboard.press('Enter');
  await expect(signOut(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: FAILED })).toBeVisible();
  await expectInsideViewport(page, { menu: page.locator('.identity-menu') });
  await expectFocusVisible(page);
  await expect(page).toHaveURL(/\/$/);
  await expect(block(page)).toBeVisible();
});

test('ends a session whose token was replaced since the page was loaded', async ({ page, context }) => {
  const sessions = await signedIn(context);
  await page.goto('/');
  await expect(block(page)).toBeVisible();
  sessions.proof = 'proof-2';
  await block(page).click();
  await signOut(page).click();
  await expect(page).toHaveURL(/\/signin$/);
  expect(sessions.signOuts).toEqual(['proof-1', 'proof-2']);
  expect(sessions.person).toBeUndefined();
});

test('leaves nothing of the person in this tab, another tab, storage or the pages Back brings', async ({ page, context }) => {
  await signedIn(context);
  await page.goto('/investigations');
  await openWithDraft(page, IDS, (index) => ({ x: index * 100, y: index * 50 }));
  await page.reload();
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', String(IDS.length));
  await page.evaluate(() => window.sessionStorage.setItem('left-over', 'of this person'));
  const other = await context.newPage();
  await other.goto(page.url());
  await expect(canvasOf(other)).toHaveAttribute('data-drawn-entities', String(IDS.length));

  await page.getByRole('button', { name: 'Avery Quinn' }).click();
  await signOut(page).click();

  for (const tab of [page, other]) {
    await expect(tab).toHaveURL(/\/signin$/);
    await expect(canvasOf(tab)).toHaveCount(0);
    await expect(tab.getByText('Avery Quinn')).toHaveCount(0);
    expect(await storageEntries(tab)).toBe(0);
  }
  await page.goBack();
  await expect(page.getByRole('region', { name: 'Identity' }).or(page.getByRole('complementary')).first()).toBeVisible();
  await expect(canvasOf(page)).toHaveCount(0);
  await expect(page.getByText('Avery Quinn')).toHaveCount(0);
});

test('writes unsaved changes before signing out, and where that fails asks once and then drops them', async ({ page, context }) => {
  const sessions = await signedIn(context);
  await openWithDraft(page, IDS, (index) => ({ x: index * 100, y: index * 50 }));
  await page.reload();
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', String(IDS.length));
  await context.route((url) => /\/draft$/.test(url.pathname), (route) => route.fulfill({ status: 500, contentType: 'application/json', body: refusal('INTERNAL_ERROR', 'Something went wrong. Quote the trace ID if you contact support.') }));
  const before = JSON.stringify(await positions(page));
  await canvasOf(page).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => JSON.stringify(await positions(page))).not.toBe(before);
  let asked = false;
  page.on('dialog', (dialog) => {
    asked = true;
    void dialog.accept();
  });
  const initials = page.getByRole('button', { name: 'Avery Quinn' });

  await initials.click();
  await signOut(page).click();
  await expect(page.getByText('Changes not saved. Trying again.').first()).toBeVisible();
  await expect(page.locator('.identity-menu')).toHaveCount(0);
  expect(sessions.signOuts).toEqual([]);

  await initials.click();
  await signOut(page).click();
  await expect(page).toHaveURL(/\/signin$/);
  expect(sessions.signOuts).toHaveLength(1);
  expect(asked, 'the browser asked about leaving').toBe(false);
});

test('drops the unsaved changes of another window, with no leave prompt and no draft write after the sign-out', async ({ page, context }) => {
  await signedIn(context);
  const id = await openWithDraft(page, IDS, (index) => ({ x: index * 100, y: index * 50 }));
  await page.reload();
  const other = await context.newPage();
  await other.goto(`/explore/${id}`);
  await expect(canvasOf(other)).toHaveAttribute('data-drawn-entities', String(IDS.length));
  const popped = await context.newPage();
  await popped.goto(`/assistant/${id}`);
  await expect(popped.getByText('Avery Quinn')).toBeVisible();
  let signedOut = false;
  const after: string[] = [];
  let asked = false;
  await other.route((url) => /\/draft$/.test(url.pathname), (route) => {
    if (signedOut) after.push(route.request().method());
    return route.fulfill({ status: 500, contentType: 'application/json', body: refusal('INTERNAL_ERROR', 'Something went wrong. Quote the trace ID if you contact support.') });
  });
  other.on('dialog', (dialog) => {
    asked = true;
    void dialog.accept();
  });
  context.on('request', (request) => {
    if (new URL(request.url()).pathname === '/v1/auth/logout') signedOut = true;
  });
  const before = JSON.stringify(await positions(other));
  await canvasOf(other).focus();
  await other.keyboard.press('Enter');
  await other.keyboard.press('Space');
  await other.keyboard.press('ArrowRight');
  await expect.poll(async () => JSON.stringify(await positions(other))).not.toBe(before);
  await expect(other.getByText('Changes not saved. Trying again.').first()).toBeVisible();

  await page.getByRole('button', { name: 'Avery Quinn' }).click();
  await signOut(page).click();

  for (const tab of [other, popped]) await expect(tab).toHaveURL(/\/signin$/);
  // longer than the first wait before a failed write is tried again
  await other.waitForTimeout(6_000);
  expect(after).toEqual([]);
  expect(asked, 'the browser asked about leaving').toBe(false);
});

test('shows a second person only their own name', async ({ page, context }) => {
  const sessions = await signedIn(context);
  await page.goto('/');
  await block(page).click();
  await signOut(page).click();
  await expect(page).toHaveURL(/\/signin$/);
  sessions.person = OTHER;
  await page.goto('/');
  await expect(page.getByRole('region', { name: 'Identity' }).getByRole('button', { name: /Taylor Reed/ })).toBeVisible();
  await expect(page.getByText('Avery Quinn')).toHaveCount(0);
});

test('with single sign-on, ends the session first, goes on to the provider and leaves no work for Back to bring', async ({ page, context }) => {
  const sessions = await signedIn(context, 'sso');
  const visited: (string | undefined)[] = [];
  // stands for the route that goes on to the provider
  await context.route((url) => url.pathname === '/v1/auth/oidc/logout', (route) => {
    visited.push(sessions.person?.id);
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Provider</title><h1>Signed out at the provider</h1>' });
  });
  await page.goto('/investigations');
  await openWithDraft(page, IDS, (index) => ({ x: index * 100, y: index * 50 }));
  await page.reload();
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', String(IDS.length));
  await page.getByRole('button', { name: 'Avery Quinn' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem')).toHaveCount(1);
  await expect(signOut(page)).toBeFocused();
  await expectInsideViewport(page, { menu: page.locator('.identity-menu') });
  await expectFocusVisible(page);
  await page.keyboard.press('Enter');

  await expect(page).toHaveURL(/\/v1\/auth\/oidc\/logout$/);
  expect(visited).toEqual([undefined]);
  expect(sessions.signOuts).toEqual(['proof-1']);
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(canvasOf(page)).toHaveCount(0);
  await expect(page.getByText('Avery Quinn')).toHaveCount(0);
});
