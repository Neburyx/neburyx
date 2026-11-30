import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GraphProperty, SourceProfile } from '@neburyx/contracts';
import { stubSizeObserver } from '../test-utils.js';
import { wrapLine, wrapSummaries } from './group-wrap.js';
import { PACKS, packNode, packOf, type Pack } from './table-kit.js';
import { open, settle, tableWorkspace } from './table-workspace-kit.js';

/** Each character 6 px wide, as a stand-in for the face the page measures with. */
const CHAR = 6;
const byChars = (text: string): number => text.length * CHAR;

describe('a summary line wrapped to a width', () => {
  const line = 'amount (u1): sum 1,250 · min 1,250 · max 1,250 · 1 of 1 row has a value';

  it('stands as it is when it fits', () => {
    expect(wrapLine(line, byChars(line), byChars)).toEqual([line]);
  });

  it('breaks only at " · ", the dot kept at the end of each line but the last, each line within the width', () => {
    const width = byChars('amount (u1): sum 1,250 · min 1,250 ·');
    const drawn = wrapLine(line, width, byChars);
    expect(drawn).toEqual(['amount (u1): sum 1,250 · min 1,250 ·', 'max 1,250 · 1 of 1 row has a value']);
    expect(drawn.every((part) => byChars(part) <= width)).toBe(true);
    expect(drawn.join(' ').replaceAll(' · ', ' ').replaceAll(' ·', '')).toBe(line.replaceAll(' · ', ' '));
  });

  it('never cuts a part wider than the width: it stands on a line of its own', () => {
    const wide = 'total (u1): sum 18,014,398,509,481,983.98 · 2 of 2 rows have a value';
    expect(wrapLine(wide, byChars('total (u1): sum'), byChars)).toEqual(['total (u1): sum 18,014,398,509,481,983.98 ·', '2 of 2 rows have a value']);
  });

  it('leaves the lines as they are where nothing measures them', () => {
    expect(wrapSummaries([line], 100, undefined)).toEqual([line]);
    expect(wrapSummaries([line], 0, byChars)).toEqual([line]);
  });
});

const UNIT = 'u1';
const number = (key: string, value: number): GraphProperty => ({ key, value, dataClass: 'number', masked: false });

function withAmount(pack: Pack): Pack {
  const entityTypes = pack.profile.entityTypes.map((type): SourceProfile['entityTypes'][number] => ({ ...type, properties: [...type.properties, 'p-amount', 'p-score'], propertyDisplay: { 'p-amount': { label: 'Amount', unit: UNIT } }, filterKinds: { 'p-amount': 'number', 'p-score': 'number' } }));
  return { ...pack, profile: { ...pack.profile, entityTypes } };
}

const tree = (): HTMLElement => screen.getByRole('treegrid');
const lines = (): HTMLElement[] => within(tree()).getAllByRole('row').slice(1);
const groupRows = (): HTMLElement[] => lines().filter((row) => row.dataset.group !== undefined);
const body = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>('.table-body');
  if (found === null) throw new Error('no table body');
  return found;
};
const region = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>('.table-drawer');
  if (found === null) throw new Error('no drawer');
  return found;
};
const turn = (label: string): void => {
  if (screen.queryByRole('dialog', { name: 'Columns' }) === null) fireEvent.click(screen.getByRole('button', { name: 'Table columns' }));
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Columns' })).getByRole('checkbox', { name: new RegExp(`^${label}`) }));
};
/** Gives an element the widths a cut text has. */
const cut = (element: Element | null): void => {
  if (element === null) throw new Error('nothing to cut');
  Object.defineProperty(element, 'scrollWidth', { configurable: true, value: 300 });
  Object.defineProperty(element, 'clientWidth', { configurable: true, value: 100 });
};
const tipText = (): string | undefined => document.querySelector('.table-cut-tip')?.textContent ?? undefined;

describe.each(PACKS)('grouping at every width over the %s pack', (name) => {
  const pack = withAmount(packOf(name));
  const [first, second] = pack.types;
  const nodes = [packNode('e1', first.type, [number('p-amount', 1250), number('p-score', 3)]), packNode('e2', second.type, [number('p-amount', 8740.2)]), packNode('e3', first.type, [number('p-amount', 3410)])];
  let sizes: ReturnType<typeof stubSizeObserver>;
  let restoreCanvas: () => void;

  beforeEach(() => {
    sizes = stubSizeObserver();
    const context = { font: '', measureText: (text: string) => ({ width: byChars(text) }) };
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D);
    restoreCanvas = () => spy.mockRestore();
  });

  afterEach(() => {
    restoreCanvas();
    sizes.restore();
  });

  /** Opens the drawer `width` wide, its rows shown that wide, grouped by type with both numeric columns shown. */
  async function grouped(width: number) {
    const result = await tableWorkspace(pack, nodes, []);
    open();
    turn('Amount');
    turn('p-score');
    act(() => result.state.presentation.setTableGrouping('entities', { by: 'type', name: 'Type' }));
    resize(width);
    await settle();
    return result;
  }

  function resize(width: number): void {
    Object.defineProperty(body(), 'clientWidth', { configurable: true, value: width });
    act(() => {
      sizes.resize(region(), width);
      sizes.resize(body(), width);
    });
  }

  it('stands Group by on its own row under 1100 px, its summary lines under the name, each further line 17 px more', async () => {
    await grouped(612);
    expect(region().querySelector('.table-controls')?.classList.contains('table-controls-row')).toBe(true);
    const [head] = groupRows();
    expect(head?.querySelector('.table-group')?.hasAttribute('data-narrow')).toBe(true);
    const drawn = [...(head?.querySelectorAll('.table-group-line') ?? [])].map((line) => line.textContent ?? '');
    // 612 less 32 at the left and 16 at the right leaves 564 px, 94 characters: no line is wider
    expect(drawn.every((line) => byChars(line) <= 612 - 48)).toBe(true);
    expect(Number.parseFloat(head?.style.height ?? '')).toBe(35 + 17 * drawn.length);
  });

  it('keeps the summary lines beside the name from 1100 px, wrapped at " · " only when longer than the view', async () => {
    await grouped(1384);
    expect(region().querySelector('.table-controls')?.classList.contains('table-controls-row')).toBe(false);
    const [head] = groupRows();
    expect(head?.querySelector('.table-group')?.hasAttribute('data-narrow')).toBe(false);
    expect([...(head?.querySelectorAll('.table-group-line') ?? [])].map((line) => line.textContent)).toEqual([`Amount (${UNIT}): sum 4,660 · min 1,250 · max 3,410 · 2 of 2 rows have a value`, 'p-score: 1 of 2 rows has a value · 1 empty']);
    expect(Number.parseFloat(head?.style.height ?? '')).toBe(35 + 17);
  });

  it('keeps no gap and the focused line in view when a dock narrows the drawer across a wrap', async () => {
    await grouped(1384);
    const last = lines().at(-1);
    act(() => last?.focus());
    const index = Number(last?.dataset.row);
    resize(700);
    await settle();
    const all = lines();
    const tops = all.map((line) => Number.parseFloat(line.style.top));
    const heights = all.map((line) => (line.dataset.group === undefined ? 35 : Number.parseFloat(line.style.height)));
    for (let at = 1; at < all.length; at += 1) expect(tops[at]).toBe((tops[at - 1] ?? 0) + (heights[at - 1] ?? 0));
    const focused = tree().querySelector<HTMLElement>(`[data-row="${index}"]`);
    expect(document.activeElement).toBe(focused);
    const top = Number.parseFloat(focused?.style.top ?? 'NaN');
    expect(top + 35).toBeLessThanOrEqual(body().scrollTop + 332 - 28);
    expect(Number.parseFloat(groupRows()[0]?.style.height ?? '')).toBeGreaterThan(52);
  });

  it('shows a cut label in full in a tip: the control’s, a group name’s and an option’s', async () => {
    await grouped(1384);
    const control = screen.getByRole('button', { name: /^Group by: / });
    cut(control.querySelector('.table-group-by-label'));
    fireEvent.mouseEnter(control);
    expect(tipText()).toBe('Group by: Type');
    fireEvent.mouseLeave(control);
    expect(tipText()).toBeUndefined();
    const head = groupRows()[0];
    cut(head?.querySelector('.table-group-name') ?? null);
    fireEvent.mouseEnter(head ?? tree());
    expect(tipText()).toBe(first.label);
    fireEvent.mouseLeave(head ?? tree());
    fireEvent.click(control);
    await settle();
    const option = within(screen.getByRole('menu', { name: 'Group by' })).getByRole('menuitemradio', { name: /^Amount/ });
    cut(option.querySelector('.table-group-option-name'));
    fireEvent.mouseEnter(option);
    expect(tipText()).toBe(`Amount (${UNIT})`);
  });
});
