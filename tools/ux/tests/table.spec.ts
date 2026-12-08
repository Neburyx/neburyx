import { expect, test, type Locator, type Page } from '@playwright/test';
import { boxOf, expectBox, styleOf, type Box } from './support/regions.ts';
import { announcement, apartFromInspector, canvasOf, openSample, openWithDraft, tabTo } from './support/workspace.ts';

const RAIL = 56;
const HEADER = 48;
const EDGE = 16;
const DRAWER_LEAST = 173;

function size(page: Page): { readonly width: number; readonly height: number } {
  const viewport = page.viewportSize();
  if (viewport === null) throw new Error('NO_VIEWPORT');
  return viewport;
}

const toggle = (page: Page): Locator => page.locator('.table-toggle');
const drawer = (page: Page): Locator => page.getByRole('region', { name: 'Table', exact: true });
const dataRows = (page: Page): Locator => drawer(page).locator('[role="row"][data-row]');

async function openTable(page: Page, query = '?dock=none'): Promise<void> {
  await openSample(page, query);
  await toggle(page).click();
  await expect(drawer(page)).toBeVisible();
}

const overlaps = (a: Box, b: Box): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

const drawn = async (page: Page): Promise<number> => Number(await canvasOf(page).getAttribute('data-drawn-entities'));
const listed = async (page: Page): Promise<number> => Number(await drawer(page).getByRole('grid').getAttribute('aria-rowcount')) - 1;

/** None of the named boxes covers another. */
async function expectApart(page: Page, named: Readonly<Record<string, Locator>>): Promise<void> {
  const boxes = await Promise.all(Object.entries(named).map(async ([name, region]) => [name, await boxOf(region)] as const));
  for (const [at, [name, box]] of boxes.entries()) {
    for (const [other, otherBox] of boxes.slice(at + 1)) expect(overlaps(box, otherBox), `${name} ${JSON.stringify(box)} covers ${other} ${JSON.stringify(otherBox)}`).toBe(false);
  }
}

/** The real app on a saved view of three entities, with the Assistant answered as available, the table and then the Assistant open. */
async function openAssistantBeside(page: Page): Promise<void> {
  await page.context().route((url) => url.pathname === '/v1/ai/status', (route) => route.fulfill({ json: { ask: { available: true }, summary: { available: true }, assistant: { available: true, messageWords: 1000, model: 'claude-sonnet-5-5' } } }));
  await page.context().route((url) => /^\/v1\/assistant\/investigations\/[^/]+\/thread$/.test(url.pathname), (route) => route.fulfill({ json: { turns: [], earlierTurns: 0, previousThreadClearedAt: null } }));
  await openWithDraft(page, ['AC-1', 'AC-2', 'AC-3'], (index) => ({ x: -index * 220, y: index * 110 }));
  await page.reload();
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '3');
  await toggle(page).click();
  await page.getByRole('banner', { name: 'Investigation' }).getByRole('button', { name: 'Assistant' }).click();
  await expect(page.locator('.assistant-panel')).toBeVisible();
}

/** The height the frames give the drawer at each window height. */
const HEIGHTS: ReadonlyArray<{ readonly width: number; readonly height: number; readonly drawer: number }> = [
  { width: 1440, height: 900, drawer: 332 },
  { width: 1280, height: 900, drawer: 332 },
  { width: 1440, height: 760, drawer: 312 },
  { width: 1280, height: 720, drawer: 272 },
];

for (const frame of HEIGHTS) {
  test.describe(`the table drawer at ${frame.width} by ${frame.height}`, () => {
    test.use({ viewport: { width: frame.width, height: frame.height } });

    test('takes the bottom of the canvas at its width and height, with the toggles 16 px above it, and covers neither the tool strip nor the toggles', async ({ page }) => {
      await openTable(page);
      const top = frame.height - frame.drawer;
      await expectBox('drawer', drawer(page), { x: RAIL, y: top, width: frame.width - RAIL, height: frame.drawer });
      await expectBox('canvas region', page.locator('.canvas-region'), { y: HEADER, height: top - HEADER });
      await expectBox('table toggle', toggle(page), { x: RAIL + EDGE, y: top - EDGE - 36, height: 36 });
      await expectBox('tabs', drawer(page).locator('.table-tabs'), { y: top + 1, height: 39 });
      await expectBox('headings', drawer(page).locator('.table-row-head'), { y: top + 40 });
      await expectBox('headings', drawer(page).locator('.table-row-head'), { height: 28 });
      await expectBox('first row', dataRows(page).first(), { height: 35 });
      const strip = await boxOf(page.locator('.region-tool-strip'));
      const toggles = await boxOf(page.locator('.region-toggles'));
      expect(toggles.y - (strip.y + strip.height), 'room between the tool strip and the toggles').toBeGreaterThanOrEqual(EDGE - 0.5);
      expect(frame.drawer).toBeGreaterThanOrEqual(DRAWER_LEAST);
      await expectApart(page, { 'tool strip': page.locator('.region-tool-strip'), toggles: page.locator('.region-toggles'), zoom: page.locator('.region-zoom-controls'), drawer: drawer(page) });
    });
  });
}

test.describe('the table drawer', () => {
  test('sets the columns where the frame draws them, in the type and colours of the frame', async ({ page }) => {
    await openTable(page);
    const headings = drawer(page).getByRole('columnheader');
    for (const [at, x] of [16, 252, 412, 858].entries()) {
      const box = await boxOf(headings.nth(at));
      const padding = Number.parseFloat((await styleOf(headings.nth(at), ['padding-left']))['padding-left'] ?? '0');
      expect(box.x + padding, `heading ${at + 1}`).toBeCloseTo(RAIL + x, 0);
    }
    for (const name of ['Entities', 'Relationships']) {
      await drawer(page).getByRole('tab', { name: new RegExp(`^${name}`) }).click();
      const faces = await drawer(page).getByRole('columnheader').evaluateAll((cells) => cells.map((cell) => getComputedStyle(cell).fontFamily));
      expect(faces.filter((face) => face.includes('Mono')), `the headings of ${name} are set in the interface face`).toEqual([]);
    }
    await drawer(page).getByRole('tab', { name: /^Entities/ }).click();
    const styles = await styleOf(drawer(page).locator('.table-row-head'), ['background-color', 'color']);
    expect(styles).toEqual({ 'background-color': 'rgb(247, 248, 250)', color: 'rgb(74, 82, 97)' });
    expect(await styleOf(drawer(page), ['font-size', 'border-top-color'])).toEqual({ 'font-size': '12px', 'border-top-color': 'rgb(227, 230, 236)' });
    expect((await styleOf(drawer(page).getByRole('tab', { selected: true }), ['color', 'font-weight']))).toEqual({ color: 'rgb(82, 100, 167)', 'font-weight': '600' });
  });

  test('lists what the canvas draws through a type filter, the time window, hiding, focus and a collapsed group, and asks the server nothing', async ({ page }) => {
    await openSample(page, '?dock=none&times=on');
    await page.waitForLoadState('networkidle');
    const asked: string[] = [];
    page.on('request', (request) => {
      const { pathname } = new URL(request.url());
      if (pathname.startsWith('/v1')) asked.push(`${request.method()} ${pathname}`);
    });
    await toggle(page).click();
    expect(await listed(page)).toBe(await drawn(page));
    await drawer(page).locator('.table-body').evaluate((element) => element.scrollTo(0, 400));

    await page.getByRole('button', { name: 'Filters', exact: true }).click();
    const filters = page.getByRole('complementary', { name: 'Filters' });
    await filters.getByRole('button', { pressed: true }).first().click();
    await expect.poll(() => drawn(page)).toBeLessThan(10);
    await expect.poll(() => listed(page)).toBe(await drawn(page));
    await filters.getByRole('button', { name: 'Reset', exact: true }).click();
    await expect.poll(() => listed(page)).toBe(10);

    await filters.getByRole('combobox', { name: 'seenAt · UTC' }).selectOption('Dates (UTC)');
    await filters.getByRole('textbox', { name: 'From (UTC date)' }).fill('2026-10-01');
    await filters.getByRole('textbox', { name: 'To (UTC date)' }).fill('2026-10-31');
    await expect.poll(() => drawn(page)).toBe(9);
    await expect.poll(() => listed(page)).toBe(9);
    await filters.getByRole('button', { name: 'Reset time window' }).click();
    await expect.poll(() => listed(page)).toBe(10);
    await page.getByRole('button', { name: 'Filters', exact: true }).click();

    await canvasOf(page).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await page.keyboard.press('f');
    await expect.poll(() => drawn(page)).toBeLessThan(10);
    await expect.poll(() => listed(page)).toBe(await drawn(page));
    await page.getByRole('button', { name: 'Leave focus' }).click();
    await expect.poll(() => listed(page)).toBe(10);

    // the members of a collapsed group are drawn as their group and stay rows
    await page.getByRole('button', { name: 'Group loaded nodes' }).click();
    await page.locator('.group-panel').getByRole('radio', { name: 'Entity type' }).click();
    await page.locator('.group-panel').getByRole('button', { name: 'Collapse all' }).click();
    await expect.poll(() => drawn(page)).toBe(0);
    expect(await listed(page)).toBe(10);
    await page.locator('.group-panel').getByRole('button', { name: 'Ungroup all' }).click();
    await page.keyboard.press('Escape');

    await canvasOf(page).focus();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Delete');
    await expect(drawer(page).getByText('No rows: every loaded entity is hidden on the canvas.')).toBeVisible();
    await drawer(page).getByRole('button', { name: /^Show \d+$/ }).click();
    await expect.poll(() => listed(page)).toBe(await drawn(page));
    await toggle(page).click();
    await expect(drawer(page)).toHaveCount(0);
    expect(apartFromInspector(asked)).toEqual([]);
  });

  test('lists the view again under the mask, with none of the plain value, and turns it back', async ({ page }) => {
    await page.goto('/banking-demo/entity/customer/pii-1');
    await expect(page).toHaveURL(/\/explore\/[0-9a-f-]{36}$/);
    await toggle(page).click();
    await expect.poll(() => listed(page)).toBe(await drawn(page));
    await expect(drawer(page).getByText('Ana Silva').first()).toBeVisible();
    await canvasOf(page).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    const inspector = page.getByRole('complementary', { name: 'Inspector' });
    await inspector.getByRole('tab', { name: 'Properties' }).click();
    await inspector.getByRole('switch', { name: 'Mask sensitive values' }).click();
    await expect(drawer(page).getByText('A••• S•••').first()).toBeVisible();
    await expect(page.getByText('Ana Silva')).toHaveCount(0);
    await expect.poll(() => listed(page)).toBe(await drawn(page));
    await inspector.getByRole('switch', { name: 'Mask sensitive values' }).click();
    await expect(drawer(page).getByText('Ana Silva').first()).toBeVisible();
  });

  test('stands the empty states where the frames draw them under the headings', async ({ page }) => {
    await openTable(page);
    const top = async (selector: string): Promise<number> => (await boxOf(drawer(page).locator(selector))).y - (await boxOf(drawer(page))).y - 1;
    await canvasOf(page).focus();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Delete');
    expect(await top('.table-empty-text'), 'the sentence of a cause').toBeCloseTo(79, 0);
    expect(await top('.table-empty-controls button'), 'its control').toBeCloseTo(107, 0);
    await drawer(page).getByRole('tab', { name: /^Relationships/ }).click();
    await expect(drawer(page).getByText('No rows: every loaded relationship is hidden on the canvas.')).toBeVisible();
    expect(await top('.table-empty-text')).toBeCloseTo(79, 0);
  });

  test('is reached by the keyboard from the toggle to its rows, with a ring on what has the focus', async ({ page }) => {
    await openTable(page);
    await toggle(page).focus();
    await tabTo(page, dataRows(page).first());
    expect(await styleOf(dataRows(page).first(), ['outline-style', 'outline-width', 'outline-color'])).toEqual({ 'outline-style': 'solid', 'outline-width': '2px', 'outline-color': 'rgb(82, 100, 167)' });
    await page.keyboard.press('End');
    await expect(drawer(page).locator('[role="row"][aria-rowindex="11"]')).toBeFocused();
    await expect(drawer(page).locator('[role="row"][aria-rowindex="11"]')).toBeInViewport();
    await page.keyboard.press('ArrowRight');
    await expect(drawer(page).locator('[role="row"][aria-rowindex="11"] [role="rowheader"]')).toBeFocused();
  });

  test('keeps the toggles right of an open left panel and the zoom control in its corner below the Legend at 1440, left of it where it reaches down at 1280, and covers nothing', async ({ page }) => {
    await openTable(page, '?dock=none');
    await page.getByRole('button', { name: 'Filters', exact: true }).click();
    await page.getByRole('button', { name: 'Legend' }).click();
    const filters = page.getByRole('complementary', { name: 'Filters' });
    const legend = page.getByRole('complementary', { name: 'Legend' });
    const top = (await boxOf(drawer(page))).y;
    for (const panel of [filters, legend]) {
      await expect.poll(async () => (await boxOf(panel)).y + (await boxOf(panel)).height).toBeLessThanOrEqual(top - EDGE + 0.5);
    }
    await expect.poll(async () => (await boxOf(toggle(page))).x).toBeCloseTo((await boxOf(filters)).x + (await boxOf(filters)).width + 20, 0);
    const zoom = await boxOf(page.locator('.region-zoom-controls'));
    const legendBox = await boxOf(legend);
    const reaches = legendBox.y + legendBox.height > zoom.y;
    expect(reaches, 'the Legend reaches down to the zoom control only at 1280').toBe(size(page).width === 1280);
    expect(zoom.x + zoom.width, 'the zoom control: left of the Legend where it reaches down, in its corner where it ends above').toBeCloseTo(reaches ? legendBox.x - EDGE : size(page).width - EDGE, 0);
    await expectApart(page, { filters, legend, toggles: page.locator('.region-toggles'), zoom: page.locator('.region-zoom-controls'), drawer: drawer(page) });
  });

  test('keeps the toggle at the same x beside a left panel, open or closed, and at its own height above what is below it', async ({ page }) => {
    await openSample(page, '?dock=none');
    await page.getByRole('button', { name: 'Filters', exact: true }).click();
    const { height } = size(page);
    await expect.poll(async () => (await boxOf(toggle(page))).x).toBeCloseTo(RAIL + 392, 0);
    const closed = await boxOf(toggle(page));
    expect(closed.y + closed.height, 'closed: 16 px above the bottom of the canvas').toBeCloseTo(height - EDGE, 0);
    await toggle(page).click();
    await expect(drawer(page)).toBeVisible();
    await expect.poll(async () => (await boxOf(toggle(page))).y + closed.height).toBeCloseTo((await boxOf(drawer(page))).y - EDGE, 0);
    expect((await boxOf(toggle(page))).x, 'the toggle does not move sideways').toBeCloseTo(closed.x, 1);
    await toggle(page).click();
    await expect(drawer(page)).toHaveCount(0);
    expect((await boxOf(toggle(page))).x).toBeCloseTo(closed.x, 1);
  });

  test('narrows beside a dock and then scrolls sideways with the first and last columns pinned', async ({ page }) => {
    await openTable(page, '');
    const { width } = size(page);
    const box = await boxOf(drawer(page));
    expect(box.width, 'the drawer is as wide as the canvas beside the dock').toBeCloseTo((await boxOf(page.locator('.canvas-region'))).width, 0);
    expect(box.width).toBeLessThan(width - RAIL);
    const body = drawer(page).locator('.table-body');
    const sideways = box.width < 1251;
    if (!sideways) {
      await expect(body).not.toHaveAttribute('data-sideways');
      return;
    }
    await expect(body).toHaveAttribute('data-sideways', '');
    const last = dataRows(page).first().locator('.table-cell-inspect');
    const first = dataRows(page).first().getByRole('rowheader');
    for (const left of [0, 600]) {
      await body.evaluate((element, x) => element.scrollTo(x, 0), left);
      await expectBox('pinned last', last, { x: box.x + box.width - 89, width: 89 }, 12);
      expect((await boxOf(first)).x, 'the first column stays').toBeCloseTo(box.x, 0);
    }
    await page.evaluate(async () => { await document.fonts.ready; });
    const placed = await last.evaluate((cell) => {
      const button = cell.querySelector(':scope > .table-inspect');
      if (button === null) throw new Error('the pinned cell has no Inspect button');
      const style = getComputedStyle(cell);
      const outer = cell.getBoundingClientRect();
      const text = button.getBoundingClientRect();
      const content = outer.width - Number.parseFloat(style.borderLeftWidth) - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
      const overflows = [cell, button].filter((element) => element.scrollWidth > element.clientWidth).length;
      return { inset: text.x - outer.x, spare: content - text.width, overflows };
    });
    expect(placed.inset, 'the text of the pinned cell starts where the frame draws it').toBeCloseTo(16, 0);
    expect(placed.spare, 'the text of the pinned cell has room, so it is never cut to an ellipsis').toBeGreaterThan(0);
    expect(placed.overflows, 'neither the pinned cell nor its button overflows, so no ellipsis is drawn').toBe(0);
    // A wider glyph or a padding change can consume the remaining fraction of a pixel.
    expect(placed.spare, 'the spare width beside Inspect →').toBeCloseTo(0.390625, 2);
    // the text of the pinned cells stands on the line of the other cells, in the rows and the headings
    for (const line of [dataRows(page).first(), drawer(page).locator('.table-row-head')]) {
      const tops = await line.locator(':scope > *').evaluateAll((cells) => cells.flatMap((cell) => {
        const text = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT).nextNode();
        if (text === null) return [];
        const range = document.createRange();
        range.selectNodeContents(text);
        return [Math.round(range.getBoundingClientRect().y)];
      }));
      expect(Math.max(...tops) - Math.min(...tops), `text tops ${tops.join(', ')}`).toBeLessThanOrEqual(0);
    }
    // the ring of a focused row shows over the pinned cells, each drawing its end of it
    await dataRows(page).first().focus();
    await page.keyboard.press('ArrowDown');
    const ringOf = (cell: Locator) => cell.evaluate((element) => {
      const ring = getComputedStyle(element, '::after');
      return [ring.borderTopWidth, ring.borderBottomWidth, ring.borderLeftWidth, ring.borderRightWidth, ring.borderTopColor];
    });
    const row = dataRows(page).nth(1);
    await expect(row).toBeFocused();
    expect(await ringOf(row.getByRole('rowheader'))).toEqual(['2px', '2px', '2px', '0px', 'rgb(82, 100, 167)']);
    expect(await ringOf(row.locator('.table-cell-inspect'))).toEqual(['2px', '2px', '0px', '2px', 'rgb(82, 100, 167)']);
  });

  test('has room for 5,000 rows: the whole count, every row reached by key, and the focus kept through a scroll', async ({ page }) => {
    // a slower machine takes long to draw 5,000 entities
    test.setTimeout(180_000);
    await page.goto('/dev/fixture?rows=4880');
    await page.getByRole('button', { name: /^banking-demo/ }).first().click();
    await page.getByRole('button', { name: 'Load for the table' }).click();
    await page.getByRole('link', { name: 'Open Explore' }).click();
    await toggle(page).click({ timeout: 90_000 });
    // this checks the table: the canvas, which paints a caption for each of the entities for a long while, is taken off the page
    await page.locator('.canvas-region').evaluate((element) => { element.style.display = 'none'; });
    const grid = drawer(page).getByRole('grid');
    await expect(grid).toHaveAttribute('aria-rowcount', '5001');
    expect(await dataRows(page).count()).toBeLessThan(40);
    await dataRows(page).first().focus();
    await page.keyboard.press('End');
    await expect(drawer(page).locator('[role="row"][aria-rowindex="5001"]')).toBeFocused();
    await page.keyboard.press('Home');
    await expect(drawer(page).locator('[role="row"][aria-rowindex="2"]')).toBeFocused();
    await drawer(page).locator('.table-body').evaluate((element) => element.scrollTo(0, 60_000));
    await expect(drawer(page).locator('[role="row"][aria-rowindex="1716"]')).toBeInViewport();
    await expect(drawer(page).locator('[role="row"][aria-rowindex="2"]')).toBeFocused();
    expect(await dataRows(page).count()).toBeLessThan(40);
  });
});

const DRAWER = 332;
const TOGGLE_HEIGHT = 36;

/**
 * The drawer's widths beside each dock. The comparison keeps at least half of the workspace
 * for the canvas, so its panel is 580 px at 1280. One width is not the design's: the evidence dock keeps its approved 320 px panel, so the drawer beside it is 16 px wider than drawn.
 */
const FRAMES = [
  { width: 1440, compare: 752, comparisonPanel: 600, evidence: 1032 },
  { width: 1280, compare: 612, comparisonPanel: 580, evidence: 872 },
] as const;

for (const frame of FRAMES) {
  test.describe(`panels and docks beside the drawer at ${frame.width} by 900`, () => {
    test.use({ viewport: { width: frame.width, height: 900 } });
    const top = 900 - DRAWER;
    const panelBottom = top - EDGE;
    const bottomOf = async (locator: Locator): Promise<number> => {
      const box = await boxOf(locator);
      return box.y + box.height;
    };

    test('Filters on the left and the inspector on the right', async ({ page }) => {
      await openTable(page);
      await page.getByRole('button', { name: 'Filters', exact: true }).click();
      await canvasOf(page).focus();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Space');
      const filters = page.getByRole('complementary', { name: 'Filters' });
      const inspector = page.getByRole('complementary', { name: 'Inspector' });
      await expect(inspector).toBeVisible();
      await expectBox('drawer', drawer(page), { x: RAIL, y: top, width: frame.width - RAIL, height: DRAWER });
      await expect.poll(() => bottomOf(filters)).toBeLessThanOrEqual(panelBottom + 0.5);
      await expectBox('Filters', filters, { width: 300 });
      await expectBox('inspector', inspector, { width: 320 });
      await expect.poll(() => bottomOf(inspector)).toBeLessThanOrEqual(panelBottom + 0.5);
      await expect.poll(async () => (await boxOf(toggle(page))).x).toBeCloseTo(RAIL + 392, 0);
      await expectBox('table toggle', toggle(page), { x: RAIL + 392, y: panelBottom - TOGGLE_HEIGHT });
      const zoom = page.locator('.region-zoom-controls');
      await expect.poll(async () => (await boxOf(zoom)).x + (await boxOf(zoom)).width, 'the zoom controls keep their corner below the inspector').toBeCloseTo(frame.width - EDGE, 0);
      await expectBox('zoom controls', zoom, { y: panelBottom - TOGGLE_HEIGHT });
      expect(await bottomOf(inspector), 'the inspector ends above the zoom controls').toBeLessThanOrEqual((await boxOf(zoom)).y);
      await expectApart(page, { filters, inspector, toggles: page.locator('.region-toggles'), zoom, drawer: drawer(page) });
    });

    test('the Assistant on the right', async ({ page }) => {
      await openAssistantBeside(page);
      const assistant = page.locator('.assistant-panel');
      const floating = page.locator('.floating-panel:has(.assistant-panel)');
      await expectBox('drawer', drawer(page), { x: RAIL, y: top, width: frame.width - RAIL, height: DRAWER });
      await expectBox('Assistant', floating, { width: 380 });
      await expect.poll(() => bottomOf(floating)).toBeCloseTo(panelBottom, 0);
      await expect.poll(() => bottomOf(assistant)).toBeLessThanOrEqual(panelBottom + 0.5);
      await expect(assistant.getByRole('textbox')).toBeInViewport({ ratio: 1 });
      expect(await bottomOf(assistant.getByRole('textbox')), 'the composer stays above the drawer').toBeLessThan(panelBottom);
      await expectBox('table toggle', toggle(page), { x: RAIL + EDGE, y: panelBottom - TOGGLE_HEIGHT });
      const zoom = page.locator('.region-zoom-controls');
      await expectBox('zoom controls', zoom, { y: panelBottom - TOGGLE_HEIGHT });
      const box = await boxOf(zoom);
      expect(box.x + box.width).toBeCloseTo((await boxOf(floating)).x - EDGE, 0);
      await expectApart(page, { assistant, toggles: page.locator('.region-toggles'), zoom, drawer: drawer(page) });
    });

    for (const dock of ['evidence', 'compare'] as const) {
      test(`the ${dock} dock as a full-height column, the drawer narrowed beside it`, async ({ page }) => {
        await openSample(page, `?${dock}=on`);
        await toggle(page).click();
        await canvasOf(page).focus();
        if (dock === 'compare') {
          await page.keyboard.press('ControlOrMeta+a');
          await page.getByRole('toolbar', { name: 'Selection actions' }).getByRole('button', { name: /^Compare/ }).click();
        } else {
          await page.keyboard.press('Enter');
          for (let step = 0; step < 40 && !((await announcement(page).textContent()) ?? '').startsWith('HAS_LINE'); step += 1) await page.keyboard.press('Tab');
          await page.keyboard.press('Space');
        }
        const panel = page.getByRole('complementary', { name: dock === 'compare' ? 'Compare' : 'Relationship evidence' });
        await expect(panel).toBeVisible();
        await expect.poll(async () => (await boxOf(drawer(page))).width).toBeCloseTo(frame[dock], 0);
        await expectBox('drawer', drawer(page), { x: RAIL, y: top, height: DRAWER });
        await expectBox(`${dock} panel`, page.locator('.panel-dock .panel'), { width: dock === 'evidence' ? 320 : frame.comparisonPanel });
        await expectBox('dock', page.locator('.panel-dock'), { x: RAIL + frame[dock], y: HEADER, width: frame.width - RAIL - frame[dock], height: 900 - HEADER });
        await expectApart(page, { dock: page.locator('.panel-dock'), toggles: page.locator('.region-toggles'), zoom: page.locator('.region-zoom-controls'), drawer: drawer(page) });
      });
    }
  });
}

