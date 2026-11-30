import { expect, test, type Locator, type Page } from '@playwright/test';

const TWO_SOURCES = 'http://127.0.0.1:4175';
const COPIES = 40;

const drawer = (page: Page): Locator => page.getByRole('region', { name: 'Table', exact: true });
const tree = (page: Page): Locator => drawer(page).getByRole('treegrid');
const control = (page: Page): Locator => drawer(page).getByRole('button', { name: /^Group by: / });
const groupStatus = (page: Page): Locator => page.locator('.table-group-status');

/** Every request the page makes to the API from now on. */
function apiCalls(page: Page): string[] {
  const calls: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/v1/')) calls.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  return calls;
}

/** Loads the fixture of a source with copies of its type with an amount, each with a decimal amount of its own, and opens the table. */
async function openFixture(page: Page, source: string, origin = '', values = 'amounts'): Promise<void> {
  await page.goto(`${origin}/dev/fixture?rows=${COPIES}&values=${values}`);
  await page.getByRole('button', { name: new RegExp(`^${source}`) }).first().click();
  await page.getByRole('button', { name: 'Load for the table' }).click();
  await page.getByRole('link', { name: 'Open Explore' }).click();
  await page.locator('.table-toggle').click();
  await expect(drawer(page)).toBeVisible();
}

async function showColumn(page: Page, label: RegExp): Promise<void> {
  await page.getByRole('group', { name: 'Tools' }).getByRole('button', { name: 'Table columns' }).click();
  await page.getByRole('dialog', { name: 'Columns' }).getByRole('checkbox', { name: label }).check();
  await page.keyboard.press('Escape');
}

async function choose(page: Page, option: RegExp): Promise<void> {
  await control(page).click();
  await page.getByRole('menu', { name: 'Group by' }).getByRole('menuitemradio', { name: option }).click();
}

async function offered(page: Page): Promise<string[]> {
  await control(page).click();
  const names = await page.getByRole('menu', { name: 'Group by' }).getByRole('menuitemradio').allTextContents();
  await page.keyboard.press('Escape');
  return names;
}

interface Scan {
  /** Every group row, by name: its count and summary lines. */
  readonly groups: Readonly<Record<string, { readonly count: string; readonly lines: readonly string[] }>>;
  /** The text in the column at `heading` of each row of the group named `group`. */
  readonly cells: readonly string[];
}

/** Reads every line of the grouped table by scrolling through it, as only the lines in view are drawn. */
async function scan(page: Page, group = '', column?: RegExp): Promise<Scan> {
  const heading = column === undefined ? null : await tree(page).getByRole('columnheader', { name: column }).getAttribute('data-heading');
  return drawer(page)
    .locator('.table-body')
    .evaluate(
      async (body, { group: wanted, heading: at }) => {
        // every line seen, by its place, as only the lines in view are drawn: a row's group is the group row before it in that order
        const seen = new Map<number, { readonly group?: { readonly name: string; readonly count: string; readonly lines: string[] }; readonly cell?: string }>();
        for (let top = 0; top <= body.scrollHeight; top += 120) {
          body.scrollTop = top;
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          for (const row of body.querySelectorAll<HTMLElement>('.table-rows [role="row"]')) {
            const place = Number(row.getAttribute('aria-rowindex'));
            if (row.dataset.group !== undefined) seen.set(place, { group: { name: row.querySelector('.table-group-name')?.textContent ?? '', count: row.querySelector('.table-group-count')?.textContent ?? '', lines: [...row.querySelectorAll('.table-group-line')].map((line) => line.textContent ?? '') } });
            else seen.set(place, { cell: at === null ? '' : (row.querySelector(`[data-column="${at}"]`)?.textContent ?? '') });
          }
        }
        body.scrollTop = 0;
        const groups: Record<string, { count: string; lines: string[] }> = {};
        const cells: string[] = [];
        let current = '';
        for (const [, line] of [...seen].sort(([a], [b]) => a - b)) {
          if (line.group !== undefined) {
            current = line.group.name;
            groups[current] = { count: line.group.count, lines: line.group.lines };
          } else if (current === wanted && line.cell !== undefined) cells.push(line.cell);
        }
        return { groups, cells };
      },
      { group, heading },
    );
}

/** The figures a hand computation gives: the exact sum to the most fraction places among the values, the least and the most as their cells write them. */
function byHand(cells: readonly string[]): { readonly sum: string; readonly min: string; readonly max: string; readonly values: number; readonly empty: number } {
  const values = cells.filter((cell) => cell !== 'empty');
  const places = Math.max(0, ...values.map((cell) => cell.split('.')[1]?.length ?? 0));
  const units = (cell: string): bigint => {
    const [whole = '0', fraction = ''] = cell.replaceAll(',', '').split('.');
    return BigInt(`${whole}${fraction.padEnd(places, '0')}`);
  };
  const total = values.reduce((sum, cell) => sum + units(cell), 0n).toString().padStart(places + 1, '0');
  const whole = BigInt(total.slice(0, total.length - places)).toLocaleString('en-US');
  const sum = places === 0 ? whole : `${whole}.${total.slice(total.length - places)}`;
  const sorted = [...values].sort((a, b) => Number(a.replaceAll(',', '')) - Number(b.replaceAll(',', '')));
  return { sum, min: sorted[0] ?? '', max: sorted.at(-1) ?? '', values: values.length, empty: cells.length - values.length };
}

for (const [source, origin] of [
  ['banking-demo', ''],
  ['claims-demo', TWO_SOURCES],
] as const) {
  test(`counts and sums each group of ${source} as a hand computation does, and asks the API for nothing`, async ({ page }) => {
    await openFixture(page, source, origin);
    await showColumn(page, /^amount/);
    const calls = apiCalls(page);
    await choose(page, /^Type/);
    await expect(groupStatus(page)).toHaveText(/^Grouped by Type, \d+ groups\.$/);
    const { groups, cells } = await scan(page, 'Transaction', /^amount/);
    const transaction = groups['Transaction'];
    expect(transaction).toBeDefined();
    expect(transaction?.count).toBe(`${cells.length} loaded rows`);
    const hand = byHand(cells);
    expect(hand.values).toBeGreaterThanOrEqual(COPIES);
    const counted = `${hand.values} of ${cells.length} rows have a value${hand.empty > 0 ? ` · ${hand.empty} empty` : ''}`;
    expect(transaction?.lines).toEqual([`amount (USD): sum ${hand.sum} · min ${hand.min} · max ${hand.max} · ${counted}`]);
    for (const [name, group] of Object.entries(groups)) if (name !== 'Transaction') expect(group.lines).toEqual(['amount: not mapped for these rows']);
    expect(calls).toEqual([]);
  });
}

test('offers no grouping and writes no summary for a property with a masked value in a listed row', async ({ page }) => {
  await openFixture(page, 'banking-demo', '', 'amounts-masked');
  await showColumn(page, /^amount/);
  expect((await offered(page)).some((name) => name.startsWith('amount'))).toBe(false);
  await choose(page, /^Type/);
  const { groups } = await scan(page);
  expect(Object.keys(groups).length).toBeGreaterThan(1);
  expect(Object.values(groups).flatMap((group) => group.lines).some((line) => line.startsWith('amount'))).toBe(false);
});

test('keeps aria-rowcount, aria-rowindex, the keys and the focus right as groups fold and unfold', async ({ page }) => {
  await openFixture(page, 'banking-demo');
  await choose(page, /^Type/);
  const check = async (): Promise<void> => {
    const { count, indexes, levels } = await tree(page).evaluate((grid) => {
      const rows = [...grid.querySelectorAll<HTMLElement>('.table-rows [role="row"]')];
      return { count: Number(grid.getAttribute('aria-rowcount')), indexes: rows.map((row) => Number(row.getAttribute('aria-rowindex'))).sort((a, b) => a - b), levels: rows.map((row) => row.getAttribute('aria-level')) };
    });
    expect(indexes[0]).toBe(2);
    expect(indexes.every((index, at) => at === 0 || index === (indexes[at - 1] ?? 0) + 1)).toBe(true);
    expect(indexes.at(-1)).toBeLessThanOrEqual(count);
    expect(levels.every((level) => level === '1' || level === '2')).toBe(true);
  };
  await check();
  const first = tree(page).locator('[data-group]').first();
  await first.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(first).toHaveAttribute('aria-expanded', 'false');
  await expect(first).toBeFocused();
  await check();
  await page.keyboard.press('ArrowDown');
  const second = tree(page).locator('[data-group]').nth(1);
  await expect(second).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(tree(page).locator('[role="row"][data-item]').first()).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(second).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(second).toHaveAttribute('aria-expanded', 'false');
  await check();
  await page.keyboard.press('ArrowUp');
  await expect(first).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(first).toHaveAttribute('aria-expanded', 'true');
  await check();
  await expect(groupStatus(page)).toHaveText(/ expanded\.$/);
});
