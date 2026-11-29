import { act, fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { placeholderNode } from '../draft/unmapped.js';
import { edgeKey, elementKey } from '../state/keys.js';
import type { Platform } from '../workspace/key-spec.js';
import { PACKS, packEdge, packNode, packOf, type PackName } from './table-kit.js';
import { open, press, tableWorkspace } from './table-workspace-kit.js';

async function workspace(name: PackName, platform: Platform = 'mac') {
  const pack = packOf(name);
  const [first, second] = pack.types;
  const [a, b, c] = [packNode('a', first.type), packNode('b', second.type), packNode('c', second.type)];
  const links = [packEdge('out', a, b), packEdge('other', b, c)];
  const shown = await tableWorkspace(pack, [a, b, c], links, {}, platform, true);
  open();
  return { ...shown, keys: [a, b, c].map((node) => elementKey(node.ref)), linkKeys: links.map((link) => edgeKey(link.ref)) };
}

const region = (): HTMLElement => screen.getByRole('region', { name: 'Table' });
const row = (at: number): HTMLElement => {
  const found = within(screen.getByRole('grid')).getAllByRole('row')[at + 1];
  if (found === undefined) throw new Error(`no row ${at}`);
  return found;
};
const tab = (name: RegExp): void => void fireEvent.click(within(region()).getByRole('tab', { name }));
const frames = (): Promise<void> => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 80))));
const menuAt = async (at: number): Promise<void> => {
  fireEvent.contextMenu(row(at));
  await frames();
};
const menu = (): HTMLElement => screen.getByRole('menu');
/** The menu as it reads: each item's text, and a line where parts are divided. */
const reads = (): string[] => [...menu().querySelectorAll('[role="menuitem"], [role="separator"]')].map((part) => (part.getAttribute('role') === 'separator' ? '—' : (part.textContent ?? '')));
const item = (name: RegExp): HTMLElement => within(menu()).getByRole('menuitem', { name });
const disabled = (name: RegExp): boolean => item(name).getAttribute('aria-disabled') === 'true';
const choose = async (name: RegExp): Promise<void> => {
  fireEvent.click(item(name));
  await frames();
};
const barButton = (name: string): HTMLElement => within(screen.getByRole('toolbar', { name: 'Selection actions' })).getByRole('button', { name });

describe.each(PACKS)('the actions of a row, on the %s pack', (pack) => {
  describe('what each menu lists', () => {
    it('offers one entity the way in, Inspect, the bar’s actions on it, without Group or Compare', async () => {
      await workspace(pack);
      await menuAt(0);
      expect(screen.getByRole('menu', { name: 'Title a' })).toBeTruthy();
      expect(reads()).toEqual(['Show relationships', '—', 'Inspect↵', '—', 'ExpandE', 'Paths between', 'PinP', 'Hide⌫']);
    });

    it('offers several the selection’s menu: how many, Inspect of the row pressed by name, then the actions', async () => {
      const { state, keys } = await workspace(pack);
      press(state, (current) => current.presentation.select([keys[0] ?? '', keys[1] ?? '']));
      await menuAt(1);
      expect(screen.getByRole('menu', { name: '2 selected' })).toBeTruthy();
      expect(reads()).toEqual(['Inspect Title b↵', '—', 'Expand', 'Paths between', 'Compare', 'PinP', 'Hide⌫']);
    });

    it('lists the same menu for a mixed selection, without Compare', async () => {
      const { state, keys, linkKeys } = await workspace(pack);
      press(state, (current) => current.presentation.select([keys[0] ?? '', linkKeys[0] ?? '']));
      await menuAt(0);
      expect(reads()).toEqual(['Inspect Title a↵', '—', 'Expand', 'Paths between', 'PinP', 'Hide⌫']);
    });

    it('names a row’s menu about itself alone when the selection does not hold it', async () => {
      const { state, keys } = await workspace(pack);
      press(state, (current) => current.presentation.select([keys[0] ?? '', keys[1] ?? '']));
      await menuAt(2);
      expect(screen.getByRole('menu', { name: 'Title c' })).toBeTruthy();
      expect([...state.presentation.view.getState().selection]).toEqual([keys[2]]);
    });

    it('offers one relationship the ways to its ends, Inspect and the canvas’s own relationship items, with Enter only on Inspect', async () => {
      const { menus } = await workspace(pack);
      tab(/^Relationships/);
      await menuAt(0);
      expect(reads()).toEqual(['Open Title a (From)', 'Open Title b (To)', '—', 'Inspect↵', '—', 'Why is this relationship here?', 'View supporting records', '—', 'Find paths between endpoints']);
      // the canvas keeps its own Enter on the item
      expect(menus.view.getState().get('relationship')?.find((entry) => entry.id === 'why-this-relationship')?.hint).toBe('↵');
    });

    it('reads a relationship’s items from the canvas’s registrations, so a new one stands in both', async () => {
      const { menus } = await workspace(pack);
      tab(/^Relationships/);
      act(() => void menus.register('relationship', { id: 'added', label: 'Added to the canvas', icon: null, group: 40, order: 5, run: () => undefined }));
      act(() => void menus.register('relationship', { id: 'stand', label: 'A stand-in', icon: null, group: 40, order: 6, devOnly: true, run: () => undefined }));
      await menuAt(0);
      expect(reads().at(-1)).toBe('Added to the canvas');
      expect(reads()).not.toContain('A stand-in');
    });
  });

  describe('the hints and states', () => {
    it('shows E only with exactly one entity selected, and Del for the hide key away from macOS', async () => {
      const { state, keys } = await workspace(pack, 'other');
      await menuAt(0);
      expect(item(/^Expand/).querySelector('.menu-hint')?.textContent).toBe('E');
      expect(item(/^Hide/).querySelector('.menu-hint')?.textContent).toBe('Del');
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      press(state, (current) => current.presentation.select([keys[0] ?? '', keys[1] ?? '']));
      await menuAt(0);
      expect(item(/^Expand/).querySelector('.menu-hint')).toBeNull();
    });

    it('disables Expand for an entity that is no longer mapped, as the entity menu does', async () => {
      const given = packOf(pack);
      const gone = placeholderNode('a', { t: given.types[0].type, id: 'gone' });
      await tableWorkspace(given, [gone, packNode('kept', given.types[0].type)], [], {}, 'mac', true);
      open();
      await menuAt(0);
      expect(disabled(/^Expand/)).toBe(true);
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      await menuAt(1);
      expect(disabled(/^Expand/)).toBe(false);
    });

    it('disables Pin for a selection with no entity', async () => {
      const { state, linkKeys } = await workspace(pack);
      tab(/^Relationships/);
      press(state, (current) => current.presentation.select([linkKeys[0] ?? '', linkKeys[1] ?? '']));
      await menuAt(0);
      expect(disabled(/^Pin/)).toBe(true);
    });
  });

  describe('Hide and Pin from a row', () => {
    it.each(['Pin', 'Hide'])('does with %s what the bar does, and asks the source for the same', async (name) => {
      const outcome = async (from: 'row' | 'bar') => {
        const { state, keys, calls } = await workspace(pack);
        press(state, (current) => current.presentation.select([keys[0] ?? '', keys[1] ?? '']));
        await frames();
        const before = calls.length;
        if (from === 'row') {
          await menuAt(0);
          await choose(new RegExp(`^${name}`));
        } else {
          fireEvent.click(barButton(name));
          await frames();
        }
        const view = state.presentation.view.getState();
        const result = { pins: [...view.pins], hidden: [...view.hidden], selection: [...view.selection], calls: calls.slice(before) };
        document.body.innerHTML = '';
        return result;
      };
      const byRow = await outcome('row');
      const byBar = await outcome('bar');
      expect(byRow).toEqual(byBar);
      expect(name === 'Pin' ? byRow.pins : byRow.hidden).toHaveLength(2);
    });

    it('hides the one entity of a single row, and leaves the others', async () => {
      const { state, keys } = await workspace(pack);
      await menuAt(1);
      await choose(/^Hide/);
      expect([...state.presentation.view.getState().hidden]).toEqual([keys[1]]);
      expect(screen.queryByRole('menu')).toBeNull();
    });
  });
});
