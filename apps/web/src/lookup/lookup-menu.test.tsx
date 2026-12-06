import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeClient } from '../api/fake-client.js';
import { shownState } from '../lifecycle/harness.js';
import { elementKey } from '../state/keys.js';
import { commandItem, show, withBuiltIns } from '../workspace/context-menu-kit.js';
import { configured, COMPANY, NOT_CONFIGURED, REGISTRY } from './lookup-fixtures.js';
import { registerLookupMenu } from './lookup-menu.js';
import { createLookupStore } from './lookup-store.js';
import type { LookupDestinationsResponse } from '@neburyx/contracts';

afterEach(cleanup);

/** The entity type of the entity the investigation shows. */
const TYPE = shownState('open').visibleGraph().nodes[0]?.ref.entityType ?? '';

const takes = (response: LookupDestinationsResponse) => fakeClient({ lookupDestinations: async () => ({ ok: true, value: response }) });
const labels = (): string[] => within(screen.getByRole('menu')).getAllByRole('menuitem').map((row) => row.querySelector('.menu-label')?.textContent ?? '');

async function open(response: LookupDestinationsResponse | 'unread', surface: 'inspector' | 'canvas' = 'inspector') {
  const store = createLookupStore();
  const registry = withBuiltIns();
  registry.register('node', { ...commandItem('open-source-marker', { group: 40, order: 30 }), label: 'Open source record' });
  registerLookupMenu(registry, store);
  if (response !== 'unread') await store.loadDestinations(takes(response));
  const state = shownState('open');
  const subject = state.visibleGraph().nodes[0]?.ref;
  if (subject === undefined) throw new Error('the investigation shows no entity');
  show(state, {}, registry);
  act(() => state.presentation.setOpenMenu({ kind: 'node', key: elementKey(subject), x: 40, y: 40, ...(surface === 'inspector' ? { leaveOut: [] } : {}) }));
  return { store, state, registry, subject };
}

describe('Look up outside… in the menus', () => {
  it('is an enabled item after Open source record in the inspector\'s menu, set apart from the group above it', async () => {
    await open(configured({ ...REGISTRY, entityTypes: [TYPE] }));
    const names = labels();
    expect(names.at(-1)).toBe('Look up outside…');
    expect(names.indexOf('Look up outside…')).toBeGreaterThan(names.indexOf('Open source record'));
    expect(screen.getByRole('menuitem', { name: 'Look up outside…' }).getAttribute('aria-disabled')).toBeNull();
    expect(within(screen.getByRole('menu')).getAllByRole('separator').length).toBeGreaterThan(0);
  });

  it('is not in the menu of the canvas', async () => {
    await open(configured({ ...REGISTRY, entityTypes: [TYPE] }), 'canvas');
    expect(labels()).not.toContain('Look up outside…');
  });

  it('is not an item of the relationship menu, whatever the destinations take', async () => {
    const { registry } = await open(configured({ ...REGISTRY, entityTypes: [TYPE] }));
    expect(registry.view.getState().get('relationship')?.some((entry) => entry.id === 'look-up-outside') ?? false).toBe(false);
  });

  it('is greyed with its tag and reason when no destination is set up, and choosing it asks for nothing', async () => {
    const { store } = await open(NOT_CONFIGURED);
    const row = screen.getByRole('menuitem', { name: /Look up outside…/ });
    expect(row.getAttribute('aria-disabled')).toBe('true');
    expect(row.textContent).toContain('Not set up');
    expect(row.textContent).toContain('No destination is set up. An operator can add one.');
    await userEvent.setup().click(row);
    expect(store.dialog.getState()).toBeUndefined();
  });

  it('is hidden, not greyed, when destinations are set up and none takes the type of the element', async () => {
    await open(configured({ ...COMPANY, entityTypes: ['another-type'] }));
    expect(labels()).not.toContain('Look up outside…');
  });

  it('is hidden while the destinations are not known, and after a read that failed', async () => {
    await open('unread');
    expect(labels()).not.toContain('Look up outside…');
    cleanup();
    const store = createLookupStore();
    await store.loadDestinations(fakeClient());
    expect(store.destinations.getState()).toEqual({ status: 'failed' });
  });

  it('opens the dialog for the element, with the mask of the session', async () => {
    const { store, subject } = await open(configured({ ...REGISTRY, entityTypes: [TYPE] }));
    await userEvent.setup().click(screen.getByRole('menuitem', { name: 'Look up outside…' }));
    await waitFor(() => expect(store.dialog.getState()).toBeDefined());
    expect(store.dialog.getState()).toMatchObject({ ref: { entityType: TYPE, stableId: subject.stableId }, mask: false });
  });
});
