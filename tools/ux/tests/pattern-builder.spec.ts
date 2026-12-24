import { expect, test, type Locator, type Page } from '@playwright/test';
import { boxOf } from './support/regions.ts';
import { openOneEntity } from './support/workspace.ts';
import { buildStepThroughUi, buildTwoSteps, openPatternList, stepPanel } from './support/pattern-editor.ts';

const SOURCE = 'banking-demo';

const panelOf = (page: Page) => page.getByRole('complementary', { name: 'Patterns' });
const toolOf = (page: Page) => page.getByRole('button', { name: 'Patterns', exact: true });
const builderOf = (page: Page) => panelOf(page).getByRole('region', { name: 'New pattern' });
const stepOf = (page: Page, n: number) => stepPanel(builderOf(page), n);

async function openBuilder(page: Page): Promise<void> {
  await toolOf(page).click();
  await panelOf(page).getByRole('button', { name: 'New pattern' }).click();
  await expect(builderOf(page)).toBeVisible();
}

/** A step built with choices only: its direction, the type it arrives at and its relationship types. */
const buildStep = (page: Page, n: number, direction: string, arrivesAt: string, types: readonly string[]): Promise<void> => buildStepThroughUi(page, builderOf(page), n, direction, arrivesAt, types);

/** Keyboard-only moves: a control is focused, then the keys do the rest. */
async function pick(page: Page, select: Locator, label: string): Promise<void> {
  await select.focus();
  await page.keyboard.type(label);
  await expect(select.locator('option:checked')).toHaveText(label);
}
const press = async (page: Page, control: Locator): Promise<void> => {
  await control.focus();
  await page.keyboard.press('Enter');
};
const space = async (page: Page, control: Locator): Promise<void> => {
  await control.focus();
  await page.keyboard.press('Space');
};
const typeInto = async (page: Page, control: Locator, text: string): Promise<void> => {
  await control.focus();
  await page.keyboard.type(text);
};

test.describe('the pattern builder in the Patterns panel', () => {
  test.beforeEach(async ({ page }) => openOneEntity(page, SOURCE, 'AC-1'));

  test('opens with Enter on New pattern with the focus on Starts at, and Cancel gives the focus back', async ({ page }) => {
    await toolOf(page).click();
    await panelOf(page).getByRole('button', { name: 'New pattern' }).focus();
    await page.keyboard.press('Enter');
    await expect(builderOf(page).getByLabel('Starting entity type')).toBeFocused();
    await builderOf(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(panelOf(page).getByRole('button', { name: 'New pattern' })).toBeFocused();
  });

  test('builds a two-step pattern with choices only, and the server says it is valid', async ({ page }) => {
    await openBuilder(page);
    await builderOf(page).getByLabel('Starting entity type').selectOption({ label: 'Account' });
    await buildStep(page, 1, 'out', 'Device', ['USES_DEVICE']);
    await buildStep(page, 2, 'in', 'Account', ['USES_DEVICE']);
    await expect(builderOf(page).getByRole('group', { name: 'Path' })).toHaveText('Account→USES_DEVICE→Device←USES_DEVICE←Account');
    await expect(builderOf(page).getByText('The mapping can follow this pattern')).toBeVisible();
  });

  test('lists the problem of the scripted start type with Show, which opens the Start tab and focuses its type', async ({ page }) => {
    await openBuilder(page);
    await builderOf(page).getByLabel('Starting entity type').selectOption({ label: 'Merchant' });
    await builderOf(page).getByRole('button', { name: '+ Step' }).click();
    await expect(stepOf(page, 1).getByRole('radio', { name: 'Outgoing' })).toBeVisible();
    await stepOf(page, 1).getByRole('radio', { name: 'Incoming' }).click();
    await stepOf(page, 1).getByLabel('Arrives at').selectOption({ index: 1 });
    await stepOf(page, 1).getByRole('button', { name: '+ Add type' }).click();
    await page.getByRole('menuitemcheckbox').first().click();
    await page.keyboard.press('Escape');
    await expect(builderOf(page).getByText('1 problem from the source. Preview is off.')).toBeVisible();
    await expect(builderOf(page).getByRole('group', { name: 'The mapping cannot follow this pattern yet' })).toContainText('Start: This type is not in the mapping.');
    await builderOf(page).getByRole('button', { name: 'Show problem 1' }).click();
    await expect(builderOf(page).getByLabel('Starting entity type')).toBeFocused();
    await expect(builderOf(page).getByText('This type is not in the mapping.').first()).toBeVisible();
  });

  test('draws its start and arrival selects as the product draws a select: no native arrow, a thin chevron and the height of a button', async ({ page }) => {
    await openBuilder(page);
    const button = await builderOf(page).getByRole('button', { name: 'Cancel' }).boundingBox();
    const drawnAsSelect = async (select: Locator): Promise<void> => {
      await expect(select).toHaveCSS('appearance', 'none');
      expect(await select.evaluate((element) => getComputedStyle(element).backgroundImage)).toMatch(/^url\(/);
      expect(await select.evaluate((element) => parseFloat(getComputedStyle(element).paddingRight)), 'room for the chevron').toBeGreaterThan(20);
      expect(Math.abs(((await select.boundingBox())?.height ?? 0) - (button?.height ?? 99))).toBeLessThan(4);
    };
    const start = builderOf(page).getByLabel('Starting entity type');
    await drawnAsSelect(start);
    await start.selectOption({ label: 'Account' });
    await builderOf(page).getByRole('button', { name: '+ Step' }).click();
    await drawnAsSelect(builderOf(page).getByLabel('Arrives at'));
  });

  test('holds no control that accepts text: every control is a choice, a checkbox or a button', async ({ page }) => {
    await openBuilder(page);
    await builderOf(page).getByLabel('Starting entity type').selectOption({ label: 'Account' });
    await buildStep(page, 1, 'out', 'Device', ['USES_DEVICE']);
    // the search that picks the starting entity is on the preview screen, so no text goes into an identifier here
    await expect(builderOf(page).getByRole('searchbox')).toHaveCount(0);
    expect(await builderOf(page).locator('input:not([type="checkbox"]), textarea, [contenteditable="true"]').count()).toBe(0);
  });

  test('opens with Space on New pattern too', async ({ page }) => {
    await toolOf(page).click();
    await panelOf(page).getByRole('button', { name: 'New pattern' }).focus();
    await page.keyboard.press('Space');
    await expect(builderOf(page).getByLabel('Starting entity type')).toBeFocused();
  });

  test('walks the stops of the editor in the frame’s order with Tab: the panel’s Close, the step tabs as one stop, + Step, Remove step, the parts as one stop, the direction, Add type, Arrives at, then Cancel and Preview', async ({ page }) => {
    await openBuilder(page);
    await builderOf(page).getByLabel('Starting entity type').selectOption({ label: 'Account' });
    await buildStep(page, 1, 'out', 'Device', ['USES_DEVICE']);
    await expect(builderOf(page).getByText('The mapping can follow this pattern')).toBeVisible();
    await panelOf(page).getByRole('button', { name: 'Close pattern builder' }).focus();
    const names: string[] = [];
    for (let count = 0; count < 40; count += 1) {
      names.push(await page.evaluate(() => (document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? '').trim()));
      if (names[names.length - 1] === 'Preview') break;
      await page.keyboard.press('Tab');
    }
    const order = ['Close pattern builder', 'Step 1', '+ Step', 'Remove step 1', 'Link', 'Outgoing', 'Incoming', 'Either', 'Remove USES_DEVICE', '+ Add type', 'Cancel', 'Preview'];
    const at = order.map((name) => names.indexOf(name));
    expect(at.every((place) => place >= 0), names.join(' | ')).toBe(true);
    expect([...at].sort((left, right) => left - right)).toEqual(at);
    // one stop for the step tabs and one for the parts: no other tab of either row is visited
    expect(names).not.toContain('Start');
    expect(names).not.toContain('Window · none');
  });

  test('keeps every control inside the window with four steps, the panel scrolling inside itself', async ({ page }) => {
    await openBuilder(page);
    await builderOf(page).getByLabel('Starting entity type').selectOption({ label: 'Account' });
    await buildStep(page, 1, 'out', 'Device', ['USES_DEVICE']);
    await buildStep(page, 2, 'in', 'Account', ['USES_DEVICE']);
    await buildStep(page, 3, 'out', 'Device', ['USES_DEVICE']);
    await buildStep(page, 4, 'in', 'Account', ['USES_DEVICE']);
    const size = page.viewportSize();
    const box = await panelOf(page).boundingBox();
    expect(box, 'the panel is drawn').not.toBeNull();
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(size?.height ?? 0);
    await builderOf(page).getByRole('button', { name: '+ Step' }).scrollIntoViewIfNeeded();
    await expect(builderOf(page).getByRole('button', { name: '+ Step' })).toBeDisabled();
    await expect(builderOf(page).getByText('This source allows at most 4 steps.')).toBeVisible();
  });
});

/** What the mapping lets a step carry: the properties a condition may be on and a window are chosen from lists; only the values are typed. The packs' own mappings are checked by the packs test of the demo graph tool. */
const PACK = { source: 'banking-demo', entity: 'AC-1', start: 'Account', arrives: 'Device', types: ['USES_DEVICE'], node: ['Device: platform'], relationship: ['Relationship: channel', 'Relationship: lastSeen'], dated: 'lastSeen' } as const;

test.describe('conditions and a window in the builder', () => {
  test.beforeEach(async ({ page }) => openOneEntity(page, PACK.source, PACK.entity));

  test('builds a two-step pattern with an equality, a range and a window by keyboard alone, and the source says it is valid', async ({ page }) => {
    await openBuilder(page);
    await pick(page, builderOf(page).getByLabel('Starting entity type'), PACK.start);
    await press(page, builderOf(page).getByRole('button', { name: '+ Step' }));
    await press(page, stepOf(page, 1).getByRole('radio', { name: 'Outgoing' }));
    await pick(page, stepOf(page, 1).getByLabel('Arrives at'), PACK.arrives);
    await press(page, stepOf(page, 1).getByRole('button', { name: '+ Add type' }));
    await page.keyboard.press('Space');
    await page.keyboard.press('Escape');
    const step = stepOf(page, 1);
    await step.getByRole('tab', { name: 'Link' }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(step.getByRole('tab', { name: /^Conditions/ })).toHaveAttribute('aria-selected', 'true');
    // the menu offers only what the mapping lets a condition use, node properties first
    await press(page, step.getByRole('button', { name: '+ Add condition' }));
    expect(await page.getByRole('menuitem').locator('.popup-menu-type').allTextContents()).toEqual(['platform', 'channel', 'lastSeen']);
    await page.keyboard.press('Enter');
    await typeInto(page, step.getByLabel('Step 1 condition 1: Value'), 'ios');
    await press(page, step.getByRole('group', { name: 'Step 1 condition 1' }).getByRole('button', { name: 'Done' }));
    await press(page, step.getByRole('button', { name: '+ Add condition' }));
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await pick(page, step.getByLabel('Step 1 condition 2: Operator'), 'is between');
    await pick(page, step.getByLabel('Step 1 condition 2: Kind of value'), 'Date');
    await typeInto(page, step.getByLabel('Step 1 condition 2: From'), '2026-01-01');
    await press(page, step.getByRole('group', { name: 'Step 1 condition 2' }).getByRole('button', { name: 'Done' }));
    await step.getByRole('tab', { name: /^Conditions/ }).focus();
    await page.keyboard.press('ArrowRight');
    await press(page, step.getByRole('radio', { name: 'Last N days' }));
    await typeInto(page, step.getByLabel('Step 1 window: Days'), '30');
    await press(page, builderOf(page).getByRole('button', { name: '+ Step' }));
    await press(page, stepOf(page, 2).getByRole('radio', { name: 'Incoming' }));
    await pick(page, stepOf(page, 2).getByLabel('Arrives at'), PACK.start);
    await press(page, stepOf(page, 2).getByRole('button', { name: '+ Add type' }));
    await page.keyboard.press('Space');
    await page.keyboard.press('Escape');
    await expect(builderOf(page).getByText('The mapping can follow this pattern')).toBeVisible();
    await expect(builderOf(page).getByRole('button', { name: 'Preview' })).toBeEnabled();
  });

  test('keeps the Add condition menu inside a short window', async ({ page }) => {
    await page.setViewportSize({ width: page.viewportSize()?.width ?? 1440, height: 560 });
    await openBuilder(page);
    await builderOf(page).getByLabel('Starting entity type').selectOption({ label: PACK.start });
    await buildStep(page, 1, 'out', PACK.arrives, PACK.types);
    const step = stepOf(page, 1);
    await step.getByRole('tab', { name: /^Conditions/ }).click();
    await step.getByRole('button', { name: '+ Add condition' }).click();
    const menu = page.getByRole('menu').first();
    await expect(menu).toBeVisible();
    const box = await menu.boundingBox();
    expect(box?.y ?? -1).toBeGreaterThanOrEqual(0);
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(page.viewportSize()?.height ?? 0);
  });

  test('Tab walks the form of a condition in order, Done closes it, and Enter on Remove condition takes the row away', async ({ page }) => {
    await openBuilder(page);
    await builderOf(page).getByLabel('Starting entity type').selectOption({ label: PACK.start });
    await buildStep(page, 1, 'out', PACK.arrives, PACK.types);
    const step = stepOf(page, 1);
    await step.getByRole('tab', { name: /^Conditions/ }).click();
    await step.getByRole('button', { name: '+ Add condition' }).click();
    await page.keyboard.press('Enter');
    const row = step.getByRole('group', { name: 'Step 1 condition 1' });
    const field = (label: string) => row.getByLabel(`Step 1 condition 1: ${label}`);
    await expect(field('Property')).toBeFocused();
    for (const label of ['Operator', 'Kind of value', 'Value']) {
      await page.keyboard.press('Tab');
      await expect(field(label)).toBeFocused();
    }
    await typeInto(page, field('Value'), 'ios');
    await page.keyboard.press('Tab');
    await expect(row.getByRole('button', { name: 'Done' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(row.getByText('platform is ios')).toBeVisible();
    await row.getByRole('button', { name: /^Edit condition: / }).focus();
    await page.keyboard.press('Tab');
    await expect(row.getByRole('button', { name: /^Remove condition: / })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(row).toHaveCount(0);
  });

  test('a change to the start leaves the later steps and marks them, and Undo change puts the pattern back', async ({ page }) => {
    await openBuilder(page);
    await builderOf(page).getByLabel('Starting entity type').selectOption({ label: 'Account' });
    await buildStep(page, 1, 'out', 'Device', ['USES_DEVICE']);
    await buildStep(page, 2, 'in', 'Account', ['USES_DEVICE']);
    const before = await builderOf(page).getByRole('group', { name: 'Path' }).textContent();
    await builderOf(page).getByRole('tab', { name: 'Start' }).click();
    await builderOf(page).getByLabel('Starting entity type').selectOption({ label: 'Device' });
    const banner = builderOf(page).getByRole('group', { name: 'Changes that break the pattern' });
    await expect(banner).toContainText('Changing the start leaves');
    await expect(banner).toContainText('Nothing is removed for you.');
    await expect(builderOf(page).getByRole('tab', { name: /^Step 1 !$/ })).toBeVisible();
    await expect(builderOf(page).getByRole('tab', { name: /^Step 2/ })).toBeVisible();
    await expect(builderOf(page).getByRole('button', { name: 'Preview' })).toBeDisabled();
    await banner.getByRole('button', { name: 'Undo change' }).click();
    await expect(banner).toHaveCount(0);
    await expect(builderOf(page).getByLabel('Starting entity type')).toHaveValue(/account/i);
    await expect(builderOf(page).getByRole('group', { name: 'Path' })).toHaveText(before ?? '');
  });
});

test.describe('the footer of a pattern screen in a window too short for it', () => {
  test.use({ viewport: { width: 1280, height: 560 } });

  // whichever boxes of the panel scroll: the footer is judged by what is seen
  const boxesOf = (page: Page) => panelOf(page).locator('.panel-content, .patterns-panel');
  const scrollTo = (page: Page, end: boolean) => boxesOf(page).evaluateAll((elements, toEnd) => elements.forEach((element) => (element.scrollTop = toEnd ? element.scrollHeight : 0)), end);
  const scrolledBy = (page: Page) => boxesOf(page).evaluateAll((elements) => Math.max(...elements.map((element) => element.scrollTop)));
  const scrollPadding = (page: Page) => panelOf(page).locator('.patterns-panel').evaluate((element) => getComputedStyle(element).scrollPaddingBottom);
  const bottomOf = async (locator: Locator) => {
    const box = await boxOf(locator);
    return box.y + box.height;
  };

  /** The whole footer stands on the panel's bottom border, at the top of the scroll and at its end, and the last line stands above it. */
  async function expectFooterAtTheFoot(page: Page, footer: Locator, lastLine: Locator): Promise<void> {
    for (const end of [false, true]) {
      await scrollTo(page, end);
      await expect(footer).toBeInViewport({ ratio: 1 });
      const below = (await bottomOf(panelOf(page))) - (await bottomOf(footer));
      expect(below, 'the footer is inside the panel').toBeGreaterThanOrEqual(0);
      expect(below, 'nothing shows under the footer').toBeLessThan(1.5);
    }
    expect(await scrolledBy(page), 'the body scrolled').toBeGreaterThan(0);
    await expect(lastLine).toBeInViewport({ ratio: 1 });
    expect(await bottomOf(lastLine), 'the last line is not behind the footer').toBeLessThanOrEqual((await boxOf(footer)).y);
  }

  test.beforeEach(async ({ page }) => {
    await openOneEntity(page, SOURCE, 'AC-1');
    await openPatternList(page);
    await buildTwoSteps(page);
  });

  test('stays at the foot of the panel while the builder and the preview scroll above it, and covers nothing', async ({ page }) => {
    const builder = builderOf(page);
    const actions = panelOf(page).locator('.pattern-editor-actions');
    await expectFooterAtTheFoot(page, actions, builder.getByText(/^Checked by the source at/));

    // a control the keyboard reaches is brought up above the footer, not left under it
    await scrollTo(page, false);
    const arrives = stepOf(page, 2).getByLabel('Arrives at');
    await arrives.focus();
    expect(await bottomOf(arrives)).toBeLessThanOrEqual((await boxOf(actions)).y);

    await builder.getByRole('button', { name: 'Preview' }).click();
    await expect(panelOf(page).getByText('Follows USES_DEVICE outgoing to a device.')).toBeVisible();
    await expectFooterAtTheFoot(page, panelOf(page).locator('.run-footer:visible'), panelOf(page).getByRole('button', { name: /^Save pattern/ }));

    // the result has no footer, and the builder kept out of view behind it asks for no room
    await panelOf(page).getByRole('button', { name: 'Run pattern' }).click();
    await expect(panelOf(page).getByRole('heading', { name: 'Pattern result' })).toBeVisible();
    expect(await scrollPadding(page)).toBe('auto');
  });

  test('is left in the flow where there is no room to pin it, so the body can still be read', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 300 });
    const preview = builderOf(page).getByRole('button', { name: 'Preview' });
    await scrollTo(page, false);
    await expect(preview).not.toBeInViewport();
    expect(await scrollPadding(page)).toBe('0px');
    await scrollTo(page, true);
    await expect(preview).toBeInViewport({ ratio: 1 });
  });
});
