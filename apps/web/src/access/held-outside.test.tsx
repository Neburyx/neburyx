import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ApiResult } from '../api/client.js';
import { LookupDialog } from '../lookup/lookup-dialog.js';
import { found, REGISTRY } from '../lookup/lookup-fixtures.js';
import type { PanelState } from '../lookup/lookup-flow.js';
import { LookupPanelContent } from '../lookup/lookup-panel-content.js';
import { createLookupStore } from '../lookup/lookup-store.js';
import { accessOf, backend, deferred, REQUEST, type Behaviour } from '../lookup/lookup-test-rig.js';
import { definitionOk, settle } from '../patterns/patterns-kit.js';
import { ran, runWorkspace } from '../patterns/run/run-kit.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { me } from '../test-utils.js';
import { CLEARED_LINE, HELD_RETRY, UNCHECKED_LINE } from './copy.js';
import { askedNow } from './held-access.js';
import { heldRecord, OTHER_ALLOWANCE, OTHER_IDENTITY, TAGS, under } from './held-kit.js';

const flush = async (): Promise<void> => act(async () => undefined);

afterEach(() => cleanup());

describe('an outside lookup on the page, when access changes', () => {
  async function dialog(behaviour: Behaviour = {}) {
    const state = createClientState();
    const record = heldRecord(state);
    await flush();
    const made = backend([REGISTRY], behaviour);
    const finished = vi.fn<(panel: PanelState | undefined) => void>();
    render(
      <ClientStateProvider state={state}>
        <LookupDialog client={made.client} access={accessOf()} request={REQUEST} destinations={[REGISTRY]} finish={finished} />
      </ClientStateProvider>,
    );
    const send = () => screen.queryByRole('button', { name: 'Send to lookup.example.test' });
    await waitFor(() => expect(send()?.hasAttribute('disabled')).toBe(false));
    return { ...made, record, finished, send, box: () => screen.getByRole('dialog') };
  }

  it.each([
    ['another allowance', OTHER_ALLOWANCE, CLEARED_LINE],
    ['another source', OTHER_IDENTITY, UNCHECKED_LINE],
  ])('drops and declines what was prepared under %s, and prepares nothing by itself', async (_name, tags, line) => {
    const h = await dialog();
    await h.record.change(tags);
    expect(within(h.box()).getByText(line)).toBeTruthy();
    expect(h.send()).toBeNull();
    expect(h.box().textContent).not.toContain('Jordan Lee');
    await waitFor(() => expect(h.open.size).toBe(0));
    expect(h.calls.filter((call) => call.startsWith('prepare:'))).toHaveLength(1);
  });

  it('keeps what was prepared and offers no send while the source has no tag', async () => {
    const h = await dialog();
    await h.record.change(undefined);
    expect(h.send()).toBeNull();
    expect(within(h.box()).getByRole('button', { name: HELD_RETRY })).toBeTruthy();
    await h.record.change(TAGS);
    expect(h.send()).not.toBeNull();
    expect(h.calls.filter((call) => call.startsWith('prepare:'))).toHaveLength(1);
  });

  it('discards the answer of a send that was on its way', async () => {
    const answer = deferred<ApiResult<ReturnType<typeof found>>>();
    const h = await dialog({ send: () => answer.promise });
    await userEvent.click(h.send() as HTMLElement);
    await h.record.change(OTHER_ALLOWANCE);
    await act(async () => answer.resolve({ ok: true, value: found() }));
    expect(h.finished).not.toHaveBeenCalled();
    expect(within(h.box()).getByText(CLEARED_LINE)).toBeTruthy();
  });

  async function panel() {
    const state = createClientState();
    const record = heldRecord(state);
    await flush();
    const store = createLookupStore();
    const answer = found();
    store.showPanel({ subject: 'Jordan Lee (synthetic)', destination: answer.destination, confirmedAt: '2026-12-05T10:00:00.000Z', parameterNames: ['name'], made: askedNow(state, 'a'), outcome: { kind: 'answer', answer } });
    render(
      <ClientStateProvider state={state}>
        <LookupPanelContent store={store} />
      </ClientStateProvider>,
    );
    const item = () => screen.queryByRole('region', { name: /^Item 1 of/ });
    return { record, store, item };
  }

  it('clears the result in the panel, and keeps nothing of it', async () => {
    const h = await panel();
    expect(h.item()).not.toBeNull();
    await h.record.change(OTHER_ALLOWANCE);
    expect(h.item()).toBeNull();
    expect(screen.getByText(CLEARED_LINE)).toBeTruthy();
    expect(screen.queryByText('Jordan Lee (synthetic)')).toBeNull();
    expect(screen.queryByText('This result is not saved. Closing discards it.')).toBeNull();
    expect(h.store.panel.getState()).toMatchObject({ parameterNames: [], outcome: { kind: 'cleared', why: 'changed' } });
    expect(h.store.panel.getState()?.subject).toBeUndefined();
  });

  it('keeps the result and does not draw it while the source has no tag', async () => {
    const h = await panel();
    await h.record.change(undefined);
    expect(h.item()).toBeNull();
    expect(screen.queryByText('Jordan Lee (synthetic)')).toBeNull();
    await h.record.change(TAGS);
    expect(h.item()).not.toBeNull();
  });
});

describe('a pattern run on the page, when access changes', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => {
    cleanup();
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  async function result() {
    const signedIn = me({ identityMode: 'user_based', sources: [under({ sourceId: 'a', viewSensitive: true, maskedByPolicy: false, canReveal: false, synthetic: true }, TAGS)] });
    const runs = vi.fn(async () => ({ ok: true as const, value: definitionOk(['acc-2']) }));
    const kit = await runWorkspace({ me: signedIn, runDefinition: runs });
    const record = heldRecord(kit.state);
    await settle();
    await ran();
    const shown = () => screen.queryByRole('button', { name: 'Edit pattern' });
    expect(shown()).not.toBeNull();
    return { record, runs, shown };
  }

  it('drops the result with its line when the allowance changes, and runs nothing', async () => {
    const h = await result();
    await h.record.change(OTHER_ALLOWANCE);
    await settle();
    expect(h.shown()).toBeNull();
    expect(screen.getByText(CLEARED_LINE)).toBeTruthy();
    expect(h.runs).toHaveBeenCalledTimes(1);
  });

  it('keeps the result and does not draw it while the source has no tag', async () => {
    const h = await result();
    await h.record.change(undefined);
    expect(h.shown()).toBeNull();
    expect(screen.getByRole('button', { name: HELD_RETRY })).toBeTruthy();
    await h.record.change(TAGS);
    expect(h.shown()).not.toBeNull();
    expect(h.runs).toHaveBeenCalledTimes(1);
  });
});
