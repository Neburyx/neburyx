import { expect, test, type Page } from '@playwright/test';
import { canvasOf } from './support/workspace.ts';

const PERSON = { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Avery Quinn', role: 'administrator' };
const TAGS: Tags = { allowanceTag: 'a'.repeat(43), sourceTag: 's'.repeat(43) };
const ACCESS = 'x'.repeat(43);
const FIRST_ROW = 'row-1';
const CHANGED = 'Your access changed since this answer was made, so it is not shown.';

type Tags = { allowanceTag: string; sourceTag: string } | Record<string, never>;

interface Record_ {
  /** The tags the record gives the source. */
  tags: Tags;
  /** While set, a read of the record waits for it. */
  held: Promise<void> | undefined;
  reads: number;
}

/** Holds every read of the record until the returned function is called. */
function slow(record: Record_): () => void {
  let answer: () => void = () => undefined;
  record.held = new Promise((resolve) => {
    answer = () => {
      record.held = undefined;
      resolve();
    };
  });
  return () => answer();
}

/** Opens one entity for a signed-in person, and asks the assistant for a table of the view. */
async function asked(page: Page): Promise<Record_> {
  const record: Record_ = { tags: TAGS, held: undefined, reads: 0 };
  await page.route((url) => url.pathname === '/v1/me', async (route) => {
    record.reads += 1;
    await record.held;
    const response = await route.fetch();
    const body = (await response.json()) as { sources: object[] };
    return route.fulfill({ headers: { 'content-type': 'application/json', 'x-neburyx-proof': 'proof-1' }, json: { ...body, principal: PERSON, edition: 'enterprise', identityMode: 'user_based', sources: body.sources.map((entry) => ({ ...entry, ...record.tags, reusable: true, access: ACCESS })) } });
  });
  await page.route((url) => /^\/v1\/(investigations(\/[0-9a-f-]{36})?|entities\/.+)$/.test(url.pathname), async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as object;
    return route.fulfill({ response, json: { ...body, access: ACCESS } });
  });
  await page.route((url) => url.pathname === '/v1/auth/sign-in', (route) => route.fulfill({ json: { identityMode: 'user_based', organization: 'Example Bank (synthetic)', syntheticData: true } }));
  await page.route((url) => url.pathname === '/v1/ai/status', (route) => route.fulfill({ json: { ask: { available: true }, summary: { available: true }, assistant: { available: true, messageWords: 1000, model: 'claude-sonnet-5-5' } } }));
  await page.route((url) => /^\/v1\/assistant\/investigations\/[^/]+\/thread$/.test(url.pathname), (route) => route.fulfill({ json: { ...record.tags, turns: [], earlierTurns: 0, previousThreadClearedAt: null } }));
  await page.route((url) => url.pathname === '/v1/assistant/turns', (route) => {
    const { sourceId } = route.request().postDataJSON() as { sourceId: string };
    const rows = [FIRST_ROW, 'row-2'].map((name) => ({ cells: [name, 'value'], cites: ['n1'] }));
    return route.fulfill({
      json: {
        ...TAGS,
        status: 'answered',
        route: 'view',
        blocks: [{ kind: 'table', table: { title: 'Accounts · 2 rows', columns: ['Element', 'Value'], rows, note: 'Each row selects its elements on the graph.' } }],
        citations: [{ key: 'n1', kind: 'entity', ref: { sourceId, entityType: 'account', stableId: 'AC-1' } }],
        coverage: { retrieval: '1 shown', summary: '2 of 2 accounts in view shown' },
        model: 'claude-sonnet-5-5',
        calls: 1,
      },
    });
  });
  await page.goto('/dev/open-entity');
  await page.getByRole('button', { name: 'banking-demo' }).click();
  const form = page.getByRole('form', { name: 'Open an entity' });
  await form.getByLabel('Stable ID').fill('AC-1');
  await form.getByRole('button', { name: 'Open' }).click();
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '1');
  await openAssistant(page);
  await page.getByLabel('Your message').fill('show them as a table');
  await page.keyboard.press('Enter');
  await expect(panel(page).getByRole('cell', { name: FIRST_ROW })).toBeVisible();
  return record;
}

const panel = (page: Page) => page.locator('.assistant-panel');
const openAssistant = (page: Page) => page.getByRole('banner', { name: 'Investigation' }).getByRole('button', { name: 'Assistant' }).click();
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

/** The screen as it is, at both laptop widths. */
async function capture(page: Page, name: string): Promise<void> {
  for (const size of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
    await page.setViewportSize(size);
    await test.info().attach(`${name}-${size.width}`, { body: await page.screenshot({ path: test.info().outputPath(`${name}-${size.width}.png`) }), contentType: 'image/png' });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

test.beforeEach(async ({ context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
});

test('a table is copied once a slow read of the record has answered, and not before', async ({ page }) => {
  const record = await asked(page);
  await page.evaluate(() => navigator.clipboard.writeText('before'));
  const answer = slow(record);
  const reads = record.reads;
  await panel(page).getByRole('button', { name: 'Copy table' }).click();
  await expect.poll(() => record.reads).toBeGreaterThan(reads);
  expect(await clipboard(page)).toBe('before');
  answer();
  await expect.poll(() => clipboard(page)).toContain(FIRST_ROW);
  await expect(panel(page).getByRole('button', { name: 'Copied' })).toBeVisible();
});

test('a copy the record refuses writes nothing and does not pass for done', async ({ page }) => {
  const record = await asked(page);
  await page.evaluate(() => navigator.clipboard.writeText('before'));
  record.tags = { ...TAGS, allowanceTag: 'b'.repeat(43) };
  await panel(page).getByRole('button', { name: 'Copy table' }).click();
  await expect(panel(page).getByRole('cell', { name: FIRST_ROW })).toHaveCount(0);
  await expect(panel(page).getByText(CHANGED)).toBeVisible();
  await expect(panel(page).getByText('Copied', { exact: true })).toHaveCount(0);
  expect(await clipboard(page)).toBe('before');
  await capture(page, 'copy-refused');
});

test('a chat shown again waits for the record, and is covered while its source has no tag', async ({ page }) => {
  const record = await asked(page);
  await panel(page).getByRole('button', { name: 'Close' }).click();
  record.tags = {};
  const answer = slow(record);
  await openAssistant(page);
  await expect(panel(page)).toBeVisible();
  // a check that lasts reads as the thread's own loading, with nothing of the thread under it
  await expect(panel(page).getByRole('status').filter({ hasText: 'Reading the earlier turns…' })).toHaveCount(1);
  await expect(panel(page).getByRole('cell', { name: FIRST_ROW })).toHaveCount(0);
  await capture(page, 'waiting');
  answer();
  await expect(panel(page).locator('.held-notice')).toBeVisible();
  await expect(panel(page).getByRole('cell', { name: FIRST_ROW })).toHaveCount(0);
  await capture(page, 'covered');
});
