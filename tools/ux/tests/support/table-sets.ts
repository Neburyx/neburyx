import { expect, type Page } from '@playwright/test';
import { canvasOf, drawing } from './workspace.ts';

/** The active tab's sets as the development table gives them: listed, every line laid out, drawn and carried, and the window drawn now with the line it keeps outside it. */
export interface TableSets {
  readonly listed: readonly string[];
  readonly lines: readonly string[];
  readonly drawn: readonly string[];
  readonly carried: readonly string[];
  readonly window: { readonly start: number; readonly end: number; readonly kept: number | undefined };
}

const grid = (page: Page) => page.getByRole('region', { name: 'Table', exact: true }).locator('[aria-rowcount]');

/** What the development table gives for its active tab. */
export function tableSets(page: Page): Promise<TableSets> {
  return grid(page).evaluate((element) => {
    const read: unknown = Reflect.get(element, 'readTableSets');
    if (typeof read !== 'function') throw new Error('NO_TABLE_READOUT');
    return read.call(element);
  });
}

/** The keys one list has that the other lacks, each way. */
export function difference(actual: readonly string[], expected: readonly string[]): { readonly missing: readonly string[]; readonly extra: readonly string[] } {
  const have = new Set(actual);
  const want = new Set(expected);
  return { missing: expected.filter((key) => !have.has(key)), extra: actual.filter((key) => !want.has(key)) };
}

/** Fails, naming each missing and each extra key, unless the two lists hold the same keys; `ordered` also holds them to one order. */
export function expectSameKeys(actual: readonly string[], expected: readonly string[], what: string, ordered = false): void {
  const { missing, extra } = difference(actual, expected);
  if (missing.length > 0 || extra.length > 0) throw new Error(`${what}: missing [${missing.join(', ')}]; extra [${extra.join(', ')}]`);
  if (ordered && actual.some((key, at) => key !== expected[at])) throw new Error(`${what}: the same keys in another order`);
}

/** The rows in the page, in order: their keys and `aria-rowindex` equal the readout's lines at the window's places, the kept line first when it stands above the window. */
export async function expectWindowAgrees(page: Page, sets: TableSets): Promise<void> {
  const { start, end, kept } = sets.window;
  const inWindow = Array.from({ length: end - start }, (_, at) => start + at);
  const places = kept === undefined ? inWindow : kept < start ? [kept, ...inWindow] : [...inWindow, kept];
  const rows = await grid(page).locator('.table-rows > [role="row"]').evaluateAll((found) => found.map((row) => ({ key: (row as HTMLElement).dataset['group'] ?? (row as HTMLElement).dataset['item'] ?? '', index: Number(row.getAttribute('aria-rowindex')) })));
  expect(rows.map((row) => row.key)).toEqual(places.map((place) => sets.lines[place]));
  expect(rows.map((row) => row.index)).toEqual(places.map((place) => place + 2));
}

/**
 * The canvas's shown set, as the table must list it with no table narrowing: the entities drawn and the members collapsed cards are drawn for; the relationships drawn
 * for themselves, those merged lines stand for and those inside cards; aggregate "not loaded" remainders are not among them.
 */
export async function canvasSet(page: Page): Promise<{ readonly entities: readonly string[]; readonly relationships: readonly string[] }> {
  await expect(canvasOf(page)).toHaveAttribute('data-dev-readout', /.+/);
  const drawn = await drawing(page);
  const cards = new Set(drawn.cards.map((card) => card.id));
  return {
    entities: [...drawn.nodes.filter((node) => !cards.has(node.id)).map((node) => node.id), ...drawn.cards.flatMap((card) => card.members)],
    relationships: [...drawn.edges.flatMap((edge) => (edge.standsFor.length > 0 ? edge.standsFor : [edge.id])), ...drawn.cards.flatMap((card) => card.inside)],
  };
}
