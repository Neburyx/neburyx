import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InvestigationRecord } from '../state/investigation-state.js';
import type { Platform } from '../workspace/key-spec.js';
import { edgeKey, elementKey } from '../state/keys.js';
import { PACKS, packEdge, packNode, packOf, type PackName } from './table-kit.js';
import { open, press, tableWorkspace } from './table-workspace-kit.js';

async function workspace(name: PackName, platform: Platform = 'mac') {
  const pack = packOf(name);
  const [first, second] = pack.types;
  const [a, b, c] = [packNode('a', first.type), packNode('b', second.type), packNode('c', second.type)];
  const links = [packEdge('ab', a, b)];
  const shown = await tableWorkspace(pack, [a, b, c], links, {}, platform, true);
  open();
  return { ...shown, keys: [a, b, c].map((node) => elementKey(node.ref)) as [string, string, string], linkKey: edgeKey((links[0] ?? packEdge('ab', a, b)).ref) };
}

const row = (at: number): HTMLElement => within(screen.getByRole('grid')).getAllByRole('row')[at + 1] as HTMLElement;
const frames = (): Promise<void> => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 80))));
const clipboard = (): string[] => {
  const written: string[] = [];
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (value: string) => void written.push(value) } });
  return written;
};
const on = (target: Element, key: string, held: object = {}): boolean => fireEvent.keyDown(target, { key, ...held });

afterEach(() => vi.unstubAllGlobals());

describe.each(PACKS)('the canvas’s keys from the table, on the %s pack', (pack) => {
  it.each([
    ['Delete', {}],
    ['Backspace', {}],
  ])('hides the selected entities with %s from the grid', async (key) => {
    const { state, keys } = await workspace(pack, 'other');
    press(state, (current) => current.presentation.select([keys[0]]));
    act(() => row(0).focus());
    on(row(0), key);
    expect([...state.presentation.view.getState().hidden]).toEqual([keys[0]]);
  });

  it('pins with P, and selects everything with ⌘A', async () => {
    const { state, keys } = await workspace(pack);
    press(state, (current) => current.presentation.select([keys[0]]));
    act(() => row(0).focus());
    on(row(0), 'p');
    expect([...state.presentation.view.getState().pins]).toEqual([keys[0]]);
    on(row(0), 'a', { metaKey: true });
    expect([...state.presentation.view.getState().selection].sort()).toEqual([...keys].sort());
  });

  it('copies the selected IDs with ⌘C from the grid, and says so', async () => {
    const written = clipboard();
    const { state, keys } = await workspace(pack);
    press(state, (current) => current.presentation.select([keys[0], keys[1]]));
    act(() => row(0).focus());
    expect(on(row(0), 'c', { metaKey: true })).toBe(false);
    await frames();
    expect(written).toEqual(['a\nb']);
    expect(state.presentation.view.getState().moveNote?.text).toBe('Copied 2 IDs');
  });

  it('leaves ⌘C to the browser with text selected', async () => {
    const written = clipboard();
    const { state, keys } = await workspace(pack);
    press(state, (current) => current.presentation.select([keys[0]]));
    vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => 'picked' } as Selection);
    act(() => row(0).focus());
    expect(on(row(0), 'c', { metaKey: true })).toBe(true);
    await frames();
    expect(written).toEqual([]);
    vi.restoreAllMocks();
  });

  it('leaves ⌘C to the browser with nothing selected', async () => {
    const written = clipboard();
    await workspace(pack);
    act(() => row(0).focus());
    expect(on(row(0), 'c', { metaKey: true })).toBe(true);
    await frames();
    expect(written).toEqual([]);
  });

  it.each([
    ['the inspector', () => screen.getByRole('complementary', { name: 'Inspector' })],
    ['a text field', () => document.body.appendChild(document.createElement('input'))],
    ['a filter’s popover', () => {
      const popover = document.createElement('div');
      popover.setAttribute('role', 'dialog');
      document.querySelector('[data-key-scope="workspace"]')?.appendChild(popover);
      return popover;
    }],
    ['a row menu', () => {
      fireEvent.contextMenu(row(0));
      return screen.getByRole('menu');
    }],
  ])('leaves ⌘C to the browser with the focus in %s', async (_, place) => {
    const written = clipboard();
    const { state, keys } = await workspace(pack);
    press(state, (current) => current.presentation.select([keys[0]]));
    fireEvent.click(row(0));
    await frames();
    expect(on(place(), 'c', { metaKey: true })).toBe(true);
    await frames();
    expect(written).toEqual([]);
  });

  it('does not hide with Delete typed in a text field', async () => {
    const { state, keys } = await workspace(pack);
    press(state, (current) => current.presentation.select([keys[0]]));
    const field = document.querySelector('[data-key-scope="workspace"]')?.appendChild(document.createElement('input')) as HTMLInputElement;
    on(field, 'Delete');
    on(field, 'Backspace');
    expect(state.presentation.view.getState().hidden.size).toBe(0);
  });

  it('does one thing with Escape in the grid: the menu closes and the selection stays, and a second clears it', async () => {
    const { state, keys } = await workspace(pack);
    press(state, (current) => current.presentation.select([keys[0]]));
    fireEvent.contextMenu(row(0));
    await frames();
    on(document.activeElement ?? document.body, 'Escape');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(state.presentation.view.getState().selection.size).toBe(1);
    on(document.activeElement ?? document.body, 'Escape');
    expect(state.presentation.view.getState().selection.size).toBe(0);
  });
});

describe.each(PACKS)('the row menu of an investigation that cannot be changed or read, on the %s pack', (pack) => {
  const listed = (): [string, boolean][] => [...screen.getByRole('menu').querySelectorAll('[role="menuitem"]')].map((item) => [item.textContent ?? '', item.getAttribute('aria-disabled') === 'true']);

  it('disables nothing in a closed investigation that an open one leaves enabled', async () => {
    const { state, keys } = await workspace(pack);
    press(state, (current) => current.presentation.select([keys[0]]));
    fireEvent.contextMenu(row(0));
    await frames();
    const open = listed();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    press(state, (current) => current.describeInvestigation({ title: 'Closed', status: 'closed', readOnly: true, sourceState: 'available', save: { kind: 'unsaved' } } as unknown as InvestigationRecord));
    fireEvent.contextMenu(row(0));
    await frames();
    expect(listed()).toEqual(open);
  });

  it('sends no read with a changed source, from any item of the menu', async () => {
    const { state, keys, calls } = await workspace(pack);
    press(state, (current) => current.describeInvestigation({ title: 'Moved', status: 'open', readOnly: true, sourceState: 'changed', save: { kind: 'unsaved' } } as unknown as InvestigationRecord));
    press(state, (current) => current.presentation.select([keys[0], keys[1]]));
    await frames();
    const before = calls.length;
    for (const name of [/^Expand/, /^Find paths between/, /^Compare/]) {
      fireEvent.contextMenu(row(0));
      await frames();
      fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name }));
      await frames();
      if (screen.queryByRole('menu') !== null) fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    }
    expect(calls.slice(before)).toEqual([]);
  });
});
