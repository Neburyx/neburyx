import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Platform } from '../workspace/key-spec.js';
import { edgeKey, elementKey } from '../state/keys.js';
import { PACKS, packEdge, packNode, packOf, textProperty, type PackName } from './table-kit.js';
import { frames, open, press, tableWorkspace } from './table-workspace-kit.js';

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
const tab = (name: RegExp): void => void fireEvent.click(within(screen.getByRole('region', { name: 'Table' })).getByRole('tab', { name }));
const panel = (): HTMLElement => within(screen.getByRole('region', { name: 'Table' })).getByRole('tabpanel');
const space = (held: object = {}): boolean => fireEvent.keyDown(document.activeElement ?? document.body, { key: ' ', ...held });
const said = (): string => within(screen.getByRole('region', { name: 'Table' })).getAllByRole('status')[0]?.textContent ?? '';
const noted = (): string => document.querySelector('.table-note')?.textContent ?? '';
const shownNote = (): string | undefined => document.querySelector('.table-note-words')?.textContent ?? undefined;
const inspect = (at: number): void => void fireEvent.click(within(row(at)).getByRole('button', { name: /^Inspect / }));
const inspector = (): HTMLElement | null => screen.queryByRole('complementary', { name: 'Inspector' });

// the canvas is moved two animation frames after it is asked, which a wait on the wall clock misses on a loaded machine
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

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

  it('opens nothing and selects nothing on a Ctrl-click of Inspect on a Mac', async () => {
    const { state } = await workspace(pack);
    fireEvent.click(within(row(1)).getByRole('button', { name: /^Inspect / }), { ctrlKey: true });
    await frames();
    expect(state.presentation.view.getState().selection.size).toBe(0);
    expect(inspector()).toBeNull();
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

  it('brings the first marked row into view at the 28 px rows of Compact too', async () => {
    const { state, nodes } = await workspace(pack, 'mac', 200);
    press(state, (current) => current.presentation.setTableDensity('compact'));
    press(state, (current) => current.presentation.select([nodes[150] ?? '']));
    // the scroller is not measured here, so it stands at its unmeasured 332 px, of which the 28 px headings cover the top
    expect(panel().scrollTop).toBe(151 * 28 - (332 - 28));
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

  it('asks the server only what the panels ask for the same selections made on the canvas', async () => {
    const table = await workspace(pack);
    const { nodes, link } = table;
    fireEvent.click(row(0));
    await frames();
    fireEvent.click(row(1), { shiftKey: true });
    tab(/^Relationships/);
    fireEvent.click(row(0));
    await frames();
    const asked = [...table.calls];
    cleanup();
    const canvas = await workspace(pack);
    for (const selection of [[nodes[0] ?? ''], [nodes[0] ?? '', nodes[1] ?? ''], [link]]) {
      press(canvas.state, (current) => current.presentation.select(selection));
      await frames();
    }
    expect(asked).toEqual(canvas.calls);
  });

  it('holds back the text selection of a Shift press and gives the cell the focus instead', async () => {
    await workspace(pack);
    const cell = within(row(1)).getByRole('rowheader');
    expect(fireEvent.mouseDown(cell, { shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(cell);
    expect(fireEvent.mouseDown(cell)).toBe(true);
  });

  it('takes Space and Shift+Space on a row or a cell, keeps the focus and stops the scroll of the key', async () => {
    const { state, nodes } = await workspace(pack);
    const selected = (): string[] => [...state.presentation.view.getState().selection];
    act(() => row(0).focus());
    expect(space()).toBe(false);
    expect(selected()).toEqual([nodes[0]]);
    act(() => within(row(1)).getByRole('rowheader').focus());
    space({ shiftKey: true });
    expect(selected()).toEqual([nodes[0], nodes[1]]);
    space({ shiftKey: true, repeat: true });
    expect(selected()).toEqual([nodes[0], nodes[1]]);
    expect(document.activeElement).toBe(within(row(1)).getByRole('rowheader'));
    space();
    expect(selected()).toEqual([nodes[1]]);
    space({ ctrlKey: true });
    expect(selected()).toEqual([nodes[1]]);
  });

  it('clears with Escape, selects every entity with ⌘A and inverts, from the table', async () => {
    const { state, nodes } = await workspace(pack);
    const selected = (): string[] => [...state.presentation.view.getState().selection];
    act(() => row(0).focus());
    space();
    fireEvent.keyDown(row(0), { key: 'a', metaKey: true });
    expect(selected()).toEqual(nodes);
    expect(said()).toBe('3 selected.');
    fireEvent.keyDown(row(0), { key: 'i', metaKey: true, shiftKey: true });
    expect(selected()).toEqual([]);
    expect(said()).toBe('Selection cleared.');
    space();
    fireEvent.keyDown(row(0), { key: 'Escape' });
    expect(selected()).toEqual([]);
  });

  it('says how many are selected and how many the tab does not list', async () => {
    const { state, nodes, link } = await workspace(pack);
    const status = (): string | undefined => document.querySelector('.table-synced')?.textContent ?? undefined;
    expect(status()).toBe('Synced with the graph');
    press(state, (current) => current.presentation.select([nodes[0] ?? '']));
    expect(status()).toBe('1 selected');
    press(state, (current) => current.presentation.select([nodes[0] ?? '', nodes[1] ?? '', link]));
    expect(status()).toBe('3 selected · 1 not listed');
    tab(/^Relationships/);
    expect(status()).toBe('3 selected · 2 not listed');
    press(state, (current) => current.presentation.select([]));
    expect(status()).toBe('Synced with the graph');
  });

  it('announces each change it makes once, by name, also when the count stays', async () => {
    const { state, nodes } = await workspace(pack);
    const titles = within(screen.getByRole('grid')).getAllByRole('rowheader').map((cell) => cell.textContent);
    act(() => row(0).focus());
    space();
    expect(said()).toBe(`${titles[0]} selected. 1 selected.`);
    act(() => row(1).focus());
    space();
    expect(said()).toBe(`${titles[1]} selected. 1 selected.`);
    act(() => row(2).focus());
    space({ shiftKey: true });
    expect(said()).toBe(`${titles[2]} selected. 2 selected.`);
    space({ shiftKey: true });
    expect(said()).toBe(`${titles[2]} removed from the selection. 1 selected.`);
    act(() => (document.activeElement as HTMLElement).blur());
    press(state, (current) => current.presentation.select([nodes[0] ?? '']));
    expect(said()).toBe('');
  });

  it('names a relationship by its type and ends', async () => {
    await workspace(pack);
    tab(/^Relationships/);
    act(() => row(0).focus());
    space();
    expect(said()).toBe('link-a from Title n000 to Title n001 selected. 1 selected.');
  });

  it('asks the canvas to show what a click or a key selects, and nothing for a removal or a selection made elsewhere', async () => {
    const { state, renderers, nodes } = await workspace(pack);
    const pans = (): number => renderers.reduce((sum, renderer) => sum + renderer.pans.length, 0);
    fireEvent.click(row(0));
    await frames();
    expect(pans()).toBe(1);
    fireEvent.click(row(0));
    await frames();
    expect(pans()).toBe(2);
    act(() => row(1).focus());
    space({ shiftKey: true });
    await frames();
    expect(pans()).toBe(3);
    space({ shiftKey: true });
    fireEvent.click(row(0), { metaKey: true });
    press(state, (current) => current.presentation.select([nodes[2] ?? '']));
    await frames();
    expect(pans()).toBe(3);
  });

  it('shows only the later of two selections made before the canvas looked', async () => {
    const { renderers } = await workspace(pack);
    fireEvent.click(row(0));
    fireEvent.click(row(1));
    await frames();
    expect(renderers.reduce((sum, renderer) => sum + renderer.pans.length, 0)).toBe(1);
  });

  it.each([
    ['removed from the selection', (): void => void fireEvent.click(row(1), { metaKey: true })],
    ['cleared', (): void => void fireEvent.keyDown(row(1), { key: 'Escape' })],
  ])('drops the pan that waits for its frame when the item is %s first', async (_change, change) => {
    const { renderers } = await workspace(pack);
    const pans = (): number => renderers.reduce((sum, renderer) => sum + renderer.pans.length, 0);
    fireEvent.click(row(0));
    await frames();
    const before = pans();
    act(() => row(1).focus());
    fireEvent.click(row(1), { shiftKey: true });
    change();
    await frames();
    expect(pans()).toBe(before);
  });

  it('drops the waiting pan when the selection changes elsewhere', async () => {
    const { state, nodes, renderers } = await workspace(pack);
    fireEvent.click(row(0));
    press(state, (current) => current.presentation.select([nodes[2] ?? '']));
    await frames();
    expect(renderers.reduce((sum, renderer) => sum + renderer.pans.length, 0)).toBe(0);
  });

  it('stops the pan under way when the selection changes, and only then', async () => {
    const { renderers } = await workspace(pack);
    const stops = (): number => renderers.reduce((sum, renderer) => sum + renderer.panStops, 0);
    fireEvent.click(row(0));
    await frames();
    fireEvent.click(row(0));
    await frames();
    expect(stops()).toBe(0);
    fireEvent.click(row(0), { metaKey: true });
    expect(stops()).toBe(1);
  });

  it('keeps nothing it said before the view is read again with masking', async () => {
    const { state } = await workspace(pack);
    act(() => row(0).focus());
    space();
    const before = said();
    expect(before).toMatch(/selected\. 1 selected\.$/);
    act(() => state.setMask(true));
    expect(said()).toBe('');
    expect(screen.getByRole('region', { name: 'Table' }).textContent).not.toContain(before);
  });

  it('opens the inspector from Inspect and from Enter, moves the focus into it and gives it back to the row', async () => {
    const { state, nodes } = await workspace(pack);
    inspect(0);
    await frames();
    expect([...state.presentation.view.getState().selection]).toEqual([nodes[0]]);
    expect(inspector()?.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await frames();
    expect(inspector()).toBeNull();
    expect(document.activeElement).toBe(row(0));
    expect([...state.presentation.view.getState().selection]).toEqual([nodes[0]]);
    // asked again, the inspector opens although it was closed for this entity
    fireEvent.keyDown(row(0), { key: 'Enter' });
    await frames();
    expect(inspector()?.contains(document.activeElement)).toBe(true);
    fireEvent.click(within(inspector() as HTMLElement).getByRole('button', { name: 'Close inspector' }));
    await frames();
    expect(document.activeElement).toBe(row(0));
  });

  it('inspects from a cell, over a selection of several, and leaves the focus where it is for a plain click', async () => {
    const { state, nodes } = await workspace(pack);
    press(state, (current) => current.presentation.select([nodes[0] ?? '', nodes[2] ?? '']));
    // not the name's cell: Enter there follows the name's link
    const cell = within(row(1)).getAllByRole('gridcell')[0] as HTMLElement;
    act(() => cell.focus());
    fireEvent.click(row(1));
    await frames();
    expect(inspector()).not.toBeNull();
    expect(inspector()?.contains(document.activeElement)).toBe(false);
    act(() => cell.focus());
    fireEvent.keyDown(cell, { key: 'Enter' });
    await frames();
    expect([...state.presentation.view.getState().selection]).toEqual([nodes[1]]);
    expect(inspector()?.contains(document.activeElement)).toBe(true);
  });

  it('gives the focus to the first row when the inspected row has left the list', async () => {
    const { state, nodes } = await workspace(pack);
    inspect(1);
    await frames();
    tab(/^Relationships/);
    fireEvent.click(within(inspector() as HTMLElement).getByRole('button', { name: 'Close inspector' }));
    await frames();
    expect(document.activeElement).toBe(row(0));
    expect([...state.presentation.view.getState().selection]).toEqual([nodes[1]]);
  });

  it('opens the evidence panel for a relationship through its own read, keeps the rows when that fails, and returns the focus', async () => {
    const { state, link, evidence } = await workspace(pack);
    tab(/^Relationships/);
    act(() => row(0).focus());
    fireEvent.keyDown(row(0), { key: 'Enter' });
    await frames();
    expect([...state.presentation.view.getState().selection]).toEqual([link]);
    expect(evidence.target.getState()).toBeDefined();
    const dock = screen.getByRole('complementary', { name: 'Relationship evidence' });
    expect(dock.contains(document.activeElement)).toBe(true);
    expect(rows()).toHaveLength(1);
    expect(marked()).toEqual(['2']);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await frames();
    expect(document.activeElement).toBe(row(0));
  });

  it('selects a relationship with no evidence panel, opens nothing, reads nothing and says so each time', async () => {
    const { state, calls, link, evidence } = await workspace(pack);
    vi.spyOn(evidence, 'open').mockReturnValue(false);
    vi.spyOn(evidence, 'offers').mockReturnValue(false);
    tab(/^Relationships/);
    const before = [...calls];
    inspect(0);
    await frames();
    expect([...state.presentation.view.getState().selection]).toEqual([link]);
    expect(noted()).toBe('The evidence panel is not offered for this relationship.');
    expect(screen.queryByRole('complementary', { name: 'Relationship evidence' })).toBeNull();
    expect(calls).toEqual(before);
    inspect(0);
    expect(noted()).toBe('');
    await frames();
    expect(noted()).toBe('The evidence panel is not offered for this relationship.');
    press(state, (current) => current.presentation.select([]));
    expect(noted()).toBe('');
    expect(shownNote()).toBeUndefined();
  });

  it('shows the note in a bar under the tab strip, announced once, until it is dismissed, and gives the focus back to the row', async () => {
    const { state, link, evidence } = await workspace(pack);
    vi.spyOn(evidence, 'open').mockReturnValue(false);
    tab(/^Relationships/);
    expect(shownNote()).toBeUndefined();
    const errors = vi.spyOn(console, 'error');
    inspect(0);
    await frames();
    expect(errors).not.toHaveBeenCalled();
    const bar = document.querySelector('.table-note-bar');
    expect(bar?.previousElementSibling?.className).toBe('table-tabs');
    expect(shownNote()).toBe('The evidence panel is not offered for this relationship.');
    expect(bar?.querySelector('.table-note-words')?.getAttribute('aria-hidden')).toBe('true');
    expect(within(screen.getByRole('region', { name: 'Table' })).getAllByRole('status').filter((region) => region.textContent === shownNote())).toHaveLength(1);
    const dismiss = screen.getByRole('button', { name: 'Dismiss the note' });
    expect(dismiss.textContent).toBe('Dismiss ×');
    act(() => dismiss.focus());
    fireEvent.click(dismiss);
    expect(shownNote()).toBeUndefined();
    expect(noted()).toBe('');
    expect(document.activeElement).toBe(row(0));
    expect([...state.presentation.view.getState().selection]).toEqual([link]);
  });

  it('comes back to the inspected row after it was scrolled out of the drawn rows', async () => {
    await workspace(pack, 'mac', 200);
    inspect(1);
    await frames();
    act(() => row(5).focus());
    panel().scrollTop = 5000;
    fireEvent.scroll(panel());
    expect(rows().some((one) => one.getAttribute('aria-rowindex') === '3')).toBe(false);
    fireEvent.click(within(inspector() as HTMLElement).getByRole('button', { name: 'Close inspector' }));
    await frames();
    expect(document.activeElement?.getAttribute('aria-rowindex')).toBe('3');
    expect(panel().scrollTop).toBeLessThanOrEqual(35);
  });

  it('says a masked title as the mask its row shows, never the value', async () => {
    const masked = packOf(pack);
    const type = masked.profile.entityTypes[0];
    if (type === undefined) throw new Error('no type');
    const named = type.keyProperties[0] ?? '';
    const held = { ...packNode('m1', masked.types[0].type, [textProperty(named, 'A••• S•••', true)]), display: { title: 'A••• S•••', type: masked.types[0].type } };
    const profile = { ...masked.profile, entityTypes: masked.profile.entityTypes.map((entry, at) => (at === 0 ? { ...entry, title: `{${named}}` } : entry)) };
    await tableWorkspace({ ...masked, profile }, [held], []);
    open();
    expect(row(0).textContent).toContain('masked');
    act(() => row(0).focus());
    space();
    expect(said()).toBe('A••• S••• selected. 1 selected.');
    expect(document.body.textContent).not.toContain('Ana Silva');
  });

  it('shows a member of a collapsed group by its card, which stays closed, and counts the member in the status', async () => {
    const { state, renderers, nodes } = await workspace(pack);
    press(state, (current) => current.presentation.setGroups([{ id: 'g1', by: 'entityType', members: [nodes[0] ?? '', nodes[2] ?? ''], collapsed: true }]));
    await frames();
    const asked: (string | undefined)[] = [];
    for (const renderer of renderers) {
      const box = renderer.boxOf.bind(renderer);
      vi.spyOn(renderer, 'boxOf').mockImplementation((key) => (asked.push(key), box(key)));
    }
    fireEvent.click(row(0));
    await frames();
    expect(asked).toContain('group:g1');
    expect(state.presentation.view.getState().groups[0]?.collapsed).toBe(true);
    expect(document.querySelector('.table-synced')?.textContent).toBe('1 selected');
  });

  it('shows a relationship by the card or the merged line that stands for it, and by itself when it has a line of its own', async () => {
    vi.restoreAllMocks();
    const given = packOf(pack);
    const [a, b, c, d] = [packNode('g1', given.types[0].type), packNode('g2', given.types[0].type), packNode('o1', given.types[1].type), packNode('o2', given.types[1].type)];
    const links = [packEdge('inner', a, b), packEdge('first', a, c), packEdge('second', b, c), packEdge('outward', a, d)];
    const { state, renderers } = await tableWorkspace(given, [a, b, c, d], links);
    open();
    press(state, (current) => current.presentation.setGroups([{ id: 'g1', by: 'entityType', members: [elementKey(a.ref), elementKey(b.ref)], collapsed: true }]));
    await frames();
    const asked: (string | undefined)[] = [];
    for (const renderer of renderers) {
      const box = renderer.boxOf.bind(renderer);
      vi.spyOn(renderer, 'boxOf').mockImplementation((key) => (asked.push(key), box(key)));
    }
    tab(/^Relationships/);
    for (const at of [0, 1, 3]) {
      fireEvent.click(row(at), at === 0 ? {} : { shiftKey: true });
      await frames();
    }
    const merged = renderers.at(-1)?.scenes.at(-1)?.relationships.find((line) => line.id.startsWith('group-link:'))?.id;
    expect(merged).toBeDefined();
    expect(asked).toEqual(['group:g1', merged, edgeKey((links[3] ?? packEdge('outward', a, d)).ref)]);
    expect(state.presentation.view.getState().groups[0]?.collapsed).toBe(true);
    expect(document.querySelector('.table-synced')?.textContent).toBe('3 selected');
    expect(screen.getByRole('toolbar', { name: 'Selection actions' }).textContent).toContain('3 selected');
  });
});

