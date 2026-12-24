import { investigationListResponseSchema, investigationResponseSchema, meResponseSchema, oversightListResponseSchema, oversightOpenResponseSchema } from '@neburyx/contracts';
import { expect, test, type Page } from '@playwright/test';
import { expectFocusVisible } from './support/controls.ts';
import { boxOf, expectInsideViewport, expectNoScroll } from './support/regions.ts';
import { openFixture } from './support/states.ts';
import { canvasOf } from './support/workspace.ts';

const SOURCE = 'banking-demo';
const TITLE = 'Mule account sweep';
const CASE = 'REF-2026-1041';
const OPEN_BANNER = 'Read-only · oversight · this open is audited';
const LIST_BANNER = "Oversight · read-only. No entity or relationship counts are shown. Opening another person's investigation is read-only and is recorded in the audit log.";
const LOCKED = 'Not available in oversight.';

const counted = (value: number, scope: string) => ({ value, quality: 'exact', scope });

interface Deployment {
  /** `false` once the Administrator's grant of the source was removed by the host command. */
  granted: boolean;
  /** `false` where nobody has an investigation on the granted source. */
  theirs: boolean;
  /** `false` where the Administrator has none of their own. */
  own: boolean;
  /** Every request that would write, as method and path. */
  readonly writes: string[];
}

/** Stands for a deployment where an Administrator is signed in and another person has one investigation: its layout is the one of a fixture of the support server, which also answers the reads of its items. */
async function deployment(page: Page): Promise<Deployment> {
  const id = await openFixture(page, 'T1');
  const read = investigationResponseSchema.parse(await (await page.request.get(`/v1/investigations/${id}`)).json());
  const { version: _version, ...investigation } = read.investigation;
  const theirs = oversightOpenResponseSchema.parse({ investigation: { ...investigation, title: TITLE, caseRef: CASE, owner: { name: 'Maya Chen' }, access: 'oversight' }, layout: read.draft.layout, queryContext: read.draft.queryContext });
  const state: Deployment = { granted: true, theirs: true, own: true, writes: [] };
  const context = page.context();
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (request.method() !== 'GET' && pathname.startsWith('/v1/investigations')) state.writes.push(`${request.method()} ${pathname}`);
  });
  await context.route((url) => url.pathname === '/v1/me', async (route) => {
    const response = await route.fetch();
    const body = meResponseSchema.parse(await response.json());
    const principal = { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Avery Quinn', role: 'administrator' };
    const sources = body.sources.filter((source) => state.granted || source.sourceId !== SOURCE);
    return route.fulfill({ headers: { 'content-type': 'application/json', 'x-neburyx-proof': 'proof-1' }, body: JSON.stringify({ ...body, principal, capabilities: ['explore', 'save', 'export', 'ai'], sources, edition: 'enterprise', identityMode: 'user_based' }) });
  });
  await context.route((url) => url.pathname === '/v1/auth/sign-in', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ identityMode: 'user_based', organization: 'Example Bank (synthetic)', syntheticData: true }) }));
  await context.route((url) => url.pathname === '/v1/ai/status', (route) => route.fulfill({ json: { ask: { available: true }, summary: { available: true }, assistant: { available: true, messageWords: 1000, model: 'claude-sonnet-5-5' }, agent: { available: true } } }));
  await context.route((url) => url.pathname === '/v1/investigations' && url.searchParams.get('oversight') === 'true', (route) => {
    const items = state.granted && state.theirs
      ? [{ id, title: TITLE, caseRef: CASE, status: 'open', sourceId: SOURCE, sourceAlias: SOURCE, sourceState: 'available', startingEntity: investigation.startingEntity, createdAt: investigation.createdAt, lastEditedAt: investigation.lastEditedAt, access: 'oversight', owner: { name: 'Maya Chen' } }]
      : [];
    const answer = oversightListResponseSchema.parse({
      items,
      nextCursor: null,
      counts: { investigations: counted(items.length, 'investigations'), sources: counted(items.length, 'investigation-sources'), all: counted(state.own ? 1 : 0, 'all-investigations'), savedViews: { count: counted(0, 'named-views'), lastEditedAt: null } },
      matching: counted(items.length, 'investigations-matching'),
      retention: { deletedInvestigationsDays: 30 },
    });
    return route.fulfill({ json: answer });
  });
  await context.route((url) => url.pathname === '/v1/investigations' && url.searchParams.get('oversight') === null, (route) => {
    if (state.own || route.request().method() !== 'GET') return route.fallback();
    const none = investigationListResponseSchema.parse({ items: [], nextCursor: null, counts: { investigations: counted(0, 'investigations'), sources: counted(0, 'investigation-sources'), all: counted(0, 'all-investigations'), savedViews: { count: counted(0, 'named-views'), lastEditedAt: null } }, matching: counted(0, 'investigations-matching'), retention: { deletedInvestigationsDays: 30 } });
    return route.fulfill({ json: none });
  });
  await context.route((url) => url.pathname === `/v1/investigations/${id}/oversight`, (route) =>
    state.granted ? route.fulfill({ json: theirs }) : route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'Not found.', retryable: false, traceId: 'ux' } } }),
  );
  return state;
}

const openOnRow = (page: Page) => page.getByRole('link', { name: `Open read-only: ${TITLE}` });

async function listOfEveryone(page: Page): Promise<void> {
  await page.goto('/investigations');
  const chip = page.getByRole('button', { name: 'Oversight (Administrator)' });
  await chip.click();
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText(LIST_BANNER)).toBeVisible();
  await expect(openOnRow(page)).toBeVisible();
}

test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

test('lists everyone’s work, marked, and opens a row by keyboard as a read-only workspace with its locks', async ({ page }) => {
  const state = await deployment(page);
  await listOfEveryone(page);
  await expect(page.getByRole('cell', { name: 'Maya Chen' })).toBeVisible();
  await expectInsideViewport(page, { banner: page.getByText(LIST_BANNER), table: page.getByRole('table') });
  await openOnRow(page).focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expectFocusVisible(page);
  await page.keyboard.press('Enter');

  const headline = page.getByText(OPEN_BANNER, { exact: true }).first();
  const pill = page.getByText('Oversight · read-only', { exact: true });
  await expect(page.getByRole('heading', { level: 1, name: TITLE })).toBeAttached();
  await expect(headline).toBeVisible();
  await expect(page.getByText('Some items may be hidden by your access.', { exact: true }).first()).toBeVisible();
  await expect(pill).toBeVisible();
  await expect(canvasOf(page)).not.toHaveAttribute('data-drawn-entities', '0');

  const controls = Object.fromEntries(['Ask', 'Assistant', 'Summarize', 'Look for me', 'Export', 'Save', 'Investigation menu'].map((name) => [name, page.getByRole('button', { name, exact: true })]));
  const views = page.getByRole('button', { name: /^Views/ });
  for (const control of [...Object.values(controls), views]) await expect(control).toHaveAttribute('aria-disabled', 'true');
  await expectInsideViewport(page, { banner: headline, pill, views, ...controls }, { bottom: true });
  await expectNoScroll('the pill', pill);
  await expectNoScroll('the banner headline', headline);

  const exporting = controls['Export'];
  if (exporting === undefined) throw new Error('NO_EXPORT');
  const tip = page.getByRole('tooltip').filter({ hasText: LOCKED });
  await expect(tip).toBeHidden();
  await exporting.focus();
  await expect(tip).toBeVisible();
  await expect(tip).toContainText('You can explore, but cannot save, export or use AI features.');
  await expectInsideViewport(page, { tooltip: tip }, { bottom: true });
  await page.keyboard.press('Escape');
  await expect(tip).toBeHidden();
  for (const control of [...Object.values(controls), views]) await control.click({ force: true });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('menu')).toHaveCount(0);
  expect(state.writes).toEqual([]);
});

test('says that the source of a row is no longer granted, and goes back to the list read again', async ({ page }) => {
  const state = await deployment(page);
  await listOfEveryone(page);
  state.granted = false;
  await openOnRow(page).click();
  const heading = page.getByRole('heading', { name: 'This source is no longer granted to you' });
  await expect(heading).toBeFocused();
  await expect(page.getByText(`The investigation ${TITLE} (${CASE}) is on ${SOURCE}, whose grant was removed.`, { exact: false })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: /Investigations/ })).toBeVisible();
  const card = page.locator('.refused-source');
  // frame N7b: a card 560 wide
  expect(Math.round((await boxOf(card)).width)).toBe(560);
  const back = page.getByRole('button', { name: 'Back to oversight' });
  await expectInsideViewport(page, { card, back }, { bottom: true });
  await page.keyboard.press('Tab');
  await expect(back).toBeFocused();
  await expectFocusVisible(page);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/investigations\?oversight=1$/);
  await expect(page.getByRole('button', { name: 'Oversight (Administrator)' })).toBeVisible();
  await expect(openOnRow(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'This source is no longer granted to you' })).toHaveCount(0);
});

test('is no page for an address followed to an investigation that is not there', async ({ page }) => {
  const state = await deployment(page);
  state.granted = false;
  await page.goto('/explore/oversight/0198c0de-0000-7000-8000-000000000099');
  await expect(page.getByRole('heading', { name: 'Investigation not found' })).toBeVisible();
  await expect(page.getByText('This source is no longer granted to you')).toHaveCount(0);
});

test('says on an empty list of everyone that there is none on the granted sources', async ({ page }) => {
  const state = await deployment(page);
  state.theirs = false;
  await page.goto('/investigations?oversight=1');
  const panel = page.locator('.investigations-nothing');
  await expect(panel.getByRole('heading', { name: 'No investigation on your granted sources' })).toBeVisible();
  await expect(panel).toContainText('When someone opens an investigation on a source granted to you, it appears here for read-only oversight.');
  const chip = page.getByRole('button', { name: 'Oversight (Administrator)' });
  await chip.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expectFocusVisible(page);
  await expectInsideViewport(page, { banner: page.getByText(LIST_BANNER), panel }, { bottom: true });
});

test('keeps the switch above the panel of an Administrator with no investigation of their own', async ({ page }) => {
  const state = await deployment(page);
  state.own = false;
  await page.goto('/investigations');
  const panel = page.locator('.investigations-nothing');
  await expect(panel.getByRole('heading', { name: 'No investigations yet' })).toBeVisible();
  const filters = page.getByRole('group', { name: 'Filter investigations' });
  const above = await boxOf(filters);
  // frame N10e: the filter row, then the panel 24 under it
  expect(Math.round((await boxOf(panel)).y - (above.y + above.height))).toBe(24);
  const chip = page.getByRole('button', { name: 'Oversight (Administrator)' });
  await chip.focus();
  await page.keyboard.press('Space');
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await expect(chip).toBeFocused();
  await expectFocusVisible(page);
  await expect(panel).toHaveCount(0);
  await expect(openOnRow(page)).toBeVisible();
});
