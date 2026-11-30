import { expect, test, type Locator, type Page } from '@playwright/test';
import { boxOf, styleOf } from './support/regions.ts';
import { announcement, canvasOf, drawing, modifier, openSample, openWithDraft, positions, screenOf, tabTo, zoomOf } from './support/workspace.ts';

const ACCENT = 'rgb(82, 100, 167)';
const SELECTED_SURFACE = 'rgb(234, 237, 247)';

const toggle = (page: Page): Locator => page.locator('.table-toggle');
const drawer = (page: Page): Locator => page.getByRole('region', { name: 'Table', exact: true });
const dataRows = (page: Page): Locator => drawer(page).locator('[role="row"][data-row]');
const tab = (page: Page, name: 'Entities' | 'Relationships'): Promise<void> => drawer(page).getByRole('tab', { name: new RegExp(`^${name}`) }).click();
const status = (page: Page): Locator => drawer(page).locator('.table-synced');
const said = (page: Page): Locator => drawer(page).getByRole('status').first();
const inspector = (page: Page): Locator => page.getByRole('complementary', { name: 'Inspector' });
const evidence = (page: Page): Locator => page.getByRole('complementary', { name: 'Relationship evidence' });

/** The keys of the entities and relationships the canvas draws as selected. */
async function onCanvas(page: Page): Promise<string[]> {
  const { nodes, edges } = await drawing(page);
  return [...nodes, ...edges].filter((item) => item.selected).map((item) => item.id).sort();
}

/** The keys of the rows marked as selected on both tabs; the tab that was open is left open. */
async function marked(page: Page): Promise<string[]> {
  const open = (await drawer(page).getByRole('tab', { selected: true }).textContent())?.startsWith('Relationships') === true ? 'Relationships' : 'Entities';
  const found: string[] = [];
  for (const name of ['Entities', 'Relationships'] as const) {
    await tab(page, name);
    found.push(...(await drawer(page).locator('[role="row"][aria-selected="true"]').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-item') ?? ''))));
  }
  await tab(page, open);
  return found.sort();
}

async function openTable(page: Page, query = '?dock=none'): Promise<void> {
  await openSample(page, query);
  await toggle(page).click();
  await expect(drawer(page)).toBeVisible();
}

const viewport = (page: Page): Promise<{ zoom: number; x: number; y: number }> => canvasOf(page).evaluate((element) => ({ zoom: Number(element.dataset['zoom']), x: Number(element.dataset['panX']), y: Number(element.dataset['panY']) }));

/** The stable ID an entity key ends with. */
const stableOf = (key: string): string => String((JSON.parse(key) as string[]).at(-1));

/** Whether the point of an entity is in the canvas and on the canvas itself there, with nothing drawn over it. */
async function seen(page: Page, key: string): Promise<boolean> {
  const at = await screenOf(page, stableOf(key));
  return canvasOf(page).evaluate((element, point) => {
    const hit = document.elementFromPoint(point.x, point.y);
    return hit !== null && element.contains(hit);
  }, at);
}

test.describe('the selection of the table and the canvas', () => {
  test('is one selection, from rows to the canvas and back, relationships included', async ({ page }) => {
    await openTable(page);
    await dataRows(page).nth(0).click();
    await dataRows(page).nth(1).click({ modifiers: ['Shift'] });
    await expect.poll(() => onCanvas(page)).toHaveLength(2);
    expect(await onCanvas(page)).toEqual(await marked(page));
    await tab(page, 'Relationships');
    await dataRows(page).nth(0).click({ modifiers: [await modifier(page)] });
    await expect.poll(() => onCanvas(page)).toHaveLength(3);
    expect(await onCanvas(page)).toEqual(await marked(page));
    await expect(status(page)).toHaveText('3 selected · 2 not listed');
    await dataRows(page).nth(0).click({ modifiers: ['Shift'] });
    await expect.poll(() => onCanvas(page)).toHaveLength(2);
    expect(await onCanvas(page)).toEqual(await marked(page));

    await tab(page, 'Entities');
    await canvasOf(page).focus();
    await page.keyboard.press('Escape');
    await expect.poll(() => marked(page)).toEqual([]);
    await expect(status(page)).toHaveText('Synced with the graph');
    const keys = Object.keys(await positions(page));
    let clicked: string | undefined;
    for (const key of keys) {
      if (await seen(page, key)) {
        clicked = key;
        break;
      }
    }
    if (clicked === undefined) throw new Error('no entity to click');
    const at = await screenOf(page, stableOf(clicked));
    await page.mouse.click(at.x, at.y);
    await expect.poll(() => onCanvas(page)).toEqual([clicked]);
    expect(await marked(page)).toEqual([clicked]);
    await canvasOf(page).focus();
    await page.keyboard.press('ControlOrMeta+a');
    await expect.poll(async () => (await onCanvas(page)).length).toBe(keys.length);
    expect(await marked(page)).toEqual(await onCanvas(page));

    await page.keyboard.press('Escape');
    await tab(page, 'Relationships');
    await canvasOf(page).focus();
    await page.keyboard.press('Enter');
    for (let step = 0; step < 40; step += 1) {
      await page.keyboard.press('Space');
      if ((await onCanvas(page)).some((key) => !keys.includes(key))) break;
      await page.keyboard.press('Tab');
    }
    const relationship = await onCanvas(page);
    expect(relationship.every((key) => !keys.includes(key))).toBe(true);
    expect(await marked(page)).toEqual(relationship);
  });

  test('asks the server only what the same selections on the canvas ask', async ({ page }) => {
    await openWithDraft(page, ['AC-1', 'AC-2', 'AC-3'], (index) => ({ x: -index * 200, y: index * 120 }));
    const recorded = async (select: () => Promise<void>, withTable: boolean): Promise<string[]> => {
      await page.reload();
      await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '3');
      await page.waitForLoadState('networkidle');
      if (withTable) await toggle(page).click();
      const asked: string[] = [];
      const record = (request: { method(): string; url(): string }): void => {
        const { pathname } = new URL(request.url());
        // the draft is saved by what the canvas moves, which is not a read
        if (pathname.startsWith('/v1') && !pathname.endsWith('/draft')) asked.push(`${request.method()} ${pathname}`);
      };
      page.on('request', record);
      await select();
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(500);
      page.off('request', record);
      return asked.sort();
    };
    let order: string[] = [];
    const byTable = await recorded(async () => {
      order = await dataRows(page).evaluateAll((rows) => rows.map((row) => row.getAttribute('data-item') ?? ''));
      await dataRows(page).nth(0).click();
      await expect(inspector(page)).toBeVisible();
      await page.waitForLoadState('networkidle');
      await dataRows(page).nth(1).click({ modifiers: ['Shift'] });
      await dataRows(page).nth(2).click();
      await expect(inspector(page)).toBeVisible();
    }, true);
    const byCanvas = await recorded(async () => {
      const press = async (at: number, shift: boolean): Promise<void> => {
        const point = await screenOf(page, stableOf(order[at] ?? ''));
        if (shift) await page.keyboard.down('Shift');
        await page.mouse.click(point.x, point.y);
        if (shift) await page.keyboard.up('Shift');
      };
      await press(0, false);
      await expect(inspector(page)).toBeVisible();
      await page.waitForLoadState('networkidle');
      await press(1, true);
      await press(2, false);
      await expect(inspector(page)).toBeVisible();
    }, false);
    expect(byTable.length).toBeGreaterThan(0);
    expect(byTable).toEqual(byCanvas);
  });

  test('selects, adds, removes, clears and inspects by the keyboard alone, and says each change', async ({ page }) => {
    await openTable(page);
    await toggle(page).focus();
    await tabTo(page, dataRows(page).first());
    const names = await drawer(page).locator('[role="row"][data-row] [role="rowheader"]').allTextContents();
    await page.keyboard.press('Space');
    await expect(said(page)).toHaveText(`${names[0]} selected. 1 selected.`);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Shift+Space');
    await expect(said(page)).toHaveText(`${names[1]} selected. 2 selected.`);
    await expect(status(page)).toHaveText('2 selected');
    await page.keyboard.press('Shift+Space');
    await expect(said(page)).toHaveText(`${names[1]} removed from the selection. 1 selected.`);
    expect(await drawer(page).locator('.table-body').evaluate((element) => element.scrollTop)).toBe(0);
    await page.keyboard.press('Escape');
    await expect(said(page)).toHaveText('Selection cleared.');
    await expect.poll(() => onCanvas(page)).toEqual([]);
    await page.keyboard.press('Enter');
    await expect.poll(() => inspector(page).evaluate((element) => element.contains(document.activeElement))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(inspector(page)).toHaveCount(0);
    await expect(dataRows(page).nth(1)).toBeFocused();
    expect(await onCanvas(page)).toHaveLength(1);
  });

  test('opens the relationship evidence from Inspect and gives the focus back to the row', async ({ page }) => {
    await openTable(page, '?evidence=on');
    await tab(page, 'Relationships');
    await dataRows(page).first().getByRole('button', { name: /^Inspect / }).click();
    await expect.poll(() => evidence(page).evaluate((element) => element.contains(document.activeElement))).toBe(true);
    await expect.poll(() => onCanvas(page)).toHaveLength(1);
    await page.keyboard.press('Escape');
    await expect(evidence(page)).toHaveCount(0);
    await expect(dataRows(page).first()).toBeFocused();
  });

  for (const reduced of [false, true]) {
    test(`leaves the view for an item on screen and pans at the same zoom to one off screen${reduced ? ', at once when less motion is asked for' : ', over a moment'}`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
      await openTable(page);
      for (let press = 0; press < 4; press += 1) await page.getByRole('button', { name: 'Zoom in' }).click();
      await expect.poll(() => zoomOf(page)).toBeGreaterThan(1);
      await page.waitForTimeout(500);
      const keys = await dataRows(page).evaluateAll((rows) => rows.map((row) => row.getAttribute('data-item') ?? ''));
      const visibility = await Promise.all(keys.map((key) => seen(page, key)));
      const near = visibility.indexOf(true);
      const far = visibility.indexOf(false);
      expect([near, far].every((at) => at >= 0), `one entity on screen and one off it: ${JSON.stringify(visibility)}`).toBe(true);
      const before = await viewport(page);
      await dataRows(page).nth(near).click();
      await page.waitForTimeout(800);
      // the inspector the selection opens may cover the item, which is then off screen and shown
      await expect.poll(() => seen(page, keys[near] ?? '')).toBe(true);
      expect((await viewport(page)).zoom).toBe(before.zoom);
      const settled = await viewport(page);
      await dataRows(page).nth(near).click();
      await page.waitForTimeout(800);
      expect(await viewport(page), 'a selected item in view moves nothing').toEqual(settled);

      await canvasOf(page).evaluate((element) => {
        const moves: string[] = [];
        Reflect.set(window, 'panMoves', moves);
        new MutationObserver(() => moves.push(`${element.dataset['panX']},${element.dataset['panY']}`)).observe(element, { attributes: true, attributeFilter: ['data-pan-x', 'data-pan-y'] });
      });
      await dataRows(page).nth(far).click();
      await expect.poll(() => seen(page, keys[far] ?? '')).toBe(true);
      await page.waitForTimeout(800);
      const after = await viewport(page);
      expect(after.zoom).toBe(before.zoom);
      expect([after.x, after.y]).not.toEqual([settled.x, settled.y]);
      // the places the view was drawn at on its way, apart from the one it stood at
      const moves = [...new Set(await page.evaluate(() => Reflect.get(window, 'panMoves') as string[]))].filter((move) => move !== `${settled.x},${settled.y}`);
      if (reduced) expect(moves).toHaveLength(1);
      else expect(moves.length).toBeGreaterThan(3);
    });
  }

  for (const width of [1440, 1280]) {
    test.describe(`selected rows at ${width} by 900`, () => {
      test.use({ viewport: { width, height: 900 } });

      test('are filled and named in the accent colour, with the count in the tab strip', async ({ page }) => {
        await openTable(page);
        await dataRows(page).nth(0).click();
        await dataRows(page).nth(1).click({ modifiers: ['Shift'] });
        await expect(status(page)).toHaveText('2 selected');
        const row = dataRows(page).nth(0);
        await page.mouse.move(0, 0);
        expect(await styleOf(row, ['background-color'])).toEqual({ 'background-color': SELECTED_SURFACE });
        expect(await styleOf(row.getByRole('rowheader'), ['color', 'font-weight'])).toEqual({ color: ACCENT, 'font-weight': '500' });
        expect(await styleOf(dataRows(page).nth(2), ['background-color'])).toEqual({ 'background-color': 'rgba(0, 0, 0, 0)' });
        if ((await boxOf(drawer(page))).width < 1251) {
          expect(await styleOf(row.locator('.table-cell-inspect'), ['background-color'])).toEqual({ 'background-color': SELECTED_SURFACE });
          expect(await styleOf(row.getByRole('rowheader'), ['background-color'])).toEqual({ 'background-color': SELECTED_SURFACE });
        }
      });
    });
  }

  test('marks a collapsed group, shows what is selected in it, and walks it as one stop', async ({ page }) => {
    await openTable(page);
    await page.getByRole('button', { name: 'Group loaded nodes' }).click();
    await page.locator('.group-panel').getByRole('radio', { name: 'Entity type' }).click();
    await page.locator('.group-panel').getByRole('button', { name: 'Collapse all' }).click();
    await page.locator('.group-panel').press('Escape');
    const cards = async (): Promise<readonly { readonly id: string; readonly pill: readonly string[] }[]> => (await drawing(page)).cards;
    await expect.poll(async () => (await cards()).length).toBeGreaterThan(0);
    expect((await cards()).flatMap((card) => card.pill)).toEqual([]);
    await dataRows(page).nth(0).click();
    await expect.poll(async () => (await cards()).flatMap((card) => card.pill)).toEqual([expect.stringMatching(/^1 of \d+ selected$/)]);
    await expect(status(page)).toHaveText('1 selected');
    await expect(page.locator('.graph-canvas + p')).toContainText('; 1 selected in collapsed groups');
    const [marked] = (await cards()).filter((card) => card.pill.length > 0);
    const at = await canvasOf(page).evaluate((element, id) => {
      const read: unknown = Reflect.get(element, 'readDrawnPositions');
      return typeof read === 'function' ? (read.call(element) as Record<string, unknown>)[id] !== undefined : false;
    }, marked?.id ?? '');
    expect(at, 'a card is not an entity of the view').toBe(false);

    await tab(page, 'Relationships');
    const rows = await dataRows(page).count();
    for (let index = 0; index < rows; index += 1) await dataRows(page).nth(index).click({ modifiers: ['Shift'] });
    await expect.poll(async () => (await drawing(page)).edges.filter((edge) => edge.selected).length).toBeGreaterThan(0);

    await canvasOf(page).focus();
    await page.keyboard.press('Enter');
    const said: string[] = [];
    for (let step = 0; step < 40; step += 1) {
      said.push((await announcement(page).textContent()) ?? '');
      if ((await drawing(page)).cards.some((card) => card.ringed && card.ring)) break;
      await page.keyboard.press('Tab');
    }
    expect(said.at(-1)).toMatch(/, collapsed group, \d+ loaded/);
    const before = (await cards()).length;
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await cards()).length).toBe(before - 1);
  });

  test('pans an item to the centre of what the inspector and the controls leave of the canvas', async ({ page }) => {
    await openTable(page);
    const key = (await dataRows(page).first().getAttribute('data-item')) ?? '';
    // the view is moved straight through the drawing's own library, which puts the item far off the canvas
    await page.evaluate(() => {
      const host = [...document.querySelectorAll('*')].find((element) => Reflect.get(element, '_cyreg') !== undefined);
      (Reflect.get(host ?? document.body, '_cyreg') as { cy: { panBy(delta: { x: number; y: number }): void } }).cy.panBy({ x: -4000, y: 0 });
    });
    await dataRows(page).first().click();
    await expect(inspector(page)).toBeVisible();
    /** How far the item stands from the middle of what is left when each cover takes its own side of the canvas. */
    const off = async (): Promise<number> => {
      const canvas = await boxOf(canvasOf(page));
      const strip = await boxOf(page.locator('.region-tool-strip'));
      const panel = await boxOf(page.locator('.floating-panel'));
      const top = await Promise.all([page.locator('.graph-scope'), page.getByRole('toolbar', { name: 'Selection actions' })].map(async (cover) => ((await cover.count()) === 0 ? canvas.y : (await boxOf(cover)).y + (await boxOf(cover)).height)));
      const bottom = await Promise.all([page.locator('.region-toggles'), page.locator('.region-zoom-controls')].map(async (cover) => (await boxOf(cover)).y));
      const centre = { x: (strip.x + strip.width + panel.x) / 2, y: (Math.max(...top) + Math.min(...bottom)) / 2 };
      const at = await screenOf(page, stableOf(key));
      return Math.max(Math.abs(at.x - centre.x), Math.abs(at.y - centre.y));
    };
    await expect.poll(off).toBeLessThan(2);
  });

  test('pans a card clear of the selection bar when the bar covers only a part of it', async ({ page }) => {
    await openTable(page);
    await page.getByRole('button', { name: 'Group loaded nodes' }).click();
    await page.locator('.group-panel').getByRole('radio', { name: 'Entity type' }).click();
    await page.locator('.group-panel').getByRole('button', { name: 'Collapse all' }).click();
    await page.locator('.group-panel').press('Escape');
    await expect.poll(async () => (await drawing(page)).cards.length).toBeGreaterThan(0);
    /** The box on the page of the card that holds the first two entities of one type. */
    const card = (): Promise<{ top: number; bottom: number; centre: number; left: number; right: number }> =>
      page.evaluate(() => {
        const host = [...document.querySelectorAll('*')].find((element) => Reflect.get(element, '_cyreg') !== undefined);
        const cy = (Reflect.get(host ?? document.body, '_cyreg') as { cy: { nodes(selector: string): { filter(test: (node: { data(name: string): string }) => boolean): readonly { renderedPosition(): { x: number; y: number }; renderedWidth(): number; renderedHeight(): number }[] } } }).cy;
        const [node] = cy.nodes('[?group]').filter((candidate) => candidate.data('caption').includes('2 loaded'));
        const origin = document.querySelector('[role=application]')?.getBoundingClientRect() ?? new DOMRect();
        const at = node?.renderedPosition() ?? { x: 0, y: 0 };
        const width = node?.renderedWidth() ?? 0;
        const height = node?.renderedHeight() ?? 0;
        return { top: origin.y + at.y - height / 2, bottom: origin.y + at.y + height / 2, centre: origin.y + at.y, left: origin.x + at.x - width / 2, right: origin.x + at.x + width / 2 };
      });
    const rowsOfCard = async (): Promise<readonly number[]> => {
      const types = await dataRows(page).evaluateAll((rows) => rows.map((row) => row.querySelector('[data-column="1"]')?.textContent ?? ''));
      const twice = types.find((type) => types.filter((other) => other === type).length === 2);
      return types.flatMap((type, at) => (type === twice ? [at] : []));
    };
    const [first, second] = await rowsOfCard();
    const bar = page.getByRole('toolbar', { name: 'Selection actions' });
    await dataRows(page).nth(first ?? 0).click();
    await dataRows(page).nth(second ?? 1).click({ modifiers: ['Shift'] });
    const place = await boxOf(bar);
    await page.waitForTimeout(800);
    // the selection is cleared, and the view dragged so that the card's centre is just below where the bar stands and its top is under it
    await dataRows(page).first().press('Escape');
    await expect(bar).toHaveCount(0);
    const before = await card();
    // the view is moved straight through the drawing's own library, which no control of the page can do this exactly
    await page.evaluate(
      (by) => {
        const host = [...document.querySelectorAll('*')].find((element) => Reflect.get(element, '_cyreg') !== undefined);
        (Reflect.get(host ?? document.body, '_cyreg') as { cy: { panBy(delta: { x: number; y: number }): void } }).cy.panBy(by);
      },
      { x: place.x + place.width / 2 - (before.left + before.right) / 2, y: place.y + place.height + 6 - before.centre },
    );
    await page.waitForTimeout(500);
    const placed = await card();
    expect(placed.centre, 'the centre is clear of the bar').toBeGreaterThan(place.y + place.height);
    expect(placed.top, 'the top is under it').toBeLessThan(place.y + place.height - 4);
    await dataRows(page).nth(first ?? 0).click();
    await dataRows(page).nth(second ?? 1).click({ modifiers: ['Shift'] });
    await expect(bar).toBeVisible();
    await expect
      .poll(async () => {
        const at = await card();
        const over = await boxOf(bar);
        return at.left < over.x + over.width && over.x < at.right && at.top < over.y + over.height && over.y < at.bottom;
      })
      .toBe(false);
  });
});

/** The bar of a note against its frames: under the tab strip, or under the search's own row in a drawer under 1100 px, 32 high, the icon at 16, the words at 38, Dismiss 16 from the right. */
for (const { width, beside, wide, top } of [
  { width: 1440, beside: false, wide: 1384, top: 40 },
  { width: 1280, beside: false, wide: 1224, top: 40 },
  { width: 1280, beside: true, wide: 612, top: 80 },
]) {
  test.describe(`the note of a relationship with no evidence panel at ${width}${beside ? ' beside the comparison' : ''}`, () => {
    test.use({ viewport: { width, height: 900 } });

    test('stands under the tab strip as drawn, names its row in the accent colour, and goes when dismissed', async ({ page }) => {
      await openTable(page, beside ? '?compare=on' : '?dock=none');
      if (beside) {
        await canvasOf(page).focus();
        await page.keyboard.press('ControlOrMeta+a');
        await page.getByRole('toolbar', { name: 'Selection actions' }).getByRole('button', { name: /^Compare/ }).click();
        await expect(page.getByRole('complementary', { name: 'Compare' })).toBeVisible();
      }
      await tab(page, 'Relationships');
      const row = dataRows(page).nth(1);
      await row.getByRole('button', { name: /^Inspect / }).click();
      const bar = drawer(page).locator('.table-note-bar');
      await expect(bar).toBeVisible();
      const open = await boxOf(drawer(page));
      expect(open.width).toBeCloseTo(wide, 0);
      const at = await boxOf(bar);
      expect([at.x - open.x, at.y - open.y, at.width, at.height].map(Math.round)).toEqual([0, top, wide, 32]);
      const icon = await boxOf(bar.locator('.table-note-icon'));
      expect([icon.x - open.x, icon.width].map(Math.round)).toEqual([16, 14]);
      const words = bar.locator('.table-note-words');
      expect(Math.round((await boxOf(words)).x - open.x)).toBe(38);
      await expect(words).toHaveText('The evidence panel is not offered for this relationship.');
      const dismiss = bar.getByRole('button', { name: 'Dismiss the note' });
      const end = await boxOf(dismiss);
      expect(Math.round(open.x + open.width - (end.x + end.width))).toBe(16);
      expect(await styleOf(bar, ['background-color', 'border-bottom-color', 'border-bottom-width', 'color', 'font-size'])).toEqual({ 'background-color': 'rgb(241, 243, 245)', 'border-bottom-color': 'rgb(227, 230, 236)', 'border-bottom-width': '1px', color: 'rgb(79, 89, 105)', 'font-size': '12px' });
      expect(await styleOf(words, ['font-weight'])).toEqual({ 'font-weight': '500' });
      expect(await styleOf(dismiss, ['font-weight'])).toEqual({ 'font-weight': '400' });
      expect(Math.round((await boxOf(drawer(page).locator('.table-row-head'))).y - open.y)).toBe(top + 32);
      expect(await styleOf(row.getByRole('rowheader'), ['color', 'font-weight'])).toEqual({ color: ACCENT, 'font-weight': '500' });
      await expect(said(page)).toContainText('selected');
      await dismiss.click();
      await expect(bar).toHaveCount(0);
      await expect(row).toBeFocused();
      await row.getByRole('button', { name: /^Inspect / }).click();
      await expect(bar).toBeVisible();
      await dataRows(page).nth(2).click();
      await expect(bar).toHaveCount(0);
      // the bar takes height from the list, and the row it is about stays whole in what is left
      const last = dataRows(page).last();
      await drawer(page).locator('.table-body').evaluate((element) => element.scrollTo(0, element.scrollHeight));
      await last.getByRole('button', { name: /^Inspect / }).click();
      await expect(bar).toBeVisible();
      // up and down only: a narrow drawer scrolls sideways, so no row is ever whole across
      await expect
        .poll(async () => {
          const row = await boxOf(last);
          const head = await boxOf(drawer(page).locator('.table-head'));
          const list = await boxOf(drawer(page).locator('.table-body'));
          return [row.y - (head.y + head.height), list.y + list.height - (row.y + row.height)].map((room) => room > -1.5);
        })
        .toEqual([true, true]);
    });
  });
}

