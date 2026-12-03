import { expandRequestSchema, readRefsRequestSchema } from '@neburyx/contracts';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { all, drawer, entity, firstLink, opened, tab, type Shape } from './support/fixture-shape.ts';
import { asked, expectNoSourceRead, investigationOf, recordRequests, sourceReadCounts, type Recorded } from './support/requests.ts';
import { asViewer, closedInvestigation, holdOrFail, investigationShown, openFixture } from './support/states.ts';
import { canvasOf, menuOf } from './support/workspace.ts';

type Recorder = ReturnType<typeof recordRequests>;

const row = (page: Page, key: string): Locator => drawer(page).locator(`[role="row"][data-item="${key.replaceAll('"', '\\"')}"]`);
const bar = (page: Page): Locator => page.getByRole('toolbar', { name: 'Selection actions' });
const pick = (target: Locator): Locator => target.locator('[data-column="1"]');

/** Opens T1 with the table drawn and nothing left to ask, and starts a new recording from there: every check below starts from this. */
async function fresh(page: Page, recorder: Recorder): Promise<Shape> {
  const shape = await opened(page);
  await expect(drawer(page).locator('[aria-rowcount]')).toBeVisible();
  await recorder.settled();
  recorder.take();
  return shape;
}

/** What one way of doing a thing asks, from the moment it starts until nothing it started is open and nothing new is asked. */
/** What an action sends, as recorded: every request from its start until the page is quiet, before any comparison drops or rewrites one. */
async function captured(recorder: Recorder, act: () => Promise<void>): Promise<readonly Recorded[]> {
  recorder.take();
  await act();
  await recorder.settled();
  return recorder.take();
}

async function asks(page: Page, recorder: Recorder, act: () => Promise<void>): Promise<readonly string[]> {
  return asked(await captured(recorder, act), investigationOf(page));
}

async function columnsMenu(page: Page): Promise<Locator> {
  const menu = page.getByRole('dialog', { name: 'Columns' });
  if ((await menu.count()) === 0) await page.getByRole('group', { name: 'Tools' }).getByRole('button', { name: 'Table columns' }).click();
  await expect(menu).toBeVisible();
  return menu;
}

/** Walks the canvas by the keyboard to an entity or relationship and leaves the focus on it. */
async function walkTo(page: Page, key: string): Promise<void> {
  await canvasOf(page).focus();
  await page.keyboard.press('Enter');
  for (let step = 0; step < 30 && (await canvasOf(page).getAttribute('data-focused-element')) !== key; step += 1) await page.keyboard.press('Tab');
  await expect(canvasOf(page)).toHaveAttribute('data-focused-element', key);
}

async function selectOnCanvas(page: Page, key: string): Promise<void> {
  await walkTo(page, key);
  await page.keyboard.press('Space');
}

async function selectRows(page: Page, keys: readonly string[]): Promise<void> {
  const [first, ...rest] = keys;
  if (first === undefined) return;
  await pick(row(page, first)).click();
  for (const key of rest) await pick(row(page, key)).click({ modifiers: ['ControlOrMeta'] });
}

/** Answers an expansion with nothing new, the same for both ways of asking it, since the support server has no expansion of its own. */
async function routeExpand(page: Page): Promise<void> {
  await page.route((url) => url.pathname === '/v1/graph/expand', async (route) => {
    const body = expandRequestSchema.parse(route.request().postDataJSON());
    await route.fulfill({ json: { ref: { sourceId: body.sourceId, ...body.ref }, pageSize: 25, nodes: [], edges: [], pages: body.neighborTypes.map((neighborType) => ({ neighborType, returned: 0, hasMore: false, matchingTotal: { value: 0, quality: 'exact', scope: 'relationships' } })), warnings: [] } });
  });
}

const menuItem = (page: Page, name: string): Locator => menuOf(page).first().getByRole('menuitem', { name: new RegExp(`^${name.replace(/[?()]/g, '\\$&')}`) });

/** The state of each item of the menu open now: its words without the key hint, and whether it can be chosen. */
const itemStates = (page: Page): Promise<string[]> =>
  menuOf(page)
    .first()
    .getByRole('menuitem')
    .evaluateAll((items) => items.map((item) => `${(item.querySelector('.menu-label')?.textContent ?? item.textContent ?? '').trim()}:${item.getAttribute('aria-disabled') ?? 'false'}`));

const stateOf = (items: readonly string[], name: string): string | undefined => items.find((item) => item.startsWith(name))?.split(':').at(-1);

interface Operation {
  readonly name: string;
  /** What the operation needs first; it is not recorded. */
  readonly arrange?: (page: Page, shape: Shape) => Promise<void>;
  readonly run: (page: Page, shape: Shape) => Promise<void>;
}

async function groupByType(page: Page): Promise<void> {
  await drawer(page).getByRole('button', { name: /^Group by: / }).click();
  await page.getByRole('menu', { name: 'Group by' }).getByRole('menuitemradio', { name: /^Type/ }).click();
  await expect(drawer(page).locator('[role="treegrid"]')).toBeVisible();
}

const searchFor = async (page: Page, shape: Shape): Promise<void> => void (await drawer(page).getByRole('textbox', { name: 'Search rows' }).fill(`${shape.fixture.toLowerCase()}-1`));

const OPERATIONS: readonly Operation[] = [
  {
    name: 'close and reopen the drawer',
    run: async (page) => {
      await page.locator('.table-toggle').click();
      await expect(drawer(page)).toBeHidden();
      await page.locator('.table-toggle').click();
      await expect(drawer(page)).toBeVisible();
    },
  },
  {
    name: 'switch tabs',
    run: async (page) => {
      await tab(page, 'Relationships').click();
      await expect(tab(page, 'Relationships')).toHaveAttribute('aria-selected', 'true');
      await tab(page, 'Entities').click();
      await expect(tab(page, 'Entities')).toHaveAttribute('aria-selected', 'true');
    },
  },
  { name: 'scroll', run: async (page) => void (await drawer(page).locator('.table-body').evaluate((body) => { body.scrollTop = 200; })) },
  {
    name: 'turn a column on and off',
    run: async (page) => {
      const box = (await columnsMenu(page)).locator('.table-columns-properties input[type="checkbox"]').first();
      await box.check();
      await expect(box).toBeChecked();
      await box.uncheck();
      await expect(box).not.toBeChecked();
      await page.keyboard.press('Escape');
    },
  },
  {
    name: 'change the density',
    run: async (page) => {
      const menu = await columnsMenu(page);
      await menu.getByText('Compact', { exact: true }).click();
      await expect(drawer(page).locator('[aria-rowcount]')).toHaveAttribute('data-density', 'compact');
      await menu.getByText('Comfortable', { exact: true }).click();
      await expect(drawer(page).locator('[aria-rowcount]')).not.toHaveAttribute('data-density', 'compact');
      await page.keyboard.press('Escape');
    },
  },
  {
    name: 'sort',
    run: async (page) => {
      const heading = drawer(page).getByRole('columnheader', { name: /^Entity/ });
      await heading.getByRole('button').first().click();
      await expect(heading).toHaveAttribute('aria-sort', 'ascending');
    },
  },
  {
    name: 'filter',
    run: async (page) => {
      await drawer(page).getByRole('columnheader', { name: /^Type/ }).getByRole('button', { name: /^Filter Type/ }).click();
      await page.locator('.table-filter').getByRole('checkbox').first().check();
      await page.keyboard.press('Escape');
      await expect(drawer(page).getByRole('button', { name: 'Filter Type, active' })).toBeVisible();
    },
  },
  {
    name: 'search',
    run: async (page, shape) => {
      await searchFor(page, shape);
      await expect(drawer(page).locator('.table-count')).toBeVisible();
    },
  },
  {
    name: 'clear the search by its ×',
    arrange: searchFor,
    run: async (page) => {
      await drawer(page).getByRole('button', { name: 'Clear the search' }).click();
      await expect(drawer(page).locator('.table-count')).toHaveCount(0);
    },
  },
  {
    name: 'clear all',
    arrange: searchFor,
    run: async (page) => {
      await drawer(page).getByRole('button', { name: 'Clear all filters and search' }).click();
      await expect(drawer(page).locator('.table-count')).toHaveCount(0);
    },
  },
  {
    name: 'group and ungroup',
    run: async (page) => {
      await groupByType(page);
      await drawer(page).getByRole('button', { name: /^Group by: / }).click();
      await page.getByRole('menu', { name: 'Group by' }).getByRole('menuitemradio', { name: /^None/ }).click();
      await expect(drawer(page).locator('[role="grid"]')).toBeVisible();
    },
  },
  {
    name: 'fold and unfold a group',
    arrange: groupByType,
    run: async (page) => {
      const group = drawer(page).locator('[data-group]').first();
      await group.click();
      await expect(group).toHaveAttribute('aria-expanded', 'false');
      await group.click();
      await expect(group).toHaveAttribute('aria-expanded', 'true');
    },
  },
  {
    name: 'copy the table',
    run: async (page) => {
      const menu = await columnsMenu(page);
      await menu.locator('.table-csv-action').first().click();
      await expect(menu.locator('.table-csv-action').first()).toHaveText(/^Copied /);
      await page.keyboard.press('Escape');
    },
  },
  {
    name: 'the empty state\'s Show n, after every entity is hidden',
    arrange: async (page) => {
      await drawer(page).locator('[role="row"][data-row="0"]').focus();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('Shift+F10');
      await menuItem(page, 'Hide').click();
      await expect(drawer(page).getByRole('button', { name: /^Show \d+/ })).toBeVisible();
    },
    run: async (page) => {
      await drawer(page).getByRole('button', { name: /^Show \d+/ }).click();
      await expect(drawer(page).locator('[role="row"][data-item]').first()).toBeVisible();
    },
  },
  {
    name: 'the empty state\'s Reset filters, after every entity type is filtered out',
    arrange: async (page, shape) => {
      await page.getByRole('group', { name: 'Tools' }).getByRole('button', { name: 'Filters' }).click();
      for (const type of [shape.a, shape.b, shape.c]) await page.getByRole('group', { name: 'Entity types' }).getByRole('button', { name: new RegExp(`^${shape.labelOf.get(type) ?? type}`) }).click();
      await expect(drawer(page).getByRole('button', { name: 'Reset filters' })).toBeVisible();
    },
    run: async (page) => {
      await drawer(page).getByRole('button', { name: 'Reset filters' }).click();
      await expect(drawer(page).locator('[role="row"][data-item]').first()).toBeVisible();
    },
  },
];

/** What a row action on one entity is called on the canvas's node menu; Copy ID has no item there, only the copy key. */
const ONE_ROW: readonly (readonly [string, string])[] = [
  ['Expand', 'Expand neighbors'],
  ['Pin', 'Pin position'],
  ['Hide', 'Hide from view'],
];

type Restricted = 'Viewer' | 'closed' | 'repointed' | 'removed';
const RESTRICTED: readonly Restricted[] = ['Viewer', 'closed', 'repointed', 'removed'];
const changed = (state: Restricted): state is 'repointed' | 'removed' => state === 'repointed' || state === 'removed';

/** The draft's autosave delay (`apps/web/src/draft/draft-sync.ts`), which the page's clock is moved past to see a write it holds back. */
const AUTOSAVE_DELAY_MS = 3000;

interface Keys {
  readonly one: string;
  readonly other?: string;
  readonly link?: string;
  readonly from?: string;
  readonly to?: string;
}

/** Opens the state afresh with the table open and nothing left to ask. A Viewer's route is set by the test, once; a closed investigation is opened again by the server's reset after the test. */
async function startIn(page: Page, recorder: Recorder, state: Restricted): Promise<Keys> {
  // a changed source is opened on the whole fixture, so the several-row and relationship actions have items to act on
  const shape = await opened(page, 'T1', '', 'banking-demo', false, changed(state) ? state : undefined);
  if (state === 'closed') {
    await closedInvestigation(page, investigationOf(page));
    await page.reload();
    await investigationShown(page);
    await page.locator('.table-toggle').click();
  }
  await expect(drawer(page).locator('[aria-rowcount]')).toBeVisible();
  await recorder.settled();
  recorder.take();
  // place 3 joins A3 to B2
  return { one: entity(shape, shape.a, 2), other: entity(shape, shape.b, 1), link: firstLink(shape, 3), from: entity(shape, shape.a, 3), to: entity(shape, shape.b, 2) };
}

/** What the page says after an action: its copy result and any menu foot, the words both ways must share. */
const said = (page: Page): Promise<readonly string[]> => page.locator('.copy-result, .menu-foot').allTextContents();

/** The actions a changed source makes unavailable, on the row and on the canvas alike. */
const DISABLED: Readonly<Record<Restricted, readonly string[]>> = { Viewer: [], closed: [], repointed: ['Expand'], removed: ['Expand'] };

interface OneRowAction {
  readonly table: string;
  /** Its counterpart: an item of the canvas's node menu, selecting the entity on the canvas, the copy key, or none, with why. */
  readonly canvas: { readonly menu: string } | 'select' | 'copy key' | { readonly none: string };
  readonly done: (page: Page, keys: Keys) => Promise<void>;
}

const menuClosed = (page: Page): Promise<void> => expect(menuOf(page)).toHaveCount(0);

const ONE_ROW_ACTIONS: readonly OneRowAction[] = [
  { table: 'Show relationships', canvas: 'select', done: async (page) => expect(tab(page, 'Relationships')).toHaveAttribute('aria-selected', 'true') },
  { table: 'Inspect', canvas: 'select', done: async (page) => expect(page.getByRole('complementary', { name: 'Inspector' })).toBeVisible() },
  { table: 'Expand', canvas: { menu: 'Expand neighbors' }, done: menuClosed },
  // with one entity it is refused in the menu's foot; the canvas finds paths between entities only from the selection bar, which shows for several
  { table: 'Find paths between', canvas: { none: 'the canvas finds paths between entities only from the selection bar, which shows only for several selected entities' }, done: async (page) => expect(menuOf(page).locator('.menu-foot')).toHaveText('Select two entities.') },
  { table: 'Pin', canvas: { menu: 'Pin position' }, done: menuClosed },
  { table: 'Hide', canvas: { menu: 'Hide from view' }, done: menuClosed },
  { table: 'Show only these', canvas: { none: 'the canvas offers Show only these on the selection bar, which shows only for several selected entities' }, done: async (page) => expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '1') },
  { table: 'Copy ID', canvas: 'copy key', done: async (page) => expect(page.locator('.copy-result')).toBeVisible() },
];

/** The several-row menu's actions in its order; Inspect opens the row the menu is for, the rest act on the selection as the bar's buttons of the same names do. */
const SEVERAL_ACTIONS: readonly string[] = ['Inspect', 'Expand', 'Find paths between', 'Compare', 'Pin', 'Hide', 'Show only these', 'Copy IDs'];

interface LinkAction {
  readonly table: string;
  readonly canvas: { readonly menu: string } | 'from' | 'to' | 'copy key';
  readonly done: (page: Page, keys: Keys) => Promise<void>;
}

const evidenceOpen = async (page: Page): Promise<void> => expect(page.getByRole('complementary', { name: 'Relationship evidence' })).toBeVisible();

const LINK_ACTIONS: readonly LinkAction[] = [
  { table: 'Open (From)', canvas: 'from', done: async (page, keys) => expect(row(page, keys.from ?? '')).toHaveAttribute('aria-selected', 'true') },
  { table: 'Open (To)', canvas: 'to', done: async (page, keys) => expect(row(page, keys.to ?? '')).toHaveAttribute('aria-selected', 'true') },
  { table: 'Inspect', canvas: { menu: 'Why is this relationship here?' }, done: evidenceOpen },
  { table: 'Why is this relationship here?', canvas: { menu: 'Why is this relationship here?' }, done: evidenceOpen },
  { table: 'View supporting records', canvas: { menu: 'View supporting records' }, done: menuClosed },
  { table: 'Find paths between endpoints', canvas: { menu: 'Find paths between endpoints' }, done: menuClosed },
  { table: 'Copy ID', canvas: 'copy key', done: async (page) => expect(page.locator('.copy-result')).toBeVisible() },
  { table: 'Open source record', canvas: { menu: 'Open source record' }, done: menuClosed },
];

/** The relationship actions that read the source again, which neither menu offers once the source has changed. */
const SOURCE_READING_LINKS: readonly string[] = ['Why is this relationship here?', 'View supporting records', 'Find paths between endpoints', 'Open source record'];
/** The actions on entities that a changed source takes out of the row menus and the bar; one entity's own Expand stays, greyed. */
const GONE_FOR_ONE: readonly string[] = ['Find paths between'];
const GONE_FOR_SEVERAL: readonly string[] = ['Expand', 'Find paths between'];
const oneRowIn = (state: Restricted): readonly OneRowAction[] => (changed(state) ? ONE_ROW_ACTIONS.filter((action) => !GONE_FOR_ONE.includes(action.table)) : ONE_ROW_ACTIONS);
const severalIn = (state: Restricted): readonly string[] => (changed(state) ? SEVERAL_ACTIONS.filter((action) => !GONE_FOR_SEVERAL.includes(action)) : SEVERAL_ACTIONS);
/** What a relationship row's menu offers in a state: on a changed source, neither the source-reading actions nor Inspect, whose canvas counterpart is one of them. */
const linkActionsIn = (state: Restricted): readonly LinkAction[] => (changed(state) ? LINK_ACTIONS.filter((action) => !SOURCE_READING_LINKS.includes(action.table) && action.table !== 'Inspect') : LINK_ACTIONS);

test.describe('the requests table work makes', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] });
  test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  test('the first opening of the drawer reads nothing from the source', async ({ page }) => {
    const recorder = recordRequests(page);
    await openFixture(page, 'T1');
    await recorder.settled();
    recorder.take();
    await page.locator('.table-toggle').click();
    await expect(drawer(page).locator('[aria-rowcount]')).toBeVisible();
    await recorder.settled();
    expectNoSourceRead(recorder.take(), 'the first opening');
  });

  for (const operation of OPERATIONS) {
    test(`${operation.name}, from its own start, reads nothing from the source`, async ({ page }) => {
      const recorder = recordRequests(page);
      const shape = await fresh(page, recorder);
      await operation.arrange?.(page, shape);
      await recorder.settled();
      recorder.take();
      await operation.run(page, shape);
      await recorder.settled();
      expectNoSourceRead(recorder.take(), operation.name);
    });
  }

  test('(canary) the check fails, naming the operation and the route, when a table operation reads the source', async ({ page }) => {
    const recorder = recordRequests(page);
    await fresh(page, recorder);
    await drawer(page).getByRole('columnheader', { name: /^Entity/ }).getByRole('button').first().click();
    await page.evaluate(() => fetch('/v1/graph/coverage', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
    await recorder.settled();
    expect(() => expectNoSourceRead(recorder.take(), 'sort')).toThrow('sort read the source: POST /v1/graph/coverage');
  });

  test('(canary) the check fails on an entity read by GET, as for an action with no canvas counterpart, from the requests as captured', async ({ page }) => {
    const recorder = recordRequests(page);
    await fresh(page, recorder);
    const sent = await captured(recorder, async () => {
      await drawer(page).getByRole('columnheader', { name: /^Entity/ }).getByRole('button').first().click();
      await page.evaluate(() => fetch('/v1/entities/any-source/any-type/any-id'));
    });
    expect(() => expectNoSourceRead(sent, 'sort')).toThrow('sort read the source: GET /v1/entities/{sourceId}/{entityType}/{stableId}');
  });

  test('(canary) a read that an answer starts is waited for and recorded, so a chain of reads cannot pass as one', async ({ page }) => {
    const recorder = recordRequests(page);
    await fresh(page, recorder);
    await page.evaluate(() => {
      const ask = (): Promise<Response> => fetch('/v1/graph/coverage', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      void ask().then(ask);
    });
    await recorder.settled();
    expect(sourceReadCounts(recorder.take())).toEqual({ 'POST /v1/graph/coverage': 2 });
  });

  test('a selection made in the table asks what the same selection on the canvas asks', async ({ page }) => {
    const recorder = recordRequests(page);
    const shape = await fresh(page, recorder);
    const key = entity(shape, shape.a, 1);
    const fromTable = await asks(page, recorder, async () => {
      await pick(row(page, key)).click();
      await expect(row(page, key)).toHaveAttribute('aria-selected', 'true');
    });
    await fresh(page, recorder);
    const fromCanvas = await asks(page, recorder, () => selectOnCanvas(page, key));
    expect(fromTable).toEqual(fromCanvas);
    expect(fromTable.length).toBeGreaterThan(0);
  });

  test('Inspect → on an entity row asks what selecting the entity on the canvas asks', async ({ page }) => {
    const recorder = recordRequests(page);
    const shape = await fresh(page, recorder);
    const key = entity(shape, shape.a, 2);
    const fromTable = await asks(page, recorder, async () => {
      await row(page, key).locator('.table-inspect').click();
      await expect(page.getByRole('complementary', { name: 'Inspector' })).toBeVisible();
    });
    await fresh(page, recorder);
    const fromCanvas = await asks(page, recorder, async () => {
      await selectOnCanvas(page, key);
      await expect(page.getByRole('complementary', { name: 'Inspector' })).toBeVisible();
    });
    expect(fromTable).toEqual(fromCanvas);
  });

  test('Inspect → on a relationship row asks what the canvas\'s Why is this relationship here? asks for it', async ({ page }) => {
    const recorder = recordRequests(page);
    const shape = await fresh(page, recorder);
    const link = firstLink(shape, 3);
    await tab(page, 'Relationships').click();
    await recorder.settled();
    const fromTable = await asks(page, recorder, async () => {
      await row(page, link).locator('.table-inspect').click();
      await expect(page.getByRole('complementary', { name: 'Relationship evidence' })).toBeVisible();
    });
    await fresh(page, recorder);
    const fromCanvas = await asks(page, recorder, async () => {
      await walkTo(page, link);
      await page.keyboard.press('ContextMenu');
      await menuItem(page, 'Why is this relationship here?').click();
      await expect(page.getByRole('complementary', { name: 'Relationship evidence' })).toBeVisible();
    });
    expect(fromTable).toEqual(fromCanvas);
  });

  test('a drill from an entity row asks what selecting its entity on the canvas asks, and its way back asks nothing', async ({ page }) => {
    const recorder = recordRequests(page);
    const shape = await fresh(page, recorder);
    const key = entity(shape, shape.a, 1);
    const fromDrill = await asks(page, recorder, async () => {
      await row(page, key).locator('.table-link').click();
      await expect(tab(page, 'Relationships')).toHaveAttribute('aria-selected', 'true');
    });
    await drawer(page).getByRole('button', { name: /^Back to / }).click();
    await expect(tab(page, 'Entities')).toHaveAttribute('aria-selected', 'true');
    await recorder.settled();
    expectNoSourceRead(recorder.take(), 'the drill\'s way back');
    await fresh(page, recorder);
    expect(fromDrill).toEqual(await asks(page, recorder, () => selectOnCanvas(page, key)));
  });

  for (const end of ['from', 'to'] as const) {
    test(`a drill from a relationship row to its ${end} end asks what selecting that entity on the canvas asks`, async ({ page }) => {
      const recorder = recordRequests(page);
      const shape = await fresh(page, recorder);
      const link = firstLink(shape, 3);
      // the shape's place 3 joins A3 to B2
      const target = end === 'from' ? entity(shape, shape.a, 3) : entity(shape, shape.b, 2);
      await tab(page, 'Relationships').click();
      await recorder.settled();
      const fromDrill = await asks(page, recorder, async () => {
        await row(page, link).locator('.table-link').nth(end === 'from' ? 0 : 1).click();
        await expect(row(page, target)).toHaveAttribute('aria-selected', 'true');
      });
      await fresh(page, recorder);
      expect(fromDrill).toEqual(await asks(page, recorder, () => selectOnCanvas(page, target)));
    });
  }

  for (const [onRow, onCanvas] of ONE_ROW) {
    test(`${onRow} on one row asks what ${onCanvas} on the canvas's node menu asks`, async ({ page }) => {
      await routeExpand(page);
      const recorder = recordRequests(page);
      const shape = await fresh(page, recorder);
      const key = entity(shape, shape.a, 2);
      const done = (): Promise<void> => expect(menuOf(page)).toHaveCount(0);
      await selectOnCanvas(page, key);
      await recorder.settled();
      const fromRow = await asks(page, recorder, async () => {
        await row(page, key).press('Shift+F10');
        await menuItem(page, onRow).click();
        await done();
      });
      await fresh(page, recorder);
      await selectOnCanvas(page, key);
      await recorder.settled();
      const fromCanvas = await asks(page, recorder, async () => {
        await page.keyboard.press('ContextMenu');
        await menuItem(page, onCanvas).click();
        await done();
      });
      expect(fromRow).toEqual(fromCanvas);
    });
  }

  test('Copy ID on one row asks what the copy key on the same entity on the canvas asks', async ({ page }) => {
    const recorder = recordRequests(page);
    const shape = await fresh(page, recorder);
    const key = entity(shape, shape.a, 2);
    await selectOnCanvas(page, key);
    await recorder.settled();
    const fromRow = await asks(page, recorder, async () => {
      await row(page, key).press('Shift+F10');
      await menuItem(page, 'Copy ID').click();
      await expect(page.locator('.copy-result')).toBeVisible();
    });
    await fresh(page, recorder);
    await selectOnCanvas(page, key);
    await recorder.settled();
    const fromCanvas = await asks(page, recorder, async () => {
      await page.keyboard.press('ControlOrMeta+c');
      await expect(page.locator('.copy-result')).toBeVisible();
    });
    expect(fromRow).toEqual(fromCanvas);
  });

  for (const action of ['Expand', 'Find paths between', 'Compare', 'Pin', 'Hide', 'Show only these', 'Copy IDs']) {
    test(`${action} on two selected rows asks what the selection bar's ${action} asks`, async ({ page }) => {
      await routeExpand(page);
      const recorder = recordRequests(page);
      const shape = await fresh(page, recorder);
      const keys = [entity(shape, shape.a, 1), entity(shape, shape.b, 1)];
      const run = async (way: 'row' | 'bar'): Promise<readonly string[]> => {
        await selectRows(page, keys);
        await expect(bar(page)).toContainText('2 selected');
        await recorder.settled();
        return asks(page, recorder, async () => {
          if (way === 'row') {
            await row(page, keys[1] ?? '').press('Shift+F10');
            await menuItem(page, action).click();
          } else await bar(page).getByRole('button', { name: new RegExp(`^${action}`) }).click();
          await expect(menuOf(page)).toHaveCount(0);
        });
      };
      const fromRow = await run('row');
      await fresh(page, recorder);
      expect(fromRow).toEqual(await run('bar'));
    });
  }

  for (const action of ['Why is this relationship here?', 'View supporting records', 'Find paths between endpoints', 'Open source record']) {
    test(`${action} on a relationship row asks what the canvas's relationship menu asks`, async ({ page }) => {
      // the source record opens in a window of its own, which is not this check's
      page.context().on('page', (opened) => void opened.close());
      const recorder = recordRequests(page);
      const shape = await fresh(page, recorder);
      const link = firstLink(shape, 3);
      await tab(page, 'Relationships').click();
      await recorder.settled();
      const fromRow = await asks(page, recorder, async () => {
        await row(page, link).focus();
        await page.keyboard.press('Shift+F10');
        await menuItem(page, action).click();
        await expect(menuOf(page)).toHaveCount(0);
      });
      await fresh(page, recorder);
      const fromCanvas = await asks(page, recorder, async () => {
        await walkTo(page, link);
        await page.keyboard.press('ContextMenu');
        await menuItem(page, action).click();
        await expect(menuOf(page)).toHaveCount(0);
      });
      expect(fromRow).toEqual(fromCanvas);
    });
  }

  test('Copy ID on a relationship row asks what the copy key on the same relationship on the canvas asks', async ({ page }) => {
    const recorder = recordRequests(page);
    const shape = await fresh(page, recorder);
    const link = firstLink(shape, 3);
    await tab(page, 'Relationships').click();
    await recorder.settled();
    const fromRow = await asks(page, recorder, async () => {
      await row(page, link).focus();
      await page.keyboard.press('Shift+F10');
      await menuItem(page, 'Copy ID').click();
      await expect(page.locator('.copy-result')).toBeVisible();
    });
    await fresh(page, recorder);
    const fromCanvas = await asks(page, recorder, async () => {
      await selectOnCanvas(page, link);
      await page.keyboard.press('ControlOrMeta+c');
      await expect(page.locator('.copy-result')).toBeVisible();
    });
    expect(fromRow).toEqual(fromCanvas);
  });

  for (const end of ['From', 'To'] as const) {
    test(`a relationship row's menu asks what the canvas's relationship menu asks on opening, and its Open (${end}) what selecting that entity on the canvas asks`, async ({ page }) => {
      const recorder = recordRequests(page);
      const shape = await fresh(page, recorder);
      const link = firstLink(shape, 3);
      const target = end === 'From' ? entity(shape, shape.a, 3) : entity(shape, shape.b, 2);
      await tab(page, 'Relationships').click();
      await recorder.settled();
      const onRowMenu = await asks(page, recorder, async () => {
        await row(page, link).focus();
        await page.keyboard.press('Shift+F10');
        await expect(menuOf(page)).toHaveCount(1);
      });
      const fromMenu = await asks(page, recorder, async () => {
        await menuOf(page).first().getByRole('menuitem', { name: new RegExp(`^Open .*\\(${end}\\)`) }).click();
        await expect(row(page, target)).toHaveAttribute('aria-selected', 'true');
      });
      await fresh(page, recorder);
      const onCanvasMenu = await asks(page, recorder, async () => {
        await walkTo(page, link);
        await page.keyboard.press('ContextMenu');
        await expect(menuOf(page)).toHaveCount(1);
      });
      await page.keyboard.press('Escape');
      await recorder.settled();
      recorder.take();
      expect(onRowMenu).toEqual(onCanvasMenu);
      expect(fromMenu).toEqual(await asks(page, recorder, () => selectOnCanvas(page, target)));
    });
  }

  test('the profile read failed in the Columns menu and tried again reads the profile once and nothing from the source', async ({ page }) => {
    // a read that never arrives, which the menu offers to try again; an answer in the wrong form is not offered again
    const lost = (url: URL): boolean => url.pathname === '/v1/sources/banking-demo/profile';
    await page.route(lost, (route) => route.abort('failed'));
    const recorder = recordRequests(page);
    await openFixture(page, 'T1');
    await page.locator('.table-toggle').click();
    await page.getByRole('group', { name: 'Tools' }).getByRole('button', { name: 'Table columns' }).click();
    const retry = page.getByRole('dialog', { name: 'Columns' }).getByRole('button', { name: 'Try again to read the source profile for columns' });
    await expect(retry).toBeVisible();
    await page.unroute(lost);
    await recorder.settled();
    recorder.take();
    await retry.click();
    await expect(page.getByRole('dialog', { name: 'Columns' }).locator('.table-columns-properties input[type="checkbox"]').first()).toBeVisible();
    await recorder.settled();
    const recorded = recorder.take();
    expect(recorded.filter((entry) => entry.kind === 'profile read').map((entry) => entry.path)).toEqual(['/v1/sources/banking-demo/profile']);
    expectNoSourceRead(recorded, 'the profile\'s Try again');
  });

  test('the mask switch, its read again failed and then held, reads again each loaded entity under the mask, each named read as often as it is asked', async ({ page }) => {
    const recorder = recordRequests(page);
    const shape = await fresh(page, recorder);
    await selectOnCanvas(page, entity(shape, shape.a, 1));
    const inspector = page.getByRole('complementary', { name: 'Inspector' });
    await inspector.getByRole('tab', { name: 'Properties' }).click();
    await recorder.settled();
    recorder.take();
    const failed = await holdOrFail(page, '/v1/graph/read-refs', 'fail');
    await inspector.getByRole('switch', { name: 'Mask sensitive values' }).click();
    await expect(drawer(page).getByRole('button', { name: 'Try again' })).toBeVisible();
    await failed.undo();
    await recorder.settled();
    const onFailure = recorder.take();
    const held = await holdOrFail(page, '/v1/graph/read-refs', 'hold');
    await drawer(page).getByRole('button', { name: 'Try again' }).click();
    await expect.poll(held.count).toBe(1);
    await expect(drawer(page).locator('.table-synced')).toHaveText('Reading again…');
    await held.undo();
    await expect(drawer(page).locator('.table-synced')).not.toHaveText('Reading again…');
    await recorder.settled();
    const onRetry = recorder.take();
    const refsOf = (entries: readonly Recorded[]): { sourceId: string; entities: string[]; edges: string[]; mask: boolean | undefined }[] =>
      entries
        .filter((entry) => entry.route === '/v1/graph/read-refs')
        .map((entry) => {
          const body = readRefsRequestSchema.parse(JSON.parse(entry.body));
          return {
            sourceId: body.sourceId,
            mask: body.mask,
            entities: body.entities.map((ref) => JSON.stringify(['node', ref.sourceId, ref.entityType, ref.stableId])).sort(),
            edges: body.edges.map((ref) => JSON.stringify(['edge', ref.sourceId, 'stored', ref.type, ref.from, ref.to, ref.stableId])).sort(),
          };
        });
    const entities = all(shape).entities.sort();
    const edges = all(shape).relationships.sort();
    // the entities are read again first and the relationships after them: the failed switch never reached the relationships; Try again reads both
    expect(refsOf(onFailure)).toEqual([{ sourceId: shape.sourceId, mask: true, entities, edges: [] }]);
    expect(refsOf(onRetry)).toEqual([
      { sourceId: shape.sourceId, mask: true, entities, edges: [] },
      { sourceId: shape.sourceId, mask: true, entities: [], edges },
    ]);
    // besides, the coverage of the loaded entities once and the entity open in the inspector once, under the mask
    expect(sourceReadCounts([...onFailure, ...onRetry])).toEqual({ 'POST /v1/graph/read-refs': 3, 'POST /v1/graph/coverage': 1, 'GET /v1/entities/{sourceId}/{entityType}/{stableId}': 1 });
    expect(onRetry.filter((entry) => entry.route === '/v1/entities/{sourceId}/{entityType}/{stableId}').map((entry) => entry.path)).toEqual([`/v1/entities/${shape.sourceId}/${shape.a}/${shape.fixture.toLowerCase()}-1?mask=true`]);
  });

  test('(canary) a draft write held back by the autosave delay is recorded once the page\'s clock passes it, on an open investigation', async ({ page }) => {
    await page.clock.install();
    const recorder = recordRequests(page);
    const shape = await fresh(page, recorder);
    await selectOnCanvas(page, entity(shape, shape.a, 2));
    await row(page, entity(shape, shape.a, 2)).press('Shift+F10');
    await menuItem(page, 'Hide').click();
    await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '8');
    await recorder.settled();
    expect(recorder.take().filter((entry) => entry.kind === 'draft write')).toEqual([]);
    await page.clock.runFor(AUTOSAVE_DELAY_MS + 500);
    await recorder.settled();
    expect(recorder.take().filter((entry) => entry.kind === 'draft write')).toHaveLength(1);
  });

  test('on a closed investigation, Pin, Hide and Show only these act for the session and write no draft once the autosave delay has passed', async ({ page }) => {
    await page.clock.install();
    const recorder = recordRequests(page);
    const keys = await startIn(page, recorder, 'closed');
    for (const action of ['Pin', 'Hide']) {
      await pick(row(page, keys.one)).click();
      await row(page, keys.one).press('Shift+F10');
      await menuItem(page, action).click();
      await expect(menuOf(page)).toHaveCount(0);
    }
    await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '8');
    await selectRows(page, [keys.other ?? '', keys.from ?? '']);
    await row(page, keys.from ?? '').press('Shift+F10');
    await menuItem(page, 'Show only these').click();
    await expect(page.locator('.graph-scope')).toContainText('hidden by Show only these');
    await page.clock.runFor(AUTOSAVE_DELAY_MS + 500);
    await recorder.settled();
    expect(recorder.take().filter((entry) => entry.kind === 'draft write')).toEqual([]);
  });

  for (const state of RESTRICTED) {
    test.describe(`on ${state === 'Viewer' ? 'a Viewer\'s investigation' : state === 'closed' ? 'a closed investigation' : `an investigation whose source was ${state}`}`, () => {
      test('the one-row menu holds exactly the actions these checks run, each as available as its canvas counterpart', async ({ page }) => {
        if (state === 'Viewer') await asViewer(page);
        const recorder = recordRequests(page);
        const keys = await startIn(page, recorder, state);
        await selectOnCanvas(page, keys.one);
        await row(page, keys.one).press('Shift+F10');
        const tableItems = await itemStates(page);
        await page.keyboard.press('Escape');
        expect(tableItems.map((item) => item.split(':')[0])).toEqual(oneRowIn(state).map((action) => action.table));
        for (const action of oneRowIn(state)) expect(stateOf(tableItems, action.table), action.table).toBe(DISABLED[state].includes(action.table) ? 'true' : 'false');
        await selectOnCanvas(page, keys.one);
        await page.keyboard.press('ContextMenu');
        const canvasItems = await itemStates(page);
        await page.keyboard.press('Escape');
        if (changed(state)) for (const item of ['Find paths from here…', 'Find paths to…']) expect(stateOf(canvasItems, item), `the canvas offers no ${item} on a changed source`).toBeUndefined();
        for (const action of oneRowIn(state)) {
          if (typeof action.canvas === 'object' && 'menu' in action.canvas) expect(stateOf(canvasItems, action.canvas.menu), `${action.table} as ${action.canvas.menu}`).toBe(stateOf(tableItems, action.table));
          // an action with no counterpart on the canvas has no item there of its name
          if (typeof action.canvas === 'object' && 'none' in action.canvas) expect(stateOf(canvasItems, action.table), action.table).toBeUndefined();
        }
      });

      for (const action of oneRowIn(state)) {
        test(`${action.table} on one row ${typeof action.canvas === 'object' && 'none' in action.canvas ? `asks nothing of the source and does its part (no canvas counterpart: ${action.canvas.none})` : 'asks what its canvas counterpart asks, and says the same'}`, async ({ page }) => {
          if (state === 'Viewer') await asViewer(page);
          await routeExpand(page);
          const recorder = recordRequests(page);
          let keys = await startIn(page, recorder, state);
          const disabled = DISABLED[state].includes(action.table);
          const byRow = async (): Promise<void> => {
            await row(page, keys.one).press('Shift+F10');
            // an item that says it is not available is pressed all the same, to see that it does nothing
            await menuItem(page, action.table).click({ force: disabled });
            if (disabled) await expect(menuOf(page)).toHaveCount(1);
            else await action.done(page, keys);
          };
          if (action.canvas === 'select') {
            const fromRow = await asks(page, recorder, byRow);
            keys = await startIn(page, recorder, state);
            expect(fromRow).toEqual(await asks(page, recorder, () => selectOnCanvas(page, keys.one)));
            return;
          }
          await selectOnCanvas(page, keys.one);
          await recorder.settled();
          const sent = await captured(recorder, byRow);
          const fromRow = asked(sent, investigationOf(page));
          const saidOnRow = await said(page);
          if (disabled) expect(fromRow, `${action.table} is not available here and asks nothing`).toEqual([]);
          if (typeof action.canvas === 'object' && 'none' in action.canvas) {
            expectNoSourceRead(sent, action.table);
            return;
          }
          keys = await startIn(page, recorder, state);
          await selectOnCanvas(page, keys.one);
          await recorder.settled();
          const fromCanvas = await asks(page, recorder, async () => {
            if (action.canvas === 'copy key') await page.keyboard.press('ControlOrMeta+c');
            else if (typeof action.canvas === 'object' && 'menu' in action.canvas) {
              await page.keyboard.press('ContextMenu');
              await menuItem(page, action.canvas.menu).click({ force: disabled });
            }
            if (disabled) await expect(menuOf(page)).toHaveCount(1);
            else await action.done(page, keys);
          });
          expect(fromRow).toEqual(fromCanvas);
          expect(saidOnRow).toEqual(await said(page));
        });
      }

      test('Inspect → and the drill on an entity row ask what selecting the entity on the canvas asks', async ({ page }) => {
        if (state === 'Viewer') await asViewer(page);
        const recorder = recordRequests(page);
        let keys = await startIn(page, recorder, state);
        const inspected = await asks(page, recorder, async () => {
          await row(page, keys.one).locator('.table-inspect').click();
          await expect(page.getByRole('complementary', { name: 'Inspector' })).toBeVisible();
        });
        keys = await startIn(page, recorder, state);
        const drilled = await asks(page, recorder, async () => {
          await row(page, keys.one).locator('.table-link').click();
          await expect(tab(page, 'Relationships')).toHaveAttribute('aria-selected', 'true');
        });
        keys = await startIn(page, recorder, state);
        const selected = await asks(page, recorder, () => selectOnCanvas(page, keys.one));
        expect(inspected).toEqual(selected);
        expect(drilled).toEqual(selected);
      });


      test('the several-row menu holds exactly the actions these checks run, each as available as the selection bar\'s, and the bar\'s Group has no row counterpart', async ({ page }) => {
        if (state === 'Viewer') await asViewer(page);
        const recorder = recordRequests(page);
        const keys = await startIn(page, recorder, state);
        await selectRows(page, [keys.one, keys.other ?? '']);
        await row(page, keys.other ?? '').press('Shift+F10');
        const tableItems = await itemStates(page);
        await page.keyboard.press('Escape');
        expect(tableItems.map((item) => item.split(':')[0]?.replace(/^Inspect .*/, 'Inspect'))).toEqual(severalIn(state));
        const barItems = await bar(page).getByRole('button').evaluateAll((buttons) => buttons.flatMap((button) => (button.textContent === '' ? [] : [`${button.textContent ?? ''}:${button.getAttribute('aria-disabled') ?? 'false'}`])));
        for (const action of severalIn(state).filter((name) => name !== 'Inspect')) expect(stateOf(barItems, action), action).toBe(stateOf(tableItems, action));
        if (changed(state)) for (const action of GONE_FOR_SEVERAL) expect(stateOf(barItems, action), `the bar offers no ${action} on a changed source`).toBeUndefined();
        // Group gathers several entities into one card of the canvas: an action of the canvas's selection, not of a table row
        expect(stateOf(barItems, 'Group')).toBe('false');
        expect(stateOf(tableItems, 'Group')).toBeUndefined();
      });

      for (const action of severalIn(state)) {
        test(`${action} on two selected rows ${action === 'Inspect' ? 'opens the inspector on the row the menu is for and reads only that entity (the bar has no Inspect)' : 'asks what the selection bar\'s asks, and says the same'}`, async ({ page }) => {
          if (state === 'Viewer') await asViewer(page);
          await routeExpand(page);
          const recorder = recordRequests(page);
          let keys = await startIn(page, recorder, state);
          const run = async (way: 'row' | 'bar'): Promise<readonly string[]> => {
            await selectRows(page, [keys.one, keys.other ?? '']);
            await expect(bar(page)).toContainText('2 selected');
            await recorder.settled();
            return asks(page, recorder, async () => {
              if (way === 'row') {
                await row(page, keys.other ?? '').press('Shift+F10');
                await menuItem(page, action).click();
              } else await bar(page).getByRole('button', { name: new RegExp(`^${action}`) }).click();
              await expect(menuOf(page)).toHaveCount(0);
            });
          };
          const fromRow = await run('row');
          if (action === 'Inspect') {
            await expect(page.getByRole('complementary', { name: 'Inspector' })).toBeVisible();
            const stableId = JSON.parse(keys.other ?? '[]').at(-1) as string;
            expect(fromRow.filter((line) => !line.includes(stableId)), 'every read names the inspected entity').toEqual([]);
            return;
          }
          const saidOnRow = await said(page);
          keys = await startIn(page, recorder, state);
          expect(fromRow).toEqual(await run('bar'));
          expect(saidOnRow).toEqual(await said(page));
        });
      }

      test('a relationship row\'s menu holds exactly the actions these checks run, and the canvas\'s relationship menu the same as available', async ({ page }) => {
        if (state === 'Viewer') await asViewer(page);
        const recorder = recordRequests(page);
        const keys = await startIn(page, recorder, state);
        await tab(page, 'Relationships').click();
        await row(page, keys.link ?? '').focus();
        await page.keyboard.press('Shift+F10');
        const tableItems = await itemStates(page);
        await page.keyboard.press('Escape');
        const offered = tableItems.map((item) => item.split(':')[0]?.replace(/^Open .*\((From|To)\)$/, 'Open ($1)'));
        expect(offered).toEqual(linkActionsIn(state).map((action) => action.table));
        await walkTo(page, keys.link ?? '');
        await page.keyboard.press('ContextMenu');
        const canvasItems = await itemStates(page);
        await page.keyboard.press('Escape');
        for (const action of linkActionsIn(state)) if (typeof action.canvas === 'object') expect(stateOf(canvasItems, action.canvas.menu), action.table).toBe(stateOf(tableItems, action.table.replace(/^Open \((From|To)\)$/, 'Open')) ?? 'false');
        if (changed(state)) for (const item of SOURCE_READING_LINKS) {
          expect(stateOf(canvasItems, item), `the canvas offers no ${item} on a changed source`).toBeUndefined();
          expect(stateOf(tableItems, item), `the row offers no ${item} on a changed source`).toBeUndefined();
        }
      });

      if (changed(state)) {
        test('opening a relationship\'s menu, on its row or on the canvas, reads nothing from the source', async ({ page }) => {
          const recorder = recordRequests(page);
          const keys = await startIn(page, recorder, state);
          await tab(page, 'Relationships').click();
          await recorder.settled();
          recorder.take();
          const onRow = await captured(recorder, async () => {
            await row(page, keys.link ?? '').focus();
            await page.keyboard.press('Shift+F10');
            await expect(menuOf(page)).toHaveCount(1);
          });
          expectNoSourceRead(onRow, 'opening the row\'s menu of a changed source');
          await page.keyboard.press('Escape');
          await walkTo(page, keys.link ?? '');
          await recorder.settled();
          recorder.take();
          const onCanvas = await captured(recorder, async () => {
            await page.keyboard.press('ContextMenu');
            await expect(menuOf(page).locator('.menu-header-title')).toHaveText('Saved relationship');
          });
          expectNoSourceRead(onCanvas, 'opening the canvas\'s menu of a changed source');
          expect(asked(onRow, investigationOf(page))).toEqual(asked(onCanvas, investigationOf(page)));
        });

        test('offers no Inspect on a relationship row, in its menu or as a link, as the canvas offers no Why is this relationship here? on a changed source; Enter says the evidence panel is not offered', async ({ page }) => {
          const recorder = recordRequests(page);
          const keys = await startIn(page, recorder, state);
          await tab(page, 'Relationships').click();
          const link = row(page, keys.link ?? '');
          await expect(link.locator('.table-inspect')).toHaveCount(0);
          await link.focus();
          await page.keyboard.press('Shift+F10');
          expect(stateOf(await itemStates(page), 'Inspect')).toBeUndefined();
          await page.keyboard.press('Escape');
          await expect(link).toBeFocused();
          const sent = await captured(recorder, async () => {
            await page.keyboard.press('Enter');
            await expect(drawer(page).locator('.table-note')).toHaveText('The evidence panel is not offered for this relationship.');
          });
          expectNoSourceRead(sent, 'Enter on a relationship row of a changed source');
          await expect(page.getByRole('complementary', { name: 'Relationship evidence' })).toHaveCount(0);
        });
      }

      for (const action of linkActionsIn(state)) {
        test(`${action.table} on a relationship row asks what ${typeof action.canvas === 'object' ? `the canvas relationship menu's ${action.canvas.menu}` : action.canvas === 'copy key' ? 'the copy key on the relationship on the canvas' : 'selecting that end on the canvas'} asks`, async ({ page }) => {
          if (state === 'Viewer') await asViewer(page);
          page.context().on('page', (other) => void other.close());
          const recorder = recordRequests(page);
          let keys = await startIn(page, recorder, state);
          await tab(page, 'Relationships').click();
          await recorder.settled();
          recorder.take();
          const openedOnRow = await asks(page, recorder, async () => {
            await row(page, keys.link ?? '').focus();
            await page.keyboard.press('Shift+F10');
            await expect(menuOf(page)).toHaveCount(1);
          });
          const fromRow = await asks(page, recorder, async () => {
            await menuOf(page).first().getByRole('menuitem', { name: new RegExp(`^${action.table.replace(/^Open \((From|To)\)$/, 'Open .*\\($1\\)').replace(/[?]/g, '\\$&')}`) }).click();
            await action.done(page, keys);
          });
          const saidOnRow = await said(page);
          keys = await startIn(page, recorder, state);
          let fromCanvas: readonly string[];
          if (action.canvas === 'from' || action.canvas === 'to') {
            const end = (action.canvas === 'from' ? keys.from : keys.to) ?? '';
            fromCanvas = await asks(page, recorder, () => selectOnCanvas(page, end));
          } else if (action.canvas === 'copy key') {
            await selectOnCanvas(page, keys.link ?? '');
            await recorder.settled();
            fromCanvas = await asks(page, recorder, async () => {
              await page.keyboard.press('ControlOrMeta+c');
              await action.done(page, keys);
            });
          } else {
            const menu = action.canvas.menu;
            await walkTo(page, keys.link ?? '');
            await recorder.settled();
            const openedOnCanvas = await asks(page, recorder, async () => {
              await page.keyboard.press('ContextMenu');
              await expect(menuOf(page)).toHaveCount(1);
            });
            expect(openedOnRow, 'opening the menus').toEqual(openedOnCanvas);
            fromCanvas = await asks(page, recorder, async () => {
              await menuItem(page, menu).click();
              await action.done(page, keys);
            });
          }
          expect(fromRow).toEqual(fromCanvas);
          if (action.canvas === 'copy key' || typeof action.canvas === 'object') expect(saidOnRow).toEqual(await said(page));
        });
      }

      test('Inspect → (where the canvas has a counterpart) and each end\'s link on a relationship row ask what the canvas\'s Why is this relationship here? and selecting that end ask', async ({ page }) => {
        if (state === 'Viewer') await asViewer(page);
        const recorder = recordRequests(page);
        let keys = await startIn(page, recorder, state);
        const onRelationships = async (): Promise<void> => {
          await tab(page, 'Relationships').click();
          await recorder.settled();
          recorder.take();
        };
        // on a changed source neither side offers Inspect; the case above checks that
        if (!changed(state)) {
          await onRelationships();
          const inspected = await asks(page, recorder, async () => {
            await row(page, keys.link ?? '').locator('.table-inspect').click();
            await expect(page.getByRole('complementary', { name: 'Relationship evidence' })).toBeVisible();
          });
          keys = await startIn(page, recorder, state);
          expect(inspected).toEqual(
            await asks(page, recorder, async () => {
              await walkTo(page, keys.link ?? '');
              await page.keyboard.press('ContextMenu');
              await menuItem(page, 'Why is this relationship here?').click();
              await expect(page.getByRole('complementary', { name: 'Relationship evidence' })).toBeVisible();
            }),
          );
        }
        for (const [at, end] of [[0, 'from'], [1, 'to']] as const) {
          keys = await startIn(page, recorder, state);
          await onRelationships();
          const target = (end === 'from' ? keys.from : keys.to) ?? '';
          const drilled = await asks(page, recorder, async () => {
            await row(page, keys.link ?? '').locator('.table-link').nth(at).click();
            await expect(row(page, target)).toHaveAttribute('aria-selected', 'true');
          });
          keys = await startIn(page, recorder, state);
          expect(drilled, end).toEqual(await asks(page, recorder, () => selectOnCanvas(page, (end === 'from' ? keys.from : keys.to) ?? '')));
        }
      });
    });
  }
});
