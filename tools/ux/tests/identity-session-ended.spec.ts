import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { meResponseSchema } from '@neburyx/contracts';
import { readUnderAccess, withAccess } from './support/access.ts';
import { expectFocusVisible } from './support/controls.ts';
import { expectInsideViewport } from './support/regions.ts';
import { canvasOf, grabbablePoint, openWithDraft } from './support/workspace.ts';

const PERSON = { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Avery Quinn', role: 'administrator' };
const IDS = ['AC-1', 'AC-2', 'AC-3'];
const STATUS = { ask: { available: true }, summary: { available: true }, assistant: { available: true, messageWords: 1000, model: 'claude-sonnet-5-5' } };

interface Server {
  /** False once the session is revoked, true again after a sign-in. */
  signedIn: boolean;
  signOuts: number;
}

const refusal = () => ({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.', retryable: false, traceId: 'ux' } }) });

/** Stands for a deployment where people sign in, whose server can revoke the session: from then on every route answers `401`. */
async function deployment(context: BrowserContext): Promise<Server> {
  const server: Server = { signedIn: true, signOuts: 0 };
  // the routes registered later are asked first; whatever they leave is refused without a session
  await context.route((url) => url.pathname.startsWith('/v1/'), (route) => (server.signedIn ? route.fallback() : route.fulfill(refusal())));
  await readUnderAccess(context);
  await context.route((url) => url.pathname === '/v1/me', async (route) => {
    if (!server.signedIn) return route.fulfill(refusal());
    const response = await route.fetch();
    const body = meResponseSchema.parse(await response.json());
    return route.fulfill({ headers: { 'content-type': 'application/json', 'x-neburyx-proof': 'session' }, body: JSON.stringify({ ...body, principal: PERSON, edition: 'enterprise', identityMode: 'user_based', sources: withAccess(body.sources) }) });
  });
  await context.route((url) => url.pathname === '/v1/auth/sign-in', (route) => route.fulfill({ headers: { 'content-type': 'application/json', 'x-neburyx-proof': 'before' }, body: JSON.stringify({ identityMode: 'user_based', organization: 'Example Bank (synthetic)', syntheticData: true }) }));
  await context.route((url) => url.pathname === '/v1/auth/local/login', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ challenge: 'q'.repeat(43) }) }));
  await context.route((url) => url.pathname === '/v1/auth/local/mfa', (route) => {
    server.signedIn = true;
    return route.fulfill({ status: 204 });
  });
  await context.route((url) => url.pathname === '/v1/auth/logout', (route) => {
    server.signOuts++;
    return route.fulfill({ status: 204 });
  });
  return server;
}

async function signInAgain(page: Page): Promise<void> {
  await expect(page.getByLabel('Sign-in name')).toBeFocused();
  await page.keyboard.type('avery.quinn');
  await page.keyboard.press('Tab');
  await page.keyboard.type('synthetic passphrase for tests');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Continue' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Digit 1 of 6')).toBeFocused();
  await page.keyboard.type('123456');
  await page.keyboard.press('Enter');
}

/** A leave prompt would hold the person on a page whose session is gone. */
function noPrompt(page: Page): () => string[] {
  const prompts: string[] = [];
  page.on('dialog', (dialog) => {
    prompts.push(dialog.type());
    void dialog.accept();
  });
  return () => prompts;
}

test('says that a session revoked during work has ended, drops the unsaved work, and opens the same address after signing in', async ({ page, context }) => {
  const server = await deployment(context);
  await openWithDraft(page, IDS, (index) => ({ x: index * 100, y: index * 50 }));
  await page.reload();
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', String(IDS.length));
  const node = await grabbablePoint(page);
  const address = new URL(page.url()).pathname;
  const prompts = noPrompt(page);
  server.signedIn = false;
  const writes: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'PUT' && new URL(request.url()).pathname.endsWith('/draft')) writes.push(request.url());
  });
  // a node is moved, and the write of that change is what finds the session gone
  await page.mouse.move(node.x, node.y);
  await page.mouse.down();
  await page.mouse.move(node.x + 60, node.y + 40, { steps: 5 });
  await page.mouse.up();
  await expect(page).toHaveURL(/\/signin$/);
  await expect(page.getByText('Your session ended.')).toBeVisible();
  await expect(canvasOf(page)).toHaveCount(0);
  await expectInsideViewport(page, { panel: page.locator('.auth-panel'), notice: page.getByText('Your session ended.') });
  await expectFocusVisible(page);
  await signInAgain(page);
  await expect(page).toHaveURL((url) => url.pathname === address);
  await expect(canvasOf(page)).toBeVisible();
  // the change that was waiting is not written again, neither before the page is left nor after signing in
  expect(writes).toHaveLength(1);
  expect(prompts()).toEqual([]);
  expect(server.signOuts).toBe(0);
});

test('says the same when the session is gone as an answer of the assistant is asked for', async ({ page, context }) => {
  const server = await deployment(context);
  await page.route((url) => url.pathname === '/v1/ai/status', (route) => route.fulfill({ json: STATUS }));
  await page.route((url) => /^\/v1\/assistant\/investigations\/[^/]+\/thread$/.test(url.pathname), (route) => route.fulfill({ json: { turns: [], earlierTurns: 0, previousThreadClearedAt: null } }));
  // the session is revoked while the question is on its way, so the answer that was to be streamed is the refusal
  await page.route((url) => url.pathname === '/v1/assistant/turns', (route) => {
    server.signedIn = false;
    return route.fulfill(refusal());
  });
  await page.goto('/dev/open-entity');
  await page.getByRole('button', { name: 'banking-demo' }).click();
  const form = page.getByRole('form', { name: 'Open an entity' });
  await form.getByLabel('Stable ID').fill('AC-1');
  await form.getByRole('button', { name: 'Open' }).click();
  await expect(page).toHaveURL(/\/explore\/[0-9a-f-]{36}$/);
  await page.getByRole('navigation').getByRole('link', { name: 'Home' }).click();
  await page.getByRole('link', { name: 'Assistant' }).click();
  await expect(page).toHaveURL(/\/assistant\/[0-9a-f-]{36}$/);
  const address = new URL(page.url()).pathname;
  await page.getByLabel('Your message').fill('show them as a table');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/signin$/);
  await expect(page.getByText('Your session ended.')).toBeVisible();
  await expectInsideViewport(page, { panel: page.locator('.auth-panel'), notice: page.getByText('Your session ended.') });
  await expectFocusVisible(page);
  await signInAgain(page);
  await expect(page).toHaveURL((url) => url.pathname === address);
});
