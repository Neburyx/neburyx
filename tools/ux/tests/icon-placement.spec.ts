import { expect, test, type Locator, type Page } from '@playwright/test';
import { drawer, opened } from './support/fixture-shape.ts';

interface Placement {
  /** From the right edge of the text before the icon to the icon's left edge. */
  readonly gap: number;
  /** The icon's vertical centre less the centre of that text's line. */
  readonly centre: number;
}

/** Where the named icon stands against the last text before it inside `holder`, as the frames measure a "Label + icon". */
const placement = (holder: Locator, icon: string): Promise<Placement> =>
  holder.evaluate((element, name) => {
    const svg = element.querySelector(`svg[data-icon="${name}"]`);
    if (svg === null) throw new Error(`no ${name} icon`);
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let text: Node | null = null;
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if ((node.textContent ?? '').trim() !== '' && (svg.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING) !== 0) text = node;
    }
    if (text === null) throw new Error(`no text before the ${name} icon`);
    const range = document.createRange();
    range.selectNodeContents(text);
    const line = range.getBoundingClientRect();
    const box = svg.getBoundingClientRect();
    return { gap: box.left - line.right, centre: box.top + box.height / 2 - (line.top + line.height / 2) };
  }, icon);

const expectPlaced = async (holder: Locator, icon: string, gap: number, what: string): Promise<void> => {
  const placed = await placement(holder, icon);
  expect(placed.gap, `${what}: the gap from the label to the icon`).toBeCloseTo(gap, 0);
  expect(Math.abs(placed.centre), `${what}: the icon is centred on the label's line`).toBeLessThanOrEqual(1);
};

const groupByType = async (page: Page): Promise<void> => {
  await drawer(page).getByRole('button', { name: /^Group by: / }).click();
  await page.getByRole('menu', { name: 'Group by' }).getByRole('menuitemradio', { name: /^Type/ }).click();
};

test.describe('the icons beside their labels', () => {
  test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  test('stand 2 px after a label and 4 px after a heading, centred on the line, as the frames draw them', async ({ page }) => {
    await opened(page);
    await page.evaluate(async () => void (await document.fonts.ready));
    await expectPlaced(page.locator('.table-toggle'), 'triangle-down', 2, 'the open Table toggle');
    await expectPlaced(page.getByRole('button', { name: /^Layout: / }), 'triangle-down', 2, 'the layout control');
    await expectPlaced(drawer(page).getByRole('button', { name: /^Group by: / }), 'triangle-down', 2, 'Group by');
    await expectPlaced(drawer(page).getByRole('columnheader', { name: /^Last observed \(UTC\)/ }), 'info', 4, 'the Last observed heading');
    await page.locator('.table-toggle').click();
    await expectPlaced(page.locator('.table-toggle'), 'triangle-up', 2, 'the closed Table toggle');
  });

  test('stand a group row\'s fold mark where the frame draws it, centred on the first line, beside the group\'s name', async ({ page }) => {
    await opened(page);
    await page.evaluate(async () => void (await document.fonts.ready));
    await groupByType(page);
    const row = drawer(page).locator('.table-group').first();
    const at = await row.evaluate((cell) => {
      const mark = cell.querySelector('svg[data-icon]');
      const name = cell.querySelector('.table-group-name');
      if (mark === null || name === null) throw new Error('the group row has no mark or name');
      const outer = cell.getBoundingClientRect();
      const box = mark.getBoundingClientRect();
      const label = name.getBoundingClientRect();
      return { x: box.x - outer.x, y: box.y - outer.y, name: label.x - outer.x };
    });
    expect(at, 'the mark at 12.5, 11.5 and the name at 32 in the row').toEqual({ x: 12.5, y: 11.5, name: 32 });
  });
});
