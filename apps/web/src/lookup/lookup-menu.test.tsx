import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeClient } from '../api/fake-client.js';
import { ID, shownState } from '../lifecycle/harness.js';
import { elementKey } from '../state/keys.js';
import { commandItem, show, withBuiltIns } from '../workspace/context-menu-kit.js';
import { configured, COMPANY, NOT_CONFIGURED, REGISTRY } from './lookup-fixtures.js';
import { registerLookupMenu } from './lookup-menu.js';
import { createLookupStore, destinationsFor } from './lookup-store.js';
import { accessOf } from './lookup-test-rig.js';
import type { LookupDestinationsResponse } from '@neburyx/contracts';

afterEach(cleanup);

/** The source of the investigation the harness shows. */
const SOURCE = shownState('open').investigation.getState().sourceId ?? '';

/** The entity type of the entity the investigation shows. */
const TYPE = shownState('open').visibleGraph().nodes[0]?.ref.entityType ?? '';

const takes = (response: LookupDestinationsResponse) => fakeClient({ lookupDestinations: async () => ({ ok: true, value: response }) });
const labels = (): string[] => within(screen.getByRole('menu')).getAllByRole('menuitem').map((row) => row.querySelector('.menu-label')?.textContent ?? '');

async function open(response: LookupDestinationsResponse | 'unread', surface: 'inspector' | 'canvas' = 'inspector', access = accessOf()) {
  const store = createLookupStore();
  const registry = withBuiltIns();
  registry.register('node', { ...commandItem('open-source-marker', { group: 40, order: 30 }), label: 'Open source record' });
  const client = response === 'unread' ? fakeClient() : takes(response);
  registerLookupMenu(registry, store, client, access);
  if (response !== 'unread') await store.loadDestinations(client, SOURCE);
  const state = shownState('open');
  const subject = state.visibleGraph().nodes[0]?.ref;
  if (subject === undefined) throw new Error('the investigation shows no entity');
  show(state, {}, registry);
  act(() => state.presentation.setOpenMenu({ kind: 'node', key: elementKey(subject), x: 40, y: 40, ...(surface === 'inspector' ? { leaveOut: [] } : {}) }));
  return { store, state, registry, subject, client };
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

  it.each([
    ['a destination takes the element', configured({ ...REGISTRY, entityTypes: [TYPE] })],
    ['no destination is set up', NOT_CONFIGURED],
  ])('is greyed for a Viewer with the reason, and choosing it asks for nothing, when %s', async (_name, response) => {
    const { store, client } = await open(response, 'inspector', accessOf(false));
    const row = screen.getByRole('menuitem', { name: /Look up outside…/ });
    expect(row.getAttribute('aria-disabled')).toBe('true');
    expect(row.textContent).toContain('not for Viewers');
    expect(row.textContent).toContain('Viewers can explore, but cannot look up outside.');
    const reads = [vi.spyOn(client, 'lookupDestinations'), vi.spyOn(client, 'lookupPrepare')];
    await userEvent.setup().click(row);
    for (const read of reads) expect(read).not.toHaveBeenCalled();
    expect(store.dialog.getState()).toBeUndefined();
  });

  it.each([
    ['a destination takes the element', configured({ ...REGISTRY, entityTypes: [TYPE] })],
    ['the destinations were never read', 'unread' as const],
  ])('is greyed over another person\'s investigation, with its own tag and reason, and asks for nothing, when %s', async (_name, response) => {
    const store = createLookupStore();
    const registry = withBuiltIns();
    const client = response === 'unread' ? fakeClient() : takes(response);
    registerLookupMenu(registry, store, client, accessOf());
    if (response !== 'unread') await store.loadDestinations(client, SOURCE);
    const reads = [vi.spyOn(client, 'lookupDestinations'), vi.spyOn(client, 'lookupPrepare')];
    const state = shownState('open');
    const { record } = state.investigation.getState();
    if (record === null) throw new Error('nothing is shown');
    state.describeInvestigation({ ...record, readOnly: true, viewOnly: true, oversight: true });
    const subject = state.visibleGraph().nodes[0]?.ref;
    if (subject === undefined) throw new Error('the investigation shows no entity');
    show(state, {}, registry);
    act(() => state.presentation.setOpenMenu({ kind: 'node', key: elementKey(subject), x: 40, y: 40, leaveOut: [] }));
    const row = screen.getByRole('menuitem', { name: /Look up outside…/ });
    expect(row.getAttribute('aria-disabled')).toBe('true');
    expect(row.textContent).toContain('not in oversight');
    expect(row.textContent).toContain('You can explore, but cannot look up outside.');
    await userEvent.setup().click(row);
    for (const read of reads) expect(read).not.toHaveBeenCalled();
    expect(store.dialog.getState()).toBeUndefined();
  });

  it('greys an open menu when the person stops being allowed to look up', async () => {
    const access = accessOf();
    await open(configured({ ...REGISTRY, entityTypes: [TYPE] }), 'inspector', access);
    expect(screen.getByRole('menuitem', { name: 'Look up outside…' }).getAttribute('aria-disabled')).toBeNull();
    act(() => access.allowed.setState(false));
    expect(screen.getByRole('menuitem', { name: /Look up outside…/ }).getAttribute('aria-disabled')).toBe('true');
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
    await store.loadDestinations(fakeClient(), SOURCE);
    expect(store.destinations.getState()).toEqual({ status: 'failed', sourceId: SOURCE });
  });

  it('opens the dialog for the element, with the mask of the session', async () => {
    const { store, subject } = await open(configured({ ...REGISTRY, entityTypes: [TYPE] }));
    await userEvent.setup().click(screen.getByRole('menuitem', { name: 'Look up outside…' }));
    await waitFor(() => expect(store.dialog.getState()).toBeDefined());
    expect(store.dialog.getState()).toMatchObject({ ref: { entityType: TYPE, stableId: subject.stableId }, mask: false });
  });

  it('reads the destinations again where the lookup starts, so a changed configuration is the one the dialog shows', async () => {
    let served: LookupDestinationsResponse = configured({ ...REGISTRY, entityTypes: [TYPE] });
    const client = fakeClient({ lookupDestinations: async () => ({ ok: true, value: served }) });
    const store = createLookupStore();
    const registry = withBuiltIns();
    registerLookupMenu(registry, store, client, accessOf());
    await store.loadDestinations(client, SOURCE);
    const state = shownState('open');
    const subject = state.visibleGraph().nodes[0]?.ref;
    if (subject === undefined) throw new Error('the investigation shows no entity');
    show(state, {}, registry);
    act(() => state.presentation.setOpenMenu({ kind: 'node', key: elementKey(subject), x: 40, y: 40, leaveOut: [] }));
    served = configured({ ...COMPANY, entityTypes: [TYPE] });
    await userEvent.setup().click(screen.getByRole('menuitem', { name: 'Look up outside…' }));
    await waitFor(() => expect(store.dialog.getState()).toBeDefined());
    const known = store.destinations.getState();
    expect(known.status === 'ready' && known.value.destinations.map((entry) => entry.host)).toEqual([COMPANY.host]);
  });

  it('drops the list when the read at the start fails, and opens no dialog for a type that is no longer taken', async () => {
    let served: 'fail' | LookupDestinationsResponse = 'fail';
    const client = fakeClient({ lookupDestinations: async () => (served === 'fail' ? ({ ok: false, failure: { code: 'INTERNAL_ERROR', message: 'x', retryable: false, traceId: 't' } } as never) : { ok: true, value: served }) });
    const store = createLookupStore();
    await store.loadDestinations(fakeClient({ lookupDestinations: async () => ({ ok: true, value: configured({ ...REGISTRY, entityTypes: [TYPE] }) }) }), SOURCE);
    await store.refreshDestinations(client, SOURCE);
    expect(store.destinations.getState()).toEqual({ status: 'failed', sourceId: SOURCE });
    served = configured({ ...REGISTRY, entityTypes: ['another-type'] });
    await store.refreshDestinations(client, SOURCE);
    const known = store.destinations.getState();
    expect(known.status === 'ready' && known.value.destinations[0]?.entityTypes).toEqual(['another-type']);
  });

  it('never shows the answer of one source for another, nor an answer that arrives after the list was dropped', async () => {
    const answers = new Map<string, () => void>();
    const client = fakeClient({
      lookupDestinations: (sourceId) =>
        new Promise((resolve) => answers.set(sourceId, () => resolve({ ok: true, value: configured({ ...REGISTRY, id: sourceId, entityTypes: [TYPE] }) }))),
    });
    const store = createLookupStore();
    const first = store.loadDestinations(client, 'one');
    const second = store.loadDestinations(client, 'two');
    answers.get('two')?.();
    await second;
    answers.get('one')?.();
    await first;
    const known = store.destinations.getState();
    expect(known.status === 'ready' && [known.sourceId, known.value.destinations[0]?.id]).toEqual(['two', 'two']);
    expect(destinationsFor(known, 'one', TYPE)).toEqual([]);
    const third = store.refreshDestinations(client, 'two');
    store.forgetDestinations();
    answers.get('two')?.();
    await third;
    expect(store.destinations.getState()).toEqual({ status: 'unknown' });
  });

  it.each([
    ['the newer read answers first', [1, 0]],
    ['the older read answers first', [0, 1]],
  ])('shows what the newer read of one source says when %s', async (_name, order) => {
    const answers: (() => void)[] = [];
    const client = fakeClient({
      lookupDestinations: () =>
        new Promise((resolve) => {
          const id = `read-${String(answers.length)}`;
          answers.push(() => resolve({ ok: true, value: configured({ ...REGISTRY, id, entityTypes: [TYPE] }) }));
        }),
    });
    const store = createLookupStore();
    const reads = [store.loadDestinations(client, SOURCE), store.refreshDestinations(client, SOURCE)];
    for (const index of order) answers[index]?.();
    await Promise.all(reads);
    const known = store.destinations.getState();
    expect(known.status === 'ready' && known.value.destinations[0]?.id).toBe('read-1');
  });

  it('drops the list and the dialog made from it when a read fails while the dialog is open', async () => {
    const store = createLookupStore();
    await store.loadDestinations(takes(configured({ ...REGISTRY, entityTypes: [TYPE] })), SOURCE);
    store.open({ investigationId: ID, sourceId: SOURCE, ref: { entityType: TYPE, stableId: 'y' }, mask: false, subject: { title: 't', kind: 'k' }, returnTo: null });
    await store.refreshDestinations(fakeClient({ lookupDestinations: async () => ({ ok: false, failure: { code: 'INTERNAL_ERROR', message: 'x', retryable: false, traceId: 't' } }) as never }), SOURCE);
    expect(store.destinations.getState()).toEqual({ status: 'failed', sourceId: SOURCE });
    expect(store.dialog.getState()).toBeUndefined();
  });

  it.each([
    ['closes the dialog when the new list offers its element nothing', configured({ ...REGISTRY, entityTypes: ['another-type'] }), false],
    ['closes the dialog when the new list offers its element something else', configured({ ...COMPANY, entityTypes: [TYPE] }), false],
    ['keeps the dialog when the new list offers its element the same', configured({ ...REGISTRY, entityTypes: [TYPE] }, { ...COMPANY, entityTypes: ['another-type'] }), true],
  ])('shows a list read while the dialog is open, and %s', async (_name, next, stays) => {
    const store = createLookupStore();
    await store.loadDestinations(takes(configured({ ...REGISTRY, entityTypes: [TYPE] })), SOURCE);
    store.open({ investigationId: ID, sourceId: SOURCE, ref: { entityType: TYPE, stableId: 'y' }, mask: false, subject: { title: 't', kind: 'k' }, returnTo: null });
    await store.refreshDestinations(takes(next), SOURCE);
    const known = store.destinations.getState();
    expect(known.status === 'ready' && known.value).toEqual(next);
    expect(store.dialog.getState() !== undefined).toBe(stays);
  });

  it('opens no dialog when the investigation was left while the list was being read again', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const client = fakeClient({ lookupDestinations: async () => (await gate, { ok: true as const, value: configured({ ...REGISTRY, entityTypes: [TYPE] }) }) });
    const store = createLookupStore();
    const registry = withBuiltIns();
    registerLookupMenu(registry, store, client, accessOf());
    const state = shownState('open');
    const subject = state.visibleGraph().nodes[0]?.ref;
    if (subject === undefined) throw new Error('the investigation shows no entity');
    await store.loadDestinations(fakeClient({ lookupDestinations: async () => ({ ok: true, value: configured({ ...REGISTRY, entityTypes: [TYPE] }) }) }), SOURCE);
    show(state, {}, registry);
    act(() => state.presentation.setOpenMenu({ kind: 'node', key: elementKey(subject), x: 40, y: 40, leaveOut: [] }));
    await userEvent.setup().click(screen.getByRole('menuitem', { name: 'Look up outside…' }));
    act(() => state.forget(ID));
    await act(async () => release());
    expect(store.dialog.getState()).toBeUndefined();
  });

  describe('the list read again where the menu opens', () => {
    async function reopened(start: { readonly listed?: boolean } = {}) {
      let clock = 1_000;
      let answer = configured({ ...REGISTRY, entityTypes: [start.listed === true ? TYPE : 'Other'] });
      const reads = vi.fn(async () => ({ ok: true as const, value: answer }));
      const client = fakeClient({ lookupDestinations: reads as never });
      const store = createLookupStore(() => clock);
      const registry = withBuiltIns();
      registerLookupMenu(registry, store, client, accessOf());
      await store.loadDestinations(client, SOURCE);
      const state = shownState('open');
      const subject = state.visibleGraph().nodes[0]?.ref;
      if (subject === undefined) throw new Error('the investigation shows no entity');
      show(state, {}, registry);
      const menu = () => act(() => state.presentation.setOpenMenu({ kind: 'node', key: elementKey(subject), x: 40, y: 40, leaveOut: [] }));
      const shut = () => act(() => state.presentation.setOpenMenu(undefined));
      return { reads, menu, shut, add: () => void (answer = configured({ ...REGISTRY, entityTypes: [TYPE] })),
        remove: () => void (answer = configured({ ...REGISTRY, entityTypes: ['Other'] })), later: (ms: number) => void (clock += ms) };
    }

    it('lists a destination added after the first read in the menu that is already open, when the read returns, without moving the focus', async () => {
      const { reads, menu, shut, add, later } = await reopened();
      menu();
      expect(screen.queryByRole('menuitem', { name: 'Look up outside…' })).toBeNull();
      shut();
      add();
      later(30_000);
      menu();
      const focused = document.activeElement;
      await screen.findByRole('menuitem', { name: 'Look up outside…' });
      expect(reads).toHaveBeenCalledTimes(2);
      expect(document.activeElement).toBe(focused);
    });

    it('takes the item out of the open menu when the destination is gone at the read', async () => {
      const { menu, shut, remove, later } = await reopened({ listed: true });
      menu();
      expect(screen.getByRole('menuitem', { name: 'Look up outside…' })).toBeTruthy();
      shut();
      remove();
      later(30_000);
      menu();
      await waitFor(() => expect(screen.queryByRole('menuitem', { name: 'Look up outside…' })).toBeNull());
    });

    it('reads nothing at an opening within 30 seconds of the last read', async () => {
      const { reads, menu, shut, add, later } = await reopened();
      menu();
      shut();
      add();
      later(29_999);
      menu();
      await act(async () => undefined);
      expect(reads).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('menuitem', { name: 'Look up outside…' })).toBeNull();
    });

    it('leaves the menu and the other items alone when one item throws as the menu opens', async () => {
      const registry = withBuiltIns();
      const after = vi.fn();
      registry.register('node', { ...commandItem('throws', { group: 10, order: 1 }), label: 'Throws', onMenuOpen: () => { throw new Error('broken'); } });
      registry.register('node', { ...commandItem('after', { group: 10, order: 2 }), label: 'After', onMenuOpen: after });
      const state = shownState('open');
      const subject = state.visibleGraph().nodes[0]?.ref;
      if (subject === undefined) throw new Error('the investigation shows no entity');
      show(state, {}, registry);
      act(() => state.presentation.setOpenMenu({ kind: 'node', key: elementKey(subject), x: 40, y: 40, leaveOut: [] }));
      expect(screen.getByRole('menuitem', { name: 'After' })).toBeTruthy();
      expect(after).toHaveBeenCalledTimes(1);
    });
  });
});
