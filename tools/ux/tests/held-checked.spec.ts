import { expect, test, type Page } from '@playwright/test';
import { canvasOf } from './support/workspace.ts';

const PERSON = { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Avery Quinn', role: 'administrator' };
const TAGS = { allowanceTag: 'a'.repeat(43), sourceTag: 's'.repeat(43) };
const ACCESS = 'x'.repeat(43);
const LEFT_OUT = 'Part of this answer is left out because it cannot be checked.';
const UNCHECKED = 'This answer could not be checked, so it is not shown.';
const CLEARED = 'Your access changed since this was prepared, so it is cleared.';

interface Source {
  /** What a read by reference no longer finds. */
  gone: string[];
  /** The tags the record and the next answer carry. */
  tags: typeof TAGS;
  /** Whether a read by reference fails to reach the source. */
  down: boolean;
}

/** Opens one entity for a signed-in person for whom a type is restricted on the source, and drafts a summary with a sentence that states a number. */
async function drafted(page: Page): Promise<Source> {
  const source: Source = { gone: [], tags: TAGS, down: false };
  await page.route((url) => url.pathname === '/v1/me', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { sources: object[] };
    return route.fulfill({ headers: { 'content-type': 'application/json', 'x-neburyx-proof': 'proof-1' }, json: { ...body, principal: PERSON, edition: 'enterprise', identityMode: 'user_based', sources: body.sources.map((entry) => ({ ...entry, ...source.tags, reusable: false, access: ACCESS })) } });
  });
  // an investigation and its entities are answered under the access the record names, or nothing of them is drawn
  await page.route((url) => /^\/v1\/(investigations(\/[0-9a-f-]{36})?|entities\/.+)$/.test(url.pathname), async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as object;
    return route.fulfill({ response, json: { ...body, access: ACCESS } });
  });
  await page.route((url) => url.pathname === '/v1/auth/sign-in', (route) => route.fulfill({ json: { identityMode: 'user_based', organization: 'Example Bank (synthetic)', syntheticData: true } }));
  await page.route((url) => url.pathname === '/v1/ai/status', (route) => route.fulfill({ json: { ask: { available: true }, summary: { available: true }, assistant: { available: true, messageWords: 1000, model: 'claude-sonnet-5-5' } } }));
  await page.route((url) => url.pathname === '/v1/graph/read-refs', (route) => {
    if (source.down) return route.fulfill({ status: 503, json: { error: { code: 'SOURCE_UNAVAILABLE', message: 'The source could not be reached.', retryable: true, traceId: 'ux' } } });
    const asked = route.request().postDataJSON() as { entities: { stableId: string }[] };
    return route.fulfill({ json: { nodes: [], edges: [], missing: { entities: asked.entities.filter((ref) => source.gone.includes(ref.stableId)), edges: [] }, access: ACCESS } });
  });
  await page.route((url) => url.pathname === '/v1/summary', (route) => {
    const { sourceId } = route.request().postDataJSON() as { sourceId: string };
    const sentences = ['AC-1 is an account.', 'AC-1 holds 3 devices.'].map((text) => ({ text, cites: ['n1'], storable: true }));
    return route.fulfill({ json: { ...source.tags, status: 'ok', sentences, citations: [{ key: 'n1', kind: 'entity', ref: { sourceId, entityType: 'account', stableId: 'AC-1' } }], coverage: { retrieval: '1 shown', summary: 'The draft cites 1 of the 1 shown elements' }, removedCount: 0, sent: 'n1 account AC-1', model: 'stub-model', calls: 1, summaryToken: 'token' } });
  });
  await page.goto('/dev/open-entity');
  await page.getByRole('button', { name: 'banking-demo' }).click();
  const form = page.getByRole('form', { name: 'Open an entity' });
  await form.getByLabel('Stable ID').fill('AC-1');
  await form.getByRole('button', { name: 'Open' }).click();
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '1');
  await open(page);
  await expect(page.getByLabel('Sentence 2')).toBeVisible();
  await close(page);
  return source;
}

const open = (page: Page) => page.getByRole('banner', { name: 'Investigation' }).getByRole('button', { name: /^Summarize/ }).click();
const panel = (page: Page) => page.locator('.summary-panel');
const close = (page: Page) => panel(page).getByRole('button', { name: /Close/ }).first().click();

test('a summary shown again to a restricted person leaves out what states a number, and says so', async ({ page }) => {
  await drafted(page);
  await open(page);
  await expect(panel(page).getByText(LEFT_OUT)).toBeVisible();
  await expect(panel(page).getByLabel('Sentence 1')).toBeVisible();
  await expect(panel(page).getByLabel('Sentence 2')).toHaveCount(0);
  await expect(panel(page)).not.toContainText('3 devices');
  await test.info().attach('left-out', { body: await page.screenshot(), contentType: 'image/png' });
});

test('a summary that names something no longer there is not shown', async ({ page }) => {
  const source = await drafted(page);
  source.gone = ['AC-1'];
  await open(page);
  await expect(panel(page).locator('.summary-outcome')).toContainText(UNCHECKED);
  await expect(panel(page)).not.toContainText('is an account');
  await test.info().attach('unchecked', { body: await page.screenshot(), contentType: 'image/png' });
});

test('a summary that cannot be checked while the source is out of reach is kept, and shown after Try again', async ({ page }) => {
  const source = await drafted(page);
  source.down = true;
  await open(page);
  await expect(panel(page).locator('.held-notice')).toContainText(UNCHECKED);
  await expect(panel(page)).not.toContainText('is an account');
  source.down = false;
  const again = panel(page).getByRole('button', { name: 'Try again' });
  await again.focus();
  await page.keyboard.press('Enter');
  await expect(panel(page).getByLabel('Sentence 1')).toBeVisible();
});

test('a draft that is replaced under another allowance clears the panel and says so', async ({ page }) => {
  const source = await drafted(page);
  await open(page);
  await expect(panel(page).getByLabel('Sentence 1')).toBeVisible();
  source.tags = { ...TAGS, allowanceTag: 'b'.repeat(43) };
  await panel(page).getByRole('button', { name: 'Regenerate' }).click();
  await expect(panel(page).getByText(CLEARED)).toBeVisible();
  await expect(panel(page).getByLabel('Sentence 1')).toHaveCount(0);
  await expect(panel(page)).not.toContainText('is an account');
});
