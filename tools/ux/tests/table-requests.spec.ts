import { expandRequestSchema } from '@neburyx/contracts';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { all, drawer, entity, firstLink, opened, tab, type Shape } from './support/fixture-shape.ts';
import { asked, expectNoSourceRead, recordRequests, sourceReadCounts, type Recorded } from './support/requests.ts';
import { asViewer, changedSource, closedInvestigation, holdOrFail, openFixture } from './support/states.ts';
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

/** What one way of doing a thing asks, from the moment it starts until nothing it started is open. */
async function asks(recorder: Recorder, act: () => Promise<void>): Promise<readonly string[]> {
  recorder.take();
  await act();
  await recorder.settled();
  return asked(recorder.take());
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

  test('(canary) the comparison tells apart two reads that differ only in a parameter, and counts each read', () => {
    const read = (path: string): Recorded => ({ method: 'GET', route: '/v1/entities/{sourceId}/{entityType}/{stableId}', path, body: '', kind: 'source read' });
    expect(asked([read('/v1/entities/s/t/1?mask=true')])).not.toEqual(asked([read('/v1/entities/s/t/1')]));
    expect(sourceReadCounts([read('/a'), read('/b')])).toEqual({ 'GET /v1/entities/{sourceId}/{entityType}/{stableId}': 2 });
  });

  test('a selection made in the table asks what the same selection on the canvas asks', async ({ page }) => {
    const recorder = recordRequests(page);
    const shape = await fresh(page, recorder);
    const key = entity(shape, shape.a, 1);
    const fromTable = await asks(recorder, async () => {
      await pick(row(page, key)).click();
      await expect(row(page, key)).toHaveAttribute('aria-selected', 'true');
    });
    await fresh(page, recorder);
    const fromCanvas = await asks(recorder, () => selectOnCanvas(page, key));
    expect(fromTable).toEqual(fromCanvas);
    expect(fromTable.length).toBeGreaterThan(0);
  });

  test('Inspect → on an entity row asks what selecting the entity on the canvas asks', async ({ page }) => {
    const recorder = recordRequests(page);
    const shape = await fresh(page, recorder);
    const key = entity(shape, shape.a, 2);
    const fromTable = await asks(recorder, async () => {
      await row(page, key).locator('.table-inspect').click();
      await expect(page.getByRole('complementary', { name: 'Inspector' })).toBeVisible();
    });
    await fresh(page, recorder);
    const fromCanvas = await asks(recorder, async () => {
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
    const fromTable = await asks(recorder, async () => {
      await row(page, link).locator('.table-inspect').click();
      await expect(page.getByRole('complementary', { name: 'Relationship evidence' })).toBeVisible();
    });
    await fresh(page, recorder);
    const fromCanvas = await asks(recorder, async () => {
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
    const fromDrill = await asks(recorder, async () => {
      await row(page, key).locator('.table-link').click();
      await expect(tab(page, 'Relationships')).toHaveAttribute('aria-selected', 'true');
    });
    await drawer(page).getByRole('button', { name: /^Back to / }).click();
    await expect(tab(page, 'Entities')).toHaveAttribute('aria-selected', 'true');
    await recorder.settled();
    expectNoSourceRead(recorder.take(), 'the drill\'s way back');
    await fresh(page, recorder);
    expect(fromDrill).toEqual(await asks(recorder, () => selectOnCanvas(page, key)));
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
      const fromDrill = await asks(recorder, async () => {
        await row(page, link).locator('.table-link').nth(end === 'from' ? 0 : 1).click();
        await expect(row(page, target)).toHaveAttribute('aria-selected', 'true');
      });
      await fresh(page, recorder);
      expect(fromDrill).toEqual(await asks(recorder, () => selectOnCanvas(page, target)));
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
      const fromRow = await asks(recorder, async () => {
        await row(page, key).press('Shift+F10');
        await menuItem(page, onRow).click();
        await done();
      });
      await fresh(page, recorder);
      await selectOnCanvas(page, key);
      await recorder.settled();
      const fromCanvas = await asks(recorder, async () => {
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
    const fromRow = await asks(recorder, async () => {
      await row(page, key).press('Shift+F10');
      await menuItem(page, 'Copy ID').click();
      await expect(page.locator('.copy-result')).toBeVisible();
    });
    await fresh(page, recorder);
    await selectOnCanvas(page, key);
    await recorder.settled();
    const fromCanvas = await asks(recorder, async () => {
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
        return asks(recorder, async () => {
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
      const fromRow = await asks(recorder, async () => {
        await row(page, link).focus();
        await page.keyboard.press('Shift+F10');
        await menuItem(page, action).click();
        await expect(menuOf(page)).toHaveCount(0);
      });
      await fresh(page, recorder);
      const fromCanvas = await asks(recorder, async () => {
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
    const fromRow = await asks(recorder, async () => {
      await row(page, link).focus();
      await page.keyboard.press('Shift+F10');
      await menuItem(page, 'Copy ID').click();
      await expect(page.locator('.copy-result')).toBeVisible();
    });
    await fresh(page, recorder);
    const fromCanvas = await asks(recorder, async () => {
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
      const onRowMenu = await asks(recorder, async () => {
        await row(page, link).focus();
        await page.keyboard.press('Shift+F10');
        await expect(menuOf(page)).toHaveCount(1);
      });
      const fromMenu = await asks(recorder, async () => {
        await menuOf(page).first().getByRole('menuitem', { name: new RegExp(`^Open .*\\(${end}\\)`) }).click();
        await expect(row(page, target)).toHaveAttribute('aria-selected', 'true');
      });
      await fresh(page, recorder);
      const onCanvasMenu = await asks(recorder, async () => {
        await walkTo(page, link);
        await page.keyboard.press('ContextMenu');
        await expect(menuOf(page)).toHaveCount(1);
      });
      await page.keyboard.press('Escape');
      await recorder.settled();
      recorder.take();
      expect(onRowMenu).toEqual(onCanvasMenu);
      expect(fromMenu).toEqual(await asks(recorder, () => selectOnCanvas(page, target)));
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
    const refsOf = (entries: readonly Recorded[]): { entities: string[]; edges: string[]; mask: unknown }[] =>
      entries
        .filter((entry) => entry.route === '/v1/graph/read-refs')
        .map((entry) => {
          const body = JSON.parse(entry.body) as { mask?: unknown; entities?: { entityType: string; stableId: string }[]; edges?: { type: string; from: string; to: string; stableId: string }[] };
          return {
            mask: body.mask,
            entities: (body.entities ?? []).map((ref) => JSON.stringify(['node', shape.sourceId, ref.entityType, ref.stableId])).sort(),
            edges: (body.edges ?? []).map((ref) => JSON.stringify(['edge', shape.sourceId, 'stored', ref.type, ref.from, ref.to, ref.stableId])).sort(),
          };
        });
    const entities = all(shape).entities.sort();
    const edges = all(shape).relationships.sort();
    // the entities are read again first and the relationships after them: the failed switch never reached the relationships; Try again reads both
    expect(refsOf(onFailure)).toEqual([{ mask: true, entities, edges: [] }]);
    expect(refsOf(onRetry)).toEqual([
      { mask: true, entities, edges: [] },
      { mask: true, entities: [], edges },
    ]);
    // besides, the coverage of the loaded entities once and the entity open in the inspector once, under the mask
    expect(sourceReadCounts([...onFailure, ...onRetry])).toEqual({ 'POST /v1/graph/read-refs': 3, 'POST /v1/graph/coverage': 1, 'GET /v1/entities/{sourceId}/{entityType}/{stableId}': 1 });
    expect(onRetry.filter((entry) => entry.route === '/v1/entities/{sourceId}/{entityType}/{stableId}').map((entry) => entry.path)).toEqual([`/v1/entities/${shape.sourceId}/${shape.a}/${shape.fixture.toLowerCase()}-1?mask=true`]);
  });

  test('a Viewer\'s row actions are the canvas\'s and ask what the canvas asks', async ({ page }) => {
    await routeExpand(page);
    const viewer = await asViewer(page);
    try {
      const recorder = recordRequests(page);
      const shape = await fresh(page, recorder);
      const key = entity(shape, shape.a, 1);
      await selectOnCanvas(page, key);
      await recorder.settled();
      await row(page, key).press('Shift+F10');
      const tableItems = await itemStates(page);
      await page.keyboard.press('Escape');
      await selectOnCanvas(page, key);
      await page.keyboard.press('ContextMenu');
      const canvasItems = await itemStates(page);
      await page.keyboard.press('Escape');
      for (const [onRow, onCanvas] of ONE_ROW) expect(stateOf(tableItems, onRow), `${onRow}: table ${JSON.stringify(tableItems)}, canvas ${JSON.stringify(canvasItems)}`).toBe(stateOf(canvasItems, onCanvas));
      const fromRow = await asks(recorder, async () => {
        await row(page, key).press('Shift+F10');
        await menuItem(page, 'Hide').click();
        await expect(menuOf(page)).toHaveCount(0);
      });
      await fresh(page, recorder);
      await selectOnCanvas(page, key);
      await recorder.settled();
      const fromCanvas = await asks(recorder, async () => {
        await page.keyboard.press('ContextMenu');
        await menuItem(page, 'Hide from view').click();
        await expect(menuOf(page)).toHaveCount(0);
      });
      expect(fromRow).toEqual(fromCanvas);
    } finally {
      await viewer.undo();
    }
  });

  test('on a closed investigation Hide and Pin still act for the session and write no draft', async ({ page }) => {
    const recorder = recordRequests(page);
    const shape = await fresh(page, recorder);
    const id = await openFixture(page, 'T1');
    const closed = await closedInvestigation(page, id);
    try {
      await page.reload();
      await page.locator('.table-toggle').click();
      await recorder.settled();
      recorder.take();
      for (const action of ['Pin', 'Hide']) {
        await pick(row(page, entity(shape, shape.a, 2))).click();
        await row(page, entity(shape, shape.a, 2)).press('Shift+F10');
        await menuItem(page, action).click();
        await expect(menuOf(page)).toHaveCount(0);
      }
      await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '8');
      await recorder.settled();
      expect(recorder.take().filter((entry) => entry.kind === 'draft write')).toEqual([]);
    } finally {
      await closed.undo();
    }
  });

  for (const kind of ['repointed', 'removed'] as const) {
    test(`on an investigation whose source was ${kind}, each row action is the canvas's and asks what the canvas asks`, async ({ page }) => {
      await routeExpand(page);
      const recorder = recordRequests(page);
      await changedSource(page, kind);
      await page.locator('.table-toggle').click();
      const first = drawer(page).locator('[role="row"][data-item]').first();
      await expect(first).toBeVisible();
      const key = (await first.getAttribute('data-item')) ?? '';
      await recorder.settled();
      await first.press('Shift+F10');
      const tableItems = await itemStates(page);
      await page.keyboard.press('Escape');
      await selectOnCanvas(page, key);
      await page.keyboard.press('ContextMenu');
      const canvasItems = await itemStates(page);
      await page.keyboard.press('Escape');
      for (const [onRow, onCanvas] of ONE_ROW) expect(stateOf(tableItems, onRow), `${onRow}: table ${JSON.stringify(tableItems)}, canvas ${JSON.stringify(canvasItems)}`).toBe(stateOf(canvasItems, onCanvas));
      for (const [onRow, onCanvas] of ONE_ROW.filter(([onRow]) => onRow === 'Pin' || onRow === 'Expand')) {
        if (stateOf(tableItems, onRow) !== 'false') continue;
        await page.reload();
        await page.locator('.table-toggle').click();
        await recorder.settled();
        const fromRow = await asks(recorder, async () => {
          await drawer(page).locator('[role="row"][data-item]').first().press('Shift+F10');
          await menuItem(page, onRow).click();
          await expect(menuOf(page)).toHaveCount(0);
        });
        await page.reload();
        await recorder.settled();
        const fromCanvas = await asks(recorder, async () => {
          await selectOnCanvas(page, key);
          await page.keyboard.press('ContextMenu');
          await menuItem(page, onCanvas).click();
          await expect(menuOf(page)).toHaveCount(0);
        });
        expect(fromRow, onRow).toEqual(fromCanvas);
      }
    });
  }
});
