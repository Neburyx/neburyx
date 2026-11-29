import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { ApiResult } from '../api/client.js';
import type { ReadRefsResponse } from '@neburyx/contracts';
import { maskSwitchOf } from '../mask/mask-switch.js';
import { PACKS, packEdge, packNode, packOf } from './table-kit.js';
import { drawer, open, settle, tableWorkspace } from './table-workspace-kit.js';

const tool = (): HTMLElement => screen.getByRole('button', { name: 'Table columns' });
const menu = (): HTMLElement | null => screen.queryByRole('dialog', { name: 'Columns' });
const boxes = (): { readonly name: string; readonly checked: boolean; readonly disabled: boolean }[] =>
  within(within(menu() ?? document.body).getAllByRole('list')[0] ?? document.body)
    .getAllByRole('checkbox')
    .map((box) => {
      if (!(box instanceof HTMLInputElement)) throw new Error('not a checkbox');
      return { name: box.closest('label')?.textContent ?? '', checked: box.checked, disabled: box.disabled };
    });
const box = (name: string): HTMLElement => within(menu() ?? document.body).getByRole('checkbox', { name });
const headings = (): string[] => within(screen.getByRole('grid')).getAllByRole('columnheader').map((cell) => cell.getAttribute('aria-label') ?? cell.textContent ?? '');
const columnsStyle = (): string => screen.getByRole('grid').style.getPropertyValue('--table-columns');

describe.each(PACKS)('the Columns menu over the %s pack', (name) => {
  const pack = packOf(name);
  const [first, second] = pack.types;
  const a = packNode('e1', first.type);
  const b = packNode('e2', second.type);
  const nodes = [a, b];
  const edges = [packEdge('r1', a, b, '2026-01-02T03:04:05Z')];

  it('opens and closes from the Table tool, drawn active while it is open, and opens the drawer with it when the drawer is closed', async () => {
    await tableWorkspace(pack, nodes, edges);
    expect(drawer()).toBeNull();
    fireEvent.click(tool());
    expect(drawer()).not.toBeNull();
    expect(menu()).not.toBeNull();
    expect(tool().getAttribute('aria-pressed')).toBe('true');
    expect(tool().dataset['active']).toBe('true');
    fireEvent.click(tool());
    expect(menu()).toBeNull();
    expect(drawer()).not.toBeNull();
    expect(tool().getAttribute('aria-pressed')).toBe('false');
  });

  it('closes by ×, Esc and a press outside, and × and Esc give the focus back to the tool', async () => {
    await tableWorkspace(pack, nodes, edges);
    open();
    fireEvent.click(tool());
    fireEvent.click(screen.getByRole('button', { name: 'Close Columns' }));
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(tool());
    fireEvent.click(tool());
    fireEvent.keyDown(box('Type'), { key: 'Escape' });
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(tool());
    fireEvent.click(tool());
    fireEvent.keyDown(tool(), { key: 'Escape' });
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(tool());
    fireEvent.click(tool());
    fireEvent.pointerDown(screen.getByRole('grid'));
    expect(menu()).toBeNull();
  });

  it('ends with Copy and Export after Density, then the note under its own divider, in that Tab order', async () => {
    await tableWorkspace(pack, nodes, edges);
    fireEvent.click(tool());
    const dialog = menu() ?? document.body;
    const order = [...dialog.querySelectorAll('.table-columns-density, .table-csv-action, .table-columns-note, hr')].map((element) => (element.tagName === 'HR' ? 'divider' : element.textContent ?? ''));
    expect(order.slice(-6)).toEqual([expect.stringContaining('Comfortable'), 'divider', 'Copy table as CSV', 'Export table (CSV)', 'divider', 'Only properties marked in neburyx.yaml are listed.']);
    const tabbable = [...dialog.querySelectorAll<HTMLElement>('input, button')].filter((element) => element.tabIndex >= 0).map((element) => element.textContent?.trim() || element.getAttribute('aria-label') || element.getAttribute('value') || '');
    expect(tabbable.slice(-3)).toEqual(['compact', 'Copy table as CSV', 'Export table (CSV)']);
  });

  it('closes with the drawer', async () => {
    await tableWorkspace(pack, nodes, edges);
    open();
    fireEvent.click(tool());
    open();
    expect(drawer()).toBeNull();
    expect(menu()).toBeNull();
    expect(tool().getAttribute('aria-pressed')).toBe('false');
  });

  it('lists the built-in columns of each tab, all checked, the first always on and not to be cleared', async () => {
    await tableWorkspace(pack, nodes, edges);
    open();
    fireEvent.click(tool());
    expect(boxes()).toEqual([
      { name: 'Entity', checked: true, disabled: true },
      { name: 'Type', checked: true, disabled: false },
      { name: 'Key property', checked: true, disabled: false },
      { name: 'Last observed (UTC)', checked: true, disabled: false },
      { name: 'Source', checked: false, disabled: false },
      { name: 'Neighbors (loaded)', checked: false, disabled: false },
    ]);
    expect(within(menu() ?? document.body).getByText('always on')).toBeTruthy();
    fireEvent.click(box('Entity'));
    await userEvent.type(box('Entity'), ' ');
    expect(boxes()[0]?.checked).toBe(true);
    fireEvent.click(screen.getByRole('tab', { name: 'Relationships 1' }));
    expect(boxes().map((entry) => [entry.name, entry.checked, entry.disabled])).toEqual([
      ['Relationship', true, true],
      ['From', true, false],
      ['To', true, false],
      ['Origin', true, false],
      ['Last observed (UTC)', true, false],
      ['Source', false, false],
    ]);
  });

  it('takes a cleared column out of the table at once and puts it back in its place, Inspect last, with the widths of the frames', async () => {
    await tableWorkspace(pack, nodes, edges);
    open();
    fireEvent.click(tool());
    expect(columnsStyle()).toBe('220px 144px 430px 304px minmax(max-content, 1fr)');
    fireEvent.click(box('Key property'));
    expect(headings()).toEqual(['Entity', 'Type', 'Last observed (UTC), from loaded relationships', 'Inspect']);
    expect(columnsStyle()).toBe('220px 144px 304px minmax(max-content, 1fr)');
    fireEvent.click(box('Last observed (UTC)'));
    expect(headings()).toEqual(['Entity', 'Type', 'Inspect']);
    fireEvent.click(box('Key property'));
    expect(headings()).toEqual(['Entity', 'Type', 'Key property', 'Inspect']);
    expect(columnsStyle()).toBe('220px 144px 430px minmax(max-content, 1fr)');
  });

  it('keeps each tab its own choice across tabs and a closed drawer, and asks the server for nothing', async () => {
    const { calls } = await tableWorkspace(pack, nodes, edges);
    const before = calls.length;
    open();
    fireEvent.click(tool());
    fireEvent.click(box('Type'));
    fireEvent.click(screen.getByRole('tab', { name: 'Relationships 1' }));
    fireEvent.click(box('Origin'));
    expect(headings()).toEqual(['Relationship', 'From', 'To', 'Last observed (UTC)', 'Inspect']);
    fireEvent.click(screen.getByRole('tab', { name: 'Entities 2' }));
    expect(headings()).not.toContain('Type');
    open();
    open();
    expect(headings()).toEqual(['Entity', 'Key property', 'Last observed (UTC), from loaded relationships', 'Inspect']);
    await settle();
    expect(calls.slice(before)).toEqual([]);
  });

  it('keeps the chosen columns over the reading state while the view is read again after the mask switch', async () => {
    const answers: ((answer: ApiResult<ReadRefsResponse>) => void)[] = [];
    const { state, client } = await tableWorkspace(pack, nodes, edges, { readRefs: () => new Promise((resolve) => answers.push(resolve)) });
    open();
    fireEvent.click(tool());
    fireEvent.click(box('Key property'));
    await act(async () => maskSwitchOf(state, client).turn(true));
    expect(screen.getByText('Reading again…')).toBeTruthy();
    expect(headings()).toEqual(['Entity', 'Type', 'Last observed (UTC), from loaded relationships', 'Inspect']);
    const reading = document.querySelector<HTMLElement>('.table-reading');
    expect(reading?.style.getPropertyValue('--table-columns')).toBe(columnsStyle());
    expect([...(reading?.querySelector('.table-skeleton-row')?.children ?? [])].map((bar) => bar.className)).toEqual(['table-skeleton table-skeleton-id', 'table-skeleton table-skeleton-type', 'table-skeleton table-skeleton-time']);
    fireEvent.click(box('Type'));
    expect(headings()).toEqual(['Entity', 'Last observed (UTC), from loaded relationships', 'Inspect']);
  });
});

describe.each(PACKS)('the Density choice over the %s pack', (name) => {
  const pack = packOf(name);
  const [first] = pack.types;
  const nodes = Array.from({ length: 40 }, (_, at) => packNode(`e${at}`, first.type));
  const rowTops = (): string[] => within(screen.getByRole('grid')).getAllByRole('row').slice(1, 3).map((row) => row.style.top);

  it('is Comfortable to begin with, and Compact draws 28 px rows for both tabs, keeping the counts, with nothing saved', async () => {
    const { calls } = await tableWorkspace(pack, nodes, []);
    const before = calls.length;
    open();
    fireEvent.click(tool());
    const comfortable = within(menu() ?? document.body).getByRole('radio', { name: 'Comfortable' });
    const compact = within(menu() ?? document.body).getByRole('radio', { name: 'Compact' });
    expect((comfortable as HTMLInputElement).checked).toBe(true);
    expect(rowTops()).toEqual(['0px', '35px']);
    const rowCount = screen.getByRole('grid').getAttribute('aria-rowcount');
    fireEvent.click(compact);
    expect(screen.getByRole('grid').dataset['density']).toBe('compact');
    expect(rowTops()).toEqual(['0px', '28px']);
    expect(screen.getByRole('grid').getAttribute('aria-rowcount')).toBe(rowCount);
    fireEvent.click(screen.getByRole('tab', { name: /^Relationships/ }));
    expect(screen.getByRole('grid').dataset['density']).toBe('compact');
    await settle();
    expect(calls.slice(before)).toEqual([]);
  });

  it('keeps a focused row focused, in view and at its row index when the density changes', async () => {
    await tableWorkspace(pack, nodes, []);
    open();
    const body = document.querySelector<HTMLElement>('.table-body');
    if (body === null) throw new Error('no table body');
    Object.defineProperty(body, 'clientHeight', { configurable: true, value: 304 });
    const row = within(screen.getByRole('grid')).getAllByRole('row')[6];
    if (row === undefined) throw new Error('no row');
    fireEvent.click(tool());
    row.focus();
    body.scrollTop = 0;
    fireEvent.click(within(menu() ?? document.body).getByRole('radio', { name: 'Compact' }));
    const focused = document.activeElement;
    expect(focused?.getAttribute('aria-rowindex')).toBe('7');
    expect(within(screen.getByRole('grid')).getAllByRole('row').some((drawn) => drawn === focused)).toBe(true);
  });
});

describe('the grid when a column goes', () => {
  const pack = packOf('banking-fraud');
  const [first] = pack.types;

  it('moves the focus of a cell in a column turned off to the nearest cell still shown, and keeps the column count and places right', async () => {
    await tableWorkspace(pack, [packNode('e1', first.type), packNode('e2', first.type)], []);
    open();
    const grid = screen.getByRole('grid');
    expect(grid.getAttribute('aria-colcount')).toBe('5');
    const cell = within(grid).getAllByRole('row')[1]?.querySelector<HTMLElement>('[data-column="3"]');
    if (cell === null || cell === undefined) throw new Error('no cell');
    cell.focus();
    fireEvent.click(tool());
    fireEvent.click(box('Last observed (UTC)'));
    expect(grid.getAttribute('aria-colcount')).toBe('4');
    const cells = within(grid).getAllByRole('row')[1]?.querySelectorAll('[aria-colindex]') ?? [];
    expect([...cells].map((item) => item.getAttribute('aria-colindex'))).toEqual(['1', '2', '3', '4']);
    const stop = grid.querySelector('[tabindex="0"]');
    expect(stop?.getAttribute('data-column')).toBe('3');
    expect(stop?.closest('[role="row"]')?.getAttribute('aria-rowindex')).toBe('2');
  });

  it('keeps the focus in its column when a column before it is turned off or on', async () => {
    await tableWorkspace(pack, [packNode('e1', first.type), packNode('e2', first.type)], []);
    open();
    const grid = screen.getByRole('grid');
    const stopHeading = (): string | null => {
      const stop = grid.querySelector('[tabindex="0"]');
      const at = stop?.getAttribute('data-column');
      return at === null || at === undefined ? null : (within(grid).getAllByRole('columnheader')[Number(at)]?.textContent ?? null);
    };
    act(() => within(grid).getAllByRole('row')[1]?.querySelector<HTMLElement>('[data-column="2"]')?.focus());
    expect(stopHeading()).toBe('Key property');
    fireEvent.click(tool());
    fireEvent.click(box('Type'));
    expect(stopHeading()).toBe('Key property');
    fireEvent.click(box('Type'));
    expect(stopHeading()).toBe('Key property');
  });

  it('keeps the focus on the column it moved to when its own column went, through later renders', async () => {
    await tableWorkspace(pack, [packNode('e1', first.type), packNode('e2', first.type)], []);
    open();
    const grid = screen.getByRole('grid');
    const stopHeading = (): string | null => {
      const at = grid.querySelector('[tabindex="0"]')?.getAttribute('data-column');
      return at === null || at === undefined ? null : (within(grid).getAllByRole('columnheader')[Number(at)]?.textContent ?? null);
    };
    act(() => within(grid).getAllByRole('row')[1]?.querySelector<HTMLElement>('[data-column="1"]')?.focus());
    expect(stopHeading()).toBe('Type');
    fireEvent.click(tool());
    fireEvent.click(box('Type'));
    expect(stopHeading()).toBe('Key property');
    fireEvent.click(screen.getByRole('button', { name: 'Close Columns' }));
    fireEvent.scroll(document.querySelector('.table-body') ?? document);
    expect(stopHeading()).toBe('Key property');
  });
});
