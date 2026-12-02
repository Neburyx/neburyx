import { act, fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Count, GraphEdge, GraphNode, GraphProperty, ReadRefsResponse, SourceProfile } from '@neburyx/contracts';
import type { ApiResult } from '../api/client.js';
import type { ClientState } from '../state/client-state.js';
import { maskSwitchOf } from '../mask/mask-switch.js';
import { notReadNode } from '../draft/unmapped.js';
import { PACKS, packEdge, packNode, packOf, textProperty, type Pack } from './table-kit.js';
import { open, settle, tableWorkspace } from './table-workspace-kit.js';
import { drawnText } from '../test-utils.js';

const UNIT = 'u1';
const number = (key: string, value: number | string): GraphProperty => ({ key, value, dataClass: 'number', masked: false });
const masked = (key: string): GraphProperty => ({ key, value: '•••', dataClass: 'text', masked: true });

/** The pack with its first type listing an amount (labelled, with a unit), a status, a score and a secret marked as personal data, and its second listing the amount alone. */
function withProperties(pack: Pack): Pack {
  const entityTypes = pack.profile.entityTypes.map((type, at): SourceProfile['entityTypes'][number] => ({
    ...type,
    properties: [...type.properties, ...(at === 0 ? ['p-amount', 'p-status', 'p-score', 'p-secret'] : ['p-amount'])],
    propertyDisplay: { 'p-amount': { label: 'Amount', unit: UNIT } },
    filterKinds: { 'p-amount': 'number', 'p-score': 'number' },
    pii: at === 0 ? ['p-secret'] : [],
  }));
  return { ...pack, profile: { ...pack.profile, entityTypes } };
}

const tree = (): HTMLElement => screen.getByRole('treegrid');
const groupBy = (): HTMLElement => screen.getByRole('button', { name: /^Group by: / });
const menuChoices = (): string[] => {
  fireEvent.click(groupBy());
  const names = within(screen.getByRole('menu', { name: 'Group by' }))
    .getAllByRole('menuitemradio')
    .map((item) => `${item.querySelector('.table-group-option-name')?.textContent ?? ''}${item.querySelector('.table-group-option-unit')?.textContent ?? ''}${item.hasAttribute('data-key') ? ' [key]' : ''}`);
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
  return names;
};
const choose = (name: string): void => {
  fireEvent.click(groupBy());
  fireEvent.click(within(screen.getByRole('menu', { name: 'Group by' })).getByRole('menuitemradio', { name: new RegExp(`^${name}`) }));
};
/** Each group row as its name, count and summary lines. */
const groupTexts = (): string[][] =>
  within(tree())
    .getAllByRole('row')
    .filter((row) => row.dataset.group !== undefined)
    .map((row) => [`${row.querySelector('.table-group-name')?.textContent ?? ''} · ${row.querySelector('.table-group-count')?.textContent ?? ''}`, ...[...row.querySelectorAll('.table-group-line')].map((line) => line.textContent ?? '')]);
const groupStatus = (): string => document.querySelector('.table-group-status')?.textContent ?? '';
const columnsMenu = (): HTMLElement => {
  if (screen.queryByRole('dialog', { name: 'Columns' }) === null) fireEvent.click(screen.getByRole('button', { name: 'Table columns' }));
  return screen.getByRole('dialog', { name: 'Columns' });
};
const turn = (label: string): void => void fireEvent.click(within(columnsMenu()).getByRole('checkbox', { name: new RegExp(`^${label}`) }));

function reload(state: ClientState, nodes: readonly GraphNode[], edges: readonly GraphEdge[]): void {
  const { resultKeys } = state.investigation.getState();
  const [key] = resultKeys;
  if (key === undefined) throw new Error('nothing loaded');
  act(() => {
    state.putResult(key, { sourceId: 'a', nodes: [...nodes], edges: [...edges] });
    state.setLoaded(resultKeys, nodes.map((node) => node.ref), edges.map((edge) => edge.ref));
  });
}

describe.each(PACKS)('grouping by a property and the group rows’ summaries over the %s pack', (name) => {
  const pack = withProperties(packOf(name));
  const [first, second] = pack.types;
  const review = packNode('e1', first.type, [number('p-amount', 8740.2), textProperty('p-status', 'Review'), number('p-score', 72), textProperty('p-secret', 'x')]);
  const blank = packNode('e2', first.type, [number('p-amount', 3410), number('p-score', 5)]);
  const reviewToo = packNode('e3', first.type, [number('p-amount', '9007199254740993'), textProperty('p-status', 'Review')]);
  const other = packNode('e4', second.type, [number('p-amount', 0.1)]);
  const nodes = [review, blank, reviewToo, other];

  it('offers None, Type and every property the loaded types list, shown or not, by label and unit or by key', async () => {
    await tableWorkspace(pack, nodes, []);
    open();
    const keys = [...new Set([...first.keys, 'p-amount', 'p-status', 'p-score', 'p-secret', ...second.keys])];
    expect(menuChoices()).toEqual(['None', 'Type', ...keys.map((key) => (key === 'p-amount' ? `Amount (${UNIT})` : `${key} [key]`))]);
  });

  it('groups by a property: named groups in the order of their first row, then empty and not mapped, each with its count', async () => {
    await tableWorkspace(pack, nodes, []);
    open();
    choose('p-status');
    expect(drawnText(groupBy())).toBe('Group by: p-status[triangle-down]');
    expect(groupTexts().map(([head]) => head)).toEqual(['Review · 2 loaded rows', 'empty · 1 loaded row', 'not mapped · 1 loaded row']);
    expect(within(tree()).getAllByRole('row').filter((row) => row.querySelector('.table-group-name')?.hasAttribute('data-blank')).length).toBe(2);
    expect(groupStatus()).toBe('Grouped by p-status, 3 groups.');
  });

  // a saved item not read again is a placeholder whose cells say "not mapped", so its row joins that group; the "unavailable" group's place is the engine's test
  it('puts a row in the group its cell names: a saved item not read again with the rows not mapped', async () => {
    await tableWorkspace(pack, [...nodes, notReadNode('a', { t: first.type, id: 'e9' })], []);
    open();
    choose('p-status');
    expect(groupTexts().map(([head]) => head)).toEqual(['Review · 2 loaded rows', 'empty · 1 loaded row', 'not mapped · 2 loaded rows']);
  });

  it('writes a line for each shown numeric column mapped for a row of the group: exact sums with the unit, the count without one, words for the rest, folded or not', async () => {
    await tableWorkspace(pack, nodes, []);
    open();
    turn('Amount');
    turn('p-score');
    choose('p-status');
    fireEvent.click(within(tree()).getAllByRole('row').find((row) => row.querySelector('.table-group-name')?.textContent === 'empty') ?? tree());
    expect(groupTexts()).toEqual([
      ['Review · 2 loaded rows', `Amount (${UNIT}): sum 9,007,199,254,749,733.2 · min 8,740.2 · max 9,007,199,254,740,993 · 2 of 2 rows have a value`, 'p-score: 1 of 2 rows has a value · 1 empty'],
      ['empty · 1 loaded row', `Amount (${UNIT}): sum 3,410 · min 3,410 · max 3,410 · 1 of 1 row has a value`, 'p-score: 1 of 1 row has a value'],
      ['not mapped · 1 loaded row', `Amount (${UNIT}): sum 0.1 · min 0.1 · max 0.1 · 1 of 1 row has a value`],
    ]);
    choose('Type');
    expect(groupTexts()[1]).toEqual([`${second.label} · 1 loaded row`, `Amount (${UNIT}): sum 0.1 · min 0.1 · max 0.1 · 1 of 1 row has a value`]);
  });

  it('names a number group as its cells write it: with separators for an amount, as written for a number without a unit', async () => {
    const big = [packNode('e8', first.type, [number('p-amount', 1234567.5), number('p-score', 1234567)])];
    await tableWorkspace(pack, big, []);
    open();
    choose('p-score');
    expect(groupTexts().map(([head]) => head)).toEqual(['1234567 · 1 loaded row']);
    choose('Amount');
    expect(groupTexts().map(([head]) => head)).toEqual(['1,234,567.5 · 1 loaded row']);
  });

  it('says a group has no value to sum, and that no row of it maps the first column when none maps any', async () => {
    const none = packNode('e5', first.type, [textProperty('p-status', 'Open')]);
    await tableWorkspace(pack, [none, packNode('e6', second.type)], []);
    open();
    turn('p-score');
    turn('Amount');
    choose('Type');
    expect(groupTexts()).toEqual([
      [`${first.label} · 1 loaded row`, `Amount (${UNIT}): no value to sum · 0 of 1 row has one · 1 empty`, 'p-score: 0 of 1 row has a value · 1 empty'],
      [`${second.label} · 1 loaded row`, `Amount (${UNIT}): no value to sum · 0 of 1 row has one · 1 empty`],
    ]);
    turn('Amount');
    expect(groupTexts()[1]).toEqual([`${second.label} · 1 loaded row`, 'p-score: not mapped for these rows']);
  });

  it('(failure path) neither offers nor summarises a property with a masked value in a listed row, and drops a grouping on it when one arrives, saying why', async () => {
    const { state } = await tableWorkspace(pack, nodes, []);
    open();
    turn('p-score');
    choose('p-score');
    const hidden = packNode('e7', first.type, [masked('p-score')]);
    reload(state, [...nodes, hidden], []);
    await settle();
    expect(drawnText(groupBy())).toBe('Group by: None[triangle-down]');
    expect(groupStatus()).toBe('Grouping by p-score removed: its values are masked.');
    expect(menuChoices()).not.toContain('p-score [key]');
    choose('Type');
    expect(groupTexts().flat().some((line) => line.startsWith('p-score'))).toBe(false);
  });

  it('(failure path) drops a grouping on personal data as soon as the mask turns on, said in the note bar, and does not offer it while the mask is on', async () => {
    const answers: ((result: ApiResult<ReadRefsResponse>) => void)[] = [];
    const { state, client } = await tableWorkspace(pack, nodes, [], { readRefs: () => new Promise((resolve) => answers.push(resolve)) });
    open();
    choose('p-secret');
    await act(async () => maskSwitchOf(state, client).turn(true));
    expect(state.presentation.view.getState().tableGrouping.entities).toBeUndefined();
    expect(document.querySelector('.table-drawer')?.textContent).toContain('Masking is on, so the grouping by p-secret was cleared.');
    await act(async () => answers.at(-1)?.({ ok: true, value: { nodes: [...nodes], edges: [], missing: { entities: [], edges: [] } } }));
    await settle();
    expect(menuChoices()).not.toContain('p-secret [key]');
  });

  it('drops a grouping once no loaded type lists its property, saying why; a grouping by type stays', async () => {
    const { state } = await tableWorkspace(pack, nodes, []);
    open();
    choose('p-status');
    reload(state, [other], []);
    await settle();
    expect(state.presentation.view.getState().tableGrouping.entities).toBeUndefined();
    expect(groupStatus()).toBe('Grouping by p-status removed: no loaded item has the property.');
    choose('Type');
    reload(state, [review], []);
    await settle();
    expect(drawnText(groupBy())).toBe('Group by: Type[triangle-down]');
  });
});

function aggregate(id: string, from: GraphNode, to: GraphNode, count: Count): GraphEdge {
  return { ...packEdge(id, from, to), ref: { sourceId: 'a', aggregate: { type: 'link-a', from: from.ref, to: to.ref } }, memberCount: count };
}

describe.each(PACKS)('grouping the Relationships tab over the %s pack', (name) => {
  const pack = packOf(name);
  const [first, second] = pack.types;
  const one = packNode('e1', first.type);
  const two = packNode('e2', second.type);

  it('groups by Relationship, an aggregate by its relationship type', async () => {
    await tableWorkspace(pack, [one, two], [packEdge('r1', one, two, undefined, 'link-a'), packEdge('r2', two, one, undefined, 'link-b'), aggregate('r3', one, two, { value: 4, quality: 'exact', scope: 'members' })]);
    open();
    fireEvent.click(screen.getByRole('tab', { name: /^Relationships/ }));
    expect(menuChoices().slice(0, 2)).toEqual(['None', 'Relationship']);
    choose('Relationship');
    expect(groupTexts().map(([head]) => head)).toEqual(['link-a · 2 loaded rows', 'link-b · 1 loaded row']);
  });
});
