import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InvestigationRecord } from '../state/investigation-state.js';
import type { Platform } from '../workspace/key-spec.js';
import { edgeKey, elementKey } from '../state/keys.js';
import { PACKS, packEdge, packNode, packOf, type PackName } from './table-kit.js';
import { found, frames, open, press, rowAt as row, tableWorkspace } from './table-workspace-kit.js';

async function workspace(name: PackName, platform: Platform = 'mac') {
  const given = packOf(name);
  const [from, to] = given.types;
  const pack = { ...given, profile: { ...given.profile, relationshipTypes: [{ type: 'link-a', from: from.type, to: to.type, aggregate: false, observedAt: null, stableIdProperty: 'id', filterable: [], sortable: [], evidence: [], properties: ['id'], recordLink: true }] } };
  const [first, second] = pack.types;
  const [a, b, c] = [packNode('a', first.type), packNode('b', second.type), packNode('c', second.type)];
  const links = [packEdge('ab', a, b)];
  const shown = await tableWorkspace(pack, [a, b, c], links, {}, platform, true);
  open();
  return { ...shown, keys: [elementKey(a.ref), elementKey(b.ref), elementKey(c.ref)] as const, linkKey: edgeKey(packEdge('ab', a, b).ref) };
}

const record = (readOnly: boolean, status: InvestigationRecord['status'], sourceState: 'available' | 'repointed'): InvestigationRecord => ({ title: 'An investigation', caseRef: null, status, readOnly, version: 1, save: { kind: 'unsaved' }, sourceState });
const clipboard = (): string[] => {
  const written: string[] = [];
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (value: string) => void written.push(value) } });
  return written;
};
const on = (target: Element, key: string, held: object = {}): boolean => fireEvent.keyDown(target, { key, ...held });

const searchRows = (): Element => screen.getByRole('textbox', { name: 'Search rows' });
const filterField = (): Element => {
  fireEvent.click(screen.getByRole('button', { name: /^Filter Entity/ }));
  return within(screen.getByRole('dialog', { name: (name) => name !== 'Columns' })).getByRole('textbox');
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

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
    expect(document.querySelector('.copy-result')?.textContent).toBe('Copied 2 IDs');
  });

  it('leaves ⌘C to the browser with text selected', async () => {
    const written = clipboard();
    const { state, keys } = await workspace(pack);
    press(state, (current) => current.presentation.select([keys[0]]));
    act(() => row(0).focus());
    window.getSelection()?.selectAllChildren(row(0));
    expect(window.getSelection()?.toString()).not.toBe('');
    expect(on(row(0), 'c', { metaKey: true })).toBe(true);
    await frames();
    expect(written).toEqual([]);
    window.getSelection()?.removeAllRanges();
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
    ['Search rows', () => searchRows()],
    ['a column filter’s popover', () => filterField()],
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

  it('expands the one selected entity with E, asking what the row menu’s Expand asks', async () => {
    const asked = async (by: 'key' | 'menu'): Promise<string[]> => {
      const { state, keys, requests } = await workspace(pack);
      press(state, (current) => current.presentation.select([keys[0]]));
      await frames();
      const before = requests.length;
      if (by === 'key') {
        act(() => row(0).focus());
        on(row(0), 'e');
      } else {
        fireEvent.contextMenu(row(0));
        await frames();
        fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: /^Expand/ }));
      }
      await frames();
      const sent = requests.slice(before).filter((request) => /^(previewExpansion|expandNeighbors) /.test(request));
      document.body.innerHTML = '';
      return sent;
    };
    const byKey = await asked('key');
    expect(byKey.length).toBeGreaterThan(0);
    expect(byKey).toEqual(await asked('menu'));
  });

  it('also runs Focus, Legend, the pointer tools and Invert selection from the grid', async () => {
    const { state, keys } = await workspace(pack);
    const view = () => state.presentation.view.getState();
    press(state, (current) => current.presentation.select([keys[0]]));
    act(() => row(0).focus());
    on(row(0), 'f');
    expect(view().neighborhoodFocus).toBe(keys[0]);
    on(row(0), 'f');
    expect(view().neighborhoodFocus).toBeUndefined();
    const legend = view().legendOpen;
    on(row(0), 'l');
    expect(view().legendOpen).toBe(!legend);
    for (const [key, tool] of [['h', 'pan'], ['b', 'box'], ['v', 'select']] as const) {
      on(row(0), key);
      expect(view().tool).toBe(tool);
    }
    const before = view().selection.size;
    on(row(0), 'i', { metaKey: true, shiftKey: true });
    expect(view().selection.has(keys[0])).toBe(false);
    expect(view().selection.size).not.toBe(before);
  });

  it.each([
    ['Search rows', searchRows],
    ['a column filter’s popover', filterField],
  ])('does not hide with Delete or Backspace typed in %s', async (_, place) => {
    const { state, keys } = await workspace(pack);
    press(state, (current) => current.presentation.select([keys[0]]));
    await frames();
    const field = place();
    expect(on(field, 'Delete')).toBe(true);
    expect(on(field, 'Backspace')).toBe(true);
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

  it.each([
    ['a closed investigation', record(true, 'closed', 'available')],
    ['an open investigation that is read only', record(true, 'open', 'available')],
  ])('disables nothing in %s that an open one leaves enabled', async (_, shownAs) => {
    for (const relationships of [false, true]) {
      const { state, keys, linkKey } = await workspace(pack);
      if (relationships) fireEvent.click(screen.getByRole('tab', { name: /^Relationships/ }));
      press(state, (current) => current.presentation.select([relationships ? linkKey : keys[0]]));
      fireEvent.contextMenu(row(0));
      await frames();
      const before = listed();
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      press(state, (current) => current.describeInvestigation(shownAs));
      fireEvent.contextMenu(row(0));
      await frames();
      expect(listed()).toEqual(before);
      document.body.innerHTML = '';
    }
  });

  it('sends no read with a changed source, from any item of the menu', async () => {
    const { state, keys, calls } = await workspace(pack);
    press(state, (current) => current.describeInvestigation(record(true, 'open', 'repointed')));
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

  it.each(['Why is this relationship here?', 'View supporting records', 'Find paths between endpoints', 'Open source record'])('sends no read with a changed source from a relationship row’s %s', async (name) => {
    const { state, calls } = await workspace(pack);
    press(state, (current) => current.describeInvestigation(record(true, 'open', 'repointed')));
    fireEvent.click(screen.getByRole('tab', { name: /^Relationships/ }));
    await frames();
    const before = calls.length;
    fireEvent.contextMenu(row(0));
    await frames();
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name }));
    await frames();
    expect(calls.slice(before)).toEqual([]);
  });
});
