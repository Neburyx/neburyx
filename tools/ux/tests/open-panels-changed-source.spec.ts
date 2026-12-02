import { expect, test, type Locator, type Page } from '@playwright/test';
import { ERROR_TABLE, degreePreviewRequestSchema, expandRequestSchema, sourceProfileSchema } from '@neburyx/contracts';
import { expectNoSourceRead, investigationOf, recordRequests } from './support/requests.ts';
import { canvasOf, menuOf, openOneEntity } from './support/workspace.ts';

const SOURCE = 'banking-demo';
const TYPE = 'account';
const LINE = 'This source changed. No source reads run.';
const AUTOSAVE_DELAY_MS = 3000;
const STATES = ['repointed', 'removed'] as const;
type ChangedState = (typeof STATES)[number];

const ref = (stableId: string) => ({ sourceId: SOURCE, entityType: TYPE, stableId });
const nodeOf = (stableId: string) => ({ ref: ref(stableId), display: { title: stableId, type: TYPE }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } });
const edgeOf = (from: string, to: string) => ({
  ref: { sourceId: SOURCE, type: 'TRANSFERRED_TO', from: TYPE, to: TYPE, stableId: `E-${from}-${to}` },
  from: ref(from),
  to: ref(to),
  type: 'TRANSFERRED_TO',
  direction: 'from-to',
  semantics: 'stored',
  properties: [],
  evidenceRefs: ['AUTH-77102'],
  qualityFlags: [],
});
// a code the request banner shows is not shown in the panel, so the panel's own failure line (with its Retry) comes from a code with no banner cause
const failure = () => ({ status: ERROR_TABLE.INTERNAL_ERROR.status, json: { error: { code: 'INTERNAL_ERROR', message: ERROR_TABLE.INTERNAL_ERROR.message, retryable: ERROR_TABLE.INTERNAL_ERROR.retryable, traceId: 'tr-ux' } } });

/**
 * The source changes on the server while the tab has the investigation open; the tab learns it the way a person's tab does: a rename is refused, and its Reload reads the record again.
 * The draft is saved first (past the autosave delay), as a refused autosave would tell the tab nothing.
 */
async function changeSource(page: Page, sourceState: ChangedState): Promise<void> {
  await page.waitForTimeout(AUTOSAVE_DELAY_MS + 500);
  await recordRequests(page).settled();
  expect((await page.request.post('/__support/set-source-state', { data: { id: investigationOf(page), sourceState } })).status()).toBe(200);
  await page.getByRole('button', { name: 'Investigation menu' }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  const dialog = page.getByRole('dialog', { name: 'Rename investigation' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Renamed after the change');
  await page.keyboard.press('Enter');
  await dialog.getByRole('button', { name: 'Reload' }).click();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('banner', { name: 'Investigation' }).getByText('Read-only', { exact: true })).toBeVisible();
}

async function expectOff(controls: readonly Locator[], line: Locator): Promise<void> {
  const id = await line.getAttribute('id');
  expect(id).not.toBeNull();
  for (const control of controls) {
    const off = await control.evaluate((element) => element.matches(':disabled') || element.getAttribute('aria-disabled') === 'true');
    expect(off, `${await control.evaluate((element) => element.outerHTML.slice(0, 120))} is off`).toBe(true);
    expect((await control.getAttribute('aria-describedby'))?.split(' '), 'it names the line').toContain(id);
  }
}

async function pressEach(page: Page, controls: readonly Locator[], operation: string): Promise<void> {
  const recorder = recordRequests(page);
  for (const control of controls) {
    const [native, name] = await control.evaluate((element) => [element.matches(':disabled'), element.getAttribute('aria-label') ?? element.textContent ?? element.localName] as const);
    if (native) {
      // a disabled control takes no focus, so the keyboard cannot reach it: focusing it from script leaves the focus where it was
      await control.focus();
      expect(await control.evaluate((element) => element === document.activeElement), `${name} is skipped by the keyboard`).toBe(false);
      await control.click({ force: true });
    } else {
      expect(await control.getAttribute('aria-disabled'), `${name} is marked off`).toBe('true');
      await control.focus();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Space');
      await control.click({ force: true });
    }
    await recorder.settled();
    expectNoSourceRead(recorder.take(), `${operation}: ${name}`);
  }
}

test.describe('the canary of the off check', () => {
  test('fails on a control that is still on', async ({ page }) => {
    await openOneEntity(page, SOURCE, 'AC-1');
    const on = page.getByRole('button', { name: 'Paths', exact: true });
    await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<p id="canary-line">line</p>'));
    await expect(expectOff([on], page.locator('#canary-line'))).rejects.toThrow();
  });
});

const pathsPanel = (page: Page) => page.getByRole('complementary', { name: 'Bounded path search' });

async function openPaths(page: Page): Promise<void> {
  await openOneEntity(page, SOURCE, 'AC-1');
  await page.getByRole('button', { name: 'Paths', exact: true }).click();
  await expect(pathsPanel(page).getByRole('heading', { name: 'Bounded path search' })).toBeVisible();
}

async function chooseEnd(page: Page, label: 'From' | 'To', id: string): Promise<void> {
  await pathsPanel(page).getByLabel(label, { exact: true }).fill(id);
  await pathsPanel(page).getByRole('listbox', { name: `${label} results` }).getByRole('option', { name: new RegExp(id) }).first().click();
}

const allowedToggle = (page: Page): Locator => pathsPanel(page).getByRole('button', { name: /^Allowed relationships/ });

async function pathsControls(page: Page): Promise<Locator[]> {
  const panel = pathsPanel(page);
  const boxes = await panel.getByRole('group', { name: 'Allowed relationships' }).getByRole('checkbox').all();
  return [panel.getByLabel('From', { exact: true }), panel.getByLabel('To', { exact: true }), panel.getByLabel('Max hops'), panel.getByLabel('Direction'), panel.getByLabel('Result cap'), allowedToggle(page), ...boxes, panel.getByRole('button', { name: 'Find paths' })];
}

const expandPanel = (page: Page) => page.getByRole('complementary', { name: 'Expand relationships' });
const card = (page: Page) => expandPanel(page).getByRole('region', { name: 'Node' });
const exact = (value: number) => ({ value, quality: 'exact', scope: 'relationships' });

async function answerPreview(page: Page, fail = false): Promise<void> {
  await page.route((url) => url.pathname === '/v1/graph/preview-expansion', async (route) => {
    if (fail) return route.fulfill(failure());
    const body = degreePreviewRequestSchema.parse(route.request().postDataJSON());
    return route.fulfill({ json: { ref: { sourceId: body.sourceId, ...body.ref }, total: exact(40), byType: [], byNeighborType: [{ entityType: TYPE, count: exact(40) }], warnings: [], pageSize: 25, heavyOpThreshold: 500 } });
  });
}

type ExpandReply = 'page' | 'fail' | 'refused-second' | 'empty-window' | 'narrowed-end' | 'nothing-matches';

async function answerExpand(page: Page, reply: ExpandReply): Promise<void> {
  let asked = 0;
  await page.route((url) => url.pathname === '/v1/graph/expand', async (route) => {
    asked += 1;
    const body = expandRequestSchema.parse(route.request().postDataJSON());
    // the answer holds one page for each neighbor type asked, in the order asked; only the clicked type has relationships
    if (reply === 'fail') return route.fulfill(failure());
    if (reply === 'refused-second' && asked > 1) return route.fulfill({ status: 409, json: { error: { code: 'CURSOR_INVALIDATED', message: ERROR_TABLE.CURSOR_INVALIDATED.message, retryable: false, traceId: 'tr-ux' } } });
    const start = { sourceId: body.sourceId, ...body.ref };
    if (reply === 'empty-window') {
      return route.fulfill({ json: { ref: start, pageSize: 25, window: { from: '2026-11-24T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z' }, nodes: [], edges: [], pages: body.neighborTypes.map((neighborType) => ({ neighborType, returned: 0, hasMore: false, matchingTotal: { value: 0, quality: 'exact', scope: 'expand:window' }, window: { applied: 'full', notAppliedTo: [], undatedLeftOut: 0 } })), warnings: [] } });
    }
    if (reply === 'nothing-matches') return route.fulfill({ json: { ref: start, pageSize: 25, nodes: [], edges: [], pages: body.neighborTypes.map((neighborType) => ({ neighborType, returned: 0, hasMore: false, matchingTotal: exact(0) })), warnings: [] } });
    if (reply === 'narrowed-end') return route.fulfill({ json: { ref: start, pageSize: 25, nodes: [nodeOf('AC-77')], edges: [edgeOf(body.ref.stableId, 'AC-77')], pages: body.neighborTypes.map((neighborType) => ({ neighborType, returned: 1, hasMore: false, matchingTotal: exact(40) })), warnings: [] } });
    return route.fulfill({ json: { ref: start, pageSize: 25, nodes: [nodeOf('AC-77')], edges: [edgeOf(body.ref.stableId, 'AC-77')], pages: body.neighborTypes.map((neighborType) => (neighborType === TYPE ? { neighborType, returned: 1, hasMore: true, nextCursor: `v1.page.${asked}`, matchingTotal: exact(40) } : { neighborType, returned: 0, hasMore: false, matchingTotal: exact(0) })), warnings: [] } });
  });
}

async function openExpand(page: Page): Promise<void> {
  await openOneEntity(page, SOURCE, 'AC-1');
  await canvasOf(page).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  await page.keyboard.press('ContextMenu');
  await menuOf(page).first().getByRole('menuitem', { name: 'Expand by type', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(expandPanel(page)).toBeVisible();
}

async function loadFirst(page: Page): Promise<void> {
  await expandPanel(page).getByRole('combobox', { name: /Time window/ }).selectOption({ label: 'All time' });
  await expandPanel(page).getByRole('button', { name: 'Load 25 per type' }).click();
}

const panelLine = (page: Page): Locator => expandPanel(page).locator('.supernode-form').getByText(LINE);

async function expandControls(page: Page): Promise<Locator[]> {
  const panel = expandPanel(page);
  const neighbors = await panel.getByRole('checkbox').all();
  expect(neighbors.length).toBeGreaterThan(1);
  return [
    panel.getByRole('combobox', { name: 'Relationship type' }),
    ...neighbors,
    panel.getByRole('button', { name: 'Invert selection' }),
    panel.getByRole('button', { name: 'Select all' }),
    panel.getByRole('combobox', { name: /Time window/ }),
    panel.getByRole('combobox', { name: 'Rank by' }),
    panel.getByRole('button', { name: 'Add filter' }),
    panel.getByRole('spinbutton', { name: 'Page size per type' }),
    panel.getByRole('button', { name: 'Load 25 per type' }),
  ];
}

for (const sourceState of STATES) {
  test.describe(`an open Paths panel when the source is ${sourceState}`, () => {
    test('turns off every field and Find paths with the line under the Find paths row, keeps the result and the evidence already read, and sends nothing', async ({ page }) => {
      await page.route((url) => url.pathname === '/v1/graph/paths', (route) =>
        route.fulfill({ json: { status: 'ok', paths: [{ hops: 2, steps: [{ from: ref('AC-1'), to: ref('AC-2'), relationshipType: 'TRANSFERRED_TO', evidenceRefs: ['AUTH-77102'] }, { from: ref('AC-2'), to: ref('AC-3'), relationshipType: 'TRANSFERRED_TO', evidenceRefs: ['AUTH-77102'] }] }], nodes: ['AC-1', 'AC-2', 'AC-3'].map(nodeOf), edges: [edgeOf('AC-1', 'AC-2'), edgeOf('AC-2', 'AC-3')], capReached: false, partial: false, elapsedMs: 420, warnings: [] } }),
      );
      // the evidence of the first step's relationship is read for real in the tab, so the read the tab holds is answered here
      await page.route((url) => url.pathname.startsWith('/v1/edges/'), (route) => route.fulfill({ json: { ref: edgeOf('AC-1', 'AC-2').ref, type: 'TRANSFERRED_TO', semantics: 'stored', from: { ref: ref('AC-1'), title: 'AC-1', type: 'Account' }, to: { ref: ref('AC-2'), title: 'AC-2', type: 'Account' }, properties: [], qualityFlags: [], evidence: { status: 'available', records: [{ sourceRecordId: 'AUTH-77102', linkable: false }] } } }));
      await openPaths(page);
      await chooseEnd(page, 'From', 'AC-1');
      await chooseEnd(page, 'To', 'AC-2');
      await pathsPanel(page).getByRole('button', { name: 'Find paths' }).click();
      await pathsPanel(page).getByRole('button', { name: /Path 1/ }).click();
      await pathsPanel(page).getByRole('button', { name: 'Add to graph' }).click();
      // the first save gives the investigation its record id, and the tab drops the reads it holds when that id arrives, so the evidence is read after it
      await page.waitForTimeout(AUTOSAVE_DELAY_MS + 500);
      await recordRequests(page).settled();
      await pathsPanel(page).getByRole('button', { name: 'Evidence · AUTH-77102 ↗' }).first().click();
      await expect(page.getByRole('complementary', { name: 'Relationship evidence' })).toBeVisible();
      // closing the panel while the read is on its way cancels it, so the read is let to finish first
      await expect(page.getByRole('complementary', { name: 'Relationship evidence' }).getByText('AUTH-77102').first()).toBeVisible();
      await page.keyboard.press('Escape');
      await allowedToggle(page).click();
      await expect(pathsPanel(page).getByRole('group', { name: 'Allowed relationships' })).toBeVisible();
      await changeSource(page, sourceState);
      const line = pathsPanel(page).getByText(LINE);
      await expect(line).toHaveClass(/\bsearch-panel-note\b/);
      await expect(line.locator('xpath=preceding-sibling::*[1]').getByRole('button', { name: 'Find paths' })).toHaveCount(1);
      const controls = await pathsControls(page);
      // a removed source has no profile, so its menu lists no type
      if (sourceState === 'repointed') expect(controls.length).toBeGreaterThan(7);
      await expectOff(controls, line);
      await expect(pathsPanel(page).getByText('Choose at least one relationship type.')).toHaveCount(0);
      if (sourceState === 'removed') await expect(allowedToggle(page)).toContainText('None');
      await expect(pathsPanel(page).getByText('1 path · 0.42 s · cap not reached')).toBeVisible();
      const steps = pathsPanel(page).getByRole('list', { name: 'Steps' }).getByRole('listitem');
      await expect(steps.nth(0).getByRole('button', { name: 'Evidence · AUTH-77102 ↗' })).toBeVisible();
      await expect(steps.nth(1).getByRole('button')).toHaveCount(0);
      await expect(steps.nth(1).getByText('Evidence · AUTH-77102')).toBeVisible();
      await pressEach(page, controls, 'pressing the Paths controls');
      await expect(pathsPanel(page).getByText('1 path · 0.42 s · cap not reached')).toBeVisible();
    });

    // the Try again of an end's failed search goes when its field is left, which the click on the investigation menu does, so the unit tests prove it
    test('turns off the Retry of a failed search for paths', async ({ page }) => {
      await page.route((url) => url.pathname === '/v1/graph/paths', (route) => route.fulfill(failure()));
      await openPaths(page);
      await chooseEnd(page, 'From', 'AC-1');
      await chooseEnd(page, 'To', 'AC-2');
      await pathsPanel(page).getByRole('button', { name: 'Find paths' }).click();
      await expect(pathsPanel(page).getByRole('button', { name: 'Retry' })).toBeVisible();
      await changeSource(page, sourceState);
      const line = pathsPanel(page).getByText(LINE);
      const retries = [pathsPanel(page).getByRole('button', { name: 'Retry' })];
      await expectOff(retries, line);
      await pressEach(page, retries, 'pressing the Paths retry');
    });
  });

  test.describe(`an open Expand relationships panel when the source is ${sourceState}`, () => {
    test('turns off every control of the panel and the card, each naming its own line, keeps the counts, sends nothing, and Collapse still collapses', async ({ page }) => {
      await answerPreview(page);
      await answerExpand(page, 'page');
      await openExpand(page);
      await loadFirst(page);
      await expect(card(page).getByRole('button', { name: 'Load 25 more: Account' })).toBeVisible();
      await changeSource(page, sourceState);
      const line = panelLine(page);
      await expect(line).toHaveClass(/\bneighbor-types-note\b/);
      await expect(line.locator('xpath=preceding-sibling::*[1]')).toHaveText('Load 25 per type');
      const controls = await expandControls(page);
      await expectOff(controls, line);
      const onCard = card(page).getByText(LINE);
      await expect(onCard.locator('xpath=preceding-sibling::*[1]')).toHaveClass('supernode-card-loaded');
      expect(await onCard.getAttribute('id')).not.toBe(await line.getAttribute('id'));
      await expectOff([card(page).getByRole('button', { name: 'Load 25 more: Account' })], onCard);
      if (sourceState === 'removed') {
        for (const note of ['None of the relationship types here has a date', 'These relationships have no observed time', 'No property of these types can be filtered']) await expect(expandPanel(page).getByText(note, { exact: false })).toHaveCount(0);
      }
      await expect(card(page).getByText(/1 loaded/).first()).toBeVisible();
      await pressEach(page, [...controls, card(page).getByRole('button', { name: 'Load 25 more: Account' })], 'pressing the Expand controls');
      const recorder = recordRequests(page);
      const collapse = card(page).getByRole('button', { name: 'Collapse' });
      await expect(collapse).not.toHaveAttribute('aria-disabled', 'true');
      await collapse.click();
      await recorder.settled();
      expectNoSourceRead(recorder.take(), 'Collapse');
      await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '1');
    });

    test('turns off the Retry of a failed preview', async ({ page }) => {
      await answerPreview(page, true);
      await openExpand(page);
      const retry = expandPanel(page).getByRole('button', { name: 'Retry' });
      await expect(retry).toBeVisible();
      await changeSource(page, sourceState);
      await expectOff([retry], panelLine(page));
      await pressEach(page, [retry], 'pressing the preview Retry');
    });

    test('turns off the Retry of a failed expansion', async ({ page }) => {
      await answerPreview(page);
      await answerExpand(page, 'fail');
      await openExpand(page);
      await loadFirst(page);
      const retry = expandPanel(page).getByRole('button', { name: 'Retry' });
      await expect(retry).toBeVisible();
      await changeSource(page, sourceState);
      await expectOff([retry], panelLine(page));
      await pressEach(page, [retry], 'pressing the expansion Retry');
    });

    test('turns off Start over for this type on the card', async ({ page }) => {
      await answerPreview(page);
      await answerExpand(page, 'refused-second');
      await openExpand(page);
      await loadFirst(page);
      await card(page).getByRole('button', { name: 'Load 25 more: Account' }).click();
      const startOver = card(page).getByRole('button', { name: 'Start over for this type: Account' });
      await expect(startOver).toBeVisible();
      await changeSource(page, sourceState);
      await expectOff([startOver], card(page).getByText(LINE));
      await pressEach(page, [startOver], 'pressing Start over');
    });

    test('turns off Show all time in the panel and on the card', async ({ page }) => {
      await answerPreview(page);
      await answerExpand(page, 'empty-window');
      await openExpand(page);
      await expandPanel(page).getByRole('combobox', { name: /Time window/ }).selectOption({ label: 'Last 7 days' });
      await expandPanel(page).getByRole('button', { name: 'Load 25 per type' }).click();
      await expect(card(page).getByRole('button', { name: 'Show all time: Account' })).toBeVisible();
      await changeSource(page, sourceState);
      // the panel offers it once for each neighbor type whose window left nothing (how many types the mapping still names depends on the changed source)
      const inForm = expandPanel(page).locator('.supernode-form').getByRole('button', { name: /^Show all time/ });
      await expect(inForm.first()).toBeVisible();
      const onCard = card(page).getByRole('button', { name: 'Show all time: Account' });
      await expectOff(await inForm.all(), panelLine(page));
      await expectOff([onCard], card(page).getByText(LINE));
      await pressEach(page, [...(await inForm.all()), onCard], 'pressing Show all time');
    });

    test('turns off a populated filter row', async ({ page }) => {
      await answerPreview(page);
      await answerExpand(page, 'page');
      await openExpand(page);
      // a filter needs a property every ticked neighbor type declares, so the choice is narrowed to the one type that has some
      await expandPanel(page).getByRole('combobox', { name: 'Relationship type' }).selectOption('TRANSFERRED_TO');
      await expandPanel(page).getByRole('button', { name: 'Add filter' }).click();
      const row = expandPanel(page).getByRole('group', { name: 'Filter 1' });
      await row.getByRole('combobox', { name: 'Filter 1: Property' }).selectOption({ index: 0 });
      await row.getByRole('textbox', { name: 'Filter 1: Value' }).fill('active');
      await changeSource(page, sourceState);
      const controls = [...(await row.getByRole('combobox').all()), ...(await row.getByRole('textbox').all()), row.getByRole('button', { name: 'Remove filter 1' }), expandPanel(page).getByRole('button', { name: 'Clear filters' })];
      expect(controls.length).toBeGreaterThan(3);
      await expectOff(controls, panelLine(page));
      await pressEach(page, controls, 'pressing the filter row');
      await expect(row.getByRole('textbox', { name: 'Filter 1: Value' })).toHaveValue('active');
    });

    test('turns off the days of a custom time window', async ({ page }) => {
      await answerPreview(page);
      await openExpand(page);
      await expandPanel(page).getByRole('combobox', { name: /Time window/ }).selectOption({ label: 'Other number of days' });
      const days = expandPanel(page).getByRole('textbox', { name: 'Days' });
      await days.fill('45');
      await changeSource(page, sourceState);
      await expectOff([days, expandPanel(page).getByRole('combobox', { name: /Time window/ })], panelLine(page));
      await pressEach(page, [days], 'pressing the days');
      await expect(days).toHaveValue('45');
    });

    test('turns off Rank by and its Order, which keep their values', async ({ page }) => {
      // banking-demo declares no sortable property, so the profile the tab reads gets one on the type that is expanded
      await page.route((url) => url.pathname === `/v1/sources/${SOURCE}/profile`, async (route) => {
        const profile = sourceProfileSchema.parse(await (await route.fetch()).json());
        await route.fulfill({ json: { ...profile, entityTypes: profile.entityTypes.map((entity) => (entity.type === TYPE ? { ...entity, sortable: ['openedAt'] } : entity)) } });
      });
      await answerPreview(page);
      await openExpand(page);
      await expandPanel(page).getByRole('combobox', { name: 'Relationship type' }).selectOption('TRANSFERRED_TO');
      const rankBy = expandPanel(page).getByRole('combobox', { name: 'Rank by' });
      await rankBy.selectOption({ index: 1 });
      const order = expandPanel(page).getByRole('combobox', { name: 'Order' });
      await order.selectOption('asc');
      const ranked = await rankBy.inputValue();
      expect(ranked).not.toBe('');
      await changeSource(page, sourceState);
      await expectOff([rankBy, order], panelLine(page));
      await pressEach(page, [rankBy, order], 'pressing Rank by and Order');
      await expect(rankBy).toHaveValue(ranked);
      await expect(order).toHaveValue('asc');
    });

    test('turns off the From and To dates of a custom time window', async ({ page }) => {
      await answerPreview(page);
      await openExpand(page);
      await expandPanel(page).getByRole('combobox', { name: /Time window/ }).selectOption({ label: 'Dates (UTC)' });
      const from = expandPanel(page).getByRole('textbox', { name: 'From (UTC date)' });
      const to = expandPanel(page).getByRole('textbox', { name: 'To (UTC date)' });
      await from.fill('2026-03-01');
      await to.fill('2026-03-31');
      await changeSource(page, sourceState);
      await expectOff([from, to], panelLine(page));
      await pressEach(page, [from, to], 'pressing the dates');
      await expect(from).toHaveValue('2026-03-01');
      await expect(to).toHaveValue('2026-03-31');
    });

    test('turns off both Clear filters after a filter matched nothing, and keeps the rows and the result', async ({ page }) => {
      await answerPreview(page);
      await answerExpand(page, 'nothing-matches');
      await openExpand(page);
      await expandPanel(page).getByRole('combobox', { name: 'Relationship type' }).selectOption('TRANSFERRED_TO');
      await expandPanel(page).getByRole('button', { name: 'Add filter' }).click();
      const row = expandPanel(page).getByRole('group', { name: 'Filter 1' });
      await row.getByRole('combobox', { name: 'Filter 1: Property' }).selectOption({ index: 0 });
      await row.getByRole('textbox', { name: 'Filter 1: Value' }).fill('active');
      await loadFirst(page);
      await expect(expandPanel(page).getByText(/Nothing matches these filters\./)).toBeVisible();
      await changeSource(page, sourceState);
      const clears = expandPanel(page).getByRole('button', { name: 'Clear filters' });
      await expect(clears).toHaveCount(2);
      const both = await clears.all();
      await expectOff(both, panelLine(page));
      await pressEach(page, both, 'pressing Clear filters');
      await expect(row.getByRole('textbox', { name: 'Filter 1: Value' })).toHaveValue('active');
      await expect(expandPanel(page).getByText(/Nothing matches these filters\./)).toBeVisible();
    });

    test('turns off Load 25 more over all sourced types on the card', async ({ page }) => {
      await answerPreview(page);
      await answerExpand(page, 'narrowed-end');
      await openExpand(page);
      await expandPanel(page).getByRole('combobox', { name: 'Relationship type' }).selectOption('TRANSFERRED_TO');
      await loadFirst(page);
      const overAll = card(page).getByRole('button', { name: 'Load 25 more, over all sourced types: Account' });
      await expect(overAll).toBeVisible();
      await changeSource(page, sourceState);
      await expectOff([overAll], card(page).getByText(LINE));
      await pressEach(page, [overAll], 'pressing Load 25 more over all');
    });

    test('keeps the reason of Collapse when nothing was loaded, not the line of the changed source', async ({ page }) => {
      await answerPreview(page);
      await openExpand(page);
      await changeSource(page, sourceState);
      const collapse = card(page).getByRole('button', { name: 'Collapse' });
      await expect(collapse).toHaveAttribute('aria-disabled', 'true');
      const reasonId = await collapse.getAttribute('aria-describedby');
      expect(reasonId).not.toBeNull();
      expect(reasonId).not.toBe(await card(page).getByText(LINE).getAttribute('id'));
      await expect(page.locator(`[id="${reasonId}"]`)).toHaveText('Nothing was loaded from this node.');
    });
  });
}
