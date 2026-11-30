import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { edgeKey, elementKey } from '../state/keys.js';
import { enterFocus } from '../canvas/focus-commands.js';
import { undoShowOnly } from '../canvas/show-only.js';
import { loadGraph } from '../workspace/context-menu-kit.js';
import { noRowsByShowOnlyLine } from '../workspace/scope-text.js';
import { PACKS, packEdge, packNode, packOf, type PackName } from './table-kit.js';
import { frames, open, press, rowAt, rowTitles, tableWorkspace } from './table-workspace-kit.js';

/** a - b - c in a line, d alone, e alone. */
async function workspace(name: PackName) {
  const pack = packOf(name);
  const [first, second] = pack.types;
  const [a, b, c] = [packNode('a', first.type), packNode('b', second.type), packNode('c', second.type)];
  const nodes = [a, b, c, packNode('d', first.type), packNode('e', first.type)];
  const links = [packEdge('ab', a, b), packEdge('bc', b, c)];
  const shown = await tableWorkspace(pack, nodes, links, {}, 'mac', true);
  open();
  const [d, e] = [packNode('d', first.type), packNode('e', first.type)];
  const keys = [elementKey(a.ref), elementKey(b.ref), elementKey(c.ref), elementKey(d.ref), elementKey(e.ref)] as const;
  const linkKeys = [edgeKey(packEdge('ab', a, b).ref), edgeKey(packEdge('bc', b, c).ref)] as const;
  return { ...shown, pack, nodes, links, keys, linkKeys };
}
type Shown = Awaited<ReturnType<typeof workspace>>;

const relationships = (): string => screen.getByRole('tab', { name: /^Relationships/ }).textContent ?? '';
const lines = (): (string | null)[] => [...screen.getByRole('group', { name: 'Graph scope' }).querySelectorAll('p')].map((line) => line.textContent);
const scope = () => within(screen.getByRole('group', { name: 'Graph scope' }));
const hidden = ({ state }: Shown): string[] => [...state.presentation.view.getState().hidden].sort();
const bar = (): void => void fireEvent.click(within(screen.getByRole('toolbar', { name: 'Selection actions' })).getByRole('button', { name: 'Show only these' }));
const choose = async (shown: Shown, chosen: readonly string[]): Promise<void> => {
  press(shown.state, (current) => current.presentation.select([...chosen]));
  await frames();
  bar();
  await frames();
};

describe('the empty table’s sentence for Show only these', () => {
  it('reads as its frame draws it, for either tab', () => {
    expect(noRowsByShowOnlyLine('entity')).toBe('No rows: Show only these has hidden every loaded entity on the canvas.');
    expect(noRowsByShowOnlyLine('relationship')).toBe('No rows: Show only these has hidden every loaded relationship on the canvas.');
  });
});

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe.each(PACKS)('Show only these, on the %s pack', (pack) => {
  it('keeps the selected entities and hides every other in one step, asking the source for nothing', async () => {
    const shown = await workspace(pack);
    press(shown.state, (current) => current.presentation.select([shown.keys[0], shown.keys[1]]));
    await frames();
    const before = shown.requests.length;
    bar();
    await frames();
    expect(hidden(shown)).toEqual([shown.keys[2], shown.keys[3], shown.keys[4]].sort());
    expect(rowTitles()).toEqual(['Title a', 'Title b']);
    expect(shown.requests.slice(before)).toEqual([]);
    expect(lines()[0]).not.toContain('hidden from view');
    expect(lines()[2]).toBe('3 entities hidden by Show only these · Undo · Show 3');
    expect(shown.state.presentation.view.getState().moveNote?.text).toContain('Hid 3 entities.');
  });

  it('does the same from a row’s menu', async () => {
    const shown = await workspace(pack);
    fireEvent.contextMenu(rowAt(0));
    await frames();
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Show only these' }));
    await frames();
    expect(hidden(shown)).toEqual(shown.keys.slice(1).sort());
    expect(lines()[2]).toBe('4 entities hidden by Show only these · Undo · Show 4');
  });

  it('keeps the ends of relationships selected alone, with those relationships, and Undo brings the rest back', async () => {
    const shown = await workspace(pack);
    await choose(shown, [shown.linkKeys[0], shown.linkKeys[1]]);
    expect(hidden(shown)).toEqual(shown.keys.slice(3).sort());
    expect(rowTitles()).toEqual(['Title a', 'Title b', 'Title c']);
    expect(relationships()).toBe('Relationships 2');
    fireEvent.click(scope().getByRole('button', { name: 'Undo Show only these' }));
    await frames();
    expect(rowTitles()).toHaveLength(5);
    expect(relationships()).toBe('Relationships 2');
  });

  it.each([
    ['kept, which stays', 0, 1, true],
    ['hidden, which ends', 1, 0, false],
  ] as const)('keeps within the neighborhood focus, with its entity %s', async (_, kept, gone, stays) => {
    const shown = await workspace(pack);
    press(shown.state, (current) => enterFocus(current, shown.keys[0]));
    await frames();
    press(shown.state, (current) => current.presentation.select([shown.keys[kept]]));
    await frames();
    fireEvent.contextMenu(rowAt(kept));
    await frames();
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Show only these' }));
    await frames();
    expect(hidden(shown)).toEqual([shown.keys[gone]]);
    // with the focus gone, what stood outside it is drawn again
    expect(rowTitles()).toEqual(stays ? ['Title a'] : ['Title b', 'Title c', 'Title d', 'Title e']);
    expect(shown.state.presentation.view.getState().neighborhoodFocus).toBe(stays ? shown.keys[0] : undefined);
    fireEvent.click(scope().getByRole('button', { name: 'Undo Show only these' }));
    await frames();
    expect(hidden(shown)).toEqual([]);
  });

  it('keeps the ends of a selected relationship', async () => {
    const shown = await workspace(pack);
    await choose(shown, [shown.linkKeys[1], shown.keys[3]]);
    expect(hidden(shown)).toEqual([shown.keys[0], shown.keys[4]].sort());
  });

  it('neither keeps nor hides what the canvas does not draw', async () => {
    const shown = await workspace(pack);
    press(shown.state, (current) => current.presentation.select([shown.keys[0], shown.keys[1]]));
    press(shown.state, (current) => current.setEntityTypeOff(shown.pack.types[1].type, true));
    await frames();
    press(shown.state, (current) => current.presentation.select([shown.keys[0], shown.keys[1], shown.keys[3]]));
    await frames();
    bar();
    await frames();
    expect(hidden(shown)).toEqual([shown.keys[4]]);
    expect(lines()[2]).toBe('1 entity hidden by Show only these · Undo · Show 1');
  });

  it('does nothing where there is nothing else to hide', async () => {
    const shown = await workspace(pack);
    await choose(shown, shown.keys);
    expect(hidden(shown)).toEqual([]);
    expect(lines()).toHaveLength(2);
  });

  it('keeps pins, hidden or not', async () => {
    const shown = await workspace(pack);
    press(shown.state, (current) => current.presentation.pin([shown.keys[4]]));
    await choose(shown, [shown.keys[0], shown.keys[1]]);
    expect([...shown.state.presentation.view.getState().pins]).toEqual([shown.keys[4]]);
  });

  it('says one entity, and counts what was hidden by hand apart, with the one Show on the step’s line', async () => {
    const shown = await workspace(pack);
    press(shown.state, (current) => current.hide([shown.keys[3]]));
    await choose(shown, shown.keys.slice(0, 3));
    expect(lines()[0]).toContain('1 hidden from view');
    expect(lines()[0]).not.toContain('Show');
    expect(lines()[2]).toBe('1 entity hidden by Show only these · Undo · Show 2');
    expect(scope().getAllByRole('button', { name: /^Show / })).toHaveLength(1);
  });

  it('undoes exactly its own step, leaving what was hidden before and after', async () => {
    const shown = await workspace(pack);
    press(shown.state, (current) => current.hide([shown.keys[3]]));
    await choose(shown, [shown.keys[0], shown.keys[1]]);
    press(shown.state, (current) => current.hide([shown.keys[1]]));
    expect(lines()[2]).toBe('2 entities hidden by Show only these · Undo · Show 4');
    fireEvent.click(scope().getByRole('button', { name: 'Undo Show only these' }));
    await frames();
    expect(hidden(shown)).toEqual([shown.keys[1], shown.keys[3]].sort());
    expect(lines()).toHaveLength(2);
    expect(lines()[0]).toContain('2 hidden from view · Show 2');
  });

  it('is undone without moving the focus by the command the empty table uses, once', async () => {
    const shown = await workspace(pack);
    await choose(shown, [shown.keys[0], shown.keys[1]]);
    const focused = document.activeElement;
    let answers: boolean[] = [];
    press(shown.state, (current) => void (answers = [undoShowOnly(current), undoShowOnly(current)]));
    await frames();
    expect(answers).toEqual([true, false]);
    expect(document.activeElement).toBe(focused);
    expect(hidden(shown)).toEqual([]);
    expect(rowTitles()).toEqual(['Title a', 'Title b', 'Title c', 'Title d', 'Title e']);
    expect(lines()).toHaveLength(2);
  });

  it('counts its entities with the others hidden, and offers to show them all, once the hidden set is cleared and put back, as a restored view or reload does', async () => {
    const shown = await workspace(pack);
    await choose(shown, [shown.keys[0], shown.keys[1]]);
    const saved = hidden(shown);
    press(shown.state, (current) => {
      current.presentation.showAllHidden();
      current.hide(saved);
    });
    await frames();
    expect(hidden(shown)).toEqual(saved);
    expect(lines()).toHaveLength(2);
    expect(lines()[0]).toContain('3 hidden from view · Show 3');
    expect(scope().queryByRole('button', { name: 'Undo Show only these' })).toBeNull();
  });

  it.each([
    ['Show', (_: Shown) => void fireEvent.click(scope().getByRole('button', { name: /^Show \d/ }))],
    ['one entity of the step shown', (shown: Shown) => press(shown.state, (current) => current.presentation.showHidden([shown.keys[2]]))],
    ['an entity of the step unloaded', (shown: Shown) => press(shown.state, (current) => loadGraph(current, shown.nodes.slice(0, 4), shown.links))],
    ['another source', (shown: Shown) => press(shown.state, (current) => current.bindSource('b'))],
  ])('loses its line with %s', async (_, end) => {
    const shown = await workspace(pack);
    await choose(shown, [shown.keys[0], shown.keys[1]]);
    expect(lines()[2]).toContain('Show only these');
    await end(shown);
    await frames();
    expect(screen.queryByRole('button', { name: 'Undo Show only these' })).toBeNull();
  });

  it('is replaced by the next step', async () => {
    const shown = await workspace(pack);
    await choose(shown, shown.keys.slice(0, 3));
    await choose(shown, [shown.keys[0], shown.keys[1]]);
    expect(lines()[2]).toBe('1 entity hidden by Show only these · Undo · Show 3');
  });
});
