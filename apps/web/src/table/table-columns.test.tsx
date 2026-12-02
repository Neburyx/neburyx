import { act, fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ApiResult } from '../api/client.js';
import type { GraphEdge, ReadRefsResponse, SourceProfile } from '@neburyx/contracts';
import { maskSwitchOf } from '../mask/mask-switch.js';
import { elementKey } from '../state/keys.js';
import { source, drawnText } from '../test-utils.js';
import { PACKS, packEdge, packNode, packOf, textProperty, type Pack } from './table-kit.js';
import { open, tableWorkspace } from './table-workspace-kit.js';

const tool = (): HTMLElement => screen.getByRole('button', { name: 'Table columns' });
const menu = (): HTMLElement => screen.getByRole('dialog', { name: 'Columns' });
const box = (name: string): HTMLElement => within(menu()).getByRole('checkbox', { name });
const headings = (): string[] => within(screen.getByRole('grid')).getAllByRole('columnheader').map((cell) => cell.textContent ?? '');
const column = (heading: string): string[] => {
  const at = headings().indexOf(heading);
  return within(screen.getByRole('grid'))
    .getAllByRole('row')
    .slice(1)
    .map((row) => row.querySelector(`[data-column="${at}"]`)?.textContent ?? '');
};
const cellOf = (heading: string, row: number): Element | null => within(screen.getByRole('grid')).getAllByRole('row')[row + 1]?.querySelector(`[data-column="${headings().indexOf(heading)}"]`) ?? null;
const openMenu = (): void => {
  open();
  fireEvent.click(tool());
};

function derived(id: string, from: ReturnType<typeof packNode>, to: ReturnType<typeof packNode>): GraphEdge {
  return { ...packEdge(id, from, to), semantics: 'derived', derivation: { ruleId: 'rule-1', ruleVersion: 1, supportingEdgeRefs: [] } };
}

/** The pack's profile with each type listing `extra` properties after its key properties, and the first of them given a label and a unit. */
function withProperties(pack: Pack, extra: readonly string[], kinds: Readonly<Record<string, 'number'>> = {}): Pack {
  const [shown = ''] = extra;
  const entityTypes = pack.profile.entityTypes.map((type, at) => ({ ...type, properties: [...type.properties, ...(at === 0 ? extra : extra.slice(1))], pii: at === 0 ? [...extra.slice(-1)] : [], propertyDisplay: { [shown]: { label: shown, unit: 'u1' } }, filterKinds: kinds }));
  const profile: SourceProfile = { ...pack.profile, entityTypes };
  return { ...pack, profile };
}

describe.each(PACKS)('the Source and Neighbors (loaded) columns over the %s pack', (name) => {
  const pack = packOf(name);
  const [first, second] = pack.types;
  const a = packNode('e1', first.type);
  const b = packNode('e2', first.type);
  const c = packNode('e3', second.type);
  const d = packNode('e4', second.type);
  const lone = packNode('e5', second.type);
  const edges = [packEdge('r1', a, b), packEdge('r2', b, a), packEdge('r3', a, c), derived('d1', a, d)];

  it('are listed unchecked, Neighbors on the Entities tab only, and show the source and the loaded neighbours, right-aligned', async () => {
    await tableWorkspace(pack, [a, b, c, d, lone], edges);
    openMenu();
    expect((box('Source') as HTMLInputElement).checked).toBe(false);
    expect((box('Neighbors (loaded)') as HTMLInputElement).checked).toBe(false);
    fireEvent.click(box('Source'));
    fireEvent.click(box('Neighbors (loaded)'));
    expect(headings().slice(-3)).toEqual(['Source', 'Neighbors (loaded)', '']);
    expect(new Set(column('Source'))).toEqual(new Set([source('a').alias]));
    expect(column('Neighbors (loaded)')).toEqual(['2', '1', '1', '0', '0']);
    expect(cellOf('Neighbors (loaded)', 0)?.classList.contains('table-cell-number')).toBe(true);
    expect(column('Last observed (UTC)')).toEqual(['—', '—', '—', '—', '—']);
    fireEvent.click(screen.getByRole('tab', { name: /^Relationships/ }));
    expect(within(menu()).queryByRole('checkbox', { name: 'Neighbors (loaded)' })).toBeNull();
    expect((box('Source') as HTMLInputElement).checked).toBe(false);
  });

  it('show the bound source by its ID until the sources are read, never a blank cell', async () => {
    const { state } = await tableWorkspace(pack, [a, b], [], { getSources: () => new Promise(() => undefined) });
    openMenu();
    fireEvent.click(box('Source'));
    const bound = state.investigation.getState().sourceId;
    expect(bound).not.toBeNull();
    expect(column('Source')).toEqual([bound, bound]);
  });

  it('count hidden neighbours too, so hiding one on the canvas leaves the count as it was', async () => {
    const { state } = await tableWorkspace(pack, [a, b, c], [packEdge('r1', a, b), packEdge('r3', a, c)]);
    openMenu();
    fireEvent.click(box('Neighbors (loaded)'));
    expect(column('Neighbors (loaded)')[0]).toBe('2');
    act(() => state.hide([elementKey(c.ref)]));
    expect(column('Neighbors (loaded)')[0]).toBe('2');
  });

  it('mark the Last observed heading of the Entities tab with the info icon and show its tip on hover and on focus, named in the heading', async () => {
    await tableWorkspace(pack, [a, b], [packEdge('r1', a, b, '2026-01-02T03:04:05Z')]);
    open();
    const heading = within(screen.getByRole('grid')).getByRole('columnheader', { name: 'Last observed (UTC), from loaded relationships' });
    expect(drawnText(heading)).toBe('Last observed (UTC)[info]');
    fireEvent.mouseEnter(heading);
    expect(screen.getByRole('tooltip').textContent).toBe('From loaded relationships: the latest observed time among this entity’s loaded relationships.');
    fireEvent.mouseLeave(heading);
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.focus(heading);
    expect(heading.getAttribute('aria-describedby')).toBe(screen.getByRole('tooltip').id);
    fireEvent.blur(heading);
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.focus(heading);
    fireEvent.scroll(document.querySelector('.table-body') ?? document);
    expect(screen.getByRole('tooltip').textContent).toBe('From loaded relationships: the latest observed time among this entity’s loaded relationships.');
    fireEvent.click(screen.getByRole('tab', { name: /^Relationships/ }));
    expect(headings()).toContain('Last observed (UTC)');
  });
});

describe.each(PACKS)('the configured property columns over the %s pack', (name) => {
  const base = packOf(name);
  const [first, second] = base.types;
  const [firstKey = ''] = first.keys;
  const pack = withProperties(base, ['p-shown', 'p-count', 'p-secret'], { 'p-count': 'number' });
  const a = packNode('e1', first.type, [textProperty(firstKey, 'x'), textProperty('p-shown', 'alpha'), { key: 'p-count', value: 42, dataClass: 'number', masked: false }, textProperty('p-secret', 'Holder One')]);
  const b = packNode('e2', second.type, [{ key: 'p-count', dataClass: 'unknown', masked: false }]);

  it('opens each tab with its built-in columns only, and Source, Neighbors and every property off', async () => {
    await tableWorkspace(pack, [a, b], [packEdge('r1', a, b)]);
    open();
    expect(headings()).toEqual(['Entity', 'Type', 'Key property', 'Last observed (UTC)', '']);
    fireEvent.click(tool());
    const offOnEntities = within(menu()).getAllByRole('checkbox').filter((entry) => !(entry as HTMLInputElement).checked);
    expect(offOnEntities.map((entry) => entry.closest('label')?.textContent)).toEqual(['Source', 'Neighbors (loaded)', ...within(within(menu()).getByRole('list', { name: 'CONFIGURED PROPERTIES · neburyx.yaml' })).getAllByRole('checkbox').map((entry) => entry.closest('label')?.textContent)]);
    fireEvent.click(screen.getByRole('tab', { name: /^Relationships/ }));
    expect(headings()).toEqual(['Relationship', 'From', 'To', 'Origin', 'Last observed (UTC)', '']);
    expect(within(menu()).getAllByRole('checkbox').filter((entry) => !(entry as HTMLInputElement).checked).map((entry) => entry.closest('label')?.textContent)).toEqual(['Source']);
  });

  it('lists the mapped properties of the loaded types under the caption, named from the profile with the unit, with the note at the foot', async () => {
    await tableWorkspace(pack, [a, b], []);
    openMenu();
    const list = within(menu()).getByRole('list', { name: 'CONFIGURED PROPERTIES · neburyx.yaml' });
    const listed = [...first.keys, 'p-shown (u1)', 'p-count', 'p-secret', ...second.keys];
    expect(within(list).getAllByRole('checkbox').map((entry) => entry.closest('label')?.textContent)).toEqual(listed.filter((key, at) => listed.indexOf(key) === at));
    expect(within(menu()).getByText('Only properties marked in neburyx.yaml are listed.')).toBeTruthy();
  });

  it('adds a checked property after the built-in columns with the value, "empty", "not mapped", a right-aligned number and the mask', async () => {
    const answers: ((answer: ApiResult<ReadRefsResponse>) => void)[] = [];
    const { state, client } = await tableWorkspace(pack, [a, b], [], { readRefs: () => new Promise((resolve) => answers.push(resolve)) });
    openMenu();
    fireEvent.click(box('p-shown, p-shown, u1'));
    fireEvent.click(box('p-count'));
    fireEvent.click(box('p-secret'));
    expect(headings().slice(-4)).toEqual(['p-shown (u1)', 'p-count', 'p-secret', '']);
    expect(column('p-shown (u1)')).toEqual(['alpha', 'not mapped']);
    expect(column('p-count')).toEqual(['42', 'empty']);
    expect(cellOf('p-count', 0)?.classList.contains('table-cell-number')).toBe(true);
    expect(cellOf('p-shown (u1)', 0)?.classList.contains('table-cell-number')).toBe(false);
    await act(async () => maskSwitchOf(state, client).turn(true));
    const masked = { ...a, properties: a.properties.map((property) => (property.key === 'p-secret' ? { ...property, value: 'H••• O••', masked: true } : property)) };
    await act(async () => answers.at(-1)?.({ ok: true, value: { nodes: [masked, b], edges: [], missing: { entities: [], edges: [] } } }));
    // the column of a masked value offers no sort and says so in its heading
    expect(headings().slice(-2)).toEqual(['p-secretmasked', '']);
    expect(column('p-secretmasked')).toEqual(['H••• O••masked', 'empty']);
    expect(document.body.textContent).not.toContain('Holder One');
    await act(async () => maskSwitchOf(state, client).turn(false));
    await act(async () => answers.at(-1)?.({ ok: true, value: { nodes: [a, b], edges: [], missing: { entities: [], edges: [] } } }));
    expect(column('p-secret')).toEqual(['Holder One', 'empty']);
  });

  it('offers nothing for an unmapped item and says no property is mapped', async () => {
    const unmapped = { ...packNode('u1', 'other-type'), qualityFlags: ['unmapped'] };
    await tableWorkspace(pack, [unmapped], []);
    openMenu();
    expect(within(menu()).queryByRole('list', { name: 'CONFIGURED PROPERTIES · neburyx.yaml' })).toBeNull();
    expect(within(menu()).getByText('No properties are mapped for these types.')).toBeTruthy();
  });
});

describe('property columns past the drawer width', () => {
  const pack = withProperties(packOf('banking-fraud'), ['p-one', 'p-two', 'p-three']);
  const [first] = pack.types;

  it('scroll the table sideways with the first column fixed and Inspect pinned at its own width', async () => {
    const width = (element: Element, wide: number, narrow: number): number => (element.classList.contains('table-body') ? (element.querySelector('[data-heading="9"]') === null ? narrow : wide) : 0);
    const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollWidth');
    const client = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', { configurable: true, get(this: HTMLElement) { return width(this, 1800, 1000); } });
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get(this: HTMLElement) { return this.classList.contains('table-body') ? 1000 : 0; } });
    try {
      await tableWorkspace(pack, [packNode('e1', first.type)], []);
      openMenu();
      for (const name of ['Source', 'Neighbors (loaded)', 'p-one, p-one, u1', 'p-two', 'p-three']) fireEvent.click(box(name));
      fireEvent.click(screen.getByRole('tab', { name: /^Relationships/ }));
      fireEvent.click(screen.getByRole('tab', { name: /^Entities/ }));
      const body = document.querySelector<HTMLElement>('.table-body');
      expect(body?.dataset['sideways']).toBe('');
      expect(screen.getByRole('grid').style.getPropertyValue('--table-columns-sideways')).toBe('220px 144px 430px 200px 120px 144px 124px 124px 124px var(--table-inspect-width)');
    } finally {
      if (scroll !== undefined) Object.defineProperty(HTMLElement.prototype, 'scrollWidth', scroll);
      if (client !== undefined) Object.defineProperty(HTMLElement.prototype, 'clientWidth', client);
    }
  });
});
