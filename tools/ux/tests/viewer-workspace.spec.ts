import { degreePreviewRequestSchema, expandRequestSchema } from '@neburyx/contracts';
import { expect, test, type Locator, type Page, type Request } from '@playwright/test';
import { openPatternList, patternsPanel } from './support/pattern-editor.ts';
import { expectInsideViewport, expectNoScroll } from './support/regions.ts';
import { asViewer, investigationShown, openFixture } from './support/states.ts';
import { canvasOf, menuOf, openOneEntity } from './support/workspace.ts';

const SOURCE = 'banking-demo';

const banner = (page: Page): Locator => page.getByText('Your changes are not saved.', { exact: true });
const pill = (page: Page): Locator => page.getByText('Not saved · Viewer');
const exporting = (page: Page): Locator => page.getByRole('button', { name: 'Export', exact: true });
const tip = (page: Page): Locator => page.getByRole('tooltip').filter({ hasText: 'Your role cannot export.' });
const pathsPanel = (page: Page): Locator => page.getByRole('complementary', { name: 'Bounded path search' });
const expandPanel = (page: Page): Locator => page.getByRole('complementary', { name: 'Expand relationships' });
const drawnEntities = async (page: Page): Promise<number> => Number(await canvasOf(page).getAttribute('data-drawn-entities'));

function writesOf(page: Page): string[] {
  const writes: string[] = [];
  page.on('request', (request: Request) => {
    const { pathname } = new URL(request.url());
    const creates = request.method() === 'POST' && pathname === '/v1/investigations';
    const changes = request.method() !== 'GET' && pathname.startsWith('/v1/investigations/');
    if (creates || changes) writes.push(`${request.method()} ${pathname}`);
  });
  return writes;
}

async function openUnsaved(page: Page, id: string): Promise<void> {
  await page.goto(`/search?source=${SOURCE}`);
  await page.getByRole('searchbox', { name: 'Search text' }).fill(id);
  await page.getByRole('searchbox', { name: 'Search text' }).press('Enter');
  await page.getByRole('button', { name: 'Open in graph' }).click();
  await expect(page).toHaveURL(/\/explore$/);
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '1');
}

async function expectLockedControls(page: Page): Promise<void> {
  await expect(banner(page)).toBeVisible();
  await expect(page.getByText('Viewers can explore, but cannot save, export or use AI features.', { exact: true })).toBeVisible();
  const views = page.getByRole('button', { name: /^Views/ });
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await expect(save).toBeDisabled();
  await expect(views).toBeDisabled();
  await expect(exporting(page)).toHaveAttribute('aria-disabled', 'true');
  await expectInsideViewport(page, { banner: banner(page), pill: pill(page), views, export: exporting(page), save }, { bottom: true });
  await expectNoScroll('the pill', pill(page));
  await expectNoScroll('the banner headline', banner(page));

  await page.getByRole('button', { name: 'Investigation menu' }).click();
  const rows = page.getByRole('menu').getByRole('menuitem');
  await expect(rows.first()).toBeVisible();
  for (const row of await rows.all()) await expect(row).toHaveAttribute('aria-disabled', 'true');
  await rows.first().click({ force: true });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('Escape');
}

/** The answer of a path search that reaches an account the workspace does not hold yet. */
const pathsAnswer = (() => {
  const ref = (stableId: string) => ({ sourceId: SOURCE, entityType: 'account', stableId });
  const ids = ['AC-1', 'AC-77', 'AC-2'];
  const steps = ids.slice(1).map((id, index) => ({ from: ref(ids[index] ?? id), to: ref(id), relationshipType: 'TRANSFERRED_TO', evidenceRefs: [] }));
  return {
    status: 'ok',
    paths: [{ hops: steps.length, steps }],
    nodes: ids.map((id) => ({ ref: ref(id), display: { title: id, type: 'account' }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } })),
    edges: steps.map((step) => ({ ref: { sourceId: SOURCE, type: 'TRANSFERRED_TO', from: 'account', to: 'account', stableId: `E-${step.from.stableId}-${step.to.stableId}` }, from: step.from, to: step.to, type: 'TRANSFERRED_TO', direction: 'from-to', semantics: 'stored', properties: [], evidenceRefs: [], qualityFlags: [] })),
    capReached: false,
    partial: false,
    elapsedMs: 420,
    warnings: [],
  };
})();

/** A first page of expansion holding one neighbor of the node's own type, with more that is not counted. */
async function answerExpansion(page: Page): Promise<void> {
  await page.route((url) => url.pathname === '/v1/graph/preview-expansion', async (route) => {
    const body = degreePreviewRequestSchema.parse(route.request().postDataJSON());
    await route.fulfill({ json: { ref: { sourceId: body.sourceId, ...body.ref }, total: { value: 3, quality: 'exact', scope: 'relationships' }, byType: [], byNeighborType: [{ entityType: body.ref.entityType, count: { value: 3, quality: 'exact', scope: 'relationships' } }], warnings: [], pageSize: 25, heavyOpThreshold: 500 } });
  });
  await page.route((url) => url.pathname === '/v1/graph/coverage', async (route) => route.fulfill({ json: { notRetrieved: { value: 2, quality: 'lowerBound', scope: 'not yet retrieved' }, uncounted: 1 } }));
  await page.route((url) => url.pathname === '/v1/graph/expand', async (route) => {
    const body = expandRequestSchema.parse(route.request().postDataJSON());
    const anchor = { sourceId: body.sourceId, ...body.ref };
    const to = { sourceId: body.sourceId, entityType: body.ref.entityType, stableId: 'AC-88' };
    const own = body.neighborTypes.includes(body.ref.entityType);
    await route.fulfill({
      json: {
        ref: anchor,
        pageSize: 25,
        nodes: own ? [{ ref: to, display: { title: 'AC-88', type: body.ref.entityType }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } }] : [],
        edges: own ? [{ ref: { sourceId: body.sourceId, type: 'TRANSFERRED_TO', from: body.ref.entityType, to: body.ref.entityType, stableId: 'R-88' }, from: anchor, to, type: 'TRANSFERRED_TO', direction: 'out', semantics: 'stored', properties: [], evidenceRefs: [], qualityFlags: [] }] : [],
        pages: body.neighborTypes.map((type) => ({ neighborType: type, returned: type === body.ref.entityType ? 1 : 0, hasMore: type === body.ref.entityType, ...(type === body.ref.entityType ? { nextCursor: 'v1.next' } : {}), matchingTotal: type === body.ref.entityType ? { quality: 'unknown', scope: 'relationships' } : { value: 0, quality: 'exact', scope: 'relationships' } })),
        warnings: [],
      },
    });
  });
}

async function choose(page: Page, name: string): Promise<void> {
  await canvasOf(page).focus();
  await page.keyboard.press('ContextMenu');
  await menuOf(page).first().getByRole('menuitem', { name, exact: true }).focus();
  await page.keyboard.press('Enter');
}

async function boxOf(target: Locator): Promise<{ readonly x: number; readonly y: number; readonly width: number; readonly height: number }> {
  const box = await target.boundingBox();
  if (box === null) throw new Error('NOT_DRAWN');
  return box;
}

test('the Evidence packs card of a Viewer is drawn at the size of the frame, with its rule well under it', async ({ page }) => {
  await asViewer(page);
  await page.goto('/investigations?tab=evidence');
  const title = page.getByText('Evidence packs are not available to your role', { exact: true });
  await expect(title).toBeVisible();
  const card = await boxOf(page.getByRole('status').filter({ has: title }));
  const headline = await boxOf(title);
  const rule = await boxOf(page.getByText('An evidence pack is a signed', { exact: false }));
  expect([card.height, headline.y - card.y, rule.y - (card.y + card.height)].map(Math.round)).toEqual([114, 25, 24]);
});

test.describe('the workspace of a Viewer on their own investigation', () => {
  test.beforeEach(async ({ page }) => {
    await asViewer(page);
    await openFixture(page, 'T1');
  });

  test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  test('shows the banner, the pill and the locked controls with nothing clipped', async ({ page }) => {
    await expectLockedControls(page);
  });

  test('says why Export is off on hover and on focus, inside the window, and opens no dialog', async ({ page }) => {
    await expect(tip(page)).toBeHidden();
    await exporting(page).hover();
    await expect(tip(page)).toBeVisible();
    await expect(tip(page)).toContainText('Viewers can explore, but cannot export.');
    await expectInsideViewport(page, { tooltip: tip(page) }, { bottom: true });
    // frame 58 and N6a: 250 x 52, three under the button and fourteen past its right edge
    const button = await boxOf(exporting(page));
    const shown = await boxOf(tip(page));
    expect([shown.y - (button.y + button.height), shown.x + shown.width - (button.x + button.width), shown.width, shown.height].map(Math.round)).toEqual([3, 14, 250, 52]);
    await tip(page).hover();
    await expect(tip(page)).toBeVisible();
    await page.mouse.move(0, 0);
    await expect(tip(page)).toBeHidden();
    await exporting(page).focus();
    await expect(tip(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tip(page)).toBeHidden();
    await exporting(page).press('Enter');
    await exporting(page).press('Space');
    await exporting(page).click({ force: true });
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});

test.describe('what a Viewer opens', () => {
  test.beforeEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  test('an entity, expanded, searched for paths and matched by patterns, stays in the browser', async ({ page }) => {
    await page.clock.install();
    await asViewer(page);
    const writes = writesOf(page);
    await answerExpansion(page);
    await page.route((url) => url.pathname === '/v1/graph/paths', async (route) => route.fulfill({ json: pathsAnswer }));
    await openUnsaved(page, 'AC-1');
    await expectLockedControls(page);

    await canvasOf(page).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await choose(page, 'Expand with filters…');
    await expandPanel(page).getByRole('button', { name: /^Load .* per type$/ }).click();
    await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '2');
    await expect(page.locator('.graph-scope')).toContainText('not yet retrieved (lower bound · 1 entity not yet counted)');

    await openPatternList(page);
    await patternsPanel(page).getByRole('button', { name: 'Run Device ring' }).click();
    await expect(patternsPanel(page).getByRole('status').filter({ hasText: 'Exact' }).first()).toHaveText('2 matches · Exact');
    await patternsPanel(page).getByRole('button', { name: 'Add to graph, Match 1' }).click();
    await expect(patternsPanel(page).getByText(/^Added \d+ entit(y|ies)/)).toBeVisible();
    const afterSaved = await drawnEntities(page);
    expect(afterSaved).toBeGreaterThan(2);

    await patternsPanel(page).getByRole('button', { name: 'Back to patterns' }).click();
    await patternsPanel(page).getByRole('button', { name: 'Shared devices', exact: true }).click();
    await patternsPanel(page).getByLabel('Starting account').selectOption({ index: 1 });
    await patternsPanel(page).getByRole('button', { name: 'Run pattern' }).click();
    await expect(patternsPanel(page).getByRole('table')).toBeVisible();
    const add = patternsPanel(page).getByRole('button', { name: 'Add to graph' });
    await add.click();
    await expect(patternsPanel(page).getByRole('button', { name: 'On canvas' })).toBeDisabled();
    const afterBuiltIn = await drawnEntities(page);
    expect(afterBuiltIn).toBeGreaterThanOrEqual(afterSaved);

    await page.getByRole('button', { name: 'Paths', exact: true }).click();
    for (const [label, id] of [['From', 'AC-1'], ['To', 'AC-2']] as const) {
      await pathsPanel(page).getByLabel(label, { exact: true }).fill(id);
      await pathsPanel(page).getByRole('listbox', { name: `${label} results` }).getByRole('option', { name: new RegExp(id) }).first().click();
    }
    await pathsPanel(page).getByRole('button', { name: 'Find paths' }).click();
    await pathsPanel(page).getByRole('button', { name: /^Path 1/ }).click();
    await pathsPanel(page).getByRole('button', { name: 'Add to graph' }).click();
    await expect(pathsPanel(page).getByRole('button', { name: 'On canvas' })).toBeDisabled();
    expect(await drawnEntities(page)).toBeGreaterThan(afterBuiltIn);

    await expect(pill(page)).toBeVisible();
    // well past the wait of the autosave after a change
    await page.clock.runFor(60_000);
    await page.goto('/investigations');
    await expect(page.getByRole('tab', { name: /^Investigations/ })).toBeVisible();
    expect(writes).toEqual([]);
  });

  test('a link and their own investigation make no investigation and write no draft', async ({ page }) => {
    await page.clock.install();
    // an investigation of their own, made while they could still save
    await openOneEntity(page, SOURCE, 'AC-1');
    const own = new URL(page.url()).pathname;
    await asViewer(page);
    const writes = writesOf(page);

    await page.goto(`/${SOURCE}/entity/account/AC-2`);
    await expect(pill(page)).toBeVisible();
    await expect(banner(page)).toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/explore');

    await page.goto(own);
    await investigationShown(page);
    await expect(pill(page)).toBeVisible();
    await canvasOf(page).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await page.keyboard.press('p');
    await page.clock.runFor(60_000);
    await page.goto('/investigations');
    await expect(page.getByRole('tab', { name: /^Investigations/ })).toBeVisible();

    expect(writes).toEqual([]);
  });

  test('the evidence packs tab says that packs are not for the role', async ({ page }) => {
    await asViewer(page);
    await page.goto('/investigations?tab=evidence');
    await expect(page.getByRole('tab', { name: 'Evidence packs · not available' })).toHaveAttribute('aria-selected', 'true');
    const panel = page.getByRole('tabpanel');
    await expect(panel).toContainText('Evidence packs are not available to your role');
    await expect(panel).toContainText('Viewers cannot create or open evidence packs. An administrator can change your role.');
    await expect(panel).toContainText('You can still explore investigations. Saving and exporting are not available to Viewers.');
    await expect(panel.getByRole('table')).toHaveCount(0);
    await expect(panel.getByRole('button')).toHaveCount(0);
    await expectInsideViewport(page, { panel });
  });
});

test.describe('a pattern from Home for a Viewer', () => {
  test.use({ baseURL: 'http://127.0.0.1:4175' });

  test.beforeEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  test('a pattern from Home with nothing open makes no investigation', async ({ page }) => {
    // Home is the start page only once an investigation exists, so one is made before the person is a Viewer
    await openOneEntity(page, SOURCE, 'AC-1');
    await asViewer(page);
    const writes = writesOf(page);
    await page.goto('/');
    await page.getByRole('combobox', { name: 'Patterns for' }).selectOption(SOURCE);
    await page.getByRole('button', { name: 'Run Shared devices' }).click();
    await expect(patternsPanel(page)).toBeVisible();
    await expect(banner(page)).toBeVisible();
    await expect(pill(page)).toBeVisible();
    const save = page.getByRole('button', { name: 'Save', exact: true });
    const views = page.getByRole('button', { name: /^Views/ });
    await expect(save).toBeDisabled();
    await expect(views).toBeDisabled();
    await expect(exporting(page)).toHaveAttribute('aria-disabled', 'true');
    await expectInsideViewport(page, { banner: banner(page), pill: pill(page), save, views, export: exporting(page) }, { bottom: true });
    await expectNoScroll('the pill', pill(page));

    await patternsPanel(page).getByRole('button', { name: 'Search the source' }).click();
    await patternsPanel(page).getByRole('searchbox', { name: 'Search the source' }).fill('AC-1');
    await patternsPanel(page).getByLabel('Starting account').selectOption({ label: 'account AC-1' });
    await patternsPanel(page).getByRole('button', { name: 'Run pattern' }).click();
    await patternsPanel(page).getByRole('button', { name: 'Add to graph' }).click();
    await expect(patternsPanel(page).getByText(/^Added \d+ entit(y|ies)/)).toBeVisible();
    await expect(pill(page)).toBeVisible();
    expect(writes).toEqual([]);
  });
});
