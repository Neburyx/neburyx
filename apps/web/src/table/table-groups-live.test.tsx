import { act, fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { GraphEdge, GraphNode, GraphProperty, SourceProfile } from '@neburyx/contracts';
import type { ClientState } from '../state/client-state.js';
import { edgeKey, elementKey } from '../state/keys.js';
import { PACKS, packEdge, packNode, packOf, textProperty, type Pack } from './table-kit.js';
import { open, settle, tableWorkspace } from './table-workspace-kit.js';

const frames = (): Promise<void> => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 80))));
const tree = (): HTMLElement => screen.getByRole('treegrid');
const lines = (): HTMLElement[] => within(tree()).getAllByRole('row').slice(1);
/** Each drawn line: a group row as "triangle-down name · count", a row by its title. */
const drawnLines = (): string[] =>
  lines().map((row) => (row.dataset.group === undefined ? (row.querySelector('.table-value')?.textContent ?? '') : `${row.querySelector('.table-group-mark')?.getAttribute('data-icon')} ${row.querySelector('.table-group-name')?.textContent} · ${row.querySelector('.table-group-count')?.textContent}`));
const groupRow = (name: string): HTMLElement => {
  const found = lines().find((row) => row.querySelector('.table-group-name')?.textContent === name);
  if (found === undefined) throw new Error(`no group row ${name}`);
  return found;
};
const groupStatus = (): string => document.querySelector('.table-group-status')?.textContent ?? '';
const synced = (): string => document.querySelector('.table-synced')?.textContent ?? '';
const number = (key: string, value: number): GraphProperty => ({ key, value, dataClass: 'number', masked: false });
const tab = (name: RegExp): void => void fireEvent.click(screen.getByRole('tab', { name }));

function reload(state: ClientState, nodes: readonly GraphNode[], edges: readonly GraphEdge[]): void {
  const { resultKeys } = state.investigation.getState();
  const [key] = resultKeys;
  if (key === undefined) throw new Error('nothing loaded');
  act(() => {
    state.putResult(key, { sourceId: 'a', nodes: [...nodes], edges: [...edges] });
    state.setLoaded(resultKeys, nodes.map((node) => node.ref), edges.map((edge) => edge.ref));
  });
}

function withStatus(pack: Pack): Pack {
  const entityTypes = pack.profile.entityTypes.map((type): SourceProfile['entityTypes'][number] => ({ ...type, properties: [...type.properties, 'p-status', 'p-amount'], propertyDisplay: { 'p-amount': { unit: 'u1' } }, filterKinds: { 'p-amount': 'number' } }));
  return { ...pack, profile: { ...pack.profile, entityTypes } };
}

describe.each(PACKS)('groups as the table filters, sorts, drills, selects and loads over the %s pack', (name) => {
  const pack = withStatus(packOf(name));
  const [first, second] = pack.types;
  const nodes = [packNode('e1', first.type, [number('p-amount', 10)]), packNode('e2', second.type), packNode('e3', first.type, [number('p-amount', 5)]), packNode('e4', second.type)];
  const keys = nodes.map((node) => elementKey(node.ref));

  async function grouped(compact = false) {
    const result = await tableWorkspace(pack, nodes, []);
    open();
    if (compact) act(() => result.state.presentation.setTableDensity('compact'));
    act(() => result.state.presentation.setTableGrouping('entities', { by: 'type', name: 'Type' }));
    return result;
  }

  it('counts and sums over the rows the search leaves; Clear all leaves the grouping, and no match shows no group row', async () => {
    const { state } = await grouped();
    fireEvent.click(screen.getByRole('button', { name: 'Table columns' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Columns' })).getByRole('checkbox', { name: /^p-amount/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Search rows' }), { target: { value: 'e1' } });
    expect(drawnLines()).toEqual([`triangle-down ${first.label} · 1 loaded row`, 'Title e1']);
    expect(groupRow(first.label).querySelector('.table-group-line')?.textContent).toBe('p-amount (u1): sum 10 · min 10 · max 10 · 1 of 1 row has a value');
    fireEvent.change(screen.getByRole('textbox', { name: 'Search rows' }), { target: { value: 'nothing' } });
    expect(lines()).toHaveLength(0);
    expect(screen.getByText('No rows match the search and filters.')).toBeTruthy();
    fireEvent.click(within(document.querySelector<HTMLElement>('.table-controls') ?? document.body).getByRole('button', { name: 'Clear all filters and search' }));
    expect(state.presentation.view.getState().tableGrouping.entities?.grouping.by).toBe('type');
    expect(drawnLines()).toHaveLength(6);
  });

  it('offers a property once a filter leaves out its masked rows, and drops a grouping on it when Clear all lets them back, saying why', async () => {
    const hidden = packNode('e9', first.type, [{ key: 'p-amount', value: '•••', dataClass: 'text', masked: true }]);
    const { state } = await tableWorkspace(pack, [...nodes, hidden], []);
    open();
    const offered = (): string[] => {
      fireEvent.click(screen.getByRole('button', { name: /^Group by: / }));
      const names = within(screen.getByRole('menu', { name: 'Group by' })).getAllByRole('menuitemradio').map((item) => item.textContent ?? '');
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
      return names;
    };
    expect(offered().some((choice) => choice.startsWith('p-amount'))).toBe(false);
    fireEvent.change(screen.getByRole('textbox', { name: 'Search rows' }), { target: { value: 'e1' } });
    expect(offered().some((choice) => choice.startsWith('p-amount'))).toBe(true);
    act(() => state.presentation.setTableGrouping('entities', { by: 'property', column: 'property:p-amount', name: 'p-amount (u1)' }));
    expect(drawnLines()).toEqual(['triangle-down 10 · 1 loaded row', 'Title e1']);
    fireEvent.click(within(document.querySelector<HTMLElement>('.table-controls') ?? document.body).getByRole('button', { name: 'Clear all filters and search' }));
    await settle();
    expect(state.presentation.view.getState().tableGrouping.entities).toBeUndefined();
    expect(groupStatus()).toBe('Grouping by p-amount (u1) removed: its values are masked.');
  });

  it('orders the rows inside each group by the sort, and the groups by their first rows', async () => {
    await grouped();
    fireEvent.click(within(within(tree()).getAllByRole('columnheader')[0] ?? tree()).getAllByRole('button')[0] ?? tree());
    fireEvent.click(within(within(tree()).getAllByRole('columnheader')[0] ?? tree()).getAllByRole('button')[0] ?? tree());
    expect(drawnLines()).toEqual([`triangle-down ${second.label} · 2 loaded rows`, 'Title e4', 'Title e2', `triangle-down ${first.label} · 2 loaded rows`, 'Title e3', 'Title e1']);
  });

  it('puts arriving rows in their group, starts a new group expanded, keeps folded groups folded and moves a row whose value changed', async () => {
    const { state } = await grouped();
    act(() => state.presentation.setTableGrouping('entities', { by: 'property', column: 'property:p-status', name: 'p-status' }));
    reload(state, [...nodes.slice(0, 2), packNode('e3', first.type, [textProperty('p-status', 'Open')])], []);
    fireEvent.click(groupRow('empty'));
    reload(state, [packNode('e1', first.type, [textProperty('p-status', 'Open')]), nodes[1] ?? packNode('x', first.type), packNode('e3', first.type, [textProperty('p-status', 'Open')]), packNode('e5', first.type, [textProperty('p-status', 'Closed')]), packNode('e6', first.type)], []);
    await settle();
    expect(drawnLines()).toEqual(['triangle-down Open · 2 loaded rows', 'Title e1', 'Title e3', 'triangle-down Closed · 1 loaded row', 'Title e5', 'triangle-right empty · 2 loaded rows']);
  });

  describe.each([
    ['Comfortable', false],
    ['Compact', true],
  ] as const)('with a selection made on the canvas, %s', (_density, compact) => {
    it('opens only the group of the row brought into view, says so, and folds it again once the selection leaves it', async () => {
      const { state } = await grouped(compact);
      fireEvent.click(groupRow(first.label));
      fireEvent.click(groupRow(second.label));
      act(() => state.presentation.select([keys[2] ?? '', keys[3] ?? '']));
      await settle();
      expect(groupRow(first.label).getAttribute('aria-expanded')).toBe('true');
      expect(groupRow(second.label).getAttribute('aria-expanded')).toBe('false');
      expect(groupRow(second.label).querySelector('.table-group-count')?.textContent).toBe('2 loaded rows · 1 selected');
      expect(groupStatus()).toBe(`${first.label} opened to show the selection.`);
      expect(synced()).toBe('2 selected · 1 not listed');
      act(() => state.presentation.select([keys[3] ?? '']));
      await settle();
      expect(groupRow(first.label).getAttribute('aria-expanded')).toBe('false');
      expect(groupRow(second.label).getAttribute('aria-expanded')).toBe('true');
    });

    it('folds a group opened for the selection again after the drawer was closed while the selection left it', async () => {
      const { state } = await grouped(compact);
      fireEvent.click(groupRow(first.label));
      act(() => state.presentation.select([keys[0] ?? '']));
      await settle();
      expect(groupRow(first.label).getAttribute('aria-expanded')).toBe('true');
      act(() => state.presentation.setTableOpen(false));
      act(() => state.presentation.select([keys[1] ?? '']));
      act(() => state.presentation.setTableOpen(true));
      await settle();
      expect(groupRow(first.label).getAttribute('aria-expanded')).toBe('false');
    });

    it('leaves a group the person folded or unfolded since as they left it', async () => {
      const { state } = await grouped(compact);
      fireEvent.click(groupRow(first.label));
      act(() => state.presentation.select([keys[0] ?? '']));
      await settle();
      fireEvent.click(groupRow(first.label));
      fireEvent.click(groupRow(first.label));
      act(() => state.presentation.select([keys[1] ?? '']));
      await settle();
      expect(groupRow(first.label).getAttribute('aria-expanded')).toBe('true');
    });

    it('counts a selected row in a folded group as not listed, and opens at most one group for Select all', async () => {
      const { state } = await grouped(compact);
      act(() => state.presentation.select([keys[1] ?? '']));
      await settle();
      expect(synced()).toBe('1 selected');
      fireEvent.click(groupRow(second.label));
      expect(synced()).toBe('1 selected · 1 not listed');
      fireEvent.click(groupRow(second.label));
      expect(synced()).toBe('1 selected');
      fireEvent.click(groupRow(first.label));
      fireEvent.click(groupRow(second.label));
      act(() => state.presentation.select(keys));
      await settle();
      expect([groupRow(first.label), groupRow(second.label)].map((row) => row.getAttribute('aria-expanded'))).toEqual(['true', 'false']);
    });
  });

  it('opens the folded group of the entity "Open in Entities" goes to, and puts the focus on its row', async () => {
    const link = packEdge('r1', nodes[0] ?? packNode('x', first.type), nodes[1] ?? packNode('y', second.type));
    const { state } = await tableWorkspace(pack, nodes, [link]);
    open();
    act(() => state.presentation.setTableGrouping('entities', { by: 'type', name: 'Type' }));
    fireEvent.click(groupRow(second.label));
    tab(/^Relationships/);
    const to = within(screen.getByRole('grid')).getAllByRole('row')[1]?.querySelectorAll<HTMLElement>('.table-link')[1];
    fireEvent.click(to ?? document.body);
    await frames();
    expect(groupRow(second.label).getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement?.closest<HTMLElement>('[role="row"]')?.dataset.item).toBe(keys[1]);
  });

  it('groups the drilled rows, and opens the folded group of a relationship whose evidence closes, the focus on its row', async () => {
    const [one, two, three] = nodes;
    if (one === undefined || two === undefined || three === undefined) throw new Error('no nodes');
    const links = [packEdge('r1', one, two, undefined, 'link-a'), packEdge('r2', one, three, undefined, 'link-b'), packEdge('r3', two, three, undefined, 'link-a')];
    const { state, evidence } = await tableWorkspace(pack, nodes, links, { getEdge: () => new Promise(() => {}) });
    open();
    act(() => state.presentation.setTableDrill({ entity: elementKey(one.ref), name: { text: 'Title e1', mask: false }, gone: false, told: false }));
    tab(/^Relationships/);
    act(() => state.presentation.setTableGrouping('relationships', { by: 'type', name: 'Relationship' }));
    expect(drawnLines()).toEqual(['triangle-down link-a · 1 loaded row', 'link-a', 'triangle-down link-b · 1 loaded row', 'link-b']);
    const row = lines()[3];
    act(() => row?.focus());
    fireEvent.click(within(row ?? tree()).getByRole('button', { name: /^Inspect / }));
    await frames();
    fireEvent.click(groupRow('link-b'));
    expect(groupRow('link-b').getAttribute('aria-expanded')).toBe('false');
    act(() => evidence.close());
    await frames();
    expect(groupRow('link-b').getAttribute('aria-expanded')).toBe('true');
    const inspected = links[1];
    if (inspected === undefined) throw new Error('no link');
    expect(document.activeElement?.closest<HTMLElement>('[role="row"]')?.dataset.item).toBe(edgeKey(inspected.ref));
  });
});
