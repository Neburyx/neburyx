import { degreePreviewRequestSchema, expandRequestSchema, investigationResponseSchema, sourceProfileSchema } from '@neburyx/contracts';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { boxOf, expectBox, styleOf } from './support/regions.ts';
import { canvasOf, drawing, openSample, openWithDraft, screenOf, tabTo } from './support/workspace.ts';

const toggle = (page: Page): Locator => page.locator('.table-toggle');
const drawer = (page: Page): Locator => page.getByRole('region', { name: 'Table', exact: true });
const dataRows = (page: Page): Locator => drawer(page).locator('[role="row"][data-row]');
const menu = (page: Page): Locator => page.getByRole('menu');
const item = (page: Page, name: string | RegExp): Locator => menu(page).getByRole('menuitem', { name });
const bar = (page: Page): Locator => page.getByRole('toolbar', { name: 'Selection actions' });
const scope = (page: Page): Locator => page.getByRole('group', { name: 'Graph scope' });
const css = async (target: Locator, property: string): Promise<string | undefined> => (await styleOf(target, [property]))[property];
const pick = (row: Locator): Locator => row.locator('[data-column="1"]');
const copyBox = (page: Page): Locator => page.locator('.copy-result');

/** The result box as the frames draw it: 380 by 32, its words 14 in and 7.5 down, in Inter 12 on 17. */
async function expectBoxLook(page: Page, tone: { readonly background: string; readonly color: string }): Promise<void> {
  await expectBox('the result box', copyBox(page), { width: 380, height: 32 });
  expect(await styleOf(copyBox(page), ['background-color', 'color', 'font-size', 'line-height', 'border-radius', 'box-shadow', 'padding-left', 'padding-top'])).toEqual({
    'background-color': tone.background,
    color: tone.color,
    'font-size': '12px',
    'line-height': '17px',
    'border-radius': '6px',
    'box-shadow': 'rgba(38, 49, 73, 0.12) 0px 4px 14px 0px',
    'padding-left': '14px',
    'padding-top': '7.5px',
  });
  expect(await css(copyBox(page), 'font-family')).toBe(await css(page.locator('body'), 'font-family'));
}

/** 8 under the bar's outer edge and centred on it, once the bar has found its place. */
async function expectUnderBar(page: Page): Promise<void> {
  await expect
    .poll(async () => {
      const [box, above] = [await boxOf(copyBox(page)), await boxOf(bar(page))];
      return { gap: Math.round(box.y - above.y - above.height), centred: Math.abs(box.x + box.width / 2 - (above.x + above.width / 2)) <= 0.5 };
    })
    .toEqual({ gap: 8, centred: true });
}

const reads = (page: Page): Promise<string[]> => menu(page).locator('[role="menuitem"], [role="separator"]').evaluateAll((parts) => parts.map((part) => (part.getAttribute('role') === 'separator' ? '—' : (part.textContent ?? ''))));

async function openTable(page: Page, query: string): Promise<void> {
  await openSample(page, query);
  await toggle(page).click();
  await expect(drawer(page)).toBeVisible();
  await page.mouse.move(0, 0);
}

interface Pack {
  readonly source: string;
  readonly type: string;
  readonly prefix: string;
  /** The stand-in server that has the source. */
  readonly server: string;
}

const BANKING: Pack = { source: 'banking-demo', type: 'account', prefix: 'AC', server: 'http://127.0.0.1:4173' };
const CLAIMS: Pack = { source: 'claims-demo', type: 'claimant', prefix: 'CL', server: 'http://127.0.0.1:4175' };

/** An investigation of three loaded entities of the pack's source, with the table open. */
async function openAccounts(page: Page, pack: Pack = BANKING): Promise<void> {
  await openWithDraft(page, [1, 2, 3].map((n) => `${pack.prefix}-${n}`), (index) => ({ x: -index * 200, y: index * 120 }), pack);
  await page.reload();
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '3');
  await page.waitForLoadState('networkidle');
  await toggle(page).click();
  await page.mouse.move(0, 0);
}

/** An investigation of the pack whose source changed, read back with one saved relationship between its first two entities, with the table open. */
async function openChangedAccounts(page: Page, pack: Pack, sourceState: 'repointed' | 'removed'): Promise<void> {
  const id = await openWithDraft(page, [1, 2, 3].map((n) => `${pack.prefix}-${n}`), (index) => ({ x: -index * 200, y: index * 120 }), pack);
  // the stand-in server cannot change the source of an investigation that already holds a relationship, so the read is answered as the API answers such a one
  await page.route((url) => url.pathname === `/v1/investigations/${id}`, async (route) => {
    const read = investigationResponseSchema.parse(await (await route.fetch()).json());
    const edge = { t: 'LINK', from: { t: pack.type, id: `${pack.prefix}-1` }, to: { t: pack.type, id: `${pack.prefix}-2` }, id: 'L-1' };
    const queryContext = { ...read.draft.queryContext, loaded: { ...read.draft.queryContext.loaded, edges: [edge] } };
    await route.fulfill({ json: { ...read, investigation: { ...read.investigation, sourceState }, draft: { ...read.draft, queryContext } } });
  });
  await page.reload();
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '3');
  await page.waitForLoadState('networkidle');
  await toggle(page).click();
  await page.mouse.move(0, 0);
}

/** Adds relationship types named `LINK` to a source's profile, from the one type to each of the others given. */
async function routeLinks(page: Page, source: string, from: (types: readonly string[]) => readonly (readonly [string, string])[], recordLink = false): Promise<void> {
  await page.route((url) => url.pathname === `/v1/sources/${source}/profile`, async (route) => {
    const profile = sourceProfileSchema.parse(await (await route.fetch()).json());
    const [first] = profile.relationshipTypes;
    if (first === undefined) throw new Error('NO_RELATIONSHIP_TYPE');
    const linked = from(profile.entityTypes.map((entry) => entry.type)).map(([start, end]) => ({ ...first, type: 'LINK', from: start, to: end, recordLink }));
    await route.fulfill({ json: { ...profile, relationshipTypes: [...profile.relationshipTypes, ...linked] } });
  });
}

/** Answers each expansion with one new neighbor and the relationship to it, which the stand-in server cannot do. */
async function routeExpansion(page: Page): Promise<void> {
  await page.route((url) => url.pathname === '/v1/graph/preview-expansion', async (route) => {
    const body = degreePreviewRequestSchema.parse(route.request().postDataJSON());
    const total = { value: 1, quality: 'exact', scope: 'relationships' };
    await route.fulfill({ json: { ref: { sourceId: body.sourceId, ...body.ref }, total, byType: [], byNeighborType: [{ entityType: body.ref.entityType, count: total }], warnings: [], pageSize: 25, heavyOpThreshold: 500 } });
  });
  await page.route((url) => url.pathname === '/v1/graph/expand', async (route) => {
    const body = expandRequestSchema.parse(route.request().postDataJSON());
    const type = body.neighborTypes[0] ?? body.ref.entityType;
    const anchor = { sourceId: body.sourceId, ...body.ref };
    const neighbor = { sourceId: body.sourceId, entityType: type, stableId: `N-${body.ref.stableId}` };
    const edge = { ref: { sourceId: body.sourceId, type: 'LINK', from: anchor.entityType, to: type, stableId: `R-${body.ref.stableId}` }, from: anchor, to: neighbor, type: 'LINK', direction: 'from-to', semantics: 'stored', properties: [], evidenceRefs: [], qualityFlags: [] };
    const node = { ref: neighbor, display: { title: `${type} ${neighbor.stableId}`, type }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } };
    await route.fulfill({ json: { ref: anchor, pageSize: 25, nodes: [node], edges: [edge], pages: body.neighborTypes.map((neighborType) => ({ neighborType, returned: neighborType === type ? 1 : 0, hasMore: false, matchingTotal: { value: neighborType === type ? 1 : 0, quality: 'exact', scope: 'relationships' } })), warnings: [] } });
  });
}

const pathsPanel = (page: Page): Locator => page.getByRole('complementary', { name: 'Bounded path search' });
const comparison = (page: Page): Locator => page.getByRole('complementary', { name: 'Compare' });

interface Action {
  readonly name: string;
  readonly done: (page: Page, pack: Pack) => Promise<void>;
}

const ACTIONS: readonly Action[] = [
  { name: 'Hide', done: async (page) => expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '1') },
  { name: 'Pin', done: async (page) => expect(bar(page).getByRole('button', { name: 'Unpin' })).toBeVisible() },
  {
    name: 'Expand',
    done: async (page, pack) => {
      await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '5');
      await expect(drawer(page).getByRole('tab', { name: /^Relationships/ })).toHaveText('Relationships 2');
      await expect(dataRows(page).getByRole('rowheader').filter({ hasText: `N-${pack.prefix}-` })).toHaveCount(2);
      await expect(bar(page)).toContainText('2 selected');
    },
  },
  {
    name: 'Find paths between',
    done: async (page, pack) => {
      await expect(pathsPanel(page).getByLabel('From', { exact: true })).toHaveValue(new RegExp(`${pack.prefix}-1`));
      await expect(pathsPanel(page).getByLabel('To', { exact: true })).toHaveValue(new RegExp(`${pack.prefix}-2`));
    },
  },
  { name: 'Show only these', done: async (page) => expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '2') },
  { name: 'Compare', done: async (page) => expect(comparison(page).getByRole('columnheader')).toHaveCount(3) },
];

/** What an action leaves on the canvas, the table, the scope lines and its panel, and every read it sends with what it sends. */
async function outcome(page: Page, pack: Pack, action: Action, act: () => Promise<void>): Promise<Record<string, unknown>> {
  await routeExpansion(page);
  // the stand-in claims source maps no relationship of its own, so nothing would be offered to expand
  if (pack === CLAIMS) await routeLinks(page, pack.source, () => [[pack.type, pack.type]]);
  await openAccounts(page, pack);
  await pick(dataRows(page).nth(0)).click();
  await pick(dataRows(page).nth(1)).click({ modifiers: ['Shift'] });
  await page.waitForLoadState('networkidle');
  const asked: string[] = [];
  const record = (request: { method(): string; url(): string; postData(): string | null }): void => {
    const { pathname, search } = new URL(request.url());
    if (!pathname.startsWith('/v1') || pathname.endsWith('/draft')) return;
    // each run opens an investigation of its own
    asked.push(`${request.method()} ${pathname}${search} ${request.postData() ?? ''}`.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id'));
  };
  page.on('request', record);
  await act();
  await action.done(page, pack);
  await page.waitForLoadState('networkidle');
  page.off('request', record);
  const panel = pathsPanel(page).or(comparison(page));
  return {
    scope: await scope(page).innerText(),
    drawn: await canvasOf(page).getAttribute('data-drawn-entities'),
    entities: await dataRows(page).getByRole('rowheader').allInnerTexts(),
    tabs: await drawer(page).getByRole('tab').allInnerTexts(),
    bar: await bar(page).getByRole('button').allInnerTexts(),
    panel: (await panel.count()) === 0 ? '' : await panel.innerText(),
    ends: await pathsPanel(page).getByRole('combobox', { name: /^(From|To)$/ }).evaluateAll((fields) => fields.map((field) => (field instanceof HTMLInputElement ? field.value : ''))),
    asked: asked.sort(),
  };
}

async function chooseByKeyboard(page: Page, name: RegExp): Promise<void> {
  await expect(menu(page)).toBeVisible();
  const target = item(page, name);
  for (let step = 0; step < 15; step += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) break;
    await page.keyboard.press('ArrowDown');
  }
  await expect(target).toBeFocused();
  await page.keyboard.press('Enter');
}

async function menuOfTwoByKeyboard(page: Page): Promise<void> {
  await dataRows(page).nth(0).focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Shift+Space');
  await page.keyboard.press('Shift+F10');
}

for (const pack of [BANKING, CLAIMS]) {
  test.describe(`the actions of a table row beside the selection bar’s, on ${pack.source}`, () => {
    test.use({ baseURL: pack.server });

    for (const action of ACTIONS) {
      test(`does with ${action.name} from a row what the selection bar does, and asks the same`, async ({ page }) => {
        const byRow = await outcome(page, pack, action, async () => {
          await pick(dataRows(page).nth(0)).click({ button: 'right' });
          await item(page, new RegExp(`^${action.name}`)).click();
        });
        const byBar = await outcome(page, pack, action, () => bar(page).getByRole('button', { name: new RegExp(`^${action.name}`) }).click());
        expect(byRow).toEqual(byBar);
      });
    }
  });
}

for (const pack of [BANKING, CLAIMS]) {
  for (const sourceState of ['repointed', 'removed'] as const) {
    test.describe(`a relationship row on ${pack.source} whose source was ${sourceState}`, () => {
      test.use({ baseURL: pack.server });

      test('has no Inspect link and no Inspect in its menu, as the canvas offers no evidence', async ({ page }) => {
        await openChangedAccounts(page, pack, sourceState);
        await expect(dataRows(page).first().locator('.table-inspect')).toBeVisible();
        await drawer(page).getByRole('tab', { name: /^Relationships/ }).click();
        await expect(dataRows(page)).toHaveCount(1);
        await expect(dataRows(page).first().locator('.table-inspect')).toHaveCount(0);
        await pick(dataRows(page).first()).click({ button: 'right' });
        await expect(menu(page)).toBeVisible();
        const offered = await reads(page);
        expect(offered.filter((words) => /^(Inspect|Why is this|View supporting|Open source record)/.test(words))).toEqual([]);
        expect(offered).toEqual([expect.stringMatching(/^Open .*\(From\)$/), expect.stringMatching(/^Open .*\(To\)$/), '—', expect.stringMatching(/^Copy ID/)]);
        await expectBox('the relationship row’s menu', menu(page), { width: 248, height: 133 });
        await expect(menu(page).locator('.menu-header-title')).toHaveText('Saved relationship');
      });

      test('heads the canvas’s relationship menu and lists nothing under it', async ({ page }) => {
        await openChangedAccounts(page, pack, sourceState);
        await toggle(page).click();
        await expect(drawer(page)).toBeHidden();
        const [from, to] = [await screenOf(page, `${pack.prefix}-1`), await screenOf(page, `${pack.prefix}-2`)];
        await page.mouse.click((from.x + to.x) / 2, (from.y + to.y) / 2, { button: 'right' });
        await expect(menu(page).locator('.menu-header-title')).toHaveText('Saved relationship');
        await expect(menu(page).locator('.menu-header-detail')).toHaveText('Saved layout · not read');
        await expect(menu(page).getByRole('menuitem')).toHaveCount(0);
        await expectBox('the canvas’s relationship menu', menu(page), { width: 300, height: 56 });
        const box = await boxOf(menu(page));
        const [title, detail] = [await boxOf(menu(page).locator('.menu-header-title')), await boxOf(menu(page).locator('.menu-header-detail'))];
        expect(title.x - box.x).toBeCloseTo(15, 0);
        expect(Math.abs(title.y - box.y - 13)).toBeLessThanOrEqual(1);
        expect(Math.abs(detail.y - box.y - 30)).toBeLessThanOrEqual(1);
        await page.keyboard.press('Escape');
        await expect(menu(page)).toHaveCount(0);
      });

      test('offers neither Expand nor Find paths between on the bar or a row of several, and no way into Paths', async ({ page }) => {
        await openChangedAccounts(page, pack, sourceState);
        await pick(dataRows(page).nth(0)).click();
        await pick(dataRows(page).nth(1)).click({ modifiers: ['Shift'] });
        await expect(bar(page).getByRole('button')).toHaveText(['Compare', 'Group', 'Pin', 'Hide', 'Show only these', 'Copy IDs', '']);
        // the frame rounds each word's width up, so the bar and its actions come within a pixel each of it
        const widths = await bar(page).locator('.selection-action:not(.selection-clear)').evaluateAll((actions) => actions.map((action) => action.getBoundingClientRect().width));
        for (const [index, drawn] of [90, 73, 55, 64, 132, 89].entries()) expect(Math.abs((widths[index] ?? 0) - drawn), `action ${index} of the selection bar`).toBeLessThan(1);
        const whole = await boxOf(bar(page));
        expect(whole.height).toBeCloseTo(41, 0);
        expect(Math.abs(whole.width - 646)).toBeLessThanOrEqual(4);
        await pick(dataRows(page).nth(1)).click({ button: 'right' });
        await expect(menu(page).locator('.menu-header-title')).toHaveText('2 selected');
        expect((await reads(page)).filter((words) => /^(Expand|Find paths)/.test(words))).toEqual([]);
        await page.keyboard.press('Escape');
        const asked: string[] = [];
        page.on('request', (request) => void (new URL(request.url()).pathname.startsWith('/v1/graph/') && asked.push(request.url())));
        await pick(dataRows(page).nth(2)).click();
        await page.keyboard.press('Shift+P');
        await expect(pathsPanel(page)).toHaveCount(0);
        await pick(dataRows(page).nth(2)).click({ button: 'right' });
        expect((await reads(page)).filter((words) => /^Find paths/.test(words))).toEqual([]);
        await expect(item(page, /^Expand/)).toHaveAttribute('aria-disabled', 'true');
        await page.keyboard.press('Escape');
        await page.getByRole('button', { name: 'Close inspector' }).click();
        await toggle(page).click();
        await expect(drawer(page)).toBeHidden();
        const at = await screenOf(page, `${pack.prefix}-3`);
        await page.mouse.click(at.x, at.y, { button: 'right' });
        await expect(menu(page).locator('.menu-header-detail')).toHaveText('Saved layout · not read');
        expect((await reads(page)).filter((words) => /^Find paths/.test(words))).toEqual([]);
        expect(asked).toEqual([]);
      });

      test('keeps Inspect on an entity row, which opens the inspector', async ({ page }) => {
        await openChangedAccounts(page, pack, sourceState);
        await dataRows(page).first().locator('.table-inspect').click();
        await expect(page.getByRole('complementary', { name: 'Inspector' })).toBeVisible();
      });
    });
  }
}

test.describe('the actions of a table row', () => {
  for (const action of ACTIONS) {
    test(`does ${action.name} by the keyboard alone from the row menu`, async ({ page }) => {
      await routeExpansion(page);
      await openAccounts(page);
      await menuOfTwoByKeyboard(page);
      await chooseByKeyboard(page, new RegExp(`^${action.name}`));
      await action.done(page, BANKING);
    });
  }

  for (const [name, done] of [
    ['Why is this relationship here?', (page: Page) => expect(page.getByRole('complementary', { name: 'Relationship evidence' })).toBeVisible()],
    ['View supporting records', (page: Page) => expect(page.getByRole('complementary', { name: 'Relationship evidence' })).toBeVisible()],
  ] as const) {
    test(`does ${name} by the keyboard from a relationship row`, async ({ page }) => {
      await openTable(page, '?evidence=on');
      await drawer(page).getByRole('tab', { name: /^Relationships/ }).click();
      await dataRows(page).nth(0).focus();
      await page.keyboard.press('Shift+F10');
      await chooseByKeyboard(page, new RegExp(`^${name.replace('?', '\\?')}`));
      await done(page);
    });
  }

  // the sample page binds no path search, so this one runs on an investigation, whose relationship arrives by expanding
  test('does Find paths between endpoints by the keyboard from a relationship row', async ({ page }) => {
    await routeExpansion(page);
    await openAccounts(page);
    await dataRows(page).nth(0).focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('e');
    const relationships = drawer(page).getByRole('tab', { name: /^Relationships [1-9]/ });
    await expect(relationships).toBeVisible();
    await relationships.click();
    await dataRows(page).nth(0).focus();
    await page.keyboard.press('Escape');
    await expect(drawer(page).locator('[role="row"][aria-selected="true"]')).toHaveCount(0);
    await page.keyboard.press('Shift+F10');
    await chooseByKeyboard(page, /^Find paths between endpoints/);
    await expect(pathsPanel(page).getByLabel('From', { exact: true })).toHaveValue(/\S/);
    await expect(pathsPanel(page).getByLabel('To', { exact: true })).toHaveValue(/\S/);
  });

  test('does Open source record by the keyboard from a relationship row that offers it', async ({ page }) => {
    await routeExpansion(page);
    await routeLinks(page, 'banking-demo', (types) => types.map((type) => ['account', type] as const), true);
    await openAccounts(page);
    await dataRows(page).nth(0).focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('e');
    const relationships = drawer(page).getByRole('tab', { name: /^Relationships [1-9]/ });
    await expect(relationships).toBeVisible();
    await relationships.click();
    await dataRows(page).nth(0).focus();
    await page.keyboard.press('Escape');
    await expect(drawer(page).locator('[role="row"][aria-selected="true"]')).toHaveCount(0);
    await page.keyboard.press('Shift+F10');
    await chooseByKeyboard(page, /^Open source record/);
    // with no record read yet, the item opens the evidence that holds the records
    await expect(page.getByRole('complementary', { name: 'Relationship evidence' })).toBeVisible();
  });

  for (const [side, column] of [['left', 0], ['right', -1]] as const) {
    test(`keeps the whole tip of a long name on the screen, with the menu at the ${side} edge, by pointer and by keyboard`, async ({ page }) => {
      await openTable(page, '');
      const long = 'A name that no menu of this width can hold, '.repeat(12);
      const cell = dataRows(page).nth(0).locator('[role="rowheader"], [role="gridcell"]').nth(column === 0 ? 0 : column);
      for (const by of ['pointer', 'keyboard'] as const) {
        if (by === 'pointer') await (column === 0 ? pick(dataRows(page).nth(0)).click({ button: 'right', position: { x: 1, y: 10 } }) : cell.click({ button: 'right' }));
        else {
          await dataRows(page).nth(0).focus();
          await page.keyboard.press('Shift+F10');
        }
        await expect(menu(page)).toBeVisible();
        const header = menu(page).locator('.menu-header-title');
        await header.evaluate((element, text) => void (element.textContent = text), long);
        await header.hover();
        const tip = page.getByRole('tooltip').filter({ hasText: 'A name that no menu' });
        await expect(tip).toBeVisible();
        const [box, size] = [await boxOf(tip), page.viewportSize()];
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(size?.width ?? 0);
        expect(box.y + box.height).toBeLessThanOrEqual(size?.height ?? 0);
        await page.keyboard.press('Escape');
        await page.mouse.move(0, 0);
      }
    });
  }

  test('keeps canvas, table and scope lines together through Show only these and its Undo', async ({ page }) => {
    await openAccounts(page);
    await pick(dataRows(page).nth(0)).click({ button: 'right' });
    await item(page, 'Show only these').click();
    await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '1');
    await expect(dataRows(page)).toHaveCount(1);
    await expect(scope(page).locator('p').nth(2)).toHaveText('2 entities hidden by Show only these · Undo · Show 2');
    await expect(scope(page).getByRole('button', { name: /^Show \d/ })).toHaveCount(1);
    await scope(page).getByRole('button', { name: 'Undo Show only these' }).click();
    await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '3');
    await expect(dataRows(page)).toHaveCount(3);
    await expect(scope(page).locator('p')).toHaveCount(2);
  });

  test('offers the step’s Undo where Show only these has left the table no row, and it brings canvas, table and scope lines back', async ({ page }) => {
    await routeExpansion(page);
    await openAccounts(page);
    await dataRows(page).nth(0).focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('e');
    await expect(drawer(page).getByRole('tab', { name: /^Relationships/ })).toHaveText('Relationships 1');
    await dataRows(page).filter({ hasText: /AC-2/ }).click({ button: 'right', position: { x: 60, y: 10 } });
    await item(page, 'Show only these').click();
    await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '1');
    await drawer(page).getByRole('tab', { name: /^Relationships/ }).click();
    const empty = drawer(page).locator('.table-empty');
    await expect(empty.locator('.table-empty-text')).toHaveText('No rows: Show only these has hidden every loaded relationship on the canvas.');
    await expect(empty.getByRole('button')).toHaveText(['Undo']);
    await expect(scope(page).locator('p').nth(2)).toHaveText('3 entities hidden by Show only these · Undo · Show 3');
    const undo = empty.getByRole('button', { name: 'Undo Show only these' });
    expect((await boxOf(undo)).height).toBeCloseTo(32, 0);
    await tabTo(page, undo);
    await page.keyboard.press('Enter');
    await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '4');
    await expect(drawer(page).getByRole('tab', { name: /^Relationships/ })).toHaveText('Relationships 1');
    await expect(dataRows(page)).toHaveCount(1);
    await expect(dataRows(page).nth(0)).toBeFocused();
    await expect(scope(page).locator('p')).toHaveCount(2);
  });

  test('counts the step’s entities as hidden from view, with Show, after a reload', async ({ page }) => {
    await openAccounts(page);
    const id = page.url().split('/').pop() ?? '';
    await pick(dataRows(page).nth(0)).click({ button: 'right' });
    await item(page, 'Show only these').click();
    await expect(scope(page).locator('p')).toHaveCount(3);
    const storedHidden = async (): Promise<number> => {
      const body = investigationResponseSchema.parse(await (await page.request.get(`/v1/investigations/${id}`)).json());
      return body.draft.layout.nodes.filter((node) => node.hidden).length;
    };
    await expect.poll(storedHidden, { message: 'the autosave stored what the step hid', timeout: 20_000 }).toBe(2);
    await page.reload();
    await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '1');
    await expect(scope(page).locator('p')).toHaveCount(2);
    await expect(scope(page).locator('p').nth(0)).toContainText('2 hidden from view · Show 2');
    await toggle(page).click();
    await expect(dataRows(page)).toHaveCount(1);
    await scope(page).getByRole('button', { name: /^Show 2/ }).click();
    await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '3');
    await expect(dataRows(page)).toHaveCount(3);
  });

  test('keeps only the kept member’s group of collapsed groups, and Undo brings every group back', async ({ page }) => {
    await openSample(page);
    await page.getByRole('group', { name: 'Tools' }).getByRole('button', { name: 'Group loaded nodes' }).click();
    const panel = page.locator('.group-panel');
    await panel.getByRole('radio', { name: 'Entity type' }).click();
    await panel.getByRole('button', { name: 'Collapse all' }).click();
    await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '0');
    const cards = async (): Promise<number> => (await drawing(page)).cards.length;
    await expect.poll(cards).toBeGreaterThan(1);
    const groups = await cards();
    await toggle(page).click();
    await expect(dataRows(page)).toHaveCount(10);
    await pick(dataRows(page).nth(0)).click({ button: 'right' });
    await item(page, 'Show only these').click();
    await expect(dataRows(page)).toHaveCount(1);
    await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '0');
    await expect(scope(page).locator('p').nth(2)).toHaveText('9 entities hidden by Show only these · Undo · Show 9');
    // a group with no kept member is not drawn
    await expect.poll(cards).toBe(1);
    await scope(page).getByRole('button', { name: 'Undo Show only these' }).click();
    await expect(dataRows(page)).toHaveCount(10);
    await expect.poll(cards).toBe(groups);
  });

  test('opens and acts by the keyboard alone, and copies the IDs to the clipboard', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await openAccounts(page);
    await tabTo(page, drawer(page).getByRole('tab', { selected: true }));
    await tabTo(page, dataRows(page).nth(0));
    await expect(dataRows(page).nth(0)).toBeFocused();
    await page.keyboard.press('Space');
    await page.keyboard.press('ControlOrMeta+c');
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('AC-');
    const one = await page.evaluate(() => navigator.clipboard.readText());
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Shift+F10');
    await expect(menu(page)).toBeVisible();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).not.toBe(one);
    expect((await page.evaluate(() => navigator.clipboard.readText())).split('\n')).toHaveLength(3);
    await expect(copyBox(page)).toHaveText('Copied 3 IDs');
    // the box takes no focus: it stays in the table, where the menu was
    await expect.poll(() => page.evaluate(() => document.activeElement?.closest('.table-drawer') !== null)).toBe(true);
    await page.keyboard.press('p');
    await expect(bar(page).getByRole('button', { name: 'Unpin' })).toBeVisible();
    await page.keyboard.press('Delete');
    await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '0');
  });

  test('says under the bar, in a red box of the frames’ size, that a refused copy copied nothing', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.reject(new Error('denied')) } });
    });
    await openAccounts(page);
    await pick(dataRows(page).nth(0)).click();
    await pick(dataRows(page).nth(1)).click({ modifiers: ['Shift'] });
    await bar(page).getByRole('button', { name: 'Copy IDs' }).click();
    await expect(page.locator('.copy-announcement[role="alert"]')).toHaveText('Could not copy. Nothing was copied.');
    await expect(copyBox(page)).toHaveText('Could not copy. Nothing was copied.');
    await expectBoxLook(page, { background: 'rgb(253, 238, 238)', color: 'rgb(184, 38, 38)' });
    await expectUnderBar(page);
    // an action that says nothing leaves the refusal standing
    await bar(page).getByRole('button', { name: 'Pin' }).click();
    await expect(bar(page).getByRole('button', { name: 'Unpin' })).toBeVisible();
    await expect(copyBox(page)).toHaveText('Could not copy. Nothing was copied.');
    await pick(dataRows(page).nth(2)).click({ modifiers: ['Shift'] });
    await expect(copyBox(page)).toHaveCount(0);
  });

  test('says under the bar, in a green box, how many IDs it copied, and takes the box away after 4 seconds', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await openAccounts(page);
    await pick(dataRows(page).nth(0)).click();
    await pick(dataRows(page).nth(1)).click({ modifiers: ['Shift'] });
    await page.clock.install();
    await bar(page).getByRole('button', { name: 'Copy IDs' }).click();
    await expect(copyBox(page)).toHaveText('Copied 2 IDs');
    await expectBoxLook(page, { background: 'rgb(234, 245, 238)', color: 'rgb(41, 92, 61)' });
    await expectUnderBar(page);
    await page.clock.runFor(4000);
    await expect(copyBox(page)).toHaveCount(0);
  });

  test('stands the box where the bar would when one row is copied from its menu', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await openAccounts(page);
    await pick(dataRows(page).nth(0)).click({ button: 'right' });
    await item(page, /^Copy ID/).click();
    await expect(bar(page)).toHaveCount(0);
    await expect(copyBox(page)).toHaveText('Copied 1 ID');
    await expectBoxLook(page, { background: 'rgb(234, 245, 238)', color: 'rgb(41, 92, 61)' });
    // centred on the canvas, at the bar's height or clear below the scope lines, over neither them nor the tool strip
    await expect
      .poll(async () => {
        const [box, canvas, lines, tools] = await Promise.all([boxOf(copyBox(page)), boxOf(page.locator('.canvas-region')), boxOf(scope(page)), boxOf(page.locator('.region-tool-strip'))]);
        const apart = (other: typeof box): boolean => box.x >= other.x + other.width || other.x >= box.x + box.width || box.y >= other.y + other.height || other.y >= box.y + box.height;
        return { centred: Math.abs(box.x + box.width / 2 - (canvas.x + canvas.width / 2)) <= 1, top: box.y - canvas.y, clear: apart(lines) && apart(tools) };
      })
      .toEqual({ centred: true, top: 22, clear: true });
  });

  test('draws the menus at the size of their frames', async ({ page }) => {
    await openTable(page, '?compare=on&evidence=on');
    await pick(dataRows(page).nth(0)).click({ button: 'right' });
    await expect(menu(page)).toBeVisible();
    expect((await reads(page)).map((part) => part.replace(/(⌘C|Ctrl\+C|↵|⌫|Del|E|P)$/, ''))).toEqual(['Show relationships', '—', 'Inspect', '—', 'Expand', 'Find paths between', 'Pin', 'Hide', 'Show only these', '—', 'Copy ID']);
    expect((await boxOf(menu(page))).height).toBeGreaterThanOrEqual(289);
    expect((await boxOf(menu(page))).height).toBeLessThanOrEqual(293);
    expect((await boxOf(menu(page))).width).toBeCloseTo(248, 0);
    expect(await css(menu(page), 'border-top-left-radius')).toBe('8px');
    await page.keyboard.press('Escape');

    await pick(dataRows(page).nth(1)).click({ modifiers: ['Shift'] });
    await pick(dataRows(page).nth(1)).click({ button: 'right' });
    await expect(menu(page).locator('.menu-header-title')).toHaveText('2 selected');
    await expect(item(page, /^Compare/)).toBeVisible();
    await page.keyboard.press('Escape');

    await drawer(page).getByRole('tab', { name: /^Relationships/ }).click();
    await pick(dataRows(page).nth(0)).click({ button: 'right' });
    await expect(item(page, 'Why is this relationship here?')).toBeVisible();
    await expect(menu(page).getByRole('menuitem', { name: /^Highlight endpoints/ })).toHaveCount(0);
    expect((await boxOf(menu(page))).width).toBeCloseTo(248, 0);
  });

  test('keeps a menu opened upward where it stands when a sentence comes at its foot', async ({ page }) => {
    await openAccounts(page);
    // the last row stands low enough that its menu opens above the pointer
    const row = pick(dataRows(page).nth(2));
    await row.click({ button: 'right' });
    const paths = item(page, /^Find paths between/);
    await expect(menu(page)).toBeVisible();
    const [menuBefore, itemBefore] = [await boxOf(menu(page)), await boxOf(paths)];
    expect(menuBefore.y).toBeLessThan((await boxOf(row)).y);
    await paths.click();
    await expect(menu(page).getByRole('status')).toHaveText('Select two entities.');
    const [menuAfter, itemAfter] = [await boxOf(menu(page)), await boxOf(paths)];
    expect(menuAfter.height).toBeGreaterThan(menuBefore.height);
    expect(menuAfter.y + menuAfter.height).toBeLessThanOrEqual((page.viewportSize()?.height ?? 0) - 8);
    // it moves only as far as the foot would leave the viewport
    expect(itemBefore.y - itemAfter.y).toBeCloseTo(Math.max(0, menuBefore.y + menuAfter.height - ((page.viewportSize()?.height ?? 0) - 8)), 0);
  });

  test('shows a refusal of the bar in its box under the bar', async ({ page }) => {
    await openTable(page, '?compare=on');
    await pick(dataRows(page).nth(0)).click();
    await drawer(page).getByRole('tab', { name: /^Relationships/ }).click();
    await pick(dataRows(page).nth(0)).click({ modifiers: ['Shift'] });
    await bar(page).getByRole('button', { name: /^Compare/ }).click();
    const refusal = bar(page).locator('.selection-refusal');
    await expect(refusal).toBeVisible();
    const [box, over] = [await boxOf(refusal), await boxOf(bar(page))];
    expect(box.width).toBeCloseTo(380, 0);
    expect(box.height).toBeCloseTo(32, 0);
    expect(box.y - (over.y + over.height)).toBeCloseTo(8, 0);
    expect(Math.abs(box.x + box.width / 2 - (over.x + over.width / 2))).toBeLessThan(1);
    expect(await css(refusal, 'background-color')).toBe('rgb(255, 243, 215)');
    expect(await css(refusal, 'color')).toBe('rgb(153, 97, 13)');
    expect(await css(refusal, 'box-shadow')).toBe('rgba(38, 49, 73, 0.12) 0px 4px 14px 0px');
  });
});
