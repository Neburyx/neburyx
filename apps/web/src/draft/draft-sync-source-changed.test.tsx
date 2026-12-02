import { act, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InvestigationSourceState } from '@neburyx/contracts';
import type { ApiFailure } from '../api/client.js';
import { fakeClient } from '../api/fake-client.js';
import { AUTOSAVE_DELAY_MS, createDraftSync } from './draft-sync.js';
import { createBannerController } from '../banner/banner-controller.js';
import { changeStatus } from '../lifecycle/status-flow.js';
import { openById } from '../investigations/open-flow.js';
import { refreshedRecord } from '../lifecycle/refresh-record.js';
import { elementKey } from '../state/keys.js';
import { ref } from '../state/test-data.js';
import { ID, investigationOf, renderLifecycle, shownState } from '../lifecycle/harness.js';
import { DraftStatusLine } from './draft-status.js';

const refusal = (sourceState: 'repointed' | 'removed'): ApiFailure =>
  ({ code: 'CONFLICT', message: 'This source now points to a different database or is no longer configured. This investigation is read-only.', retryable: false, traceId: 'tr-1', details: { reason: 'source-changed', sourceState } }) as ApiFailure;

class FakePage {
  readonly handlers = new Map<string, Set<(event: Event) => void>>();
  visibilityState = 'visible';
  addEventListener(type: string, listener: (event: Event) => void): void {
    this.handlers.set(type, (this.handlers.get(type) ?? new Set()).add(listener));
  }
  removeEventListener(type: string, listener: (event: Event) => void): void {
    this.handlers.get(type)?.delete(listener);
  }
  fire(type: string): Event {
    const event = new Event(type, { cancelable: true });
    for (const listener of [...(this.handlers.get(type) ?? [])]) listener(event);
    return event;
  }
}

function rig(sourceState: 'repointed' | 'removed', options: { readonly detailed?: boolean; readonly reread?: InvestigationSourceState; readonly hold?: boolean; readonly firstFails?: boolean; readonly holdReread?: boolean } = {}) {
  const state = shownState('open');
  const writes: number[] = [];
  const page = new FakePage();
  let releaseReread: (() => void) | undefined;
  const rereads = vi.fn(async () => {
    if (options.holdReread === true) await new Promise<void>((resolve) => void (releaseReread = resolve));
    return {
    ok: true as const,
    value: { investigation: { ...investigationOf('open', 4), sourceState: options.reread ?? sourceState }, draft: { version: 1, layout: { schemaVersion: 1 as const, layout: 'force', nodes: [], edges: [], groups: [] }, queryContext: { schemaVersion: 1 as const, loaded: { nodes: [], edges: [] }, expansions: [], filters: { entityTypes: [], relTypes: [], time: null, properties: [] } }, notes: null, basedOnViewId: null }, save: { state: 'unsaved' as const, savedAt: null }, unmapped: { nodes: [], edges: [] } },
    };
  });
  const answer = { ok: false as const, failure: options.detailed === false ? ({ ...refusal(sourceState), details: { reason: 'source-changed' } } as ApiFailure) : refusal(sourceState) };
  let release: (() => void) | undefined;
  const overrides = {
    saveDraft: async () => {
      writes.push(writes.length);
      if (options.firstFails === true && writes.length === 1) return { ok: false as const, failure: { code: 'NETWORK_UNAVAILABLE' } as ApiFailure };
      if (options.hold === true) await new Promise<void>((resolve) => void (release = resolve));
      return answer;
    },
    getInvestigation: rereads,
  };
  const sync = createDraftSync({ client: fakeClient(overrides), state, page, document: page });
  sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, writable: true });
  const shown = renderLifecycle(state, overrides, <DraftStatusLine sync={sync} />);
  const move = (x = 1): void => act(() => state.presentation.setPosition(elementKey(ref('demo', 'type-a', 'A')), { x, y: 0 }));
  return { state, sync, writes, page, move, rereads, banner: shown.banner, release: () => release?.(), client: fakeClient(overrides), releaseReread: () => releaseReread?.() };
}

const bannerText = (): string => screen.getByRole('region', { name: 'Request status' }).textContent ?? '';

beforeEach(() => vi.useFakeTimers({ now: Date.parse('2026-12-01T10:00:00.000Z') }));
afterEach(() => vi.useRealTimers());

describe('a draft write refused because the source changed', () => {
  it.each(['repointed', 'removed'] as const)('stops writing, reads the record again and draws the %s banner with the sentence that the latest changes were not saved', async (sourceState) => {
    const { state, move, writes, rereads } = rig(sourceState);
    move(1);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes).toHaveLength(1);
    expect(rereads).toHaveBeenCalledTimes(1);
    expect(state.investigation.getState().record).toMatchObject({ readOnly: true, sourceState, writeRefused: true });
    move(2);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 4);
    expect(writes).toHaveLength(1);
    expect(bannerText()).toContain('Your latest changes in this tab were not saved.');
  });

  it('puts the sentence after the re-pointed text, and before the sentence about deleting for a removed source', async () => {
    const repointed = rig('repointed');
    repointed.move(1);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(bannerText()).toContain('An operator must confirm the rebind. This investigation is read-only and runs no source reads. Your latest changes in this tab were not saved.');
    document.body.replaceChildren();
    const removed = rig('removed');
    removed.move(1);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(bannerText()).toContain('You can still see the saved layout. No source reads run. Your latest changes in this tab were not saved. You can delete the investigation.');
    expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy();
  });

  it('keeps the edit on screen, asks nothing on leaving and shows no "not being saved" status', async () => {
    const { state, move, page } = rig('repointed');
    move(5);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(state.presentation.view.getState().positions.get(elementKey(ref('demo', 'type-a', 'A')))).toMatchObject({ x: 5 });
    expect(page.fire('beforeunload').defaultPrevented).toBe(false);
    expect(document.body.textContent).not.toContain('Changes are not being saved');
    expect(document.querySelector('.draft-status')).toBeNull();
  });

  it('does not send the refused edit once another investigation takes its place', async () => {
    const { state, move, writes } = rig('repointed');
    move(5);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes).toHaveLength(1);
    const other = shownState('open');
    act(() => state.show({ id: '0192f000-0000-7000-8000-0000000000b2', sourceId: 'demo', record: { title: 'Other', caseRef: null, status: 'open', readOnly: false, version: 1, save: { kind: 'unsaved' } }, resultKeys: [], nodeRefs: other.loadedGraph().nodes.map((node) => node.ref), edgeRefs: [] }, []));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 4);
    expect(writes).toHaveLength(1);
  });

  it('writes again once the record says the source is as it was', async () => {
    const { state, move, writes } = rig('repointed', { reread: 'available' });
    move(1);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes).toHaveLength(1);
    move(2);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    expect(state.investigation.getState().record?.readOnly).toBe(false);
    expect(writes.length).toBeGreaterThan(1);
  });

  it('drops the sentence when a status change tells that the source is available again', async () => {
    const { state, move } = rig('repointed');
    move(1);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    const record = state.investigation.getState().record;
    if (record === null) throw new Error('no record');
    act(() => state.describeInvestigation(refreshedRecord(record, { ...investigationOf('open', 5), sourceState: 'available' })));
    expect(state.investigation.getState().record?.writeRefused).toBeUndefined();
  });

  it('takes the source state from the refusal when it names one, and from the record read again when it does not', async () => {
    const named = rig('removed', { reread: 'repointed' });
    named.move(1);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(named.state.investigation.getState().record?.sourceState).toBe('repointed');
    document.body.replaceChildren();
    const unnamed = rig('removed', { detailed: false });
    unnamed.move(1);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(unnamed.state.investigation.getState().record).toMatchObject({ sourceState: 'removed', writeRefused: true });
  });

  it('drops the sentence when the source is as it was again', async () => {
    const { state, move } = rig('repointed', { reread: 'available' });
    move(1);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(state.investigation.getState().record?.writeRefused).toBeUndefined();
  });

  const other = (): Parameters<ReturnType<typeof shownState>['show']>[0] => ({ id: '0192f000-0000-7000-8000-0000000000b2', sourceId: 'demo', record: { title: 'Other', caseRef: null, status: 'open', readOnly: false, version: 1, save: { kind: 'unsaved' } }, resultKeys: [], nodeRefs: [], edgeRefs: [] });

  it('drops what the session holds of an investigation whose write is refused after another took its place, so that opening it reads it anew and shows the changed source without the sentence', async () => {
    const { state, move, writes, sync, release, client } = rig('repointed', { hold: true });
    move(5);
    sync.flush();
    await vi.advanceTimersByTimeAsync(0);
    act(() => state.show(other(), []));
    release();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 4);
    expect(writes).toHaveLength(1);
    expect(state.resume(ID, false)).toBeUndefined();
    await act(async () => void (await openById(client, state, ID, { principalId: 'p1', mask: false })));
    expect(state.investigation.getState().record).toMatchObject({ readOnly: true, sourceState: 'repointed' });
    expect(state.investigation.getState().record?.writeRefused).toBeUndefined();
    expect(bannerText()).not.toContain('Your latest changes in this tab were not saved.');
  });

  it('drops it as well when the refusal answers the write sent for the investigation left with "Leave anyway"', async () => {
    const { state, move, writes, sync } = rig('repointed', { firstFails: true });
    move(5);
    const left = sync.settle();
    await vi.advanceTimersByTimeAsync(0);
    expect(sync.leaving.getState()).toBe(true);
    sync.leaveAnyway();
    await left;
    act(() => state.show(other(), []));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 4);
    expect(writes).toHaveLength(2);
    expect(state.resume(ID, false)).toBeUndefined();
  });

  it('takes the refusal at its word while the record is still being read again: the banner and the sentence are there before the answer', async () => {
    const { state, move, releaseReread } = rig('repointed', { holdReread: true, reread: 'available' });
    move(5);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(state.investigation.getState().record).toMatchObject({ readOnly: true, sourceState: 'repointed', writeRefused: true });
    expect(bannerText()).toContain('Your latest changes in this tab were not saved.');
    releaseReread();
    await vi.advanceTimersByTimeAsync(0);
    expect(state.investigation.getState().record?.writeRefused).toBeUndefined();
  });

  it('drops the sentence when the real status change answers that the source is available again', async () => {
    const { state, move, client } = rig('repointed');
    move(5);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(state.investigation.getState().record?.writeRefused).toBe(true);
    const reopened = { ...client, changeInvestigationStatus: async () => ({ ok: true as const, value: { investigation: { ...investigationOf('open', 5), sourceState: 'available' as const, closedAt: null, archivedAt: null } } }) };
    await act(async () => void (await changeStatus({ client: reopened, state, banner: createBannerController() }, 'open')));
    expect(state.investigation.getState().record).toMatchObject({ readOnly: false, sourceState: 'available' });
    expect(state.investigation.getState().record?.writeRefused).toBeUndefined();
  });

  it('sends the edit made after the source came back when another investigation takes its place before the next autosave', async () => {
    const { state, move, writes } = rig('repointed', { reread: 'available' });
    move(5);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes).toHaveLength(1);
    expect(state.investigation.getState().record?.readOnly).toBe(false);
    move(7);
    act(() => state.show(other(), []));
    await vi.advanceTimersByTimeAsync(0);
    expect(writes).toHaveLength(2);
  });

  it('keeps the canvas and shows the banner when the investigation is shown again before the refusal of the write sent as it was left arrives', async () => {
    const { state, move, writes, release } = rig('repointed', { hold: true });
    move(5);
    act(() => state.show(other(), []));
    await vi.advanceTimersByTimeAsync(0);
    expect(writes).toHaveLength(1);
    expect(state.resume(ID, false)).toBeDefined();
    release();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    expect(state.investigation.getState().id).toBe(ID);
    expect(state.investigation.getState().record).toMatchObject({ readOnly: true, writeRefused: true });
    expect(state.presentation.view.getState().positions.get(elementKey(ref('demo', 'type-a', 'A')))).toMatchObject({ x: 5 });
    expect(writes).toHaveLength(1);
  });

  it('retires the draft of a forgotten investigation, so that a reopened placeholder layout is never written when the source comes back', async () => {
    const { state, move, writes, sync, release, client } = rig('repointed', { hold: true });
    move(5);
    sync.flush();
    await vi.advanceTimersByTimeAsync(0);
    act(() => state.show(other(), []));
    release();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    await act(async () => void (await openById(client, state, ID, { principalId: 'p1', mask: false })));
    const record = state.investigation.getState().record;
    if (record === null) throw new Error('no record');
    act(() => state.describeInvestigation({ ...record, readOnly: false, sourceState: 'available' }));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 4);
    expect(writes).toHaveLength(1);
  });

  it('lets the leave guard go at once when the retry from it is refused because the source changed', async () => {
    const { sync, move, releaseReread } = rig('repointed', { firstFails: true, holdReread: true });
    move(5);
    let settled = false;
    void sync.settle().then(() => void (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(sync.leaving.getState()).toBe(true);
    sync.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(true);
    expect(sync.leaving.getState()).toBe(false);
    releaseReread();
  });

  it('ignores the refusal of a draft session that a fresh adoption has replaced', async () => {
    const { state, move, writes, sync, release } = rig('repointed', { hold: true });
    move(5);
    sync.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(writes).toHaveLength(1);
    act(() => state.show(other(), []));
    sync.adopt(ID, { version: 2, notes: null, basedOnViewId: null, writable: true });
    act(() => void state.resume(ID, false));
    release();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(state.investigation.getState().id).toBe(ID);
    expect(state.investigation.getState().record).toMatchObject({ readOnly: false });
    expect(state.investigation.getState().record?.writeRefused).toBeUndefined();
  });

  it('drops a delayed reread when the investigation was opened again meanwhile with the same version, so that an "available" answer cannot make the reopened placeholder of a removed source writable', async () => {
    const { state, move, releaseReread } = rig('repointed', { holdReread: true, reread: 'available' });
    move(5);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(state.investigation.getState().record?.readOnly).toBe(true);
    const before = state.investigation.getState();
    state.forget(ID);
    act(() => state.show({ id: ID, sourceId: 'demo', record: { title: 'T', caseRef: null, status: 'open', readOnly: true, version: before.record?.version ?? 3, save: { kind: 'unsaved' }, sourceState: 'removed' }, resultKeys: [], nodeRefs: [], edgeRefs: [] }, []));
    releaseReread();
    await vi.advanceTimersByTimeAsync(0);
    expect(state.investigation.getState().record).toMatchObject({ readOnly: true, sourceState: 'removed' });
  });

  it('drops a delayed reread that is older than a status change answered meanwhile, so that it cannot undo a successful Close', async () => {
    const { state, move, client, releaseReread } = rig('repointed', { holdReread: true });
    move(5);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    const closed = { ...client, changeInvestigationStatus: async () => ({ ok: true as const, value: { investigation: { ...investigationOf('closed', 5), sourceState: 'repointed' as const, closedAt: '2026-12-01T10:00:00.000Z', archivedAt: null } } }) };
    await act(async () => void (await changeStatus({ client: closed, state, banner: createBannerController() }, 'closed')));
    expect(state.investigation.getState().record).toMatchObject({ status: 'closed', version: 5 });
    releaseReread();
    await vi.advanceTimersByTimeAsync(0);
    expect(state.investigation.getState().record).toMatchObject({ status: 'closed', version: 5 });
  });
});
