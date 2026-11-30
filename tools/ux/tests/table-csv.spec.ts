import { readFile } from 'node:fs/promises';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { boxOf } from './support/regions.ts';
import { canvasOf } from './support/workspace.ts';

const ACCENT = 'rgb(82, 100, 167)';
const PACKS = [
  { name: 'banking', origin: 'http://127.0.0.1:4173', source: 'banking-demo', type: 'account', pattern: 'Shared devices', start: 'Starting account', prefix: 'AC-' },
  { name: 'insurance', origin: 'http://127.0.0.1:4175', source: 'claims-demo', type: 'claimant', pattern: 'Shared addresses', start: 'Starting claimant', prefix: 'CL-' },
] as const;
type Pack = (typeof PACKS)[number];

/** The personal entity every run starts from: its title is a name, which the mask hides. */
const PERSONAL = 'pii-1';
const NAME = 'Ana Silva';
const MASKED_NAME = 'A••• S•••';

const drawer = (page: Page): Locator => page.getByRole('region', { name: 'Table', exact: true });
const grid = (page: Page): Locator => drawer(page).getByRole('grid');
const menu = (page: Page): Locator => page.getByRole('dialog', { name: 'Columns' });
const copyAction = (page: Page): Locator => menu(page).locator('.table-csv-action').first();
const exportAction = (page: Page): Locator => menu(page).getByRole('button', { name: /^(Export table \(CSV\)|Exporting)/ });
const patterns = (page: Page): Locator => page.getByRole('complementary', { name: 'Patterns' });

/** Opens the personal entity of the pack and adds the pack's ring around it from its built-in pattern, so the table lists several entities and relationships. */
async function ringOn(page: Page, pack: Pack, options: { readonly maskFirst?: boolean } = {}): Promise<void> {
  await page.request.post(`${pack.origin}/__support/reset`);
  await page.goto(`${pack.origin}/${pack.source}/entity/${pack.type}/${PERSONAL}`);
  await expect(page).toHaveURL(/\/explore\/[0-9a-f-]{36}$/);
  if (options.maskFirst === true) await maskOn(page);
  await page.getByRole('button', { name: 'Patterns', exact: true }).click();
  await patterns(page).getByRole('button', { name: pack.pattern, exact: true }).click();
  await patterns(page).getByLabel(pack.start).selectOption({ index: 1 });
  await patterns(page).getByRole('button', { name: 'Run pattern' }).click();
  await patterns(page).getByRole('button', { name: 'Add to graph' }).click();
  await expect(patterns(page).getByText(/^Added \d+ entit/)).toBeVisible();
  await page.getByRole('button', { name: 'Patterns', exact: true }).click();
  await page.locator('.table-toggle').click();
  await expect(grid(page)).toBeVisible();
}

async function openMenu(page: Page): Promise<void> {
  if ((await menu(page).count()) === 0) await page.getByRole('button', { name: 'Table columns' }).click();
  await expect(menu(page)).toBeVisible();
}

/** The listed rows' first cells, in the order the table draws them. */
const listedTitles = async (page: Page): Promise<string[]> => (await grid(page).locator('[role="rowheader"] .table-value').allTextContents()).map((text) => text.trim());

/** Copies the listed table and returns the clipboard's text. */
async function copied(page: Page): Promise<string> {
  await openMenu(page);
  await copyAction(page).click();
  await expect(copyAction(page)).toHaveText(/^Copied /);
  return page.evaluate(() => navigator.clipboard.readText());
}

/** Exports the listed table, downloads the file and returns its text, with the request the page sent. */
async function exported(page: Page): Promise<{ readonly file: string; readonly request: string }> {
  await openMenu(page);
  const sent = page.waitForRequest((request) => request.method() === 'POST' && /\/v1\/investigations\/[^/]+\/exports$/.test(new URL(request.url()).pathname));
  await exportAction(page).click();
  const request = (await sent).postData() ?? '';
  await expect(menu(page).getByText(/^Export ready · /)).toBeVisible();
  const download = page.waitForEvent('download');
  await menu(page).getByRole('button', { name: 'Download CSV' }).click();
  const saved = await download;
  expect(saved.suggestedFilename()).toBe('neburyx-table-20261110T101500Z.csv');
  return { file: await readFile((await saved.path()) ?? '', 'utf8'), request };
}

/** The file's table: its header lines (each a `# ` cell) and byte order mark left off, so it reads as the copy does. */
const tableOf = (file: string): string => `${file.replace(/^﻿/, '').split('\r\n').filter((line) => !line.startsWith('"# ')).join('\r\n')}`;
/** The cells of a CSV line, unquoted. */
const cellsOf = (line: string): string[] => [...line.matchAll(/"((?:[^"]|"")*)"|([^,]+)/g)].map((match) => (match[1] ?? match[2] ?? '').replaceAll('""', '"'));
/** The column of the CSV under a heading, in its row order. */
const csvColumn = (csv: string, heading: string): string[] => {
  const [head = '', ...rows] = csv.trimEnd().split('\r\n');
  const at = cellsOf(head).indexOf(heading);
  return rows.map((line) => cellsOf(line)[at] ?? '');
};
/** The drawn cells of a column, in the order the table draws its rows. */
async function drawnColumn(page: Page, heading: string): Promise<string[]> {
  const index = await grid(page).locator('[role="columnheader"]').filter({ has: page.getByRole('button', { name: heading, exact: true }) }).getAttribute('aria-colindex');
  return (await grid(page).locator(`[role="gridcell"][aria-colindex="${index}"], [role="rowheader"][aria-colindex="${index}"]`).allTextContents()).map((text) => text.trim());
}
const firstCells = (csv: string): string[] => csv.trimEnd().split('\r\n').slice(1).map((line) => /^"((?:[^"]|"")*)"/.exec(line)?.[1]?.replaceAll('""', '"') ?? '');

async function maskOn(page: Page): Promise<void> {
  await canvasOf(page).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await inspector.getByRole('tab', { name: 'Properties' }).click();
  await inspector.getByRole('switch', { name: 'Mask sensitive values' }).click();
  await expect(inspector.getByRole('switch', { name: 'Mask sensitive values' })).toBeChecked();
}

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

for (const pack of PACKS) {
  test.describe(`the table's copy and export on the ${pack.name} pack`, () => {
    test.use({ baseURL: pack.origin });

    test('copies and exports exactly the listed entities, searched and sorted, and the file holds the same table under its header', async ({ page }) => {
      await ringOn(page, pack);
      await drawer(page).getByRole('textbox', { name: 'Search rows' }).fill(pack.prefix);
      // descending, so the drawn order is not the order the rows were loaded in
      const sortEntity = grid(page).getByRole('button', { name: 'Entity', exact: true });
      await sortEntity.click();
      await sortEntity.click();
      await expect(grid(page).locator('[role="columnheader"][aria-sort="descending"]')).toHaveCount(1);
      const titles = await listedTitles(page);
      expect(titles.length).toBeGreaterThan(1);
      expect([...titles].sort().reverse()).toEqual(titles);
      const clipboard = await copied(page);
      expect(firstCells(clipboard)).toEqual(titles);
      const shown = Number(await grid(page).getAttribute('aria-rowcount')) - 1;
      await expect(copyAction(page)).toHaveText(new RegExp(`^Copied ${titles.length} of \\d+ rows · \\d+ columns$`));
      expect(shown).toBe(titles.length);
      const { file, request } = await exported(page);
      expect(tableOf(file)).toBe(clipboard);
      expect(file).toContain(`"# table: Entities · ${titles.length} rows"`);
      expect(file).toContain('"# masking: off"');
      // the request names the rows by reference only, never a value the table shows
      // (a title here is the stable ID, so it is the field names that show no value went)
      expect(request).not.toMatch(/"(display|title|properties|value)"/);
      expect(request).not.toContain(NAME);
    });

    test('copies and exports, while grouped, only the rows of expanded groups, in their groups\' order, and the file holds the same table as the copy', async ({ page }) => {
      await ringOn(page, pack);
      await drawer(page).getByRole('button', { name: /^Group by: / }).click();
      await page.getByRole('menu', { name: 'Group by' }).getByRole('menuitemradio', { name: /^Type/ }).click();
      const tree = drawer(page).getByRole('treegrid');
      const groups = tree.locator('[data-group]');
      expect(await groups.count()).toBeGreaterThan(1);
      await groups.first().click();
      await expect(groups.first()).toHaveAttribute('aria-expanded', 'false');
      const drawn = (await tree.locator('[role="rowheader"] .table-value').allTextContents()).map((text) => text.trim());
      expect(drawn.length).toBeGreaterThan(0);
      const clipboard = await copied(page);
      expect(firstCells(clipboard)).toEqual(drawn);
      const { file, request } = await exported(page);
      expect(tableOf(file)).toBe(clipboard);
      expect(file).toContain(`"# table: Entities · ${drawn.length} ${drawn.length === 1 ? 'row' : 'rows'}"`);
      const sent: unknown = JSON.parse(request);
      expect(sent).toHaveProperty('rows.length', drawn.length);
    });

    test('copies and exports exactly the listed relationships, sorted, with their ends named', async ({ page }) => {
      await ringOn(page, pack);
      await drawer(page).getByRole('tab', { name: /^Relationships/ }).click();
      const sortFrom = grid(page).getByRole('button', { name: 'From', exact: true });
      await sortFrom.click();
      await sortFrom.click();
      await expect(grid(page).locator('[role="columnheader"][aria-sort="descending"]')).toHaveCount(1);
      const names = await listedTitles(page);
      expect(names.length).toBeGreaterThan(1);
      const clipboard = await copied(page);
      // every listed row carried, so the count has no "of"
      await expect(copyAction(page)).toHaveText(`Copied ${names.length} rows · ${cellsOf(clipboard.split('\r\n')[0] ?? '').length} columns`);
      expect(clipboard.trimEnd().split('\r\n')).toHaveLength(names.length + 1);
      expect(clipboard).toContain(NAME);
      // the rows go in the order drawn: each From and To as the table draws it, row by row
      expect(csvColumn(clipboard, 'From')).toEqual(await drawnColumn(page, 'From'));
      expect(csvColumn(clipboard, 'To')).toEqual(await drawnColumn(page, 'To'));
      expect(csvColumn(clipboard, 'Relationship')).toEqual(names);
      const { file } = await exported(page);
      expect(tableOf(file)).toBe(clipboard);
      expect(file).toContain(`"# table: Relationships · ${names.length} rows"`);
    });

    test('with the mask on, copies and exports the masked name and never the name itself', async ({ page }) => {
      await ringOn(page, pack);
      await maskOn(page);
      await expect(grid(page).getByText(MASKED_NAME).first()).toBeVisible();
      const clipboard = await copied(page);
      expect(clipboard).toContain(MASKED_NAME);
      expect(clipboard).not.toContain(NAME);
      const { file, request } = await exported(page);
      expect(JSON.parse(request)).toMatchObject({ kind: 'table-csv', mask: true });
      expect(tableOf(file)).toBe(clipboard);
      expect(file).not.toContain(NAME);
      expect(file).toMatch(/"# masking: (on|\d+ critical fields masked)/);
    });

    test('with the mask on, copies and exports the relationships with the masked name at their ends and never the name itself', async ({ page }) => {
      // the mask goes on before the ring is added, so the relationships come masked rather than read again
      await ringOn(page, pack, { maskFirst: true });
      await drawer(page).getByRole('tab', { name: /^Relationships/ }).click();
      await expect(grid(page).getByText(MASKED_NAME).first()).toBeVisible();
      const clipboard = await copied(page);
      expect(clipboard).toContain(MASKED_NAME);
      expect(clipboard).not.toContain(NAME);
      expect(csvColumn(clipboard, 'From')).toEqual(await drawnColumn(page, 'From'));
      const { file, request } = await exported(page);
      expect(JSON.parse(request)).toMatchObject({ kind: 'table-csv', tab: 'relationships', mask: true });
      expect(tableOf(file)).toBe(clipboard);
      expect(file).not.toContain(NAME);
    });

    test('refuses a table too large to export in amber, offering no file and no Try again', async ({ page }) => {
      await ringOn(page, pack);
      await page.request.post(`${pack.origin}/__support/export-mode`, { data: { mode: 'large' } });
      try {
        await openMenu(page);
        await exportAction(page).click();
        const message = menu(page).locator('.table-csv-message');
        await expect(message).toHaveAttribute('data-tone', 'caution');
        await expect(message).toHaveText(/^Too large to export: \d+ entities listed, the limit is 300\. Filter the table or hide items, then export again\.$/);
        await expect(menu(page).getByRole('button', { name: /Download CSV|Try again/ })).toHaveCount(0);
      } finally {
        await page.request.post(`${pack.origin}/__support/export-mode`, { data: { mode: 'ok' } });
      }
    });

    test('keeps both actions in the Tab order with no listed row, each reading why, and sends nothing', async ({ page }) => {
      await ringOn(page, pack);
      await drawer(page).getByRole('textbox', { name: 'Search rows' }).fill('no row holds this');
      await openMenu(page);
      let sent = 0;
      page.on('request', (request) => void (request.method() === 'POST' && request.url().includes('/exports') ? (sent += 1) : undefined));
      for (const action of [copyAction(page), exportAction(page)]) {
        await expect(action).toHaveAttribute('aria-disabled', 'true');
        await expect(action).toHaveAccessibleDescription('No rows are listed.');
        // a marked action still takes a press, which does nothing
        await action.click({ force: true });
      }
      expect(sent).toBe(0);
      // the reason stands at the foot of the Export row, the note's divider 12 px under it (T8s)
      const reasonBox = await boxOf(menu(page).locator('.table-csv-note'));
      const exportBox = await boxOf(exportAction(page));
      expect(reasonBox.y - (exportBox.y + exportBox.height)).toBeCloseTo(0, 0);
      expect((await boxOf(menu(page).locator('.table-columns-divider').last())).y - (reasonBox.y + reasonBox.height)).toBeCloseTo(12, 0);
      await menu(page).getByRole('radio', { checked: true }).focus();
      await page.keyboard.press('Tab');
      await expect(copyAction(page)).toBeFocused();
    });

    test('lets a Viewer copy but not export, reading why', async ({ page }) => {
      await page.route('**/v1/me', async (route) => {
        const answered = await route.fetch();
        const body = await answered.json();
        await route.fulfill({ response: answered, json: { ...body, principal: { ...body.principal, role: 'viewer' } } });
      });
      await ringOn(page, pack);
      await openMenu(page);
      await expect(exportAction(page)).toHaveAttribute('aria-disabled', 'true');
      await expect(exportAction(page)).toHaveAccessibleDescription('A Viewer cannot export.');
      await expect(copyAction(page)).not.toHaveAttribute('aria-disabled', 'true');
      const clipboard = await copied(page);
      expect(clipboard.trimEnd().split('\r\n').length).toBeGreaterThan(1);
    });
  });
}

test.describe('the keyboard path of the copy and export at 1440', () => {
  const [pack] = PACKS;
  test.use({ baseURL: pack.origin, viewport: { width: 1440, height: 900 } });

  test.afterEach(async ({ page }) => {
    await page.request.post('/__support/export-mode', { data: { mode: 'ok' } });
  });

  test('goes Density, Copy, Export with Tab, each ringed 2 px in the accent colour, and Enter and Space press them, the focus staying put', async ({ page }) => {
    await ringOn(page, pack);
    await openMenu(page);
    await menu(page).getByRole('radio', { checked: true }).focus();
    await page.keyboard.press('Tab');
    await expect(copyAction(page)).toBeFocused();
    const ring = await copyAction(page).evaluate((element) => {
      const style = getComputedStyle(element);
      return { style: style.outlineStyle, width: style.outlineWidth, color: style.outlineColor, offset: style.outlineOffset };
    });
    expect(ring).toEqual({ style: 'solid', width: '2px', color: ACCENT, offset: '-1px' });
    const listed = Number(await grid(page).getAttribute('aria-rowcount')) - 1;
    await page.keyboard.press('Enter');
    await expect(copyAction(page)).toHaveText(`Copied ${listed} rows · 4 columns`);
    await expect(copyAction(page)).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(exportAction(page)).toBeFocused();
    await page.keyboard.press('Space');
    await expect(menu(page).getByText(/^Export ready · /)).toBeVisible();
    // a message never takes the focus
    await expect(exportAction(page)).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(menu(page).getByRole('button', { name: 'Download CSV' })).toBeFocused();
    const linkRing = await menu(page).getByRole('button', { name: 'Download CSV' }).evaluate((element) => getComputedStyle(element).outlineOffset);
    expect(linkRing).toBe('1px');
  });

  test('Try again replaces the failed message and leaves the focus on Export', async ({ page }) => {
    await ringOn(page, pack);
    await page.request.post('/__support/export-mode', { data: { mode: 'failed' } });
    await openMenu(page);
    await exportAction(page).click();
    await expect(menu(page).getByText('Export failed. No file was made.')).toBeVisible();
    await page.request.post('/__support/export-mode', { data: { mode: 'ok' } });
    await menu(page).getByRole('button', { name: 'Try again' }).focus();
    await page.keyboard.press('Enter');
    await expect(menu(page).getByText(/^Export ready · /)).toBeVisible();
    await expect(exportAction(page)).toBeFocused();
  });
});

/** T8e: every group collapsed, measured against it (menu 327:308, reason 327:371). */
test.describe('the T8e state', () => {
  const [pack] = PACKS;
  test.use({ baseURL: pack.origin, viewport: { width: 1440, height: 900 } });

  test('says every group is collapsed under Export, both actions unusable and in the Tab order, and expanding a group ends it', async ({ page }) => {
    await ringOn(page, pack);
    await drawer(page).getByRole('button', { name: /^Group by: / }).click();
    await page.getByRole('menu', { name: 'Group by' }).getByRole('menuitemradio', { name: /^Type/ }).click();
    const groups = drawer(page).getByRole('treegrid').locator('[data-group]');
    for (let at = 0; at < (await groups.count()); at += 1) await groups.nth(at).click();
    for (let at = 0; at < (await groups.count()); at += 1) await expect(groups.nth(at)).toHaveAttribute('aria-expanded', 'false');
    await openMenu(page);
    const reason = menu(page).locator('.table-csv-note');
    await expect(reason).toHaveText('Every group is collapsed.Expand a group to copy or export its rows.');
    for (const action of [copyAction(page), exportAction(page)]) {
      await expect(action).toHaveAttribute('aria-disabled', 'true');
      await expect(action).toHaveAccessibleDescription(/^Every group is collapsed\.\s*Expand a group to copy or export its rows\.$/);
    }
    const box = await boxOf(menu(page));
    const exportBox = await boxOf(exportAction(page));
    const reasonBox = await boxOf(reason);
    const divider = await boxOf(menu(page).locator('.table-columns-divider').last());
    // T8e: the reason at x 40, at the foot of the Export row as every reason stands, 226 × 26 (two lines), and the note's divider 12 px under it
    expect(reasonBox.x - box.x).toBeCloseTo(40, 0);
    expect(reasonBox.y - (exportBox.y + exportBox.height)).toBeCloseTo(0, 0);
    expect(Math.abs(reasonBox.width - 226)).toBeLessThanOrEqual(1);
    expect(reasonBox.height).toBeCloseTo(26, 0);
    expect(divider.y - (reasonBox.y + reasonBox.height)).toBeCloseTo(12, 0);
    expect(await reason.evaluate((element) => getComputedStyle(element).color)).toBe('rgb(100, 109, 128)');
    expect(await exportAction(page).evaluate((element) => getComputedStyle(element).opacity)).toBe('0.45');
    await menu(page).getByRole('radio', { checked: true }).focus();
    await page.keyboard.press('Tab');
    await expect(copyAction(page)).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(exportAction(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await groups.first().click();
    await openMenu(page);
    await expect(menu(page).locator('.table-csv-note')).toHaveCount(0);
    await expect(exportAction(page)).not.toHaveAttribute('aria-disabled', 'true');
  });
});

/** The two states of sheet T8t, measured against it: too large because of the ends, and a download that failed while the file is kept. */
test.describe('the T8t states', () => {
  const [pack] = PACKS;
  test.use({ baseURL: pack.origin, viewport: { width: 1440, height: 900 } });

  test.afterEach(async ({ page }) => {
    await page.request.post('/__support/export-mode', { data: { mode: 'ok' } });
  });

  test('refuses relationships whose ends go over the entity limit in amber, without calling them listed, with no file and no Try again', async ({ page }) => {
    await ringOn(page, pack);
    await drawer(page).getByRole('tab', { name: /^Relationships/ }).click();
    await page.request.post('/__support/export-mode', { data: { mode: 'large-ends' } });
    await openMenu(page);
    await exportAction(page).click();
    const message = menu(page).locator('.table-csv-message');
    await expect(message).toHaveAttribute('data-tone', 'caution');
    await expect(message).toHaveText(/^Too large to export: the listed relationships have \d+ entities at their ends, and the limit is 300\. Filter the table or hide items, then export again\.$/);
    await expect(menu(page).getByRole('button', { name: /Download CSV|Try again/ })).toHaveCount(0);
    const box = await boxOf(message);
    const menuBox = await boxOf(menu(page));
    // T8t 325:76: 250 wide at x 15, 8 px under Export
    expect(box.x - menuBox.x).toBeCloseTo(15, 0);
    expect(box.width).toBeCloseTo(250, 0);
    expect(box.y - ((await boxOf(exportAction(page))).y + 24)).toBeCloseTo(8, 0);
  });

  test('keeps the ready box when a download fails, with the two-sentence line between its first line and Download CSV, the focus staying on the link', async ({ page }) => {
    await ringOn(page, pack);
    await openMenu(page);
    await exportAction(page).click();
    await expect(menu(page).getByText(/^Export ready · /)).toBeVisible();
    await page.request.post('/__support/export-mode', { data: { mode: 'download-failed' } });
    const link = menu(page).getByRole('button', { name: 'Download CSV' });
    await link.focus();
    await page.keyboard.press('Enter');
    const line = menu(page).locator('.table-csv-download-failed');
    await expect(line).toHaveText('Could not download.The file is still ready.');
    await expect(link).toBeFocused();
    await expect(menu(page).locator('.table-csv-trace')).toHaveCount(0);
    const message = await boxOf(menu(page).locator('.table-csv-message'));
    const lineBox = await boxOf(line);
    const linkBox = await boxOf(link);
    // T8t 325:91: the box 250 × 82, the line at 10, 25 (230 × 32), Download CSV at 59
    expect(message.width).toBeCloseTo(250, 0);
    expect(message.height).toBeCloseTo(82, 0);
    expect(lineBox.y - message.y).toBeCloseTo(25, 0);
    expect(lineBox.height).toBeCloseTo(32, 0);
    expect(linkBox.y - message.y).toBeCloseTo(59, 0);
    expect(await line.evaluate((element) => getComputedStyle(element).color)).toBe('rgb(184, 38, 38)');
    await page.request.post('/__support/export-mode', { data: { mode: 'ok' } });
    const download = page.waitForEvent('download');
    await page.keyboard.press('Enter');
    await download;
    await expect(line).toHaveCount(0);
  });
});

/** The boxes of the frames: the actions after Density (T8a), the ready message under Export with the note's divider 8 px below it (T8d), the menu's foot 16 px above the window and, when the window is too short, its body scrolled to the message (T8c). */
test.describe('the copy and export blocks measured against the frames', () => {
  const [pack] = PACKS;
  test.use({ baseURL: pack.origin });

  for (const size of [
    { width: 1440, height: 900 },
    { width: 1440, height: 760 },
    { width: 1280, height: 720 },
  ]) {
    test(`stand as T8 draws them at ${size.width} × ${size.height}`, async ({ page }) => {
      await page.setViewportSize(size);
      await ringOn(page, pack);
      await openMenu(page);
      const box = await boxOf(menu(page));
      const density = await boxOf(menu(page).locator('.table-columns-density'));
      const copy = await boxOf(copyAction(page));
      const exporting = await boxOf(exportAction(page));
      // each row is the frame's 250 × 24 at x 15, reaching 5 px further each side for its ring
      expect(copy.x + 5 - box.x).toBeCloseTo(15, 0);
      expect(copy.width - 10).toBeCloseTo(250, 0);
      expect(copy.height).toBeCloseTo(24, 0);
      // T8a: the density control ends at 438 and Copy starts at 455, Export 32 below it
      expect(copy.y - (density.y + density.height)).toBeCloseTo(17, 0);
      expect(exporting.y - copy.y).toBeCloseTo(32, 0);
      await exportAction(page).click();
      const ready = menu(page).locator('.table-csv-message');
      await expect(ready).toHaveText(/^Export ready · /);
      await expect(exportAction(page)).toBeInViewport();
      await expect(ready).toBeInViewport();
      // a body that scrolls is scrolled to its end, the note under the message in view (T8c)
      await expect(menu(page).locator('.table-columns-note')).toBeInViewport();
      const message = await boxOf(ready);
      const after = await boxOf(exportAction(page));
      const divider = await boxOf(menu(page).locator('.table-columns-divider').last());
      // T8d: the message is 250 × 48 at x 15, 8 px under Export, and the note's divider 8 px under it
      expect(message.x - box.x).toBeCloseTo(15, 0);
      expect(message.width).toBeCloseTo(250, 0);
      expect(message.height).toBeCloseTo(48, 0);
      expect(message.y - (after.y + after.height)).toBeCloseTo(8, 0);
      expect(divider.y - (message.y + message.height)).toBeCloseTo(8, 0);
      const grown = await boxOf(menu(page));
      // T6s placement: the menu stands 182 px into the canvas (230 in the window) while it fits, moves up until its foot is 16 px above the window, and stops 16 px under the header
      const foot = size.height - (grown.y + grown.height);
      expect(foot).toBeGreaterThanOrEqual(16 - 0.5);
      expect(grown.y).toBeGreaterThanOrEqual(48 + 16 - 0.5);
      if (foot > 16.5) expect(grown.y).toBeCloseTo(230, 0);
      else if (grown.y > 64.5) expect(foot).toBeCloseTo(16, 0);
      expect(grown.x + grown.width).toBeCloseTo(size.width - 40, 0);
    });
  }
});
