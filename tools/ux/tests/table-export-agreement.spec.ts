import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { drawer, entity, expectOneSet, opened, rowAction, type Shape } from './support/fixture-shape.ts';
import { tableSets } from './support/table-sets.ts';
import { menuOf } from './support/workspace.ts';

/**
 * After Show only these and after its Undo, the canvas, the table, the scope lines and the export agree: the export's request names the kept rows in the drawn order, and the
 * file the server makes holds the same rows under its header, each stated by hand from the fixture's shape.
 */

const row = (page: Page, key: string) => drawer(page).locator(`[role="row"][data-item="${key.replaceAll('"', '\\"')}"]`);
const menu = (page: Page) => page.getByRole('dialog', { name: 'Columns' });

async function openMenu(page: Page): Promise<void> {
  if ((await menu(page).count()) === 0) await page.getByRole('group', { name: 'Tools' }).getByRole('button', { name: 'Table columns' }).click();
  await expect(menu(page)).toBeVisible();
}

/** Exports the table, downloads the file and gives its text with the rows the request named. */
async function exported(page: Page): Promise<{ readonly file: string; readonly rows: readonly unknown[] }> {
  await openMenu(page);
  const sent = page.waitForRequest((request) => request.method() === 'POST' && /\/v1\/investigations\/[^/]+\/exports$/.test(new URL(request.url()).pathname));
  await menu(page).getByRole('button', { name: /^Export table \(CSV\)/ }).click();
  const body: unknown = JSON.parse((await sent).postData() ?? '{}');
  await expect(menu(page).getByText(/^Export ready · /)).toBeVisible();
  const download = page.waitForEvent('download');
  await menu(page).getByRole('button', { name: 'Download CSV' }).click();
  const saved = await download;
  const file = await readFile((await saved.path()) ?? '', 'utf8');
  await page.keyboard.press('Escape');
  return { file, rows: (body as { rows?: unknown[] }).rows ?? [] };
}

/** The file's table: its "# " header lines and byte order mark left off. */
const tableOf = (file: string): readonly string[] => file.replace(/^﻿/, '').split('\r\n').filter((line) => line !== '' && !line.startsWith('"# '));
const firstCells = (file: string): readonly string[] => tableOf(file).slice(1).map((line) => /^"((?:[^"]|"")*)"/.exec(line)?.[1]?.replaceAll('""', '"') ?? '');
const refOf = (shape: Shape, type: string, index: number) => ({ sourceId: shape.sourceId, entityType: type, stableId: `${shape.fixture.toLowerCase()}-${index}` });
const titleOf = (shape: Shape, type: string, index: number): string => `${shape.labelOf.get(type) ?? type} ${shape.fixture.toLowerCase()}-${index}`;

test.describe('the export after Show only these and its Undo', () => {
  test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  test('names the kept rows in order and holds them in the file; after the Undo, the set before the step, the entity hidden by hand still hidden', async ({ page }) => {
    const shape = await opened(page);
    await rowAction(page, entity(shape, shape.a, 3), 'Hide');
    const kept: readonly (readonly [string, number])[] = [[shape.a, 1], [shape.b, 1]];
    await row(page, entity(shape, shape.a, 1)).click();
    await row(page, entity(shape, shape.b, 1)).click({ modifiers: ['Shift'] });
    await row(page, entity(shape, shape.b, 1)).press('Shift+F10');
    await menuOf(page).first().getByRole('menuitem', { name: /^Show only these/ }).click();
    await expectOneSet(page, { entities: kept.map(([type, index]) => entity(shape, type, index)), relationships: [JSON.stringify(['edge', shape.sourceId, 'stored', shape.first.type, shape.first.from, shape.first.to, `${shape.fixture.toLowerCase()}-${shape.first.type.toLowerCase()}-1`])] }, 'Show only these');
    // eight were shown, one hidden by hand: the step removed six
    await expect(page.locator('.graph-scope')).toContainText('6 entities hidden by Show only these');
    const step = await exported(page);
    expect(step.rows).toEqual(kept.map(([type, index]) => refOf(shape, type, index)));
    expect(step.file).toContain('"# table: Entities · 2 rows"');
    expect(firstCells(step.file)).toEqual(kept.map(([type, index]) => titleOf(shape, type, index)));

    await page.locator('.graph-scope').getByRole('button', { name: 'Undo Show only these' }).click();
    await expect(page.locator('.graph-scope')).not.toContainText('hidden by Show only these');
    const before: readonly (readonly [string, number])[] = [shape.a, shape.b, shape.c].flatMap((type) => [1, 2, 3].map((index) => [type, index] as const)).filter(([type, index]) => !(type === shape.a && index === 3));
    expect((await tableSets(page)).listed).toEqual(before.map(([type, index]) => entity(shape, type, index)));
    const undone = await exported(page);
    expect(undone.rows).toEqual(before.map(([type, index]) => refOf(shape, type, index)));
    expect(firstCells(undone.file)).toEqual(before.map(([type, index]) => titleOf(shape, type, index)));
  });

  test('with a table filter and a folded group, holds the carried rows only, in the drawn order', async ({ page }) => {
    const shape = await opened(page);
    await drawer(page).getByRole('textbox', { name: 'Search rows' }).fill(`${shape.fixture.toLowerCase()}-`);
    await drawer(page).getByRole('button', { name: /^Group by: / }).click();
    await page.getByRole('menu', { name: 'Group by' }).getByRole('menuitemradio', { name: /^Type/ }).click();
    const groups = drawer(page).locator('[data-group]');
    const named = await groups.evaluateAll((found) => found.map((group) => group.querySelector('.table-group-name')?.textContent ?? ''));
    await groups.nth(named.indexOf(shape.labelOf.get(shape.b) ?? shape.b)).click();
    const carried: readonly (readonly [string, number])[] = [shape.a, shape.c].flatMap((type) => [1, 2, 3].map((index) => [type, index] as const));
    expect((await tableSets(page)).carried).toEqual(carried.map(([type, index]) => entity(shape, type, index)));
    const file = await exported(page);
    expect(file.rows).toEqual(carried.map(([type, index]) => refOf(shape, type, index)));
    expect(firstCells(file.file)).toEqual(carried.map(([type, index]) => titleOf(shape, type, index)));
  });

  test('(failure path) a size refusal downloads no file and says so', async ({ page }) => {
    await opened(page);
    await page.request.post('/__support/export-mode', { data: { mode: 'large' } });
    await openMenu(page);
    let downloaded = false;
    page.on('download', () => void (downloaded = true));
    await menu(page).getByRole('button', { name: /^Export table \(CSV\)/ }).click();
    await expect(menu(page).getByRole('button', { name: 'Download CSV' })).toHaveCount(0);
    await expect(menu(page).locator('.table-csv-message, [role="status"]').filter({ hasText: /too large|limit/i }).first()).toBeVisible();
    expect(downloaded).toBe(false);
  });
});
