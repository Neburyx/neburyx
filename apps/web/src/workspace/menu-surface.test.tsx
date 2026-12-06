import { act, cleanup, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createClientState } from '../state/client-state.js';
import { commandItem, load, nodeKey, show, withBuiltIns } from './context-menu-kit.js';
import type { MenuRegistry } from './menu-registry.js';

afterEach(cleanup);

function registryWith(): MenuRegistry {
  const registry = withBuiltIns();
  registry.register('node', { ...commandItem('plain-item', { group: 90 }), label: 'Plain item' });
  registry.register('node', { ...commandItem('inspector-item', { group: 90, order: 20 }), label: 'Inspector item', surface: 'inspector' });
  return registry;
}

const labels = (): string[] => within(screen.getByRole('menu')).getAllByRole('menuitem').map((row) => row.querySelector('.menu-label')?.textContent ?? '');

function open(leaveOut: readonly string[] | undefined) {
  const state = createClientState();
  load(state);
  show(state, {}, registryWith());
  act(() => state.presentation.setOpenMenu({ kind: 'node', key: nodeKey('n1'), x: 40, y: 40, ...(leaveOut === undefined ? {} : { leaveOut }) }));
}

describe('an item that belongs to one surface', () => {
  it('is listed in the inspector\'s menu, the node menu opened with the header\'s own items left out, and an item without a surface is listed there too', () => {
    open([]);
    expect(labels()).toContain('Inspector item');
    expect(labels()).toContain('Plain item');
  });

  it('is not listed in the node menu of the canvas, where an item without a surface is listed as before', () => {
    open(undefined);
    expect(labels()).not.toContain('Inspector item');
    expect(labels()).toContain('Plain item');
    expect(labels()).toContain('Expand neighbors');
  });

  it('leaves the items of the built-in menus as they were, in the inspector\'s menu and in the canvas menu', () => {
    open(undefined);
    const canvas = labels().filter((label) => label !== 'Plain item');
    cleanup();
    open([]);
    const inspector = labels().filter((label) => label !== 'Plain item' && label !== 'Inspector item');
    expect(inspector).toEqual(canvas);
  });
});
