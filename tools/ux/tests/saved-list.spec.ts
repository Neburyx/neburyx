import { expect, test, type Page, type Route } from '@playwright/test';
import { savedCheckedListResponseSchema, type AgentCheckedListItem } from '@neburyx/contracts';
import { expectInsideViewport } from './support/regions.ts';
import { openFixture } from './support/states.ts';

const RUN_ID = '0192f000-0000-7000-8000-000000000001';
const PLAN = 'look-for-me:3c9e1f0a1b2c3d4e5f607182';
const version = { plan: PLAN };
const NOT_MAPPED: AgentCheckedListItem = {
  checkId: 'run-patterns:1',
  version: { ...version, patternList: 'list.1' },
  label: 'Pattern two',
  state: 'not-run',
  reason: 'not-mapped',
  reasonClass: 'plan',
  figures: [],
};
const ITEMS: readonly AgentCheckedListItem[] = [
  { checkId: 'widen', version, state: 'completed', figures: [{ kind: 'read', unit: 'relationships', count: { value: 18, quality: 'exact' } }] },
  {
    checkId: 'run-patterns:0',
    version: { ...version, patternList: 'list.1' },
    label: 'Pattern one',
    state: 'completed',
    figures: [{ kind: 'finding', unit: 'findings', count: { value: 2, quality: 'exact' }, withinInput: true }],
  },
  NOT_MAPPED,
];
const NARROWED: readonly AgentCheckedListItem[] = [
  { checkId: 'widen', version, state: 'completed', figures: [{ kind: 'read', unit: 'relationships', count: { value: 7, quality: 'exact' } }] },
  { checkId: 'run-patterns:0', version: { ...version, patternList: 'list.1' }, label: 'Pattern one', state: 'completed', figures: [] },
  NOT_MAPPED,
];

function savedOf(items: readonly AgentCheckedListItem[], extra: Record<string, unknown> = {}) {
  const counts: Record<string, number> = {};
  for (const item of items) counts[item.state] = (counts[item.state] ?? 0) + 1;
  return savedCheckedListResponseSchema.parse({
    savedAt: '2026-12-03T22:14:00.000Z',
    saverName: 'Saver One',
    runShortId: RUN_ID.slice(0, 8),
    list: { runId: RUN_ID, runState: 'finished', planVersion: PLAN, counts, items, ...extra },
  });
}

const header = (page: Page) => page.getByRole('banner', { name: 'Investigation' });
const panel = (page: Page) => page.getByRole('region', { name: 'Look for me' });
const FIXED_LINE = 'Some checks or results may be hidden because of your access.';

/** Opens a closed investigation whose read says it has a saved list, and opens the panel on it: each read of the list takes the next answer, and the header's entry reads none. */
async function openSaved(page: Page, opens: readonly ((route: Route) => Promise<void>)[]): Promise<void> {
  await page.route(
    (url) => url.pathname === '/v1/ai/status',
    (route) => route.fulfill({ json: { ask: { available: true }, summary: { available: true }, assistant: { available: false }, agent: { available: true } } }),
  );
  let reads = 0;
  await page.route(
    (url) => /^\/v1\/investigations\/[^/]+\/checked-list$/.test(url.pathname),
    async (route) => {
      const answer = opens[Math.min(reads, opens.length - 1)];
      reads += 1;
      return answer === undefined ? route.abort() : answer(route);
    },
  );
  const id = await openFixture(page, 'T3');
  await page.route(
    (url) => url.pathname === `/v1/investigations/${id}`,
    async (route) => route.fulfill({ json: { ...(await (await route.fetch()).json()), savedCheckedList: true } }),
  );
  expect((await page.request.post('/__support/set-status', { data: { id, status: 'closed' } })).status()).toBe(200);
  await page.reload();
  const entry = header(page).getByRole('button', { name: 'Saved checked list' });
  await expect(entry).toBeVisible();
  expect(reads, 'the entry reads no list').toBe(0);
  await entry.click();
}

test.describe('the saved list in the panel', () => {
  test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  test('answers not found with its one line and nothing else', async ({ page }) => {
    await openSaved(page, [(route) => route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'Not found.', retryable: false, traceId: 't' } } })]);
    await expect(panel(page).locator('.checked-list-unavailable')).toHaveText('This saved list is not available.');
    await expect(panel(page).locator('.checked-list-counts, .checked-list-fixed, .agent-foot')).toHaveCount(0);
    await expect(panel(page).getByRole('button', { name: 'Try again' })).toHaveCount(0);
  });

  test('answers a failure with its notice and Try again, which reads once more', async ({ page }) => {
    await openSaved(page, [
      (route) => route.fulfill({ status: 503, json: { error: { code: 'SOURCE_UNAVAILABLE', message: 'Unavailable.', retryable: true, traceId: 't' } } }),
      (route) => route.fulfill({ json: savedOf(ITEMS) }),
    ]);
    await expect(panel(page).locator('.checked-list-save-failed')).toHaveText('The saved list could not be shown. Nothing from it is shown.');
    await panel(page).getByRole('button', { name: 'Try again' }).click();
    await expect(panel(page).getByText('18 relationships read · exact')).toBeVisible();
  });

  test('shows four bars and the reading line while it is read', async ({ page }) => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    await openSaved(page, [
      async (route) => {
        await held;
        await route.fulfill({ json: savedOf(ITEMS) });
      },
    ]);
    await expect(panel(page).locator('.saved-list-skeleton .skeleton-bar')).toHaveCount(4);
    await expect(panel(page).locator('.saved-list-reading')).toHaveText('Reading the saved list…');
    release();
    await expect(panel(page).locator('.saved-list-skeleton')).toHaveCount(0);
  });

  test('shows the saver a narrowed list with the narrowed figures, the withheld one absent and the fixed line, inside the window', async ({ page }) => {
    await openSaved(page, [(route) => route.fulfill({ json: savedOf(NARROWED) })]);
    await expect(panel(page).getByText('7 relationships read · exact')).toBeVisible();
    await expect(panel(page).getByText('2 found · exact within the input')).toHaveCount(0);
    await expect(panel(page).locator('.checked-list-fixed')).toHaveText(FIXED_LINE);
    await expectInsideViewport(page, { panel: panel(page), foot: panel(page).locator('.agent-foot') }, { bottom: true });
  });

  test('shows a list with no checks with its line and no chips', async ({ page }) => {
    await openSaved(page, [(route) => route.fulfill({ json: savedOf([]) })]);
    await expect(panel(page).getByText('There are no checks to show.')).toBeVisible();
    await expect(panel(page).locator('.checked-list-counts')).toHaveCount(0);
    await expect(panel(page).locator('.checked-list-fixed')).toHaveText(FIXED_LINE);
  });

  test('shows a list under a changed binding as states and no figure, and one of a changed plan with its line below the chips', async ({ page }) => {
    const stale = ITEMS.map((item) => ({ ...item, figures: [] }));
    await openSaved(page, [(route) => route.fulfill({ json: savedOf(stale, { planChanged: true }) })]);
    await expect(panel(page).locator('.checked-list-counts + .checked-list-banner')).toHaveText('The plan has changed since this list was saved. It shows the saved plan, 3c9e1f.');
    await expect(panel(page).locator('.checked-list-sentence')).toHaveCount(1);
    await expect(panel(page).getByText('read · exact')).toHaveCount(0);
  });
});
