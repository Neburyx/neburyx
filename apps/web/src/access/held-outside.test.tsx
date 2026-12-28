import { fakeClient } from '../api/fake-client.js';
import { ApiClientProvider } from '../api/client-context.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ApiResult } from '../api/client.js';
import { LookupDialog } from '../lookup/lookup-dialog.js';
import { configured, found, prepared, REGISTRY } from '../lookup/lookup-fixtures.js';
import type { PanelState } from '../lookup/lookup-flow.js';
import { LookupPanelContent } from '../lookup/lookup-panel-content.js';
import { createLookupStore } from '../lookup/lookup-store.js';
import { accessOf, backend, deferred, REQUEST, resultOf, type Behaviour } from '../lookup/lookup-test-rig.js';
import { PREVIEW, definitionOk, settle, heavyRun, okRun, openBuiltIn, patternsWorkspace, selectAccount, setNumber, choosePreset } from '../patterns/patterns-kit.js';
import { ran, runWorkspace } from '../patterns/run/run-kit.js';
import { createClientState } from '../state/client-state.js';
import type { HeldUnder } from './held-made.js';
import { ClientStateProvider } from '../state/context.js';
import { me } from '../test-utils.js';
import { SOURCE_UNAVAILABLE_ENTRIES } from '@neburyx/contracts';
import { CLEARED_LINE, HELD_RETRY, UNCHECKED_LINE } from './copy.js';
import { hold } from './gate.js';
import { ACCESS, heldRecord, OTHER_ALLOWANCE, OTHER_IDENTITY, TAGS, under } from './held-kit.js';
import { refReads } from './held-restricted-kit.js';

const flush = async (): Promise<void> => act(async () => undefined);

afterEach(() => cleanup());

describe('an outside lookup on the page, when access changes', () => {
  async function dialog(behaviour: Behaviour = {}) {
    const state = createClientState();
    const record = heldRecord(state);
    await flush();
    const made = backend([REGISTRY], { prepare: () => Promise.resolve({ ok: true, value: under(prepared(), TAGS) }), ...behaviour });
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

  it('covers what was prepared and offers no send while the source has no tag, and prepares nothing again', async () => {
    const h = await dialog();
    await h.record.change(undefined);
    expect(h.send()).toBeNull();
    expect(within(h.box()).getByRole('button', { name: HELD_RETRY })).toBeTruthy();
    await h.record.change(TAGS);
    expect(h.send()).not.toBeNull();
    expect(h.calls.filter((call) => call.startsWith('prepare:'))).toHaveLength(1);
  });

  it('keeps nothing of a result whose answer was made under another access than its preparation, even once the record gives that one', async () => {
    const answer = deferred<ApiResult<ReturnType<typeof found>>>();
    const h = await dialog({ send: () => answer.promise });
    await userEvent.click(h.send() as HTMLElement);
    await flush();
    h.record.changeQuietly(OTHER_ALLOWANCE);
    await act(async () => answer.resolve({ ok: true, value: under(found(), OTHER_ALLOWANCE) }));
    await flush();
    const [panel] = h.finished.mock.calls[0] ?? [];
    expect(panel === undefined ? 'nothing' : resultOf(panel)).toBeUndefined();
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

  async function panel({ restricted = false } = {}) {
    const state = createClientState();
    const record = heldRecord(state, { restricted });
    const reads = refReads();
    await flush();
    const store = createLookupStore();
    const answer = found();
    const result = { subject: 'Jordan Lee (synthetic)', destination: answer.destination, confirmedAt: '2026-12-05T10:00:00.000Z', parameterNames: ['name'], outcome: { kind: 'answer' as const, answer } };
    const named = { refs: { entities: [{ sourceId: 'a', entityType: 'Registrant', stableId: 'r-1' }], edges: [], aggregates: [], derived: [] }, mask: false };
    store.showPanel({ kind: 'answer', held: hold({ sourceId: 'a', under: TAGS }, result, { named, fresh: true }) });
    const view = () =>
      render(
        <ApiClientProvider client={fakeClient({ readRefs: reads.readRefs })}>
          <ClientStateProvider state={state}>{record.within(<LookupPanelContent store={store} />)}</ClientStateProvider>
        </ApiClientProvider>,
      );
    let shown = view();
    const reopen = async () => {
      shown.unmount();
      await act(async () => {
        shown = view();
      });
      await flush();
    };
    const item = () => screen.queryByRole('region', { name: /^Item 1\b/ });
    return { record, store, item, reads, reopen };
  }

  it('clears the result in the panel, and keeps nothing of it', async () => {
    const h = await panel();
    expect(h.item()).not.toBeNull();
    await h.record.change(OTHER_ALLOWANCE);
    expect(h.item()).toBeNull();
    expect(screen.getByText(CLEARED_LINE)).toBeTruthy();
    expect(screen.queryByText('Jordan Lee (synthetic)')).toBeNull();
    expect(screen.queryByText('This result is not saved. Closing discards it.')).toBeNull();
    expect(resultOf(h.store.panel.getState())).toBeUndefined();
  });

  it('covers the result while the source has no tag, keeps it, and draws it again once the tag is back', async () => {
    const h = await panel();
    await h.record.change(undefined);
    expect(h.item()).toBeNull();
    expect(screen.queryByText('Jordan Lee (synthetic)')).toBeNull();
    expect(screen.getByRole('button', { name: HELD_RETRY })).toBeTruthy();
    await h.reopen();
    expect(h.item()).toBeNull();
    expect(screen.queryByText('Jordan Lee (synthetic)')).toBeNull();
    await h.record.change(TAGS);
    expect(h.item()).not.toBeNull();
  });

  it('reads the record before it draws the result again, for every person', async () => {
    const h = await panel();
    h.record.changeQuietly(OTHER_ALLOWANCE);
    await h.reopen();
    expect(h.item()).toBeNull();
  });

  it('draws a result as it arrives, and reads the entity it names before it draws it again, for a person for whom a type is restricted', async () => {
    const h = await panel({ restricted: true });
    await flush();
    expect(h.reads.calls).toEqual([]);
    expect(h.item()).not.toBeNull();
    expect(screen.getByRole('region', { name: /^Item 1 of \d+$/ })).toBeTruthy();
    expect(screen.getByText(/· \d+ items?$/)).toBeTruthy();
    await h.reopen();
    expect(h.reads.calls.map((call) => call.entities.map((ref) => ref.stableId))).toEqual([['r-1']]);
    expect(screen.getByRole('region', { name: 'Item 1' })).toBeTruthy();
    expect(screen.queryByText(/· \d+ items?$/)).toBeNull();
  });

  it('keeps nothing of a result whose entity no longer resolves', async () => {
    const h = await panel({ restricted: true });
    h.reads.remove('r-1');
    await h.reopen();
    expect(h.item()).toBeNull();
    expect(screen.getByText(UNCHECKED_LINE)).toBeTruthy();
    expect(screen.queryByText('Jordan Lee (synthetic)')).toBeNull();
    expect(resultOf(h.store.panel.getState())).toBeUndefined();
  });

  it('keeps a result it cannot check and draws it after Try again', async () => {
    const h = await panel({ restricted: true });
    h.reads.fail('SOURCE_UNAVAILABLE');
    await h.reopen();
    expect(h.item()).toBeNull();
    expect(screen.queryByText('Jordan Lee (synthetic)')).toBeNull();
    h.reads.fail(undefined);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(h.item()).not.toBeNull();
  });
});

describe('the destinations of a lookup, which are cut to what the person may read', () => {
  async function loaded(tags: HeldUnder | undefined) {
    const state = createClientState();
    heldRecord(state);
    await flush();
    const store = createLookupStore(Date.now, state);
    await store.loadDestinations(fakeClient({ lookupDestinations: async () => ({ ok: true, value: under(configured(REGISTRY), tags) }) }), 'a');
    return store.destinations.getState().status;
  }

  it.each([
    ['under the access the record gives', TAGS, 'ready'],
    ['under another allowance', OTHER_ALLOWANCE, 'failed'],
    ['under another source', OTHER_IDENTITY, 'failed'],
    ['with no access named', undefined, 'failed'],
  ] as const)('keeps a list made %s only where it may be offered', async (_name, tags, status) => {
    expect(await loaded(tags)).toBe(status);
  });
});

const COVERED = SOURCE_UNAVAILABLE_ENTRIES.unreachable.message;

// a signed-in reply carries the tags of the access it was made under
const preview = async () => ({ ok: true as const, value: under({ status: 'ok' as const, preview: PREVIEW }, TAGS) });

describe('a pattern run on the page, when access changes', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => {
    cleanup();
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  async function result() {
    const signedIn = me({ identityMode: 'user_based', sources: [under({ sourceId: 'a', viewSensitive: true, maskedByPolicy: false, canReveal: false, synthetic: true }, TAGS)] });
    const runs = vi.fn(async () => ({ ok: true as const, value: under(definitionOk(['acc-2']), TAGS) }));
    const kit = await runWorkspace({ me: signedIn, preview, runDefinition: runs });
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

  it('covers the result while the source has no tag, and brings it back with the same tag, running nothing', async () => {
    const h = await result();
    await h.record.change(undefined);
    expect(h.shown()).toBeNull();
    expect(screen.getByText(COVERED)).toBeTruthy();
    await h.record.change(TAGS);
    expect(h.shown()).not.toBeNull();
    expect(h.runs).toHaveBeenCalledTimes(1);
  });
});

describe('a pattern run shown again to a person for whom a type is restricted', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => {
    cleanup();
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  async function twoPages() {
    const source = { sourceId: 'a', viewSensitive: true, maskedByPolicy: false, canReveal: false, synthetic: true, reusable: false, access: ACCESS };
    const signedIn = me({ identityMode: 'user_based', sources: [under(source, TAGS)] });
    const runs = vi.fn(async (request: { readonly cursor?: string | undefined }) => ({ ok: true as const, value: under(definitionOk([request.cursor === undefined ? 'acc-2' : 'acc-3'], request.cursor === undefined ? { nextCursor: 'more' } : {}), TAGS) }));
    const reads = refReads();
    const kit = await runWorkspace({ me: signedIn, preview, runDefinition: runs, readRefs: reads.readRefs });
    const record = heldRecord(kit.state, { restricted: true });
    await settle();
    await ran();
    const press = async (name: RegExp) => {
      await userEvent.click(screen.getByRole('button', { name }));
      await settle();
    };
    const figure = () => document.querySelector('.run-figure');
    const matches = () => screen.queryByRole('list', { name: 'Matches' });
    return { record, reads, runs, press, figure, matches };
  }

  it('reads a kept page by reference before it is turned back to, and draws it without figures', async () => {
    const h = await twoPages();
    await h.press(/^Next/);
    expect(h.figure()).not.toBeNull();
    expect(h.reads.calls).toEqual([]);
    await h.press(/Previous$/);
    expect(h.reads.calls).toHaveLength(1);
    expect(h.matches()).not.toBeNull();
    expect(h.figure()).toBeNull();
    expect(screen.getByRole('heading', { name: 'Matches' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add to graph' })).toBeTruthy();
    expect(h.runs).toHaveBeenCalledTimes(2);
  });

  it('keeps nothing of the run once something it names no longer resolves', async () => {
    const h = await twoPages();
    h.reads.remove('acc-2');
    await h.press(/^Next/);
    await h.press(/Previous$/);
    expect(h.matches()).toBeNull();
    expect(screen.getByText(UNCHECKED_LINE)).toBeTruthy();
    expect(h.runs).toHaveBeenCalledTimes(2);
  });

  it('is checked before it is drawn once the source has a tag again, and offers Try again while the source cannot be reached', async () => {
    const h = await twoPages();
    await h.press(/^Next/);
    // shown again after being covered: it waits for a tag, and then for the check
    await h.record.change(undefined);
    expect(h.matches()).toBeNull();
    h.reads.fail('SOURCE_UNAVAILABLE');
    await h.record.change(TAGS);
    await settle();
    expect(h.matches()).toBeNull();
    expect(screen.getByText(UNCHECKED_LINE, { selector: '.held-notice p' })).toBeTruthy();
    h.reads.fail(undefined);
    await h.press(/^Try again$/);
    expect(h.matches()).not.toBeNull();
    expect(h.figure()).toBeNull();
  });
});

describe('a preset run held on the list, when the list is left or the source has no tag', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => {
    cleanup();
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  async function preset({ restricted = true, heavy = false } = {}) {
    const source = { sourceId: 'a', viewSensitive: true, maskedByPolicy: false, canReveal: false, synthetic: true, ...(restricted ? { reusable: false, access: ACCESS } : {}) };
    const signedIn = me({ identityMode: 'user_based', sources: [under(source, TAGS)] });
    const reads = refReads();
    const kit = await patternsWorkspace({ me: signedIn, run: async () => ({ ok: true, value: under(heavy ? heavyRun() : okRun(['acc-2']), TAGS) }), readRefs: reads.readRefs });
    const record = heldRecord(kit.state, { restricted });
    await settle();
    await openBuiltIn();
    selectAccount(kit.state, 'acc-1');
    setNumber('Max matching accounts', '100');
    await userEvent.click(screen.getByRole('button', { name: 'Run pattern' }));
    await settle();
    const leaveAndReturn = async () => {
      await userEvent.click(screen.getByRole('button', { name: /New pattern/ }));
      await settle();
      await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await settle();
    };
    return { record, reads, leaveAndReturn };
  }

  it.each([
    ['the builder', async (user: typeof userEvent) => user.click(screen.getByRole('button', { name: /New pattern/ })), async (user: typeof userEvent) => user.click(screen.getByRole('button', { name: 'Cancel' }))],
    ['the closed panel', async (user: typeof userEvent) => user.click(screen.getByRole('button', { name: 'Patterns' })), async (user: typeof userEvent) => user.click(screen.getByRole('button', { name: 'Patterns' }))],
  ])('reads a run that answered behind %s by reference before it draws it', async (_where, leave, back) => {
    const source = { sourceId: 'a', viewSensitive: true, maskedByPolicy: false, canReveal: false, synthetic: true, reusable: false, access: ACCESS };
    const signedIn = me({ identityMode: 'user_based', sources: [under(source, TAGS)] });
    const reads = refReads();
    let answer: (value: { ok: true; value: ReturnType<typeof okRun> }) => void = () => undefined;
    const kit = await patternsWorkspace({ me: signedIn, run: () => new Promise((resolve) => (answer = resolve)), readRefs: reads.readRefs });
    heldRecord(kit.state, { restricted: true });
    await settle();
    await openBuiltIn();
    selectAccount(kit.state, 'acc-1');
    setNumber('Max matching accounts', '100');
    await userEvent.click(screen.getByRole('button', { name: 'Run pattern' }));
    await settle();
    await leave(userEvent);
    await settle();
    await act(async () => answer({ ok: true, value: under(okRun(['acc-2']), TAGS) }));
    await settle();
    expect(reads.calls).toHaveLength(0);
    reads.remove('acc-2');
    await back(userEvent);
    await settle();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('reads the record before it draws the result again, for a person for whom nothing is restricted', async () => {
    const h = await preset({ restricted: false });
    h.record.changeQuietly(OTHER_ALLOWANCE);
    await h.leaveAndReturn();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('is read by reference again once the builder is left for the list', async () => {
    const h = await preset();
    expect(screen.getByRole('table')).toBeTruthy();
    expect(h.reads.calls).toHaveLength(0);
    await h.leaveAndReturn();
    expect(h.reads.calls).toHaveLength(1);
    expect(screen.getByRole('table')).toBeTruthy();
  });

  it('drops a heavy stop, whose figure cannot be checked, when a restricted person returns to it', async () => {
    const h = await preset({ heavy: true });
    expect(screen.getByText(/Estimated/)).toBeTruthy();
    await h.leaveAndReturn();
    expect(screen.queryByText(/Estimated/)).toBeNull();
    expect(screen.getByText(UNCHECKED_LINE)).toBeTruthy();
  });

  it('shows the stop of another preset while the result held for the first is not on screen', async () => {
    const source = { sourceId: 'a', viewSensitive: true, maskedByPolicy: false, canReveal: false, synthetic: true, reusable: false, access: ACCESS };
    const signedIn = me({ identityMode: 'user_based', sources: [under(source, TAGS)] });
    let runs = 0;
    const kit = await patternsWorkspace({ me: signedIn, run: async () => ({ ok: true, value: under(++runs === 1 ? okRun(['acc-2']) : heavyRun(), TAGS) }), readRefs: refReads().readRefs });
    heldRecord(kit.state, { restricted: true });
    await settle();
    await openBuiltIn();
    selectAccount(kit.state, 'acc-1');
    setNumber('Max matching accounts', '100');
    await userEvent.click(screen.getByRole('button', { name: 'Run pattern' }));
    await settle();
    await choosePreset('Shared addresses');
    await userEvent.click(screen.getByRole('button', { name: 'Run pattern' }));
    await settle();
    expect(screen.getByText(/Estimated/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Continue with/ })).toBeTruthy();
  });

  it('is never drawn once a tag is given where it answered while the source had none', async () => {
    const source = { sourceId: 'a', viewSensitive: true, maskedByPolicy: false, canReveal: false, synthetic: true };
    const signedIn = me({ identityMode: 'user_based', sources: [under(source, TAGS)] });
    let answer: (value: { ok: true; value: ReturnType<typeof okRun> }) => void = () => undefined;
    const kit = await patternsWorkspace({ me: signedIn, run: () => new Promise((resolve) => (answer = resolve)), readRefs: refReads().readRefs });
    const record = heldRecord(kit.state, { restricted: false });
    await settle();
    await openBuiltIn();
    selectAccount(kit.state, 'acc-1');
    setNumber('Max matching accounts', '100');
    await userEvent.click(screen.getByRole('button', { name: 'Run pattern' }));
    await settle();
    await record.change(undefined);
    await act(async () => answer({ ok: true, value: under(okRun(['acc-2']), undefined) }));
    await settle();
    expect(screen.queryByRole('table')).toBeNull();
    await record.change(TAGS);
    await settle();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByText(UNCHECKED_LINE)).toBeTruthy();
  });
});
