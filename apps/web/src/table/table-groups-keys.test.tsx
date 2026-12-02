import { act, fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PACKS, packNode, packOf } from './table-kit.js';
import { open, settle, tableWorkspace } from './table-workspace-kit.js';
import { NO_NARROWING, withSearch } from './filter-model.js';
import { drawnText } from '../test-utils.js';

const tree = (): HTMLElement => screen.getByRole('treegrid');
const lines = (): HTMLElement[] => within(tree()).getAllByRole('row').slice(1);
const groupRow = (name: string): HTMLElement => {
  const found = lines().find((row) => row.querySelector('.table-group-name')?.textContent === name);
  if (found === undefined) throw new Error(`no group row ${name}`);
  return found;
};
const itemRow = (title: string): HTMLElement => {
  const found = lines().find((row) => row.querySelector('.table-value')?.textContent === title);
  if (found === undefined) throw new Error(`no row ${title}`);
  return found;
};
const focused = (): string => {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return 'nothing';
  const row = active.closest<HTMLElement>('[role="row"]');
  if (row === null) return active.textContent ?? '';
  const name = row.querySelector('.table-group-name')?.textContent ?? row.querySelector('.table-value')?.textContent ?? '';
  return `${row.dataset.group === undefined ? 'row' : 'group'} ${name}${active === row ? '' : ' (cell)'}`;
};
const press = (key: string, extra: Partial<KeyboardEventInit> = {}): void => void fireEvent.keyDown(document.activeElement ?? document.body, { key, ...extra });
const groupBy = (): HTMLElement => screen.getByRole('button', { name: /^Group by: / });
const groupStatus = (): string => document.querySelector('.table-group-status')?.textContent ?? '';

describe.each(PACKS)('a grouped table by keyboard and screen reader over the %s pack', (name) => {
  const pack = packOf(name);
  const [first, second] = pack.types;
  const nodes = [packNode('e1', first.type), packNode('e2', second.type), packNode('e3', first.type)];

  async function grouped() {
    const result = await tableWorkspace(pack, nodes, []);
    open();
    act(() => result.state.presentation.setTableGrouping('entities', { by: 'type', name: 'Type' }));
    return result;
  }

  it('is a treegrid: group rows at level 1 with aria-expanded and one cell over the columns, rows at level 2, numbered again after each fold', async () => {
    await grouped();
    const check = (): void => {
      const all = lines();
      expect(tree().getAttribute('aria-rowcount')).toBe(String(all.length + 1));
      expect(all.map((row) => row.getAttribute('aria-rowindex'))).toEqual(all.map((_, at) => String(at + 2)));
      const columns = tree().getAttribute('aria-colcount');
      for (const row of all) {
        if (row.dataset.group === undefined) {
          expect(row.getAttribute('aria-level')).toBe('2');
          expect(within(row).getAllByRole('rowheader')).toHaveLength(1);
          continue;
        }
        expect(row.getAttribute('aria-level')).toBe('1');
        expect(row.hasAttribute('aria-expanded')).toBe(true);
        expect(row.hasAttribute('aria-selected')).toBe(false);
        const cells = within(row).getAllByRole('gridcell');
        expect(cells).toHaveLength(1);
        expect(cells[0]?.getAttribute('aria-colspan')).toBe(columns);
      }
    };
    expect(tree().getAttribute('aria-multiselectable')).toBe('true');
    check();
    fireEvent.click(groupRow(first.label));
    check();
    expect(lines()).toHaveLength(3);
  });

  it('folds a focused group row with ←, Enter and Space and unfolds it with →, Enter and Space, said once each', async () => {
    await grouped();
    act(() => groupRow(first.label).focus());
    press('ArrowLeft');
    expect(groupRow(first.label).getAttribute('aria-expanded')).toBe('false');
    expect(groupStatus()).toBe(`${first.label} collapsed.`);
    press('ArrowLeft');
    expect(groupRow(first.label).getAttribute('aria-expanded')).toBe('false');
    press('ArrowRight');
    expect(groupRow(first.label).getAttribute('aria-expanded')).toBe('true');
    expect(focused()).toBe(`group ${first.label}`);
    press('Enter');
    expect(groupRow(first.label).getAttribute('aria-expanded')).toBe('false');
    press(' ');
    expect(groupRow(first.label).getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelectorAll('.table-group-status span')).toHaveLength(1);
  });

  it('moves through group rows and rows with ↑, ↓, Home and End, never into a group row’s cells; ← on a row goes to its group row', async () => {
    await grouped();
    act(() => groupRow(first.label).focus());
    press('ArrowDown');
    await settle();
    expect(focused()).toBe('row Title e1');
    press('ArrowRight');
    expect(focused()).toBe('row Title e1 (cell)');
    press('ArrowDown');
    press('ArrowDown');
    await settle();
    expect(focused()).toBe(`group ${second.label}`);
    press('ArrowRight');
    expect(focused()).toBe(`group ${second.label}`);
    press('End');
    await settle();
    expect(focused()).toBe('row Title e2');
    press('ArrowLeft');
    await settle();
    expect(focused()).toBe(`group ${second.label}`);
    press('Home');
    await settle();
    expect(focused()).toBe(`group ${first.label}`);
  });

  it('opens no row menu from a group row', async () => {
    const { state } = await grouped();
    act(() => groupRow(first.label).focus());
    press('F10', { shiftKey: true });
    press('ContextMenu');
    expect(state.presentation.view.getState().openMenu).toBeUndefined();
    expect(focused()).toBe(`group ${first.label}`);
  });

  it('gives the focus on a group row to its first row when the grouping is removed, and to the first line when it changes', async () => {
    const { state } = await grouped();
    act(() => groupRow(second.label).focus());
    press('ArrowLeft');
    act(() => state.presentation.setTableGrouping('entities', undefined));
    await settle();
    expect(focused()).toBe('row Title e2');
    act(() => state.presentation.setTableGrouping('entities', { by: 'type', name: 'Type' }));
    act(() => groupRow(second.label).focus());
    act(() => state.presentation.setTableGrouping('entities', { by: 'property', column: `property:${first.keys[0] ?? ''}`, name: first.keys[0] ?? '' }));
    await settle();
    expect(document.activeElement).toBe(lines()[0]);
  });

  it('gives the focus on a group row a filter empties to the nearest line, not the first, while the grouping holds', async () => {
    const { state } = await grouped();
    act(() => groupRow(second.label).focus());
    act(() => state.presentation.setTableNarrowing('entities', withSearch(NO_NARROWING, 'e3')));
    await settle();
    expect(focused()).toBe('row Title e3');
  });

  it('opens Group by with ↓ on the chosen option, moves with ↑, ↓, Home and End, chooses with Enter, and closes to the control with Esc or Tab', async () => {
    await tableWorkspace(pack, nodes, []);
    open();
    act(() => groupBy().focus());
    press('ArrowDown');
    await settle();
    const menu = screen.getByRole('menu', { name: 'Group by' });
    const items = within(menu).getAllByRole('menuitemradio');
    expect(document.activeElement).toBe(items[0]);
    press('ArrowDown');
    expect(document.activeElement).toBe(items[1]);
    press('End');
    expect(document.activeElement).toBe(items.at(-1));
    press('Home');
    expect(document.activeElement).toBe(items[0]);
    press('Escape');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(groupBy());
    fireEvent.click(groupBy());
    await settle();
    press('ArrowDown');
    press('Enter');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(groupBy());
    expect(drawnText(groupBy())).toBe('Group by: Type[triangle-down]');
    fireEvent.click(groupBy());
    await settle();
    expect(document.activeElement?.textContent).toBe('Type✓');
    press('Tab');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(groupBy());
  });
});
