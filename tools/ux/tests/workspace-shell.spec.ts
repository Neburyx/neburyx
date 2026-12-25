import { investigationResponseSchema, sourcesResponseSchema } from '@neburyx/contracts';
import { expect, test, type Page } from '@playwright/test';
import { boxOf, expectBox, expectContained, expectEachContained, expectInsideViewport, expectNoScroll, styleOf } from './support/regions.ts';
import { entity, opened, rowAction } from './support/fixture-shape.ts';
import { investigationOf } from './support/requests.ts';
import { closedInvestigation, investigationShown } from './support/states.ts';

const RAIL = 56;
const HEADER = 48;
const DOCK = 352;
const EDGE = 16;

function size(page: Page): { readonly width: number; readonly height: number } {
  const viewport = page.viewportSize();
  if (viewport === null) throw new Error('NO_VIEWPORT');
  return viewport;
}

async function open(page: Page, query: string): Promise<void> {
  await page.goto(`/dev/frame-sample${query}`);
  await expect(page.getByRole('application', { name: 'Graph canvas' })).toHaveAttribute('data-drawn-entities', '10');
}

test.describe('the workspace shell without a dock panel', () => {
  test.beforeEach(async ({ page }) => open(page, '?dock=none'));

  test('has the rail, header and canvas region of the frame, the full width of the viewport', async ({ page }) => {
    const { width, height } = size(page);
    await expectBox('rail', page.locator('.rail'), { x: 0, y: 0, width: RAIL, height });
    await expectBox('header', page.locator('.header-bar'), { x: RAIL, y: 0, width: width - RAIL, height: HEADER });
    await expectBox('canvas region', page.locator('.canvas-region'), { x: RAIL, y: HEADER, width: width - RAIL, height: height - HEADER });
    await expectNoScroll('the rail', page.locator('.rail'));
    await expectInsideViewport(page, { rail: page.locator('.rail'), header: page.locator('.header-bar'), 'canvas region': page.locator('.canvas-region') }, { bottom: true });
    await expectEachContained('a rail destination', page.locator('.rail a, .rail button'), page.locator('.rail'));
    await expectEachContained('a header control', page.locator('.header-bar button, .header-bar a'), page.locator('.header-bar'));
    for (const name of ['Views', 'Export', 'Save']) await expectContained(name, page.getByRole('button', { name }), page.locator('.header-bar'));
  });

  test('places the scope lines, the tool strip and the toggles by the frame, from the canvas region', async ({ page }) => {
    const { height } = size(page);
    await expectBox('first scope line', page.locator('.graph-scope > *').nth(0), { x: RAIL + 24, y: HEADER + 16 });
    await expectBox('second scope line', page.locator('.graph-scope > *').nth(1), { x: RAIL + 24, y: HEADER + 36 });
    await expectEachContained('a scope line', page.locator('.graph-scope > *'), page.locator('.canvas-region'));
    await expectEachContained('a tool of the strip', page.locator('.region-tool-strip button'), page.locator('.region-tool-strip'));
    await expectContained('the tool strip', page.locator('.region-tool-strip'), page.locator('.canvas-region'));
    await expectContained('the toggles', page.locator('.region-toggles'), page.locator('.canvas-region'));
    await expectBox('tool strip', page.locator('.region-tool-strip'), { x: RAIL + EDGE, y: HEADER + 64, width: 40, height: 268 });
    const toggles = page.locator('.region-toggles > *');
    await expectBox('table toggle', toggles.first(), { x: RAIL + EDGE, y: height - EDGE - 36, height: 36 });
    const table = await boxOf(toggles.first());
    await expectBox('legend bar', toggles.nth(1), { x: table.x + table.width + EDGE, y: height - EDGE - 36, width: 186, height: 36 });
  });

  test('keeps the zoom controls and the Save control 16 px inside the right edge', async ({ page }) => {
    const { width, height } = size(page);
    const zoom = await boxOf(page.locator('.zoom-controls'));
    expect(zoom.x + zoom.width, 'zoom controls: right edge').toBeCloseTo(width - EDGE, 0);
    expect(zoom.y + zoom.height, 'zoom controls: bottom edge').toBeCloseTo(height - EDGE, 0);
    await expectBox('Save', page.locator('.header-bar').getByRole('button', { name: 'Save' }), { y: 8, height: 32 });
    const save = await boxOf(page.locator('.header-bar').getByRole('button', { name: 'Save' }));
    expect(save.x + save.width, 'Save: right edge').toBeCloseTo(width - EDGE, 0);
  });

  test('cuts a long investigation title with an ellipsis and keeps every header control inside the viewport', async ({ page }) => {
    await open(page, `?dock=none&title=${encodeURIComponent('A very long investigation title that cannot fit in the header bar '.repeat(4))}`);
    const title = page.locator('.header-title-text');
    expect(await styleOf(title, ['text-overflow', 'white-space', 'overflow-x']), 'the title is cut by an ellipsis on one line').toEqual({ 'text-overflow': 'ellipsis', 'white-space': 'nowrap', 'overflow-x': 'hidden' });
    expect(await title.evaluate((element) => element.scrollWidth > element.clientWidth), 'the title is wider than its room').toBe(true);
    await expectContained('the title', title, page.locator('.header-bar'));
    const { width } = size(page);
    const header = await boxOf(page.locator('.header-bar'));
    for (const name of ['Save', 'Export']) {
      const box = await boxOf(page.locator('.header-bar').getByRole('button', { name }));
      expect(box.x + box.width, `${name} inside the header`).toBeLessThanOrEqual(header.x + header.width);
      expect(box.x + box.width, `${name} inside the viewport`).toBeLessThanOrEqual(width);
    }
    await expectInsideViewport(page, { header: page.locator('.header-bar') }, { bottom: true });
  });
});

test.describe('the workspace shell with the dock panel open', () => {
  test.beforeEach(async ({ page }) => open(page, ''));

  test('narrows the canvas by the dock and keeps the zoom controls left of it', async ({ page }) => {
    const { width, height } = size(page);
    await expectBox('dock', page.locator('.panel-dock'), { x: width - DOCK, y: HEADER, width: DOCK, height: height - HEADER });
    await expectBox('canvas region', page.locator('.canvas-region'), { x: RAIL, y: HEADER, width: width - RAIL - DOCK, height: height - HEADER });
    const zoom = await boxOf(page.locator('.zoom-controls'));
    expect(zoom.x + zoom.width, 'zoom controls: right edge, left of the dock').toBeCloseTo(width - DOCK - EDGE, 0);
    await expectInsideViewport(page, { dock: page.locator('.panel-dock'), 'zoom controls': page.locator('.zoom-controls') }, { bottom: true });
    await expectContained('the zoom controls', page.locator('.zoom-controls'), page.locator('.canvas-region'));
  });
});

/** Titles and case references the header must hold at either width: short, narrow, long, and long in a wide script. */
const CHANGES_NOT_SAVED = 'Your latest changes in this tab were not saved.';

// the reason a source test gives for a login that can write, the longest the header shows
const DEGRADED_REASON = 'The login can write to the source; give Neburyx a login that can only read.';

const HEADERS: readonly { readonly name: string; readonly title?: string; readonly caseRef?: string; readonly readable?: true; readonly roomy?: true; readonly source?: { readonly alias?: string; readonly state?: 'degraded'; readonly stateReason?: string } }[] = [
  { name: 'a short title', roomy: true },
  { name: 'a title of narrow letters', title: 'i'.repeat(13) },
  { name: 'a long title', title: 'Shared devices between linked accounts opened in one week', readable: true },
  { name: 'a long title in a wide script', title: '共有端末と連携口座の調査記録第一週分の確認' },
  { name: 'a long title and the longest case reference', title: 'Shared devices between linked accounts opened in one week', caseRef: `REF-${'7'.repeat(96)}` },
  // so long a source name fills the source line to its cap even at 1440, where the line lets go of its state for that
  { name: 'a long title and a long source name', title: 'Shared devices between linked accounts opened in one week', caseRef: `REF-${'7'.repeat(96)}`, source: { alias: 'Payments-Warehouse-Replica-West' } },
  { name: 'a source degraded with its reason', source: { state: 'degraded', stateReason: DEGRADED_REASON } },
];

test.describe('the header of a closed investigation with a change not saved', () => {
  test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  for (const { name, title, caseRef, readable, roomy, source } of HEADERS) {
    test(`with ${name}, gives way from the title down to its floor, then a long case reference, then the note of the pill, and never an ordinary reference here; the pill, whose read-only state is never cut, keeps its whole text as its tip; nothing overlaps and the actions keep their room`, async ({ page }) => {
      const shape = await opened(page, 'T1');
      const id = investigationOf(page);
      await closedInvestigation(page, id);
      if (title !== undefined || caseRef !== undefined) {
        await page.route(`**/v1/investigations/${id}`, async (route) => {
          if (route.request().method() !== 'GET') return route.continue();
          const answered = await route.fetch();
          const body = investigationResponseSchema.parse(await answered.json());
          await route.fulfill({ response: answered, json: { ...body, investigation: { ...body.investigation, ...(title === undefined ? {} : { title }), ...(caseRef === undefined ? {} : { caseRef }) } } });
        });
      }
      if (source !== undefined) {
        await page.route('**/v1/sources', async (route) => {
          if (route.request().method() !== 'GET') return route.continue();
          const answered = await route.fetch();
          const body = sourcesResponseSchema.parse(await answered.json());
          await route.fulfill({ response: answered, json: { ...body, items: body.items.map((each) => ({ ...each, ...source })) } });
        });
      }
      await page.reload();
      await investigationShown(page);
      // the banner says so too, at every width, so that it is told when a narrow header cuts the note of the pill; and only after a change
      const banner = page.getByRole('region', { name: 'Request status' });
      await expect(banner).toContainText('This investigation is closed and read-only.');
      // once the drawing has laid itself out, which is no change of the person's
      await expect(page.locator('.graph-canvas')).toHaveAttribute('data-dev-readout', /.+/);
      await expect(banner).not.toContainText(CHANGES_NOT_SAVED);
      // a pin on a closed investigation holds for the session only, so the pill names a change not saved
      await page.locator('.table-toggle').click();
      await rowAction(page, entity(shape, shape.a, 1), 'Pin');
      await expect(page.locator('.header-pill .pill')).toHaveText('Closed · read-only · changes not saved');
      await expect(banner).toContainText(CHANGES_NOT_SAVED);
      await page.evaluate(async () => void (await document.fonts.ready));
      const measured = await page.locator('.header-bar').evaluate((bar) => {
        // how many characters of the text, with the ellipsis after them, fit in the width, in the element's own font
        const charactersShown = (element: Element, width: number): number => {
          const context = document.createElement('canvas').getContext('2d');
          if (context === null) throw new Error('NO_CANVAS');
          context.font = getComputedStyle(element).font;
          const text = element.textContent ?? '';
          let count = 0;
          while (count < text.length && context.measureText(`${text.slice(0, count + 1)}…`).width <= width) count += 1;
          return count;
        };
        const boxOfElement = (element: Element) => {
          const box = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          // the width of the whole text, unclipped, and whether the box cuts it by any fraction of a pixel, which is enough for an ellipsis
          const range = document.createRange();
          range.selectNodeContents(element);
          const natural = range.getBoundingClientRect().width;
          const room = box.width - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
          return { x: box.x, right: box.right, width: box.width, scrollWidth: element.scrollWidth, clientWidth: element.clientWidth, natural, cut: natural > room + 0.01, ellipsis: style.textOverflow === 'ellipsis' };
        };
        const part = (selector: string): Element => {
          const found = bar.querySelector(selector);
          if (found === null) throw new Error(`HEADER_PART_MISSING: ${selector}`);
          return found;
        };
        const title = part('.header-title');
        const text = part('.header-title-text');
        const floor = getComputedStyle(document.documentElement).getPropertyValue('--header-title-floor').trim();
        if (!floor.endsWith('em')) throw new Error(`FLOOR_NOT_IN_EM: ${floor}`);
        return {
          title: { ...boxOfElement(title), floor: Number.parseFloat(floor) * Number.parseFloat(getComputedStyle(title).fontSize) },
          text: { ...boxOfElement(text), shown: charactersShown(text, text.clientWidth) },
          reference: { ...boxOfElement(part('.header-reference')), floor: Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--header-reference-floor')) * Number.parseFloat(getComputedStyle(part('.header-reference')).fontSize) },
          referenceText: boxOfElement(part('.header-reference-text')),
          ordinaryReference: part('.header-reference').hasAttribute('data-ordinary'),
          // what is painted, in the order of the row: the breadcrumb, the title's text, the reference's, the pill and the menu
          painted: ['.header-identity nav', '.header-title-text', '.header-reference-text', '.header-pill .pill', '.investigation-menu'].map((selector) => boxOfElement(part(selector))),
          pill: { ...boxOfElement(part('.header-pill .pill')), text: part('.header-pill .pill').textContent, tip: part('.header-pill').getAttribute('title') },
          state: { ...boxOfElement(part('.header-pill-state')), text: part('.header-pill-state').textContent },
          note: boxOfElement(part('.header-pill-note')),
          source: { text: part('.header-source p').textContent, tip: part('.header-source').getAttribute('title'), line: boxOfElement(part('.header-source')), capped: part('.header-source').getBoundingClientRect().width >= Number.parseFloat(getComputedStyle(part('.header-source')).maxWidth) - 0.5 },
          sourceName: { ...boxOfElement(part('.source-status-name-text')), text: part('.source-status-name-text').textContent ?? '', shown: charactersShown(part('.source-status-name-text'), part('.source-status-name-text').clientWidth) },
          actions: [...bar.querySelectorAll('.header-actions > :not(.visually-hidden)')].map((element) => ({ ...boxOfElement(element), source: element.classList.contains('header-source') })),
          // the state of the source line is shown while it stays on the line's first row
          reason: bar.querySelector('.source-status-reason') === null ? null : boxOfElement(part('.source-status-reason')),
          sourceStateShown: part('.header-source .source-status-state').getBoundingClientRect().top === part('.header-source .source-status-place').getBoundingClientRect().top,
          bar: boxOfElement(bar),
        };
      });
      expect(measured.title.width, 'the title at no less than its floor, or its whole text when that is narrower').toBeGreaterThanOrEqual(Math.min(measured.text.natural, measured.title.floor) - 0.5);
      if (readable === true) expect(measured.text.shown, 'the cut title shows about 12 characters').toBeGreaterThanOrEqual(12);
      expect(measured.reference.width, 'the case reference at no less than its floor, or its whole text when that is narrower').toBeGreaterThanOrEqual(Math.min(measured.referenceText.natural, measured.reference.floor) - 0.5);
      // the state of the pill is never cut, so what it shows always says the investigation is read-only
      expect(measured.state.text, 'the state of the pill').toContain('read-only');
      expect(measured.state.cut, 'the state of the pill shown whole').toBe(false);
      expect(measured.state.right, 'the state of the pill inside the pill').toBeLessThanOrEqual(measured.pill.right + 0.5);
      expect(measured.pill.scrollWidth, 'nothing of the pill painted past it').toBeLessThanOrEqual(measured.pill.clientWidth + 0.5);
      for (const [what, box] of [['title', measured.text], ['case reference', measured.referenceText], ['note of the pill', measured.note], ['source name', measured.sourceName]] as const) {
        if (box.cut) expect(box.ellipsis, `the cut ${what} ends in an ellipsis`).toBe(true);
      }
      if (measured.ordinaryReference) expect(measured.referenceText.cut, 'an ordinary case reference is whole').toBe(false);
      else if (measured.note.cut) expect(measured.reference.width, 'the note of the pill is cut only once a long case reference is at its floor').toBeLessThanOrEqual(Math.min(measured.referenceText.natural, measured.reference.floor) + 0.5);
      if (measured.referenceText.cut) expect(measured.title.width, 'the case reference is cut only once the title is at its floor').toBeLessThanOrEqual(Math.min(measured.text.natural, measured.title.floor) + 0.5);
      // the source line gives way after the identity: its state first, which its text and tip still hold, then the end of the name, of which it keeps about 8 characters
      expect(measured.source.text, 'the text of the source line').toContain(`· read-only · ${source?.state ?? 'connected'}${source?.stateReason === undefined ? '' : ` · ${source.stateReason}`}`);
      // a degraded source at 1440 keeps its state on the line and cuts the end of its reason
      if (source?.stateReason !== undefined && page.viewportSize()?.width === 1440) {
        expect(measured.sourceStateShown, 'the degraded state on the line at 1440').toBe(true);
        expect(measured.reason?.cut, 'the reason cut at 1440').toBe(true);
        expect(measured.reason?.ellipsis, 'the cut reason ends in an ellipsis').toBe(true);
        expect(measured.reason?.width ?? 0, 'some of the reason shown at 1440').toBeGreaterThan(0);
      }
      // "· connected" alone takes only room to spare: it goes before the title gives way. A state that says something is wrong keeps its place in the order
      const connected = source?.state === undefined;
      if (connected && measured.text.cut) expect(measured.sourceStateShown, '"connected" is gone before the title is cut').toBe(false);
      if (roomy === true && page.viewportSize()?.width === 1440) expect(measured.sourceStateShown, '"connected" shows where there is room').toBe(true);
      if (!connected && page.viewportSize()?.width === 1440 && !measured.source.capped) expect(measured.sourceStateShown, 'the source line keeps its state at 1440').toBe(true);
      expect(measured.source.tip, 'the tip of the source line').toBe((measured.source.text ?? '').replace(/^● /, ''));
      expect(measured.sourceName.cut ? measured.sourceName.shown : measured.sourceName.text.length, 'the source name shows 8 characters, or all of a shorter one').toBeGreaterThanOrEqual(Math.min(8, measured.sourceName.text.length));
      if (measured.sourceName.cut) expect(measured.note.width, 'the source name is cut only once the note of the pill is gone').toBe(0);
      expect(measured.pill.tip, 'the pill keeps its whole text as its tip').toBe(measured.pill.text);
      for (const [before, after] of measured.painted.slice(0, -1).map((box, index) => [box, measured.painted[index + 1]] as const)) {
        expect(after?.x ?? Infinity, 'what is painted in a row, none over the next').toBeGreaterThanOrEqual(before.right - 0.5);
      }
      expect(measured.actions[0]?.x ?? 0, 'what is painted ends before the actions').toBeGreaterThanOrEqual((measured.painted.at(-1)?.right ?? 0) - 0.5);
      for (const [before, after] of measured.actions.slice(0, -1).map((box, index) => [box, measured.actions[index + 1]] as const)) {
        expect(after?.x ?? Infinity, 'the actions in a row, none over the next').toBeGreaterThanOrEqual(before.right - 0.5);
      }
      for (const action of measured.actions.filter((box) => !box.source)) expect(action.scrollWidth, 'an action not squeezed').toBeLessThanOrEqual(action.clientWidth + 0.5);
      expect(measured.actions.at(-1)?.right ?? Infinity, 'the actions inside the header').toBeLessThanOrEqual(measured.bar.right + 0.5);
      if (!connected && measured.note.clientWidth > 0 && !measured.source.capped) expect(measured.sourceStateShown, 'the source line keeps its state while the note of the pill shows, unless the line is at its cap').toBe(true);
    });
  }

  test('where the title alone can make the room, takes it from the title and leaves the case reference and the pill whole', async ({ page }) => {
    const title = 'Shared devices between linked accounts';
    const caseRef = `REF-2026-${'4'.repeat(24)}`;
    await page.setViewportSize({ width: 1920, height: 720 });
    await opened(page, 'T1');
    const id = investigationOf(page);
    await closedInvestigation(page, id);
    await page.route(`**/v1/investigations/${id}`, async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const answered = await route.fetch();
      const body = investigationResponseSchema.parse(await answered.json());
      await route.fulfill({ response: answered, json: { ...body, investigation: { ...body.investigation, title, caseRef } } });
    });
    await page.reload();
    await investigationShown(page);
    await page.evaluate(async () => void (await document.fonts.ready));
    // the whole width of each text, and whether its box cuts it by any fraction of a pixel
    const read = () => page.locator('.header-bar').evaluate((bar) => {
      const textOf = (selector: string) => {
        const element = bar.querySelector(selector);
        if (element === null) throw new Error(`HEADER_PART_MISSING: ${selector}`);
        const range = document.createRange();
        range.selectNodeContents(element);
        const natural = range.getBoundingClientRect().width;
        const box = element.getBoundingClientRect();
        return { natural, width: box.width, right: box.right, x: box.x, cut: natural > box.width + 0.01 };
      };
      const floor = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--header-title-floor')) * Number.parseFloat(getComputedStyle(bar.querySelector('.header-title') ?? bar).fontSize);
      const line = bar.querySelector('.header-source') ?? bar;
      const lineFloor = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--header-source-floor')) * Number.parseFloat(getComputedStyle(line).fontSize);
      return { title: textOf('.header-title-text'), reference: textOf('.header-reference-text'), pill: textOf('.header-pill .pill'), menu: textOf('.investigation-menu'), source: textOf('.header-source'), place: textOf('.header-source .source-status-place'), lineFloor, floor };
    });
    const roomy = await read();
    expect(roomy.title.cut || roomy.reference.cut || roomy.pill.cut, 'all of the header whole at 1920').toBe(false);
    // the room the row has to spare: beyond the least between the identity and the actions, and what the source line took only for "· connected"
    const spare = roomy.source.x - roomy.menu.right - 16 + roomy.source.width - Math.max(roomy.place.width, roomy.lineFloor);
    const deficit = (roomy.title.natural - roomy.floor) / 2;
    await page.setViewportSize({ width: Math.round(1920 - spare - deficit), height: 720 });
    const narrow = await read();
    expect(narrow.title.cut, 'the title gives way').toBe(true);
    expect(narrow.title.width, 'the title above its floor').toBeGreaterThan(roomy.floor + 1);
    expect(narrow.reference.cut, 'the case reference whole').toBe(false);
    expect(narrow.pill.cut, 'the pill whole').toBe(false);
  });
});
