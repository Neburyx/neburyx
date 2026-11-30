import { act, fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Count, GraphEdge, GraphNode, GraphProperty, SourceProfile } from '@neburyx/contracts';
import type { ApiResult } from '../api/client.js';
import type { ReadRefsResponse } from '@neburyx/contracts';
import { maskSwitchOf } from '../mask/mask-switch.js';
import { aggregateOriginText as aggregateOrigin } from '@neburyx/contracts';
import { PACKS, packEdge, packNode, packOf, textProperty, type Pack } from './table-kit.js';
import { open, rowTitles, tableWorkspace } from './table-workspace-kit.js';

// a heading also holds its column's filter funnel, named "Filter …"
const SORT_BUTTON = { name: (name: string) => !name.startsWith('Filter ') };

const grid = (): HTMLElement => screen.getByRole('grid');
const heading = (name: string): HTMLElement => within(grid()).getByRole('columnheader', { name: new RegExp(`^${name.replace(/[()]/g, '\\$&')}`) });
const press = (name: string): void => void fireEvent.keyDown(heading(name), { key: 'Enter' });
const status = (): string => document.querySelector('.table-sort-status')?.textContent ?? '';
const columnTexts = (name: string): string[] => {
  const at = within(grid()).getAllByRole('columnheader').indexOf(heading(name));
  return within(grid())
    .getAllByRole('row')
    .slice(1)
    .map((row) => row.querySelector(`[data-column="${at}"]`)?.textContent ?? '');
};
const tab = (name: RegExp): void => void fireEvent.click(screen.getByRole('tab', { name }));
const columnsMenu = (): HTMLElement => {
  if (screen.queryByRole('dialog', { name: 'Columns' }) === null) fireEvent.click(screen.getByRole('button', { name: 'Table columns' }));
  return screen.getByRole('dialog', { name: 'Columns' });
};
const turn = (label: string): void => void fireEvent.click(within(columnsMenu()).getByRole('checkbox', { name: label }));
const number = (key: string, value: number | string): GraphProperty => ({ key, value, dataClass: 'number', masked: false });

/** The pack's profile with the first type listing `extra` after its keys, `personal` marked as personal data, and the second listing `only`. */
function withProperties(pack: Pack, extra: readonly string[], personal: readonly string[], only: readonly string[] = []): Pack {
  const entityTypes = pack.profile.entityTypes.map((type, at): SourceProfile['entityTypes'][number] => ({ ...type, properties: [...type.properties, ...(at === 0 ? extra : only)], pii: at === 0 ? [...personal] : [] }));
  return { ...pack, profile: { ...pack.profile, entityTypes } };
}

function aggregate(id: string, from: GraphNode, to: GraphNode, count: Count): GraphEdge {
  return { ...packEdge(id, from, to), ref: { sourceId: 'a', aggregate: { type: 'link-a', from: from.ref, to: to.ref } }, memberCount: count };
}

describe.each(PACKS)('sorting every column over the %s pack', (name) => {
  const base = packOf(name);
  const [first, second] = base.types;
  const [key1 = '', key2 = ''] = first.keys;
  const pack = withProperties(base, ['p-amount', 'p-secret'], ['p-secret'], ['p-other']);
  const ten = packNode('e10', first.type, [textProperty(key1, 'AC-10'), textProperty(key2, 'x'), number('p-amount', '9007199254740993'), textProperty('p-secret', 'Holder')]);
  const two = packNode('e2', first.type, [textProperty(key1, 'AC-2'), textProperty(key2, 'y'), number('p-amount', 120)]);
  const three = packNode('e3', first.type, [textProperty(key2, 'z'), number('p-amount', 7)]);
  const other = packNode('e4', second.type, [textProperty('p-other', 'v')]);
  const nodes = [ten, two, three, other];

  it('sorts Key property by its values in turn, number-aware, a part with no value after the values both ways', async () => {
    await tableWorkspace(pack, nodes, []);
    open();
    press('Key property');
    expect(rowTitles().slice(0, 3)).toEqual(['Title e2', 'Title e10', 'Title e3']);
    press('Key property');
    expect(rowTitles().slice(0, 3)).toEqual(['Title e10', 'Title e2', 'Title e3']);
  });

  it('sorts a number property by value, exactly past the safe range, and Source and Neighbors (loaded) as well', async () => {
    await tableWorkspace(pack, nodes, [packEdge('r1', two, ten), packEdge('r2', two, three)]);
    open();
    turn('p-amount');
    turn('Source');
    turn('Neighbors (loaded)');
    press('p-amount');
    expect(rowTitles()).toEqual(['Title e3', 'Title e2', 'Title e10', 'Title e4']);
    press('Neighbors');
    expect(columnTexts('Neighbors (loaded)')).toEqual(['0', '1', '1', '2']);
    press('Source');
    expect(heading('Source').getAttribute('aria-sort')).toBe('ascending');
    expect(heading('Neighbors (loaded)').getAttribute('aria-sort')).toBeNull();
  });

  it('sorts every column of the Relationships tab, the ends by their titles', async () => {
    await tableWorkspace(pack, nodes, [packEdge('r1', two, ten, '2026-10-02T00:00:00Z'), packEdge('r2', ten, three, '2026-10-01T00:00:00Z'), packEdge('r3', three, two, undefined, 'link-b')]);
    open();
    tab(/^Relationships/);
    turn('Source');
    for (const column of ['Relationship', 'From', 'To', 'Origin', 'Last observed', 'Source']) {
      press(column);
      expect(heading(column).getAttribute('aria-sort')).toBe('ascending');
    }
    press('From');
    expect(columnTexts('From')).toEqual(['Title e2', 'Title e3', 'Title e10']);
    press('Last observed');
    expect(columnTexts('From')).toEqual(['Title e10', 'Title e2', 'Title e3']);
    press('Last observed');
    expect(columnTexts('From')).toEqual(['Title e2', 'Title e10', 'Title e3']);
  });

  it('orders Origin by its words, never by an aggregate\'s count', async () => {
    const nine = { value: 9, quality: 'exact', scope: 'members' } as const;
    const twelve = { value: 12, quality: 'exact', scope: 'members' } as const;
    await tableWorkspace(pack, nodes, [aggregate('g1', ten, two, nine), aggregate('g2', two, three, twelve)]);
    open();
    tab(/^Relationships/);
    press('Origin');
    // read as numbers 9 would come first; read as words "12" does
    expect(columnTexts('Origin')).toEqual([aggregateOrigin(twelve), aggregateOrigin(nine)]);
  });

  it('offers no sort on a column with a masked value, nor on personal data while the mask is on, and says so in the heading', async () => {
    const masked = packNode('e5', first.type, [{ key: key1, value: '•••', dataClass: 'text', masked: true }]);
    const answers: ((answer: ApiResult<ReadRefsResponse>) => void)[] = [];
    const { state, client } = await tableWorkspace(pack, [...nodes, masked], [], { readRefs: () => new Promise((resolve) => answers.push(resolve)) });
    open();
    expect(within(heading('Key property')).queryByRole('button', SORT_BUTTON)).toBeNull();
    expect(heading('Key property').textContent).toContain('masked');
    press('Key property');
    expect(heading('Key property').getAttribute('aria-sort')).toBeNull();
    turn('p-secret');
    expect(within(heading('p-secret')).queryByRole('button', SORT_BUTTON)).not.toBeNull();
    await act(async () => maskSwitchOf(state, client).turn(true));
    // the graph read again under the mask holds the value of the personal property without a mask, as a policy may leave it
    await act(async () => answers.at(-1)?.({ ok: true, value: { nodes: [...nodes, masked], edges: [], missing: { entities: [], edges: [] } } }));
    expect(within(heading('p-secret')).queryByRole('button', SORT_BUTTON)).toBeNull();
    expect(heading('p-secret').textContent).toBe('p-secretmasked');
  });

  it('drops a sort whose column holds personal data as soon as the mask turns on, before the graph is read again, says why, and keeps the scroll and the focus', async () => {
    const { state } = await tableWorkspace(pack, nodes, []);
    open();
    turn('p-secret');
    press('p-secret');
    const body = document.querySelector<HTMLElement>('.table-body');
    if (body === null) throw new Error('no table body');
    body.scrollTop = 30;
    heading('Type').focus();
    act(() => state.setMask(true));
    expect(state.presentation.view.getState().tableSort.entities).toBeUndefined();
    expect(status()).toBe('Sort by p-secret removed: its values are masked.');
    expect(body.scrollTop).toBe(30);
    expect(document.activeElement).toBe(heading('Type'));
  });

  it('drops a sort whose column is turned off, and a column turned on again finds none', async () => {
    await tableWorkspace(pack, nodes, []);
    open();
    turn('Source');
    press('Source');
    turn('Source');
    expect(status()).toBe('Sort by Source removed: the column was turned off.');
    turn('Source');
    expect(heading('Source').getAttribute('aria-sort')).toBeNull();
  });

  it('drops a sort whose property column leaves with the last type that lists it, also with the drawer closed', async () => {
    const { state } = await tableWorkspace(pack, nodes, []);
    open();
    turn('p-other');
    press('p-other');
    fireEvent.click(screen.getByRole('button', { name: 'Close table' }));
    const { resultKeys } = state.investigation.getState();
    act(() => state.setLoaded(resultKeys, [ten, two, three].map((node) => node.ref), []));
    expect(state.presentation.view.getState().tableSort.entities).toBeUndefined();
    expect(status()).toBe('Sort by p-other removed: no loaded item has the column.');
  });

  it('sorts a key value the cell writes as "unavailable" with those, after the values both ways', async () => {
    const missing = packNode('e6', first.type, [{ key: key1, value: null, dataClass: 'text', masked: false }, textProperty(key2, 'w')]);
    await tableWorkspace(pack, [missing, ten, two], []);
    open();
    press('Key property');
    expect(rowTitles()).toEqual(['Title e2', 'Title e10', 'Title e6']);
    press('Key property');
    expect(rowTitles()).toEqual(['Title e10', 'Title e2', 'Title e6']);
  });

  it('holds a property sort while the source profile is not read, as no property column is known then', async () => {
    const { state } = await tableWorkspace(pack, nodes, [], { getProfile: () => new Promise(() => undefined) });
    open();
    act(() => state.presentation.setTableSort('entities', { column: 'property:p-amount', direction: 'ascending', name: 'p-amount' }));
    expect(state.presentation.view.getState().tableSort.entities?.column).toBe('property:p-amount');
    expect(status()).toBe('');
  });

  it('holds a relationship sort while the graph is read again under the mask, even on a key an entity marks as personal data', async () => {
    const answers: ((answer: ApiResult<ReadRefsResponse>) => void)[] = [];
    const { state, client } = await tableWorkspace(pack, nodes, [{ ...packEdge('r1', ten, two), properties: [textProperty('p-secret', 'x')] }], { readRefs: () => new Promise((resolve) => answers.push(resolve)) });
    open();
    await act(async () => maskSwitchOf(state, client).turn(true));
    expect(state.rereading.getState()).toBe(true);
    act(() => state.presentation.setTableSort('relationships', { column: 'property:p-secret', direction: 'ascending', name: 'p-secret' }));
    expect(state.presentation.view.getState().tableSort.relationships?.column).toBe('property:p-secret');
  });
});
