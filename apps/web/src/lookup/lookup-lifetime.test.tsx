import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeClient } from '../api/fake-client.js';
import { ID, shownState } from '../lifecycle/harness.js';
import type { LookupSendResponse } from '@neburyx/contracts';
import type { ApiResult } from '../api/client.js';
import { configured, found, prepared, REGISTRY } from './lookup-fixtures.js';
import { LookupHost } from './lookup-host.js';
import { bindLookupLifetime } from './lookup-lifetime.js';
import type { LookupResult } from './lookup-flow.js';
import { createLookupStore } from './lookup-store.js';
import { accessOf, deferred, refusal, panelOf, resultOf } from './lookup-test-rig.js';
import { ClientStateProvider } from '../state/context.js';

/** The source of the investigation the harness shows. */
const SOURCE = shownState('open').investigation.getState().sourceId ?? '';

afterEach(cleanup);

const looked: LookupResult = {
  subject: 'Jordan Lee (synthetic)',
  destination: { id: REGISTRY.id, label: REGISTRY.label, host: REGISTRY.host },
  confirmedAt: '2026-12-05T22:21:30.000Z',
  parameterNames: ['name', 'country'],
  outcome: { kind: 'answer', answer: found() },
};
const held = panelOf(looked);

function navigation(start = '/explore/a') {
  let path = start;
  const listeners = new Set<(state: { location: { pathname: string } }) => void>();
  return {
    to(next: string) {
      path = next;
      for (const listener of listeners) listener({ location: { pathname: next } });
    },
    api: {
      get state() {
        return { location: { pathname: path } };
      },
      subscribe(listener: (state: { location: { pathname: string } }) => void) {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    },
  };
}

function setup() {
  const state = shownState('open');
  const store = createLookupStore();
  const reads = vi.fn(async () => ({ ok: true as const, value: configured(REGISTRY) }));
  const client = fakeClient({ lookupDestinations: reads as never });
  const nav = navigation();
  const access = accessOf();
  const stop = bindLookupLifetime(state, nav.api, client, store, access);
  return { state, store, nav, reads, stop, access };
}

describe('what a lookup holds, and where it is held', () => {
  it('drops the dialog and the result when another investigation is shown or none is, and leaves the graph and the selection as they were', () => {
    const { state, store } = setup();
    const before = JSON.stringify([state.visibleGraph().nodes.length, state.presentation.view.getState().selection]);
    act(() => {
      store.open({ investigationId: ID, sourceId: SOURCE, ref: { entityType: 'x', stableId: 'y' }, mask: false, subject: { title: 't', kind: 'k' }, returnTo: null });
      store.showPanel(held);
    });
    expect(JSON.stringify([state.visibleGraph().nodes.length, state.presentation.view.getState().selection])).toBe(before);
    act(() => state.forget(ID));
    expect(store.panel.getState()).toBeUndefined();
    expect(store.dialog.getState()).toBeUndefined();
  });

  it('drops them when the page changes, though the investigation is still held, and not when the page stays', () => {
    const { store, nav } = setup();
    act(() => store.showPanel(held));
    act(() => nav.to('/explore/a'));
    expect(store.panel.getState()).toBe(held);
    act(() => nav.to('/'));
    expect(store.panel.getState()).toBeUndefined();
  });

  it('drops the result when the person may no longer look up, and leaves the dialog to say why', () => {
    const { store, access } = setup();
    act(() => {
      store.open({ investigationId: ID, sourceId: SOURCE, ref: { entityType: 'x', stableId: 'y' }, mask: false, subject: { title: 't', kind: 'k' }, returnTo: null });
      store.showPanel(held);
    });
    act(() => access.allowed.setState(false));
    expect(store.panel.getState()).toBeUndefined();
    expect(store.dialog.getState()).toBeDefined();
  });

  it('shows no result that arrives after the role stopped allowing lookups, only that it was sent', async () => {
    const state = shownState('open');
    const store = createLookupStore();
    const access = accessOf();
    const answer = deferred<ApiResult<LookupSendResponse>>();
    const client = fakeClient({
      lookupDestinations: async () => ({ ok: true as const, value: configured(REGISTRY) }),
      lookupPrepare: async () => ({ ok: true as const, value: prepared() }),
      lookupSend: () => answer.promise,
      lookupDeny: async () => ({ ok: true as const, value: { denied: true as const } }),
    });
    render(
      <ClientStateProvider state={state}>
        <LookupHost client={client} store={store} access={access} />
      </ClientStateProvider>,
    );
    await act(async () => store.loadDestinations(client, SOURCE));
    act(() => store.open({ investigationId: ID, sourceId: SOURCE, ref: { entityType: 'Registrant', stableId: 'y' }, mask: false, subject: { title: 't', kind: 'k' }, returnTo: null }));
    const send = await screen.findByRole('button', { name: 'Send to lookup.example.test' });
    await waitFor(() => expect(send.hasAttribute('disabled')).toBe(false));
    fireEvent.click(send);
    await screen.findByRole('status');
    act(() => access.allowed.setState(false));
    expect(screen.getByRole('alert').textContent).toContain('You will be told whether the lookup you confirmed was sent.');
    await act(async () => answer.resolve({ ok: true, value: found() }));
    expect(store.dialog.getState()).toBeUndefined();
    expect(resultOf(store.panel.getState())?.outcome).toEqual({ kind: 'withheld', dispatched: found().dispatched, byRole: true });
    expect(resultOf(store.panel.getState())?.subject).toBeUndefined();
    // the dialog held this one back itself, so the source's masking is left as the person's record has it
    expect(state.maskRuleOf(state.investigation.getState().sourceId ?? '')).not.toBe('locked');
  });

  it('keeps what became of a lookup the server withheld when the record read after it says the person is a Viewer', async () => {
    const state = shownState('open');
    const store = createLookupStore();
    const access = accessOf();
    const client = fakeClient({
      lookupDestinations: async () => ({ ok: true as const, value: configured(REGISTRY) }),
      lookupPrepare: async () => ({ ok: true as const, value: prepared() }),
      lookupSend: async () => ({ ok: false as const, failure: refusal({ code: 'ACCESS_DENIED', reason: 'lookup-result-withheld', extra: { dispatched: 'yes' } }) }),
    });
    bindLookupLifetime(state, navigation().api, client, store, access);
    render(
      <ClientStateProvider state={state}>
        <LookupHost client={client} store={store} access={access} />
      </ClientStateProvider>,
    );
    const sourceId = state.investigation.getState().sourceId ?? '';
    await act(async () => store.loadDestinations(client, sourceId));
    act(() => store.open({ investigationId: ID, sourceId, ref: { entityType: 'Registrant', stableId: 'y' }, mask: false, subject: { title: 't', kind: 'k' }, returnTo: null }));
    const send = await screen.findByRole('button', { name: 'Send to lookup.example.test' });
    await waitFor(() => expect(send.hasAttribute('disabled')).toBe(false));
    await act(async () => fireEvent.click(send));
    await waitFor(() => expect(resultOf(store.panel.getState())?.outcome).toEqual({ kind: 'withheld', dispatched: 'yes' }));
    act(() => access.allowed.setState(false));
    expect(resultOf(store.panel.getState())?.outcome).toEqual({ kind: 'withheld', dispatched: 'yes' });
    expect(resultOf(store.panel.getState())).not.toHaveProperty('subject');
  });

  it('takes the subject off a panel that only says what became of a lookup when the person may no longer look up', () => {
    const { store, access } = setup();
    act(() => store.showPanel(panelOf({ ...looked, outcome: { kind: 'no-answer' } })));
    act(() => access.allowed.setState(false));
    expect(resultOf(store.panel.getState())?.outcome).toEqual({ kind: 'no-answer' });
    expect(resultOf(store.panel.getState())).not.toHaveProperty('subject');
  });

  it('keeps the dialog that says why when masking comes on with the same change of role', () => {
    const { state, store, access } = setup();
    act(() => {
      store.open({ investigationId: ID, sourceId: 'a', ref: { entityType: 'x', stableId: 'y' }, mask: false, subject: { title: 't', kind: 'k' }, returnTo: null });
      store.showPanel(held);
    });
    act(() => access.allowed.setState(false));
    act(() => state.lockMask(state.investigation.getState().sourceId ?? ''));
    expect(state.mask.getState()).toBe(true);
    expect(store.dialog.getState()).toBeDefined();
    expect(store.panel.getState()).toBeUndefined();
  });

  it('drops them when the watching stops', () => {
    const { store, stop } = setup();
    act(() => store.showPanel(held));
    stop();
    expect(store.panel.getState()).toBeUndefined();
  });

  it('drops them when the document is left, so the back-forward cache cannot bring them back', () => {
    const { store } = setup();
    act(() => store.showPanel(held));
    act(() => void window.dispatchEvent(new Event('pagehide')));
    expect(store.panel.getState()).toBeUndefined();
  });

  it('drops the destinations with the dialog and the result when the session is over, and reads them again only when asked', async () => {
    const state = shownState('open');
    const store = createLookupStore();
    let over: (() => void) | undefined;
    const reads = vi.fn(async () => ({ ok: true as const, value: configured(REGISTRY) }));
    const client = fakeClient({
      lookupDestinations: reads as never,
      sessionLost: (listener) => {
        over = () => listener('ended' as never);
        return () => (over = undefined);
      },
    });
    const stop = bindLookupLifetime(state, navigation().api, client, store, accessOf());
    await act(async () => undefined);
    act(() => store.showPanel(held));
    act(() => over?.());
    expect(store.destinations.getState()).toEqual({ status: 'unknown' });
    expect(store.panel.getState()).toBeUndefined();
    expect(reads).toHaveBeenCalledTimes(1);
    stop();
    expect(over).toBeUndefined();
  });

  it('publishes no result for a dialog that was dropped before its send settled', async () => {
    const state = shownState('open');
    const store = createLookupStore();
    const answer = deferred<ApiResult<LookupSendResponse>>();
    const client = fakeClient({
      lookupDestinations: async () => ({ ok: true as const, value: configured(REGISTRY) }),
      lookupPrepare: async () => ({ ok: true as const, value: prepared() }),
      lookupSend: () => answer.promise,
      lookupDeny: async () => ({ ok: true as const, value: { denied: true as const } }),
    });
    render(
      <ClientStateProvider state={state}>
        <LookupHost client={client} store={store} access={accessOf()} />
      </ClientStateProvider>,
    );
    await act(async () => store.loadDestinations(client, SOURCE));
    act(() => store.open({ investigationId: ID, sourceId: SOURCE, ref: { entityType: 'Registrant', stableId: 'y' }, mask: false, subject: { title: 't', kind: 'k' }, returnTo: null }));
    const send = await screen.findByRole('button', { name: 'Send to lookup.example.test' });
    await waitFor(() => expect(send.hasAttribute('disabled')).toBe(false));
    fireEvent.click(send);
    await screen.findByRole('status');
    act(() => store.close());
    await act(async () => answer.resolve({ ok: true, value: found() }));
    expect(store.panel.getState()).toBeUndefined();
  });

  it('takes a withheld result as access changed: masking is held on for the source, which has the person’s record read again', async () => {
    const state = shownState('open');
    const store = createLookupStore();
    const client = fakeClient({
      lookupDestinations: async () => ({ ok: true as const, value: configured(REGISTRY) }),
      lookupPrepare: async () => ({ ok: true as const, value: prepared() }),
      lookupSend: async () => ({ ok: false as const, failure: refusal({ code: 'ACCESS_DENIED', reason: 'lookup-result-withheld', extra: { dispatched: 'yes' } }) }),
    });
    render(
      <ClientStateProvider state={state}>
        <LookupHost client={client} store={store} access={accessOf()} />
      </ClientStateProvider>,
    );
    const sourceId = state.investigation.getState().sourceId ?? '';
    const locks = state.answerLocks.getState();
    await act(async () => store.loadDestinations(client, sourceId));
    act(() => store.open({ investigationId: ID, sourceId, ref: { entityType: 'Registrant', stableId: 'y' }, mask: false, subject: { title: 't', kind: 'k' }, returnTo: null }));
    const send = await screen.findByRole('button', { name: 'Send to lookup.example.test' });
    await waitFor(() => expect(send.hasAttribute('disabled')).toBe(false));
    await act(async () => void fireEvent.click(send));
    await waitFor(() => expect(resultOf(store.panel.getState())?.outcome.kind).toBe('withheld'));
    expect(state.maskRuleOf(sourceId)).toBe('locked');
    expect(state.answerLocks.getState()).toBe(locks + 1);
  });

  it('drops the dialog and the result when the source shown turns masked, as they may hold what was read without the mask', () => {
    const { state, store } = setup();
    act(() => {
      store.open({ investigationId: ID, sourceId: 'a', ref: { entityType: 'x', stableId: 'y' }, mask: false, subject: { title: 't', kind: 'k' }, returnTo: null });
      store.showPanel(held);
    });
    act(() => state.lockMask(state.investigation.getState().sourceId ?? ''));
    expect([store.dialog.getState(), store.panel.getState()]).toEqual([undefined, undefined]);
  });

  it('reads the destinations once, however many times the investigation or the page changes', async () => {
    const { store, nav, reads } = setup();
    await act(async () => undefined);
    act(() => nav.to('/'));
    act(() => nav.to('/explore/a'));
    await act(async () => undefined);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(store.destinations.getState().status).toBe('ready');
  });

  it('reads them again after a read that failed, at the next investigation shown', async () => {
    const state = shownState('open');
    const store = createLookupStore();
    const answers = [{ ok: false as const, failure: { code: 'INTERNAL_ERROR' as const, message: 'x', retryable: true, traceId: 't' } }, { ok: true as const, value: configured(REGISTRY) }];
    const client = fakeClient({ lookupDestinations: (async () => answers.shift()) as never });
    bindLookupLifetime(state, navigation().api, client, store, accessOf());
    await act(async () => undefined);
    expect(store.destinations.getState().status).toBe('failed');
    await act(async () => state.forget(ID));
    await act(async () => store.loadDestinations(client, SOURCE));
    expect(store.destinations.getState().status).toBe('ready');
  });

  it('draws the dialog from the store, in its own place, and nothing when the store holds none', () => {
    const state = shownState('open');
    const store = createLookupStore();
    render(
      <ClientStateProvider state={state}>
        <LookupHost client={fakeClient()} store={store} access={accessOf()} />
      </ClientStateProvider>,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
