import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Platform } from '../workspace/key-spec.js';
import { edgeKey, elementKey } from '../state/keys.js';
import { PACKS, packEdge, packNode, packOf, type PackName } from './table-kit.js';
import { open, press, tableWorkspace } from './table-workspace-kit.js';

async function workspace(name: PackName, platform: Platform = 'mac', count = 3) {
  const pack = packOf(name);
  const nodes = Array.from({ length: count }, (_, at) => packNode(`n${String(at).padStart(3, '0')}`, pack.types[at % 2 === 0 ? 0 : 1].type));
  const [first, second] = nodes;
  if (first === undefined || second === undefined) throw new Error('two nodes');
  const link = packEdge('e1', first, second);
  const shown = await tableWorkspace(pack, nodes, [link], {}, platform);
  open();
  return { ...shown, nodes: nodes.map((node) => elementKey(node.ref)), link: edgeKey(link.ref) };
}

const rows = (): HTMLElement[] => within(screen.getByRole('grid')).getAllByRole('row').slice(1);
const row = (at: number): HTMLElement => {
  const found = rows()[at];
  if (found === undefined) throw new Error(`no row ${at}`);
  return found;
};
const marked = (): (string | null)[] => rows().filter((one) => one.getAttribute('aria-selected') === 'true').map((one) => one.getAttribute('aria-rowindex'));
const tab = (name: RegExp): void => void fireEvent.click(screen.getByRole('tab', { name }));
const panel = (): HTMLElement => screen.getByRole('tabpanel');

describe.each(PACKS)('the selection of the table, on the %s pack', (pack) => {
  it('selects a row alone on a click, and adds and removes with Shift and ⌘, entities and relationships together', async () => {
    const { state, nodes, link } = await workspace(pack);
    const selected = (): string[] => [...state.presentation.view.getState().selection];
    expect(screen.getByRole('grid').getAttribute('aria-multiselectable')).toBe('true');
    fireEvent.click(row(0));
    expect(selected()).toEqual([nodes[0]]);
    fireEvent.click(row(1), { shiftKey: true });
    fireEvent.click(row(2), { metaKey: true });
    expect(selected()).toEqual([nodes[0], nodes[1], nodes[2]]);
    expect(marked()).toEqual(['2', '3', '4']);
    fireEvent.click(row(1), { metaKey: true });
    expect(selected()).toEqual([nodes[0], nodes[2]]);
    tab(/^Relationships/);
    expect(marked()).toEqual([]);
    fireEvent.click(row(0), { shiftKey: true });
    expect(selected()).toEqual([nodes[0], nodes[2], link]);
    fireEvent.click(row(0), { shiftKey: true });
    expect(selected()).toEqual([nodes[0], nodes[2]]);
    fireEvent.click(row(0));
    expect(selected()).toEqual([link]);
    expect(marked()).toEqual(['2']);
  });

  it('selects from a click on any cell of a row, and keeps a sole selection on a second click', async () => {
    const { state, nodes } = await workspace(pack);
    const cell = within(row(1)).getAllByRole('gridcell')[0];
    if (cell === undefined) throw new Error('no cell');
    fireEvent.click(cell);
    fireEvent.click(cell);
    expect([...state.presentation.view.getState().selection]).toEqual([nodes[1]]);
  });

  it('changes nothing on a Ctrl-click on a Mac, and toggles with it elsewhere', async () => {
    const mac = await workspace(pack);
    fireEvent.click(row(0));
    fireEvent.click(row(1), { ctrlKey: true });
    fireEvent.click(row(0), { ctrlKey: true });
    expect([...mac.state.presentation.view.getState().selection]).toEqual([mac.nodes[0]]);
  });

  it('toggles with Ctrl off a Mac', async () => {
    const { state, nodes } = await workspace(pack, 'other');
    fireEvent.click(row(0));
    fireEvent.click(row(1), { ctrlKey: true });
    expect([...state.presentation.view.getState().selection]).toEqual([nodes[0], nodes[1]]);
  });

  it('marks exactly what is selected elsewhere, changes no tab and takes no focus', async () => {
    const { state, nodes, link } = await workspace(pack);
    const before = document.activeElement;
    press(state, (current) => current.presentation.select([nodes[2] ?? '', link]));
    expect(marked()).toEqual(['4']);
    expect(rows().filter((one) => one.getAttribute('aria-selected') === 'false')).toHaveLength(2);
    expect(screen.getByRole('tab', { selected: true }).textContent).toMatch(/^Entities/);
    expect(document.activeElement).toBe(before);
    press(state, (current) => current.presentation.select([]));
    expect(marked()).toEqual([]);
  });

  it('brings the first marked row into view for a selection made elsewhere, on opening and on a change of tab, and not for its own', async () => {
    const { state, nodes } = await workspace(pack, 'mac', 200);
    press(state, (current) => current.presentation.select([nodes[150] ?? '', nodes[180] ?? '']));
    expect(panel().scrollTop).toBeGreaterThan(0);
    fireEvent.scroll(panel());
    expect(marked()[0]).toBe('152');
    panel().scrollTop = 0;
    fireEvent.scroll(panel());
    fireEvent.click(row(2), { shiftKey: true });
    expect(panel().scrollTop).toBe(0);
    tab(/^Relationships/);
    tab(/^Entities/);
    fireEvent.scroll(panel());
    expect(marked()).toContain('4');
    panel().scrollTop = 2000;
    fireEvent.scroll(panel());
    fireEvent.click(screen.getByRole('button', { name: 'Close table' }));
    open();
    fireEvent.scroll(panel());
    expect(marked()).toContain('4');
  });

  it('asks the server nothing of its own', async () => {
    const { calls } = await workspace(pack);
    const before = [...calls];
    tab(/^Relationships/);
    fireEvent.click(row(0));
    fireEvent.click(row(0), { shiftKey: true });
    expect(calls).toEqual(before);
  });

  it('holds back the text selection of a Shift press and gives the cell the focus instead', async () => {
    await workspace(pack);
    const cell = within(row(1)).getByRole('rowheader');
    expect(fireEvent.mouseDown(cell, { shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(cell);
    expect(fireEvent.mouseDown(cell)).toBe(true);
  });
});
