import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { SourceProfile } from '@neburyx/contracts';
import { groupsByEntityType } from '../groups/group-model.js';
import { elementKey } from '../state/keys.js';
import { createClientState, type ClientState } from '../state/client-state.js';
import { createPresentationStore } from '../state/presentation-state.js';
import { key, ref, result } from '../state/test-data.js';
import { PACKS, packEdge, packNode, packOf, textProperty } from './table-kit.js';
import { drawer, open, press, rowTitles, tabNames, tableWorkspace as workspace, toggle } from './table-workspace-kit.js';
import { drawnText } from '../test-utils.js';

/** An open investigation `id` of source `a` with one entity, as the open flow hands it to the client state. */
const read = (id: string) => {
  const readKey = { ...key('a', `open:${id}`), mask: false };
  const record = { title: id, caseRef: null, status: 'open' as const, readOnly: false, sourceState: 'available' as const, startingEntity: null, version: 1, save: { kind: 'unsaved' as const } };
  return { loaded: { id, sourceId: 'a', record, resultKeys: [readKey], nodeRefs: [ref('a', 'type-a', id)], edgeRefs: [] }, results: [{ key: readKey, result: result('a', [id]) }] };
};

describe('the table state', () => {
  it('is no part of what a view saves', () => {
    const store = createPresentationStore({ isNode: () => true, isElement: () => true });
    const unopened = store.snapshot();
    store.setTableOpen(true);
    store.setTableTab('relationships');
    expect(store.snapshot()).toEqual(unopened);
    expect(Object.keys(unopened).filter((name) => name.startsWith('table'))).toEqual([]);
  });

  it.each(['resume', 'show'] as const)('is closed, on its first tab, when an investigation set aside comes back by %s', (way) => {
    const state = createClientState();
    const [first, second] = [read('n1'), read('n2')];
    state.show(first.loaded, first.results);
    state.show(second.loaded, second.results);
    state.presentation.setTableOpen(true);
    state.presentation.setTableTab('relationships');
    if (way === 'resume') expect(state.resume('n1', false)).toBe('resumed');
    else expect(state.show(first.loaded, first.results)).toBe('resumed');
    expect(state.presentation.view.getState()).toMatchObject({ tableOpen: false, tableTab: 'entities' });
  });

  it('stays open, on its first tab, when it was opened on an empty workspace and an investigation arrives', () => {
    const state = createClientState();
    const first = read('n1');
    state.presentation.setTableOpen(true);
    state.presentation.setTableTab('relationships');
    expect(state.show(first.loaded, first.results)).toBe('fresh');
    expect(state.presentation.view.getState()).toMatchObject({ tableOpen: true, tableTab: 'entities' });
  });

  it('is closed when an investigation arrives over a graph loaded with no investigation, as a pattern loads one', () => {
    const state = createClientState();
    const first = read('n1');
    state.bindSource('a');
    state.putResult(key('a', 'pattern'), result('a', ['p1']));
    state.setLoaded([key('a', 'pattern')], [ref('a', 'type-a', 'p1')], []);
    state.presentation.setTableOpen(true);
    expect(state.show(first.loaded, first.results)).toBe('fresh');
    expect(state.presentation.view.getState().tableOpen).toBe(false);
  });

  it('is closed when another investigation arrives fresh over one on screen', () => {
    const state = createClientState();
    const [first, second] = [read('n1'), read('n2')];
    state.show(first.loaded, first.results);
    state.presentation.setTableOpen(true);
    expect(state.show(second.loaded, second.results)).toBe('fresh');
    expect(state.presentation.view.getState().tableOpen).toBe(false);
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
    expect(drawnText(toggle())).toBe('Table · 4[triangle-up]');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    open();
    expect(drawnText(toggle())).toBe('Table · 4[triangle-down]');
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
    const row = within(screen.getByRole('grid')).getByRole('row', { name: /Title e1/ });
    expect(within(row).getByText(first.label)).toBeTruthy();
    expect(within(row).getByText('one')).toBeTruthy();
    expect(within(row).getByText('2 Jan 2026, 03:04:05')).toBeTruthy();
    expect(within(screen.getByRole('grid')).getByRole('row', { name: /Title e4/ }).textContent).toContain('—');
  });

  it('follows the entity type filter, hiding and neighborhood focus, one at a time and together, with the numbers', async () => {
    const { state } = await workspace(pack, nodes, edges);
    open();
    press(state, (current) => current.setEntityTypeOff(second.type, true));
    expect(rowTitles()).toEqual(['Title e1', 'Title e2']);
    expect(tabNames()).toEqual(['Entities 2', 'Relationships 1']);
    expect(drawnText(toggle())).toBe('Table · 2[triangle-down]');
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

  describe('under a time window and a property condition', () => {
    const profile: SourceProfile = {
      ...pack.profile,
      entityTypes: pack.profile.entityTypes.map((entry) => (entry.type === first.type ? { ...entry, filterable: [firstKey], filterKinds: { [firstKey]: 'unknown' as const } } : entry)),
      relationshipTypes: pack.profile.relationshipTypes.map((row) => ({ ...row, from: first.type, to: second.type, observedAt: 'seen_at' })),
    };
    const early = packNode('e1', first.type, [textProperty(firstKey, 'one')]);
    const late = packNode('e2', first.type, [textProperty(firstKey, 'two')]);
    const hub = packNode('e3', second.type);
    const dated = [packEdge('r1', early, hub, '2026-01-10T00:00:00Z'), packEdge('r2', late, hub, '2026-02-10T00:00:00Z')];
    const february = { from: '2026-02-01', to: '2026-02-28' };
    const identity = { on: 'entity', type: first.type, property: firstKey } as const;
    const onlyOne = (state: ClientState): void => state.setPropertyCondition(identity, { ...identity, kind: 'text', op: 'in', values: ['one'] });
    const shown = async () => {
      const kit = await workspace({ ...pack, profile }, [early, late, hub, lone], dated);
      open();
      return kit.state;
    };
    const expectRows = (entities: string[], relationships: number): void => {
      expect(rowTitles()).toEqual(entities);
      expect(tabNames()).toEqual([`Entities ${entities.length}`, `Relationships ${relationships}`]);
      expect(drawnText(toggle())).toBe(`Table · ${entities.length}[triangle-down]`);
    };

    it('leaves out what is outside the window, and brings it back', async () => {
      const state = await shown();
      expectRows(['Title e1', 'Title e2', 'Title e3', 'Title e4'], 2);
      press(state, (current) => current.setTimeWindow(february));
      expectRows(['Title e2', 'Title e3', 'Title e4'], 1);
      press(state, (current) => current.setTimeWindow(undefined));
      expectRows(['Title e1', 'Title e2', 'Title e3', 'Title e4'], 2);
    });

    it('leaves out what the property condition does not match, alone and with the window', async () => {
      const state = await shown();
      press(state, onlyOne);
      expectRows(['Title e1', 'Title e3', 'Title e4'], 1);
      press(state, (current) => current.setTimeWindow(february));
      expectRows(['Title e3', 'Title e4'], 0);
      press(state, (current) => current.setPropertyCondition(identity, undefined));
      expectRows(['Title e2', 'Title e3', 'Title e4'], 1);
    });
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
    const row = within(screen.getByRole('grid')).getByRole('row', { name: /Title e9/ });
    expect(within(row).getByText('a••• b•••')).toBeTruthy();
    expect(within(row).getByText('masked')).toBeTruthy();
  });

  it('draws Inspect as a control named for its row', async () => {
    await workspace(pack, nodes, edges);
    open();
    const inspect = screen.getByRole('button', { name: 'Inspect Title e1' });
    expect(inspect.hasAttribute('aria-disabled')).toBe(false);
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
