import { expect, test, type Page } from '@playwright/test';
import { canvasOf } from './support/workspace.ts';

const PERSON = { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Avery Quinn', role: 'administrator' };
const ACCESS = 'x'.repeat(43);
const TAGS = { allowanceTag: 'a'.repeat(43), sourceTag: 's'.repeat(43) };
const UNAVAILABLE = { error: { code: 'SOURCE_UNAVAILABLE', message: 'The source did not answer. Try again shortly.', retryable: true, traceId: 'ux', details: { reason: 'unreachable' } } };
const TYPED = 'which of these share a device';

interface Server {
  /** The tags the record gives the source; none where the server can decide no access on it. */
  tags: typeof TAGS | Record<string, never>;
  /** While set, a read of the record waits for it. */
  held: Promise<void> | undefined;
  reads: number;
}

/** Holds every read of the record until the returned function is called. */
function slow(server: Server): () => void {
  let answer: () => void = () => undefined;
  server.held = new Promise((resolve) => {
    answer = () => {
      server.held = undefined;
      resolve();
    };
  });
  return () => answer();
}

/** Opens one entity for a signed-in person, types a message to the assistant and leaves it unsent. Expanding is answered that the source is unavailable. */
async function typing(page: Page): Promise<Server> {
  const server: Server = { tags: TAGS, held: undefined, reads: 0 };
  await page.route((url) => url.pathname === '/v1/me', async (route) => {
    server.reads += 1;
    await server.held;
    const response = await route.fetch();
    const body = (await response.json()) as { sources: object[] };
    const access = 'allowanceTag' in server.tags ? { access: ACCESS } : {};
    return route.fulfill({ headers: { 'content-type': 'application/json', 'x-neburyx-proof': 'proof-1' }, json: { ...body, principal: PERSON, edition: 'enterprise', identityMode: 'user_based', sources: body.sources.map((entry) => ({ ...entry, ...server.tags, ...access, reusable: true })) } });
  });
  await page.route((url) => /^\/v1\/(investigations(\/[0-9a-f-]{36})?|entities\/.+)$/.test(url.pathname), async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as object;
    return route.fulfill({ response, json: { ...body, access: ACCESS } });
  });
  await page.route((url) => url.pathname === '/v1/auth/sign-in', (route) => route.fulfill({ json: { identityMode: 'user_based', organization: 'Example Bank (synthetic)', syntheticData: true } }));
  await page.route((url) => url.pathname === '/v1/ai/status', (route) => route.fulfill({ json: { ask: { available: true }, summary: { available: true }, assistant: { available: true, messageWords: 1000, model: 'claude-sonnet-5-5' } } }));
  await page.route((url) => /^\/v1\/assistant\/investigations\/[^/]+\/thread$/.test(url.pathname), (route) => route.fulfill({ json: { ...TAGS, turns: [], earlierTurns: 0, previousThreadClearedAt: null } }));
  // the two counts the inspector asks for on opening, which the small server does not serve
  await page.route((url) => url.pathname === '/v1/graph/preview-expansion', (route) => {
    const { sourceId, ref } = route.request().postDataJSON() as { sourceId: string; ref: object };
    const total = { value: 0, quality: 'exact', scope: 'relationships' };
    return route.fulfill({ json: { ref: { sourceId, ...ref }, total, byType: [], byNeighborType: [], warnings: [], pageSize: 25, heavyOpThreshold: 500 } });
  });
  await page.route((url) => url.pathname === '/v1/graph/derived-neighbors', (route) => {
    const { sourceId, ref } = route.request().postDataJSON() as { sourceId: string; ref: object };
    return route.fulfill({ json: { ref: { sourceId, ...ref }, results: [] } });
  });
  await page.route((url) => url.pathname === '/v1/graph/expand', (route) => route.fulfill({ status: 503, json: UNAVAILABLE }));
  await page.goto('/dev/open-entity');
  await page.getByRole('button', { name: 'banking-demo' }).click();
  const form = page.getByRole('form', { name: 'Open an entity' });
  await form.getByLabel('Stable ID').fill('AC-1');
  await form.getByRole('button', { name: 'Open' }).click();
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '1');
  await header(page).getByRole('button', { name: 'Assistant' }).click();
  await page.getByLabel('Your message').fill(TYPED);
  return server;
}

const header = (page: Page) => page.getByRole('banner', { name: 'Investigation' });
/** The banner above the canvas about a request, such as the one that says the loaded graph is still there. */
const status = (page: Page) => page.getByRole('region', { name: 'Request status' });

/** Expands the one entity, which the source does not answer. */
async function expand(page: Page): Promise<void> {
  await canvasOf(page).focus();
  for (const key of ['Enter', 'Space', 'e']) await page.keyboard.press(key);
}

/** The screen as it is, at both laptop widths. */
async function capture(page: Page, name: string): Promise<void> {
  const before = page.viewportSize();
  for (const size of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
    await page.setViewportSize(size);
    await test.info().attach(`${name}-${size.width}`, { body: await page.screenshot({ path: test.info().outputPath(`${name}-${size.width}.png`) }), contentType: 'image/png' });
  }
  if (before !== null) await page.setViewportSize(before);
}

test('an expansion the source does not answer draws nothing of the source until the record is read, and nothing while it has no tag', async ({ page }) => {
  const server = await typing(page);
  server.tags = {};
  const answer = slow(server);
  const reads = server.reads;
  await expand(page);
  await expect.poll(() => server.reads).toBeGreaterThan(reads);
  await expect(canvasOf(page)).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('AC-1');
  await expect(page.locator('body')).not.toContainText('this Account');
  await expect(page.getByLabel('Your message')).toHaveValue(TYPED);
  expect(server.reads).toBe(reads + 1);
  answer();
  const cover = page.getByRole('main');
  await expect(cover.getByText(UNAVAILABLE.error.message)).toBeVisible();
  await expect(canvasOf(page)).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('AC-1');
  await expect(page).not.toHaveTitle(/AC-1/);
  await expect(page.locator('body')).not.toContainText('this Account');
  await expect(status(page)).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('loaded graph remains');
  await capture(page, 'covered');

  server.tags = TAGS;
  await cover.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '1');
  await expect(status(page)).toContainText('The loaded graph remains available.');
  await expect(page.getByLabel('Your message')).toHaveValue(TYPED);
});

test('where the record still gives the source its tag, the graph is back with the source unavailable banner', async ({ page }) => {
  const server = await typing(page);
  const reads = server.reads;
  await expand(page);
  await expect.poll(() => server.reads).toBeGreaterThan(reads);
  await expect(status(page)).toBeVisible();
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '1');
  await expect(page.getByLabel('Your message')).toHaveValue(TYPED);
  await expect(page.getByRole('complementary', { name: 'Inspector' })).not.toContainText(/Something went wrong|not in the form expected/);
  await capture(page, 'same-tags');
});
