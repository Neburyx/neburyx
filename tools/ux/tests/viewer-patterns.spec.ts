import { patternListResponseSchema } from '@neburyx/contracts';
import { expect, test, type Locator, type Page, type Request } from '@playwright/test';
import { isPatternWrite } from '../src/pattern-writes.ts';
import { openPatternList, openRowMenu, patternsPanel, press } from './support/pattern-editor.ts';
import { expectContained, expectInsideViewport, expectNoScroll } from './support/regions.ts';
import { asViewer } from './support/states.ts';
import { canvasOf } from './support/workspace.ts';

const SOURCE = 'banking-demo';
const LINE = 'Viewers can run patterns but cannot edit or save them.';
const NOTE = 'Your role is Viewer. Viewers can run patterns, but cannot:';

/** Every request that would save, change, copy or delete a pattern or an investigation. */
function writesOf(page: Page): string[] {
  const writes: string[] = [];
  page.on('request', (request: Request) => {
    const { pathname } = new URL(request.url());
    const investigation = pathname.startsWith('/v1/investigations') && request.method() !== 'GET';
    if (isPatternWrite(request.method(), pathname) || investigation) writes.push(`${request.method()} ${pathname}`);
  });
  return writes;
}

/** The library of a person who keeps no pattern of their own. */
async function withoutOwnPatterns(page: Page): Promise<void> {
  await page.route((url) => url.pathname === '/v1/patterns', async (route) => {
    const answered = await route.fetch();
    const body = patternListResponseSchema.parse(await answered.json());
    await route.fulfill({ response: answered, json: { ...body, items: body.items.filter((item) => !item.ownedByYou) } });
  });
}

const rowOf = (page: Page, name: string): Locator => page.getByRole('row').filter({ has: page.getByRole('rowheader').getByText(name, { exact: true }) });

/** A Viewer's workspace on one entity: held in the browser, with no investigation made. */
async function openUnsaved(page: Page, id: string): Promise<void> {
  await page.goto(`/search?source=${SOURCE}`);
  await page.getByRole('searchbox', { name: 'Search text' }).fill(id);
  await page.getByRole('searchbox', { name: 'Search text' }).press('Enter');
  await page.getByRole('button', { name: 'Open in graph' }).click();
  await expect(page).toHaveURL(/\/explore$/);
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '1');
}

const drawn = async (page: Page): Promise<number> => Number(await canvasOf(page).getAttribute('data-drawn-entities'));

/** On the preview of a pattern that asks for its start, chooses the entity the workspace holds and runs, with the keyboard or the pointer. */
async function runFromPreview(page: Page, by: 'keys' | 'pointer'): Promise<void> {
  const panel = patternsPanel(page);
  await expect(panel.getByRole('heading', { name: 'Preview pattern' })).toBeVisible();
  const start = panel.getByRole('combobox', { name: /^Start from: / });
  if ((await start.inputValue()) === '') {
    await start.click();
    await panel.getByRole('option', { name: /AC-1/ }).click();
  }
  const run = panel.getByRole('button', { name: 'Run pattern' });
  if (by === 'keys') await press(page, run);
  else await run.click();
  await expect(panel.getByRole('heading', { name: 'Pattern result' })).toBeVisible();
}

/** Each greyed item outside the first line ends with its reason at the far side of the menu. */
async function expectReasonsAtTheEnd(menu: Locator): Promise<void> {
  const items = menu.getByRole('group').getByRole('menuitem');
  expect(await items.count()).toBeGreaterThan(0);
  for (const item of await items.all()) {
    const gap = await item.evaluate((node) => node.getBoundingClientRect().right - (node.lastElementChild?.getBoundingClientRect().right ?? 0));
    expect(gap).toBeLessThanOrEqual(12);
  }
}

/** Each greyed item is reached with the arrow keys, and neither a key nor the pointer makes it do anything. */
async function tryGreyedItems(page: Page, menu: Locator): Promise<void> {
  const greyed = menu.locator('[role="menuitem"][aria-disabled="true"]');
  const count = await greyed.count();
  expect(count).toBeGreaterThan(0);
  await expect(menu.getByRole('menuitem', { name: 'Run' })).toBeFocused();
  for (let index = 0; index < count; index += 1) {
    await page.keyboard.press('ArrowDown');
    await expect(greyed.nth(index)).toBeFocused();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await greyed.nth(index).click({ force: true });
  }
  await expect(menu).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

test.describe('saved patterns as a Viewer', () => {
  test.beforeEach(async ({ page }) => {
    await page.request.post('/__support/reset');
    await asViewer(page);
  });

  test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  test('are listed in the panel with Run, and every control that changes or copies one is off', async ({ page }) => {
    const writes = writesOf(page);
    await openUnsaved(page, 'AC-1');
    await openPatternList(page);
    const panel = patternsPanel(page);
    await expect(panel.getByRole('button', { name: 'Run Shared by Pat' })).toBeEnabled();
    await expect(panel.getByRole('button', { name: /New pattern/ })).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Run Retired pattern' })).toBeDisabled();
    await expect(panel.getByRole('button', { name: 'Change pattern' })).toHaveCount(0);
    await expect(panel.getByText(/can be run or copied/)).toHaveCount(0);

    await openRowMenu(page, 'Shared by Pat');
    const menu = page.getByRole('menu', { name: 'Shared by Pat' });
    await expect(menu.getByRole('menuitem')).toHaveText(['Run', 'Copy · not for Viewers', 'Changenot for Viewers', 'Renamenot for Viewers', 'Deletenot for Viewers']);
    await expect(menu.getByText(NOTE)).toBeVisible();
    await expectInsideViewport(page, { menu }, { bottom: true });
    await expectNoScroll('the menu', menu);
    await expectReasonsAtTheEnd(menu);
    for (const item of await menu.getByRole('menuitem').all()) await expectContained('a menu item', item, menu);
    await tryGreyedItems(page, menu);
    await page.keyboard.press('Escape');

    await openRowMenu(page, 'Device ring');
    const own = page.getByRole('menu', { name: 'Device ring' });
    await expect(own.getByRole('menuitem')).toHaveText(['Run', 'Copy · not for Viewers', 'Changenot for Viewers', 'Renamenot for Viewers', 'Sharenot for Viewers', 'Deletenot for Viewers']);
    await own.scrollIntoViewIfNeeded();
    await expectInsideViewport(page, { menu: own }, { bottom: true });
    expect(writes).toEqual([]);
  });

  test('run to a result whose builder and save controls are off, and whose matches go to the graph', async ({ page }) => {
    const writes = writesOf(page);
    await openUnsaved(page, 'AC-1');
    await openPatternList(page);
    const panel = patternsPanel(page);
    await press(page, panel.getByRole('button', { name: 'Run Shared by Pat' }));
    await expect(panel.getByRole('button', { name: 'Edit', exact: false }).first()).toBeDisabled();
    await expect(panel.getByText(LINE)).toBeVisible();
    await runFromPreview(page, 'keys');

    const edit = panel.getByRole('button', { name: 'Edit pattern' });
    const save = panel.getByRole('button', { name: 'Save…' });
    await expect(edit).toBeDisabled();
    await expect(edit).toHaveAccessibleDescription(LINE);
    await expect(save).toBeDisabled();
    await expect(save).toHaveAccessibleDescription(LINE);
    await edit.click({ force: true });
    await save.click({ force: true });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expectInsideViewport(page, { panel, edit, save, line: panel.getByText(LINE) });
    await expectContained('the line', panel.getByText(LINE), panel);
    await expectContained('Edit pattern', edit, panel);
    await expectContained('Save…', save, panel);

    const before = await drawn(page);
    await panel.getByRole('button', { name: 'Add to graph, Match 1' }).click();
    await expect(panel.getByText(/^Added \d+ entit(y|ies)/)).toBeVisible();
    const afterOne = await drawn(page);
    expect(afterOne).toBeGreaterThan(before);
    await press(page, panel.getByRole('button', { name: /^Add (all|these)/ }));
    await expect.poll(() => drawn(page)).toBeGreaterThan(afterOne);

    await panel.getByRole('button', { name: 'Back to patterns' }).click();
    await panel.getByRole('button', { name: 'Run Shared by Pat' }).click();
    await runFromPreview(page, 'pointer');
    expect(writes).toEqual([]);
  });

  test('are read in the library with what the role cannot do, and run from it', async ({ page }) => {
    const writes = writesOf(page);
    await withoutOwnPatterns(page);
    await page.goto('/patterns');
    await expect(page.getByText('Approved ways to explore. Viewers can run patterns; saving, editing and sharing are for other roles.')).toBeVisible();
    await expect(page.getByRole('tab')).toHaveText(['Shared with me · 1', 'Built-in · 3']);
    await expect(page.getByText(/can be run or copied/)).toHaveCount(0);

    await press(page, rowOf(page, 'Shared by Pat').getByRole('button', { name: 'More: Shared by Pat' }));
    const menu = page.getByRole('menu', { name: 'Shared by Pat' });
    await expect(menu.getByRole('menuitem')).toHaveText(['Run', 'Editnot for Viewers', 'Sharenot for Viewers', 'Deletenot for Viewers']);
    await expectInsideViewport(page, { menu }, { bottom: true });
    await expectNoScroll('the menu', menu);
    await expectReasonsAtTheEnd(menu);
    await tryGreyedItems(page, menu);
    await page.keyboard.press('Escape');

    await rowOf(page, 'Shared by Pat').getByRole('button', { name: 'Run Shared by Pat' }).click();
    await expect(page).toHaveURL(/\/explore$/);
    await expect(patternsPanel(page).getByRole('heading', { name: 'Preview pattern' })).toBeVisible();
    expect(writes).toEqual([]);
  });
});
