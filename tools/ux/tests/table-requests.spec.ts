import { expect, test, type Page } from '@playwright/test';
import { drawer, entity, opened, tab, type Shape } from './support/fixture-shape.ts';
import { asked, expectNoSourceRead, recordRequests } from './support/requests.ts';
import { asViewer, closedInvestigation, holdOrFail, openFixture } from './support/states.ts';
import { canvasOf, menuOf } from './support/workspace.ts';

/** The table adds no source read: each table operation asks the API for nothing that reads the source, and what the table does that the canvas does asks exactly what the canvas asks. */

const row = (page: Page, key: string) => drawer(page).locator(`[role="row"][data-item="${key.replaceAll('"', '\\"')}"]`);
const settle = (page: Page) => page.waitForTimeout(400);

async function columnsMenu(page: Page) {
  if ((await page.getByRole('dialog', { name: 'Columns' }).count()) === 0) await page.getByRole('group', { name: 'Tools' }).getByRole('button', { name: 'Table columns' }).click();
  return page.getByRole('dialog', { name: 'Columns' });
}

/** Walks the canvas to an entity and selects it alone, as a person does with the keyboard. */
async function selectOnCanvas(page: Page, key: string): Promise<void> {
  await canvasOf(page).focus();
  await page.keyboard.press('Enter');
  for (let step = 0; step < 14 && (await canvasOf(page).getAttribute('data-focused-element')) !== key; step += 1) await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
}

const OPERATIONS: readonly { readonly name: string; readonly run: (page: Page, shape: Shape) => Promise<void> }[] = [
  { name: 'close and reopen the drawer', run: async (page) => { await page.locator('.table-toggle').click(); await page.locator('.table-toggle').click(); } },
  { name: 'switch tabs', run: async (page) => { await tab(page, 'Relationships').click(); await tab(page, 'Entities').click(); } },
  { name: 'scroll', run: async (page) => void (await drawer(page).locator('.table-body').evaluate((body) => { body.scrollTop = 200; })) },
  { name: 'turn a column on and off', run: async (page) => { const menu = await columnsMenu(page); const box = menu.locator('.table-columns-properties input[type="checkbox"]').first(); await box.check(); await box.uncheck(); await page.keyboard.press('Escape'); } },
  { name: 'change the density', run: async (page) => { const menu = await columnsMenu(page); await menu.getByText('Compact', { exact: true }).click(); await menu.getByText('Comfortable', { exact: true }).click(); await page.keyboard.press('Escape'); } },
  { name: 'sort', run: async (page) => void (await drawer(page).getByRole('columnheader', { name: /^Entity/ }).getByRole('button').first().click()) },
  { name: 'filter', run: async (page) => { await drawer(page).getByRole('columnheader', { name: /^Type/ }).getByRole('button', { name: /^Filter Type/ }).click(); await page.locator('.table-filter').getByRole('checkbox').first().check(); await page.keyboard.press('Escape'); } },
  { name: 'search and clear all', run: async (page, shape) => { await drawer(page).getByRole('textbox', { name: 'Search rows' }).fill(`${shape.fixture.toLowerCase()}-1`); await drawer(page).getByRole('button', { name: 'Clear all filters and search' }).click(); } },
  { name: 'group, fold, unfold and ungroup', run: async (page) => { await drawer(page).getByRole('button', { name: /^Group by: / }).click(); await page.getByRole('menu', { name: 'Group by' }).getByRole('menuitemradio', { name: /^Type/ }).click(); const group = drawer(page).locator('[data-group]').first(); await group.click(); await group.click(); await drawer(page).getByRole('button', { name: /^Group by: / }).click(); await page.getByRole('menu', { name: 'Group by' }).getByRole('menuitemradio', { name: /^None/ }).click(); } },
  { name: 'copy the table', run: async (page) => { const menu = await columnsMenu(page); await menu.locator('.table-csv-action').first().click(); await page.keyboard.press('Escape'); } },
];

test.describe('the requests table work makes', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] });
  test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  test('each table operation, alone from the opened table, reads nothing from the source', async ({ page }) => {
    const shape = await opened(page);
    const recorder = recordRequests(page);
    await settle(page);
    recorder.take();
    for (const operation of OPERATIONS) {
      await operation.run(page, shape);
      await settle(page);
      expectNoSourceRead(recorder.take(), operation.name);
    }
  });

  test('(canary) the check fails, naming the operation and the route, when a table operation reads the source', async ({ page }) => {
    await opened(page);
    const recorder = recordRequests(page);
    await settle(page);
    recorder.take();
    await drawer(page).getByRole('columnheader', { name: /^Entity/ }).getByRole('button').first().click();
    await page.evaluate(() => fetch('/v1/graph/coverage', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
    await settle(page);
    expect(() => expectNoSourceRead(recorder.take(), 'sort')).toThrow('sort read the source: POST /v1/graph/coverage');
  });

  test('a selection made in the table asks what the same selection on the canvas asks', async ({ page }) => {
    const shape = await opened(page);
    const recorder = recordRequests(page);
    await settle(page);
    recorder.take();
    await row(page, entity(shape, shape.a, 1)).click();
    await settle(page);
    const fromTable = asked(recorder.take());
    await openFixture(page, 'T1');
    await page.locator('.table-toggle').click();
    await settle(page);
    recorder.take();
    await selectOnCanvas(page, entity(shape, shape.a, 1));
    await settle(page);
    expect(fromTable.map((line) => line.replace(/\/explore\/[^ ]+/, ''))).toEqual(asked(recorder.take()).map((line) => line.replace(/\/explore\/[^ ]+/, '')));
  });

  test('a drill from the table asks what selecting its entity on the canvas asks', async ({ page }) => {
    const shape = await opened(page);
    const recorder = recordRequests(page);
    await settle(page);
    recorder.take();
    await row(page, entity(shape, shape.a, 1)).locator('.table-link').click();
    await expect(tab(page, 'Relationships')).toHaveAttribute('aria-selected', 'true');
    await settle(page);
    const fromDrill = asked(recorder.take());
    await drawer(page).getByRole('button', { name: /^Back to / }).click();
    await settle(page);
    expectNoSourceRead(recorder.take(), 'the drill\'s way back');
    await openFixture(page, 'T1');
    await settle(page);
    recorder.take();
    await selectOnCanvas(page, entity(shape, shape.a, 1));
    await settle(page);
    expect(fromDrill).toEqual(asked(recorder.take()));
  });

  test('Pin and Hide from a row ask what they ask from the canvas\'s node menu, a draft write apart', async ({ page }) => {
    const shape = await opened(page);
    const recorder = recordRequests(page);
    const results: Record<string, readonly string[]> = {};
    for (const action of ['Pin', 'Hide']) {
      await openFixture(page, 'T1');
      await page.locator('.table-toggle').click();
      await settle(page);
      recorder.take();
      await row(page, entity(shape, shape.a, 2)).click();
      await row(page, entity(shape, shape.a, 2)).press('Shift+F10');
      await menuOf(page).first().getByRole('menuitem', { name: new RegExp(`^${action}`) }).click();
      await settle(page);
      results[`table ${action}`] = asked(recorder.take());
      await openFixture(page, 'T1');
      await page.locator('.table-toggle').click();
      await settle(page);
      recorder.take();
      await selectOnCanvas(page, entity(shape, shape.a, 2));
      await page.keyboard.press('ContextMenu');
      await menuOf(page).first().getByRole('menuitem', { name: new RegExp(`^${action}`) }).click();
      await settle(page);
      results[`canvas ${action}`] = asked(recorder.take());
      expect(results[`table ${action}`], action).toEqual(results[`canvas ${action}`]);
    }
  });

  test('the mask switch, its read again held, failed and retried, reads only again what is loaded', async ({ page }) => {
    const shape = await opened(page);
    const recorder = recordRequests(page);
    await settle(page);
    recorder.take();
    await selectOnCanvas(page, entity(shape, shape.a, 1));
    const inspector = page.getByRole('complementary', { name: 'Inspector' });
    await inspector.getByRole('tab', { name: 'Properties' }).click();
    await settle(page);
    // the selection's own reads are not the mask's
    recorder.take();
    const failed = await holdOrFail(page, '/v1/graph/read-refs', 'fail');
    await inspector.getByRole('switch', { name: 'Mask sensitive values' }).click();
    await expect(drawer(page).getByRole('button', { name: 'Try again' })).toBeVisible();
    await failed.undo();
    await drawer(page).getByRole('button', { name: 'Try again' }).click();
    await expect(drawer(page).locator('.table-synced')).not.toHaveText('Reading again…');
    const reads = recorder.take().filter((entry) => entry.kind === 'source read');
    expect(reads.length).toBeGreaterThan(0);
    // the mask switch's named reads: the loaded items, their coverage and the open entity, each read again under the mask
    const named = ['POST /v1/graph/read-refs', 'POST /v1/graph/coverage', 'GET /v1/entities/{sourceId}/{entityType}/{stableId}'];
    expect(reads.map((entry) => `${entry.method} ${entry.route}`).filter((route) => !named.includes(route))).toEqual([]);
  });

  test('a Viewer\'s row actions are the canvas\'s; on a closed investigation Hide and Pin still act for the session and write no draft', async ({ page }) => {
    const shape = await opened(page);
    const viewer = await asViewer(page);
    try {
      await page.reload();
      await page.locator('.table-toggle').click();
      await row(page, entity(shape, shape.a, 1)).click();
      await row(page, entity(shape, shape.a, 1)).press('Shift+F10');
      const tableItems = await menuOf(page).first().getByRole('menuitem').evaluateAll((items) => items.map((item) => `${item.textContent ?? ''}:${item.getAttribute('aria-disabled') ?? 'false'}`));
      await page.keyboard.press('Escape');
      await selectOnCanvas(page, entity(shape, shape.a, 1));
      await page.keyboard.press('ContextMenu');
      const bar = await menuOf(page).first().getByRole('menuitem').evaluateAll((items) => items.map((item) => `${item.textContent ?? ''}:${item.getAttribute('aria-disabled') ?? 'false'}`));
      await page.keyboard.press('Escape');
      // the row menu's words and the node menu's for one action
      for (const [action, onCanvas] of [['Hide', 'Hide from view'], ['Pin', 'Pin position']] as const) expect(tableItems.find((item) => item.startsWith(action))?.split(':').at(-1), `${action}: table ${JSON.stringify(tableItems)}, canvas ${JSON.stringify(bar)}`).toBe(bar.find((item) => item.startsWith(onCanvas))?.split(':').at(-1));
    } finally {
      await viewer.undo();
    }
    const id = await openFixture(page, 'T1');
    const closed = await closedInvestigation(page, id);
    try {
      await page.reload();
      await page.locator('.table-toggle').click();
      const recorder = recordRequests(page);
      await settle(page);
      recorder.take();
      for (const action of ['Pin', 'Hide']) {
        await row(page, entity(shape, shape.a, 2)).click();
        await row(page, entity(shape, shape.a, 2)).press('Shift+F10');
        await menuOf(page).first().getByRole('menuitem', { name: new RegExp(`^${action}`) }).click();
        await settle(page);
      }
      await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '8');
      expect(recorder.take().filter((entry) => entry.kind === 'draft write')).toEqual([]);
    } finally {
      await closed.undo();
    }
  });
});
