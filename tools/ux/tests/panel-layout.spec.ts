import { expect, test, type Locator, type Page } from '@playwright/test';
import { LINE, STATES, SOURCE, answerPreview, changeSource, watchDraftSaves, chooseEnd, expandFromCanvas, expandPanel, failure, openExpand, openPaths, pathsPanel, pathsResult } from './support/changed-source.ts';
import { boxOf } from './support/regions.ts';
import { openOneEntity } from './support/workspace.ts';

const TOLERANCE = 1;
const DIVIDER_COLOR = 'rgb(227, 230, 236)';
const SUMMARY_COLOR = 'rgb(37, 41, 50)';
const DISABLED_TEXT = 'rgb(82, 91, 106)';
const DISABLED_FILL = 'rgb(247, 248, 250)';
const PATHS_SELECT_HEIGHT = 32;
const PATHS_BUTTON_HEIGHT = 32;
const OTHER_BUTTON_HEIGHT = 34;
const EXPAND_SELECT_HEIGHT = 34;
const PATHS_ROUTE = (url: URL): boolean => url.pathname === '/v1/graph/paths';
// a search returns the paths of minimal length only, so every path has the same number of hops
const TWO_PATHS = [['AC-1', 'AC-3', 'AC-2'], ['AC-1', 'AC-4', 'AC-2']];

/** For a value the frame gives in whole pixels: the half pixel that a fractional layout leaves is allowed, a whole one is not. */
function exactly(actual: number, expected: number, name: string): void {
  expect(Math.abs(actual - expected), `${name}: ${actual}, expected ${expected} (±0.5)`).toBeLessThanOrEqual(0.5);
}

function near(actual: number, expected: number, name: string): void {
  expect(Math.abs(actual - expected), `${name}: ${actual}, expected ${expected} (±${TOLERANCE})`).toBeLessThanOrEqual(TOLERANCE);
}

async function expectGap(name: string, above: Locator, below: Locator, wanted: number): Promise<void> {
  const [upper, lower] = [await boxOf(above), await boxOf(below)];
  near(lower.y - (upper.y + upper.height), wanted, name);
}

async function expectHeights(name: string, selects: Locator, wanted: number): Promise<void> {
  const all = await selects.all();
  expect(all.length, `${name}: selects found`).toBeGreaterThan(0);
  for (const [at, select] of all.entries()) near((await boxOf(select)).height, wanted, `${name} ${at + 1}`);
}

async function expectDisabledLook(name: string, selects: Locator): Promise<void> {
  for (const [at, select] of (await selects.all()).entries()) {
    const look = await select.evaluate((element) => {
      const style = getComputedStyle(element);
      return { color: style.color, fill: style.backgroundColor, borders: [style.borderTopColor, style.borderRightColor, style.borderBottomColor, style.borderLeftColor] };
    });
    expect(look.color, `${name} ${at + 1}: text`).toBe(DISABLED_TEXT);
    expect(look.fill, `${name} ${at + 1}: fill`).toBe(DISABLED_FILL);
    expect(look.borders, `${name} ${at + 1}: border`).toEqual(Array(4).fill(DIVIDER_COLOR));
  }
}

const parts = (page: Page) => {
  const panel = pathsPanel(page);
  const inner = panel.locator('.paths-panel');
  return {
    panel,
    header: inner.locator('.search-panel-header'),
    from: inner.locator('.paths-end').nth(0),
    to: inner.locator('.paths-end').nth(1),
    bounds: inner.locator('.paths-row'),
    types: inner.locator('.paths-types'),
    actions: inner.locator('.patterns-actions'),
    line: inner.locator('.changed-source-line'),
    reason: inner.locator('#paths-problem'),
    failure: inner.getByRole('alert'),
    divider: inner.locator('.paths-result'),
    summary: inner.locator('.paths-summary'),
    cards: inner.locator('.paths-list > li'),
  };
};

async function searched(page: Page, answer: ReturnType<typeof pathsResult>, maxHops?: string): Promise<void> {
  await page.route(PATHS_ROUTE, (route) => route.fulfill(answer));
  await openPaths(page);
  if (maxHops !== undefined) await pathsPanel(page).getByLabel('Max hops').selectOption(maxHops);
  await chooseEnd(page, 'From', 'AC-1');
  await chooseEnd(page, 'To', 'AC-2');
  await pathsPanel(page).getByRole('button', { name: 'Find paths' }).click();
  await expect(parts(page).summary).toBeVisible();
}

async function expectRowsFromTheTop(page: Page): Promise<void> {
  const one = parts(page);
  await expectGap('heading to the From end', one.header, one.from, 4);
  await expectGap('From field to the To label, the two ends as one group', one.from.locator('.paths-search'), one.to.locator('label'), 6);
  await expectGap('the To end to the bounds row', one.to, one.bounds, 4);
  await expectGap('the bounds row to Allowed relationships', one.bounds, one.types, 4);
  await expectGap('the Allowed relationships label to its value line', one.types.locator('#paths-types-label'), one.types.locator('.paths-types-toggle'), 4);
  await expectGap('Allowed relationships to the Find paths row', one.types, one.actions, 4);
}

async function expectInnerGaps(page: Page): Promise<void> {
  const one = parts(page);
  for (const end of [one.from, one.to]) await expectGap('an end label to its field', end.locator('label'), end.locator('.paths-search'), 6);
  for (const field of await one.bounds.locator('.patterns-field').all()) await expectGap('a bound label to its select', field.locator('label'), field.locator('select'), 5);
}

async function expectDividerBox(page: Page, scrolls = false): Promise<void> {
  const one = parts(page);
  const [panel, divider] = [await boxOf(one.panel), await boxOf(one.divider)];
  if (scrolls) {
    // a scrollbar takes room inside the panel, so the ends line up with the fields' edges rather than the panel's
    const field = await boxOf(one.from.locator('input'));
    exactly(divider.x, field.x, 'the divider\'s left end against the From field\'s left edge');
    exactly(divider.x + divider.width, field.x + field.width, 'the divider\'s right end against the From field\'s right edge');
  } else {
    exactly(divider.x - panel.x, 16, 'the divider\'s left end from the panel\'s outer left');
    exactly(panel.x + panel.width - (divider.x + divider.width), 16, 'the divider\'s right end from the panel\'s outer right');
  }
  const style = await one.divider.evaluate((element) => {
    const computed = getComputedStyle(element);
    return { width: computed.borderTopWidth, style: computed.borderTopStyle, color: computed.borderTopColor };
  });
  expect(style, 'the divider is a 1 px solid line in the workspace border color').toEqual({ width: '1px', style: 'solid', color: DIVIDER_COLOR });
}

test.describe('the Paths panel layout', () => {
  test('lays its rows 4 apart, its fields 6 and 5 inside, and its selects 32 high, with no divider before a search', async ({ page }) => {
    await openPaths(page);
    await expectRowsFromTheTop(page);
    await expectInnerGaps(page);
    await expectHeights('a bound select', parts(page).bounds.locator('select'), PATHS_SELECT_HEIGHT);
    await expect(parts(page).reason).toHaveText('Choose where the paths start.');
    await expectGap('the Find paths row to the validation reason', parts(page).actions, parts(page).reason, 4);
    await expect(parts(page).divider).toHaveCount(0);
  });

  test('draws the divider, the summary and the cards of a result', async ({ page }) => {
    await searched(page, pathsResult(TWO_PATHS));
    const one = parts(page);
    await expectRowsFromTheTop(page);
    await expectGap('the Find paths row to the divider', one.actions, one.divider, 4);
    await expectDividerBox(page);
    const [divider, summary] = [await boxOf(one.divider), await boxOf(one.summary)];
    near(summary.y - (divider.y + 1), 4, 'the divider to the summary');
    const style = await one.summary.evaluate((element) => {
      const computed = getComputedStyle(element);
      return { family: computed.fontFamily, size: computed.fontSize, weight: computed.fontWeight, color: computed.color };
    });
    expect(style.family, 'the summary face').toContain('Inter');
    expect([style.size, style.weight, style.color], 'the summary size, weight and color').toEqual(['12px', '600', SUMMARY_COLOR]);
    await expect(one.cards).toHaveCount(2);
    await expectGap('the summary to the first card', one.summary, one.cards.nth(0), 4);
    await expectGap('the cards', one.cards.nth(0), one.cards.nth(1), 4);
  });

  test('lines the divider up with the fields when the panel scrolls and a scrollbar takes room', async ({ playwright, baseURL, viewport }) => {
    // the headless browser hides scrollbars by default, which would leave the panel nothing to make room for, and some systems (macOS by default) draw scrollbars over the content, so this case starts a browser that shows scrollbars that take room
    const chrome = process.env['NEBURYX_UX_CHROME'];
    const browser = await playwright.chromium.launch({ ignoreDefaultArgs: ['--hide-scrollbars'], args: ['--disable-features=OverlayScrollbar,FluentOverlayScrollbar'], ...(chrome === undefined ? {} : { executablePath: chrome }) });
    try {
      const page = await (await browser.newContext({ baseURL, viewport })).newPage();
      const longChains = [1, 2, 3, 4, 5].map((at) => ['AC-1', `AC-${at}1`, `AC-${at}2`, `AC-${at}3`, 'AC-2']);
      await searched(page, pathsResult(longChains), '4');
      const panel = await parts(page).panel.elementHandle();
      if (panel === null) throw new Error('the Paths panel is not there');
      const scroll = await parts(page).divider.evaluate((start, within) => {
        for (let element = start.parentElement; element !== null && within.contains(element); element = element.parentElement) {
          const style = getComputedStyle(element);
          const scrolls = (style.overflowY === 'auto' || style.overflowY === 'scroll') && element.scrollHeight > element.clientHeight;
          if (scrolls) return { bar: element.offsetWidth - element.clientWidth - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth) };
        }
        return undefined;
      }, panel);
      expect(scroll, 'the panel\'s own scroller, inside the panel, scrolls').toBeDefined();
      expect(scroll?.bar ?? 0, 'the scrollbar takes room inside the panel').toBeGreaterThan(0);
      await expectDividerBox(page, true);
    } finally {
      await browser.close();
    }
  });

  test('draws Find paths and the button of a path card 32 high, and the Retry of a failure 34', async ({ page }) => {
    await searched(page, pathsResult(TWO_PATHS));
    const one = parts(page);
    const find = one.panel.getByRole('button', { name: 'Find paths' });
    near((await boxOf(find)).height, PATHS_BUTTON_HEIGHT, 'Find paths');
    await one.panel.getByRole('button', { name: /Path 1/ }).click();
    const add = one.panel.getByRole('button', { name: 'Add to graph' });
    near((await boxOf(add)).height, PATHS_BUTTON_HEIGHT, 'Add to graph');
    await add.click();
    near((await boxOf(one.panel.getByRole('button', { name: 'On canvas' }))).height, PATHS_BUTTON_HEIGHT, 'On canvas');
    await page.route(PATHS_ROUTE, (route) => route.fulfill(failure()));
    await find.click();
    near((await boxOf(one.failure.getByRole('button', { name: 'Retry' }))).height, OTHER_BUTTON_HEIGHT, 'the Retry of a failure');
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(PATHS_ROUTE, async (route) => {
      await held;
      await route.fulfill(pathsResult(TWO_PATHS));
    });
    await find.click();
    near((await boxOf(one.actions.getByRole('button', { name: 'Cancel' }))).height, PATHS_BUTTON_HEIGHT, 'Cancel while a search runs');
    release();
  });

  test('draws the divider before the summary of a search that found no path', async ({ page }) => {
    await searched(page, pathsResult([]));
    await expectGap('the Find paths row to the divider', parts(page).actions, parts(page).divider, 4);
    await expectDividerBox(page);
  });

  for (const sourceState of STATES) {
    test(`puts the changed-source line 4 below Find paths and 4 above the divider when the source is ${sourceState}`, async ({ page }) => {
      const saves = await watchDraftSaves(page);
      await searched(page, pathsResult(TWO_PATHS));
      await changeSource(page, sourceState, saves);
      const one = parts(page);
      await expect(one.line).toHaveText(LINE);
      await expectGap('the Find paths row to the line', one.actions, one.line, 4);
      await expectGap('the line to the divider', one.line, one.divider, 4);
      await expectDividerBox(page);
      await expectHeights('a disabled select', one.bounds.locator('select'), PATHS_SELECT_HEIGHT);
      await expectDisabledLook('a disabled select', one.bounds.locator('select'));
      near((await boxOf(one.panel.getByRole('button', { name: 'Find paths' }))).height, PATHS_BUTTON_HEIGHT, 'Find paths on a changed source');
    });

    test(`puts the failure 4 below the line and the divider 4 below the failure when a search that failed kept the result and the source is ${sourceState}`, async ({ page }) => {
      const saves = await watchDraftSaves(page);
      await searched(page, pathsResult(TWO_PATHS));
      // the route added last answers first, so the second search fails while the result stays
      await page.route(PATHS_ROUTE, (route) => route.fulfill(failure()));
      await pathsPanel(page).getByRole('button', { name: 'Find paths' }).click();
      await expect(parts(page).failure).toBeVisible();
      await expect(parts(page).summary).toBeVisible();
      await changeSource(page, sourceState, saves);
      const one = parts(page);
      await expectGap('the Find paths row to the line', one.actions, one.line, 4);
      await expectGap('the line to the failure', one.line, one.failure, 4);
      await expectGap('the failure to the divider', one.failure, one.divider, 4);
      await expectDividerBox(page);
    });
  }
});

test.describe('the path cards', () => {
  async function cardParts(page: Page, at: number) {
    const card = page.locator('.paths-card').nth(at);
    const [box, title] = [await boxOf(card), await boxOf(card.locator('.paths-card-title'))];
    const steps = await Promise.all((await card.locator('.paths-steps > li').all()).map((step) => boxOf(step)));
    return { box, title, steps };
  }

  test('draws the selected card as frame 3:22134 does (288 wide, title 8 from the top, steps 8 from the sides, 35 high, 7 apart) and the other as 3:22142 does (115 high, 6 and 6)', async ({ page }) => {
    await searched(page, pathsResult(TWO_PATHS));
    await page.locator('.paths-choose').first().click();
    await expect(page.locator('.paths-card[data-selected="true"]')).toHaveCount(1);
    const [selected, other] = [await cardParts(page, 0), await cardParts(page, 1)];
    near(selected.box.width, 288, 'the selected card width');
    near(selected.title.x - selected.box.x, 8, 'the title from the left edge');
    near(selected.title.y - selected.box.y, 8, 'the title from the top');
    expect(selected.steps).toHaveLength(2);
    selected.steps.forEach((box, at) => {
      near(box.x - selected.box.x, 8, `step ${at + 1} from the left edge`);
      near(box.width, 272, `step ${at + 1} width`);
      near(box.height, 35, `step ${at + 1} height`);
    });
    near((selected.steps[0]?.y ?? 0) - selected.box.y, 32, 'the first step from the top');
    near((selected.steps[1]?.y ?? 0) - (selected.steps[0]?.y ?? 0) - (selected.steps[0]?.height ?? 0), 7, 'the gap between the steps');
    // frame 377:1353 draws the Add button: 97 by 32, 4 below the last step, the card 153 high
    const last = selected.steps[1];
    near(selected.box.height, 153, 'the selected card height');
    const add = await boxOf(page.locator('.paths-card[data-selected="true"] .paths-add'));
    near(add.x - selected.box.x, 8, 'the Add button from the left edge');
    near(add.y - selected.box.y, 113, 'the Add button from the top');
    near(add.width, 97, 'the Add button width');
    near(add.height, 32, 'the Add button height');
    near(selected.box.y + selected.box.height - (add.y + add.height), 8, 'the card foot below the Add button');
    near(add.y - ((last?.y ?? 0) + (last?.height ?? 0)), 4, 'the Add button below the last step');
    const style = await page.locator('.paths-card[data-selected="true"] .paths-add').evaluate((element) => {
      const css = getComputedStyle(element);
      return [css.borderTopColor, css.borderTopWidth, css.borderTopLeftRadius, css.paddingLeft, css.fontWeight, css.color, css.backgroundColor];
    });
    expect(style, 'the Add button style').toEqual(['rgb(202, 208, 218)', '1px', '6px', '10px', '500', 'rgb(37, 41, 50)', 'rgb(255, 255, 255)']);
    near(other.box.width, 288, 'the other card width');
    near(other.box.height, 115, 'the other card height');
    near(other.title.y - other.box.y, 8, 'the other title from the top');
    near((other.steps[0]?.y ?? 0) - other.box.y, 31, 'the other first step from the top');
    near((other.steps[1]?.y ?? 0) - other.box.y, 72, 'the other second step from the top');
    other.steps.forEach((box, at) => {
      near(box.x - other.box.x, 8, `other step ${at + 1} from the left edge`);
      near(box.height, 35, `other step ${at + 1} height`);
    });
    // frame 378:1352: once the path is on the canvas the same card is 153 high with an 85 by 32 disabled button at the same place
    await page.locator('.paths-card[data-selected="true"] .paths-add').click();
    const done = page.locator('.paths-card[data-selected="true"] .paths-add');
    await expect(done).toHaveText('On canvas');
    await expect(done).toBeDisabled();
    const [card, onCanvas] = [await boxOf(page.locator('.paths-card[data-selected="true"]')), await boxOf(done)];
    near(card.height, 153, 'the card height once on canvas');
    near(onCanvas.x - card.x, 8, 'the On canvas button from the left edge');
    near(onCanvas.y - card.y, 113, 'the On canvas button from the top');
    near(onCanvas.width, 85, 'the On canvas button width');
    near(onCanvas.height, 32, 'the On canvas button height');
    const disabled = await done.evaluate((element) => {
      const css = getComputedStyle(element);
      return [css.borderTopColor, css.borderTopWidth, css.borderTopLeftRadius, css.paddingLeft, css.fontWeight, css.color, css.backgroundColor];
    });
    // the label colour is the shared disabled #525b6a; the frame's #525b6b is one step lighter
    expect(disabled, 'the On canvas button style').toEqual(['rgb(227, 230, 236)', '1px', '6px', '11px', '500', 'rgb(82, 91, 106)', 'rgb(247, 248, 250)']);
  });
});

test.describe('the Patterns panel layout', () => {
  test('keeps its rows 12 apart and a label 4 above its control with a form open', async ({ page }) => {
    await page.request.post('/__support/patterns-mode', { data: { noPresets: false } });
    await openOneEntity(page, SOURCE, 'AC-1');
    await page.getByRole('button', { name: 'Patterns', exact: true }).click();
    const panel = page.getByRole('complementary', { name: 'Patterns' });
    await panel.getByRole('button', { name: 'Shared devices', exact: true }).click();
    await expect(panel.getByLabel('Starting account')).toBeVisible();
    expect(await panel.locator('.patterns-panel').evaluate((element) => getComputedStyle(element).rowGap), 'the panel\'s row gap').toBe('12px');
    const start = panel.locator('.patterns-field').filter({ has: page.getByLabel('Starting account') }).first();
    const header = panel.locator('.patterns-panel > .search-panel-header');
    await expectGap('the heading row to the next top-level row', header, header.locator('xpath=following-sibling::*[1]'), 12);
    const rows = panel.locator('.patterns-panel > .patterns-actions');
    await expectGap('the link row to the actions row', panel.locator('.patterns-panel > a.link'), rows.first(), 12);
    await expectGap('a label to its control', start.locator('label'), start.locator('select'), 4);
  });
});

test.describe('the Expand relationships panel layout', () => {
  test('opens 320 px wide with no stored width, and draws its selects 34 high', async ({ page }) => {
    await answerPreview(page);
    await openExpand(page);
    near((await boxOf(expandPanel(page))).width, 320, 'the outer width');
    await expectHeights('an Expand select', expandPanel(page).getByRole('combobox'), EXPAND_SELECT_HEIGHT);
  });

  for (const sourceState of STATES) {
    test(`shows the disabled look on its selects when the source is ${sourceState}`, async ({ page }) => {
      const saves = await watchDraftSaves(page);
      await answerPreview(page);
      await openExpand(page);
      await changeSource(page, sourceState, saves);
      await expect(expandPanel(page).locator('.supernode-form').getByText(LINE)).toBeVisible();
      const selects = expandPanel(page).getByRole('combobox');
      await expectHeights('a disabled Expand select', selects, EXPAND_SELECT_HEIGHT);
      await expectDisabledLook('a disabled Expand select', selects);
    });
  }

  test('opens 16 px past the Search panel and clear of it', async ({ page }) => {
    await answerPreview(page);
    await openOneEntity(page, SOURCE, 'AC-1');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByRole('complementary', { name: 'Search' });
    await expect(search).toBeVisible();
    await expandFromCanvas(page);
    const [beside, expand] = [await boxOf(search), await boxOf(expandPanel(page))];
    near(expand.x - (beside.x + beside.width), 16, 'the Expand panel\'s left edge past the Search panel\'s right edge');
    expect(expand.x, 'the panels do not overlap').toBeGreaterThanOrEqual(beside.x + beside.width);
  });

  test('keeps a width set with its handle through a close and a reopen', async ({ page }) => {
    await answerPreview(page);
    await openExpand(page);
    await page.getByRole('separator', { name: 'Resize Expand relationships' }).focus();
    for (let step = 0; step < 5; step += 1) await page.keyboard.press('ArrowRight');
    await expect.poll(async () => (await boxOf(expandPanel(page))).width).toBe(400);
    await expandPanel(page).getByRole('button', { name: 'Close Expand relationships' }).click();
    await expect(expandPanel(page)).toHaveCount(0);
    await expandFromCanvas(page);
    near((await boxOf(expandPanel(page))).width, 400, 'the outer width after a reopen');
  });
});
