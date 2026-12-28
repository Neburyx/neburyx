import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';
import { ERROR_TABLE, meResponseSchema } from '@neburyx/contracts';
import { readUnderAccess, withAccess } from './support/access.ts';
import { canvasOf, openWithDraft } from './support/workspace.ts';

const PERSON = { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Avery Quinn', role: 'investigator' };
const IDS = ['AC-1', 'AC-2', 'AC-3'];

interface Server {
  /** How the read of a saved investigation is answered: as the server holds it, or with this refusal. */
  refusal: 'NOT_FOUND' | 'AUDIT_UNAVAILABLE' | undefined;
  reads: number;
  meReads: number;
}

const readOf = (url: URL): boolean => /^\/v1\/investigations\/[0-9a-f-]{36}$/.test(url.pathname);

/** Stands for a deployment where people sign in, whose server can start refusing the read of a saved investigation. */
async function deployment(context: BrowserContext): Promise<Server> {
  const server: Server = { refusal: undefined, reads: 0, meReads: 0 };
  await readUnderAccess(context);
  await context.route((url) => url.pathname === '/v1/me', async (route: Route) => {
    server.meReads++;
    const response = await route.fetch();
    const body = meResponseSchema.parse(await response.json());
    return route.fulfill({ headers: { 'content-type': 'application/json', 'x-neburyx-proof': 'session' }, body: JSON.stringify({ ...body, principal: PERSON, edition: 'enterprise', identityMode: 'user_based', sources: withAccess(body.sources) }) });
  });
  await context.route(readOf, (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    server.reads++;
    const { refusal } = server;
    if (refusal === undefined) return route.fallback();
    const { status, message, retryable } = ERROR_TABLE[refusal];
    return route.fulfill({ status, json: { error: { code: refusal, message, retryable, traceId: 'ux' } } });
  });
  return server;
}

/** An open investigation of a signed-in person that the page holds after they have left it for the home page. */
async function heldAndLeft(page: Page, server: Server): Promise<void> {
  await openWithDraft(page, IDS, (index) => ({ x: index * 100, y: index * 50 }));
  await page.reload();
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', String(IDS.length));
  await page.getByRole('navigation').getByRole('link', { name: 'Home' }).click();
  await expect(page).toHaveURL((url) => url.pathname === '/');
  // going back before the home page is drawn would never leave the investigation
  await expect(canvasOf(page)).toHaveCount(0);
  server.reads = 0;
  server.meReads = 0;
}

test('a second open that is refused draws nothing of the investigation the page held', async ({ page, context }) => {
  const server = await deployment(context);
  await heldAndLeft(page, server);
  server.refusal = 'NOT_FOUND';
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Investigation not found' })).toBeVisible();
  await expect(canvasOf(page)).toHaveCount(0);
  await expect(page.getByRole('banner', { name: 'Investigation' })).toHaveCount(0);
  await expect(page.getByText('AC-1')).toHaveCount(0);
  expect(server.reads).toBe(1);
  await expect.poll(() => server.meReads).toBeGreaterThan(0);
});

test('a second open that fails draws nothing held and offers to try again, which then shows it as it was left', async ({ page, context }) => {
  const server = await deployment(context);
  await heldAndLeft(page, server);
  server.refusal = 'AUDIT_UNAVAILABLE';
  await page.goBack();
  const again = page.getByRole('button', { name: 'Try again' });
  await expect(again).toBeVisible();
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '0');
  await expect(page.getByText('AC-1')).toHaveCount(0);
  server.refusal = undefined;
  await again.click();
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', String(IDS.length));
});
