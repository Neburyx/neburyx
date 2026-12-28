import { investigationListResponseSchema, investigationResponseSchema, meResponseSchema, oversightListResponseSchema, oversightOpenResponseSchema } from '@neburyx/contracts';
import { expect, test, type Page } from '@playwright/test';
import { ACCESS, readUnderAccess, withAccess } from './support/access.ts';
import { expectFocusVisible } from './support/controls.ts';
import { boxOf, expectInsideViewport, expectNoScroll } from './support/regions.ts';
import { openFixture } from './support/states.ts';
import { canvasOf, drawing, menuOf, screenOf } from './support/workspace.ts';

const SOURCE = 'banking-demo';
const TITLE = 'Mule account sweep';
const PLAIN_TITLE = 'Investigation';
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
  /** Every request that is neither a read by GET nor one of the reads the product sends by POST, as method and path. */
  readonly writes: string[];
}

const POSTED_READS = /^\/v1\/(graph\/(expand|preview-expansion|derived-neighbors|paths|read-refs|coverage)|search\/entities(\/more)?|entities\/lookup|templates\/[^/]+\/run|patterns\/(run|validate|preview))$/;

/** Stands for a deployment where an Administrator is signed in and another person has one investigation: its layout is the one of a fixture of the support server, which also answers the reads of its items. */
async function deployment(page: Page, sourceState?: 'repointed' | 'removed'): Promise<Deployment> {
  const id = await openFixture(page, 'T1', sourceState === undefined ? {} : { sourceState });
  const read = investigationResponseSchema.parse(await (await page.request.get(`/v1/investigations/${id}`)).json());
  const { version: _version, ...investigation } = read.investigation;
  // of a removed or re-pointed source the API answers nothing that was read from it: no start, no graph and, for a title it made itself, a plain one
  const gone = sourceState !== undefined;
  const title = gone ? PLAIN_TITLE : TITLE;
  const startingEntity = gone ? null : investigation.startingEntity;
  const layout = gone ? { ...read.draft.layout, nodes: [], edges: [], groups: [] } : read.draft.layout;
  const queryContext = gone ? { ...read.draft.queryContext, loaded: { nodes: [], edges: [] }, expansions: [] } : read.draft.queryContext;
  const theirs = oversightOpenResponseSchema.parse({ investigation: { ...investigation, title, caseRef: CASE, startingEntity, owner: { name: 'Maya Chen' }, access: 'oversight' }, layout, queryContext, access: ACCESS });
  const state: Deployment = { granted: true, theirs: true, own: true, writes: [] };
  const context = page.context();
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (request.method() !== 'GET' && pathname.startsWith('/v1/') && !POSTED_READS.test(pathname)) state.writes.push(`${request.method()} ${pathname}`);
  });
  await context.route((url) => url.pathname === '/v1/me', async (route) => {
    const response = await route.fetch();
    const body = meResponseSchema.parse(await response.json());
    const principal = { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Avery Quinn', role: 'administrator' };
    // once its grant is removed they still hold another: with no source at all the whole application says so instead
    const sources = state.granted ? body.sources : body.sources.map((source) => (source.sourceId === SOURCE ? { ...source, sourceId: 'other-demo' } : source));
    return route.fulfill({ headers: { 'content-type': 'application/json', 'x-neburyx-proof': 'proof-1' }, body: JSON.stringify({ ...body, principal, capabilities: ['explore', 'save', 'export', 'ai'], sources: withAccess(sources), edition: 'enterprise', identityMode: 'user_based' }) });
  });
  await readUnderAccess(context);
  await context.route((url) => url.pathname === '/v1/auth/sign-in', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ identityMode: 'user_based', organization: 'Example Bank (synthetic)', syntheticData: true }) }));
  await context.route((url) => url.pathname === '/v1/ai/status', (route) => route.fulfill({ json: { ask: { available: true }, summary: { available: true }, assistant: { available: true, messageWords: 1000, model: 'claude-sonnet-5-5' }, agent: { available: true } } }));
  await context.route((url) => url.pathname === '/v1/investigations' && url.searchParams.get('oversight') === 'true', (route) => {
    const items = state.granted && state.theirs
      ? [{ id, title, caseRef: CASE, status: 'open', sourceId: SOURCE, sourceAlias: SOURCE, sourceState: sourceState ?? 'available', startingEntity, createdAt: investigation.createdAt, lastEditedAt: investigation.lastEditedAt, access: 'oversight', owner: { name: 'Maya Chen' } }]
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
  await context.route((url) => /^\/v1\/investigations\/[^/]+\/oversight$/.test(url.pathname), (route) =>
    state.granted && new URL(route.request().url()).pathname === `/v1/investigations/${id}/oversight`
      ? route.fulfill({ json: theirs })
      : route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'Not found.', retryable: false, traceId: 'ux' } } }),
  );
  return state;
}

// a browser puts a space where the hidden part of the name starts
const openOnRow = (page: Page, title = TITLE) => page.getByRole('link', { name: new RegExp(`^Open read-only ?: ${title}$`) });

async function listOfEveryone(page: Page, title = TITLE): Promise<void> {
  await page.goto('/investigations');
  const chip = page.getByRole('button', { name: 'Oversight (Administrator)' });
  await chip.click();
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText(LIST_BANNER)).toBeVisible();
  await expect(openOnRow(page, title)).toBeVisible();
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
  // an ordinary case reference is whole at both widths, as at 1280 "Investigations /" gives it its room; a name of 18 characters is whole at 1440
  const cut = (part: string) => page.locator(part).evaluate((element) => element.scrollWidth > element.clientWidth);
  const wide = page.viewportSize()?.width === 1440;
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toBeVisible({ visible: wide });
  expect(await cut('.header-reference-text'), 'the case reference').toBe(false);
  if (wide) expect(await cut('.header-title-text'), 'the name').toBe(false);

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
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Investigations' })).toHaveAttribute('aria-current', 'location');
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
  await deployment(page);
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

async function openTheirs(page: Page): Promise<void> {
  await listOfEveryone(page);
  await openOnRow(page).click();
  await expect(page.getByText(OPEN_BANNER, { exact: true }).first()).toBeVisible();
  await expect(canvasOf(page)).not.toHaveAttribute('data-drawn-entities', '0');
}

/** Selects the first entity by keyboard. */
async function selectOne(page: Page): Promise<void> {
  await canvasOf(page).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
}

test('offers the reading items on a node, and keeps the lookup outside off with the reason', async ({ page }) => {
  const state = await deployment(page);
  await openTheirs(page);
  await selectOne(page);
  await page.keyboard.press('ContextMenu');
  const menu = menuOf(page).first();
  await expect(menu.getByRole('menuitem', { name: 'Expand with filters…', exact: true })).not.toHaveAttribute('aria-disabled', 'true');
  await expectInsideViewport(page, { menu }, { bottom: true });
  await page.keyboard.press('Escape');
  // the lookup is offered from the inspector's own menu and not from the drawing's
  await page.getByRole('complementary', { name: 'Inspector' }).getByRole('button', { name: 'More actions' }).click();
  const actions = menuOf(page).first();
  const lookup = actions.getByRole('menuitem', { name: /^Look up outside/ });
  await expect(lookup).toHaveAttribute('aria-disabled', 'true');
  await expect(lookup).toContainText('not in oversight');
  // the reason takes a line of its own inside the menu's width, and does not widen the menu
  expect((await actions.boundingBox())?.width).toBeLessThan(340);
  await expectInsideViewport(page, { actions }, { bottom: true });
  expect(state.writes).toEqual([]);
});

/** Right-clicks the middle of drawn relationships until one offers its supporting records, and opens them. */
async function openSupportingRecords(page: Page): Promise<void> {
  const item = menuOf(page).getByRole('menuitem', { name: 'View supporting records' });
  for (const edge of (await drawing(page)).edges.slice(0, 12)) {
    const [from, to] = [await screenOf(page, edge.source), await screenOf(page, edge.target)];
    await page.mouse.click((from.x + to.x) / 2, (from.y + to.y) / 2, { button: 'right' });
    await expect(menuOf(page).first()).toBeVisible();
    if (await item.isVisible()) return item.click();
    await page.keyboard.press('Escape');
  }
  throw new Error('NO_RELATIONSHIP_OFFERS_ITS_RECORDS');
}

test('works the reading controls, adds to the graph in the page only, and writes nothing', async ({ page }) => {
  const state = await deployment(page);
  await openTheirs(page);
  const drawn = async (): Promise<number> => Number(await canvasOf(page).getAttribute('data-drawn-entities'));
  await openSupportingRecords(page);
  const evidence = page.getByRole('complementary', { name: 'Relationship evidence' });
  await expect(evidence).toBeVisible();
  await evidence.locator('.legend-close').first().click();

  await selectOne(page);
  await page.keyboard.press('ContextMenu');
  await menuOf(page).first().getByRole('menuitem', { name: 'Expand with filters…', exact: true }).click();
  const expanding = page.getByRole('complementary', { name: 'Expand relationships' });
  const expanded = page.waitForRequest((request) => new URL(request.url()).pathname === '/v1/graph/expand');
  await expanding.getByRole('button', { name: /^Load \d+ per type$/ }).click();
  await expanded;
  await page.keyboard.press('Escape');

  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await inspector.getByRole('tab', { name: 'Properties' }).click();
  const mask = inspector.getByRole('switch', { name: 'Mask sensitive values' });
  await expect(mask).not.toBeChecked();
  await mask.click();
  await expect(mask).toBeChecked();
  await mask.click();
  await expect(mask).not.toBeChecked();

  const tools = page.getByRole('group', { name: 'Tools' });
  for (const name of ['Paths', 'Patterns', 'Filters', 'Group loaded nodes']) {
    const tool = tools.getByRole('button', { name, exact: true });
    await expect(tool, name).not.toHaveAttribute('aria-disabled', 'true');
    await tool.click();
    await expect(tool, name).toHaveAttribute('aria-pressed', 'true');
    await tool.click();
    await expect(tool, name).toHaveAttribute('aria-pressed', 'false');
  }

  const before = await drawn();
  await tools.getByRole('button', { name: 'Search', exact: true }).click();
  await page.getByRole('tab', { name: 'Add from source' }).click();
  await page.getByRole('searchbox', { name: 'Find in the source' }).fill('pii');
  await page.getByRole('button', { name: /^Add (account|customer) / }).first().click();
  await expect.poll(drawn).toBeGreaterThan(before);

  await page.getByRole('button', { name: /^Layout:/ }).click();
  await page.getByRole('menuitemradio', { name: 'Grid', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Layout: Grid' })).toBeVisible();
  await page.getByRole('button', { name: /^Table · / }).click();
  await expect(page.getByRole('region', { name: 'Table' }).getByRole('grid')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(state.writes).toEqual([]);
});

for (const [sourceState, words] of [['removed', 'The source this investigation used is no longer configured.'], ['repointed', 'This source now points to a different database.']] as const) {
  test(`says of another person's investigation that its source was ${sourceState}, with the oversight mark and nothing written`, async ({ page }) => {
    const state = await deployment(page, sourceState);
    await listOfEveryone(page, PLAIN_TITLE);
    await openOnRow(page, PLAIN_TITLE).click();
    await expect(page.getByText(words).first()).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: PLAIN_TITLE })).toBeAttached();
    await expect(page.getByText('Oversight · read-only', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Delete' })).toHaveCount(0);
    expect(state.writes).toEqual([]);
  });
}
