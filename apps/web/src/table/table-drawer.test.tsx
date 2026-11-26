import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { GraphEdge, GraphNode } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { recordingClient } from '../api/recording-client.js';
import { fakeClient } from '../api/fake-client.js';
import { groupsByEntityType } from '../groups/group-model.js';
import { createClientState, type ClientState } from '../state/client-state.js';
import { elementKey } from '../state/keys.js';
import { createPresentationStore } from '../state/presentation-state.js';
import { me, renderApp, source, stubFactory } from '../test-utils.js';
import { loadGraph } from '../workspace/context-menu-kit.js';
import { registerBuiltInSlots } from '../workspace/built-in-slots.js';
import { createSlotRegistry } from '../workspace/slots.js';
import { registerTable } from './register-table.js';
import { PACKS, packEdge, packNode, packOf, textProperty, type Pack } from './table-kit.js';

async function workspace(pack: Pack, nodes: readonly GraphNode[], edges: readonly GraphEdge[]) {
  const calls: string[] = [];
  const client = recordingClient(
    fakeClient({
      getProfile: async () => ({ ok: true, value: pack.profile }),
      getMe: async () => ({ ok: true, value: me() }),
      getSources: async () => ({ ok: true, value: { items: [source('a')], nextCursor: null } }),
    }),
    (name) => calls.push(name),
  );
  const state = createClientState();
  loadGraph(state, nodes, edges);
  const slots = createSlotRegistry();
  registerBuiltInSlots(slots);
  registerTable(slots);
  renderApp('/explore', client, state, slots, stubFactory().create);
  await act(async () => void (await Promise.resolve()));
  await act(async () => void (await Promise.resolve()));
  return { state, calls };
}

const toggle = (): HTMLElement => screen.getByRole('button', { name: /^Table · / });
const drawer = (): HTMLElement | null => screen.queryByRole('region', { name: 'Table' });
const open = (): void => void fireEvent.click(toggle());
const rowTitles = (): string[] => within(screen.getByRole('table')).queryAllByRole('rowheader').map((cell) => cell.querySelector('.table-value')?.textContent ?? '');
const tabNames = (): string[] => screen.getAllByRole('tab').map((tab) => tab.textContent ?? '');
const press = (state: ClientState, change: (state: ClientState) => void): void => void act(() => change(state));

describe('the table state', () => {
  it('is no part of what a view saves', () => {
    const store = createPresentationStore({ isNode: () => true, isElement: () => true });
    const unopened = store.snapshot();
    store.setTableOpen(true);
    store.setTableTab('relationships');
    expect(store.snapshot()).toEqual(unopened);
    expect(Object.keys(unopened).filter((name) => name.startsWith('table'))).toEqual([]);
  });
});

describe.each(PACKS)('the table drawer over the %s pack', (name) => {
  const pack = packOf(name);
  const [first, second] = pack.types;
  const [firstKey = ''] = first.keys;
  const a = packNode('e1', first.type, [textProperty(firstKey, 'one')]);
  const b = packNode('e2', first.type);
  const c = packNode('e3', second.type);
  const lone = packNode('e4', second.type);
  const nodes = [a, b, c, lone];
  const edges = [packEdge('r1', a, b, '2026-01-02T03:04:05Z'), packEdge('r2', b, c, '2026-02-03T04:05:06Z', 'link-b'), packEdge('r3', a, packNode('away', first.type))];

  it('is closed to begin with, opens from its toggle and closes from the toggle or its own control, which gives the focus back', async () => {
    await workspace(pack, nodes, edges);
    expect(drawer()).toBeNull();
    expect(toggle().textContent).toBe('Table · 4 ▴');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    open();
    expect(toggle().textContent).toBe('Table · 4 ▾');
    expect(drawer()).not.toBeNull();
    open();
    expect(drawer()).toBeNull();
    open();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Close table' }));
    expect(drawer()).toBeNull();
    expect(document.activeElement).toBe(toggle());
  });

  it('stands after the canvas, in its column, so the canvas region gives it the room', async () => {
    await workspace(pack, nodes, edges);
    open();
    const column = drawer()?.parentElement;
    expect(column?.className).toBe('canvas-column');
    expect(column?.firstElementChild?.tagName).toBe('MAIN');
    expect(column?.lastElementChild).toBe(drawer());
  });

  it('shows the two tabs with the shown counts, the sync line and the entity columns, one row per entity', async () => {
    await workspace(pack, nodes, edges);
    open();
    expect(tabNames()).toEqual(['Entities 4', 'Relationships 2']);
    expect(screen.getByText('Synced with the graph')).toBeTruthy();
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual(['Entity', 'Type', 'Key property', 'Last observed (UTC)', '']);
    expect(screen.getByRole('columnheader', { name: 'Last observed (UTC), from loaded relationships' })).toBeTruthy();
    expect(rowTitles()).toEqual(['Title e1', 'Title e2', 'Title e3', 'Title e4']);
    const row = within(screen.getByRole('table')).getByRole('row', { name: /Title e1/ });
    expect(within(row).getByText(first.label)).toBeTruthy();
    expect(within(row).getByText('one')).toBeTruthy();
    expect(within(row).getByText('2 Jan 2026, 03:04:05')).toBeTruthy();
    expect(within(screen.getByRole('table')).getByRole('row', { name: /Title e4/ }).textContent).toContain('—');
  });

  it('follows the entity type filter, hiding and neighborhood focus, one at a time and together, with the numbers', async () => {
    const { state } = await workspace(pack, nodes, edges);
    open();
    press(state, (current) => current.setEntityTypeOff(second.type, true));
    expect(rowTitles()).toEqual(['Title e1', 'Title e2']);
    expect(tabNames()).toEqual(['Entities 2', 'Relationships 1']);
    expect(toggle().textContent).toBe('Table · 2 ▾');
    press(state, (current) => current.hide([elementKey(b.ref)]));
    expect(rowTitles()).toEqual(['Title e1']);
    expect(tabNames()).toEqual(['Entities 1', 'Relationships 0']);
    press(state, (current) => {
      current.presentation.showAllHidden();
      current.setEntityTypeOff(second.type, false);
      current.focusOn(elementKey(a.ref));
    });
    expect(rowTitles()).toEqual(['Title e1', 'Title e2']);
    expect(tabNames()).toEqual(['Entities 2', 'Relationships 1']);
    press(state, (current) => current.hide([elementKey(b.ref)]));
    expect(rowTitles()).toEqual(['Title e1']);
  });

  it('counts the relationships that are drawn, so a switched off relationship type leaves the tab and an unloaded end never counts', async () => {
    const { state } = await workspace(pack, nodes, edges);
    open();
    press(state, (current) => current.setRelationshipTypeOff('link-b', true));
    expect(tabNames()).toEqual(['Entities 4', 'Relationships 1']);
  });

  it('lists the drawn relationships on their tab and follows each filter, hiding, focus and a collapsed group', async () => {
    const { state } = await workspace(pack, nodes, edges);
    open();
    fireEvent.click(screen.getByRole('tab', { name: 'Relationships 2' }));
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual(['Relationship', 'From', 'To', 'Origin', 'Last observed (UTC)', '']);
    expect(rowTitles()).toEqual(['link-a', 'link-b']);
    press(state, (current) => current.setRelationshipTypeOff('link-b', true));
    expect(rowTitles()).toEqual(['link-a']);
    press(state, (current) => {
      current.setRelationshipTypeOff('link-b', false);
      current.setEntityTypeOff(second.type, true);
    });
    expect(rowTitles()).toEqual(['link-a']);
    press(state, (current) => {
      current.setEntityTypeOff(second.type, false);
      current.hide([elementKey(a.ref)]);
    });
    expect(rowTitles()).toEqual(['link-b']);
    press(state, (current) => {
      current.presentation.showAllHidden();
      current.focusOn(elementKey(c.ref));
    });
    expect(rowTitles()).toEqual(['link-b']);
    press(state, (current) => {
      current.presentation.leaveFocus();
      current.presentation.setGroups(groupsByEntityType([a, b, c, lone]).map((group) => ({ ...group, collapsed: true })));
    });
    expect(rowTitles()).toEqual(['link-a', 'link-b']);
    expect(tabNames()).toEqual(['Entities 4', 'Relationships 2']);
  });

  it('moves between the tabs with the arrow keys, Home and End, each tab naming its panel', async () => {
    await workspace(pack, nodes, edges);
    open();
    const user = userEvent.setup();
    const entitiesTabButton = screen.getByRole('tab', { name: 'Entities 4' });
    entitiesTabButton.focus();
    await user.keyboard('{ArrowRight}');
    const other = screen.getByRole('tab', { name: 'Relationships 2' });
    expect(document.activeElement).toBe(other);
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(other.id);
    expect(other.getAttribute('aria-controls')).toBe(screen.getByRole('tabpanel').id);
    await user.keyboard('{Home}');
    expect(document.activeElement).toBe(entitiesTabButton);
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(other);
  });

  it('keeps the members of a collapsed group as rows', async () => {
    const { state } = await workspace(pack, nodes, edges);
    open();
    press(state, (current) => current.presentation.setGroups(groupsByEntityType([a, b, c, lone]).map((group) => ({ ...group, collapsed: true }))));
    expect(rowTitles()).toEqual(['Title e1', 'Title e2', 'Title e3', 'Title e4']);
  });

  it('shows the mask as the server wrote it, with the chip', async () => {
    const secret = packNode('e9', first.type, [textProperty(firstKey, 'a••• b•••', true)]);
    await workspace(pack, [secret], []);
    open();
    const row = within(screen.getByRole('table')).getByRole('row', { name: /Title e9/ });
    expect(within(row).getByText('a••• b•••')).toBeTruthy();
    expect(within(row).getByText('masked')).toBeTruthy();
  });

  it('draws Inspect as a control that says it is not available yet', async () => {
    await workspace(pack, nodes, edges);
    open();
    const inspect = screen.getByRole('button', { name: 'Inspect Title e1, not available yet' });
    expect(inspect.getAttribute('aria-disabled')).toBe('true');
    expect(inspect.textContent).toBe('Inspect →');
  });

  it('asks the server nothing when it is opened, scrolled and closed', async () => {
    const { calls } = await workspace(pack, nodes, edges);
    const before = [...calls];
    open();
    fireEvent.scroll(screen.getByRole('tabpanel'), { target: { scrollTop: 200 } });
    fireEvent.click(screen.getByRole('tab', { name: 'Relationships 2' }));
    open();
    await act(async () => void (await Promise.resolve()));
    expect(calls).toEqual(before);
  });

  it('is closed again, on its first tab, when another source takes the place', async () => {
    const { state } = await workspace(pack, nodes, edges);
    open();
    press(state, (current) => current.presentation.setTableTab('relationships'));
    press(state, (current) => current.bindSource('b'));
    expect(state.presentation.view.getState().tableOpen).toBe(false);
    expect(state.presentation.view.getState().tableTab).toBe('entities');
  });
});
