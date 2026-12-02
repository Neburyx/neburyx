import { act, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InvestigationSourceState } from '@neburyx/contracts';
import type { ApiFailure } from '../api/client.js';
import { fakeClient } from '../api/fake-client.js';
import { AUTOSAVE_DELAY_MS, createDraftSync } from './draft-sync.js';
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

function rig(sourceState: 'repointed' | 'removed', options: { readonly detailed?: boolean; readonly reread?: InvestigationSourceState; readonly hold?: boolean; readonly rereadFails?: boolean; readonly holdReread?: boolean; readonly rereadStatus?: 'open' | 'closed' } = {}) {
  const state = shownState('open');
  const writes: number[] = [];
  const page = new FakePage();
  const rereads = vi.fn(async () => {
    if (options.holdReread === true && refusedOnce) await new Promise<void>((resolve) => void (releaseReread = resolve));
    return failing && refusedOnce ? ({ ok: false as const, failure: { code: 'INTERNAL_ERROR', message: 'x', retryable: true, traceId: 'tr-2' } as ApiFailure }) : ({
    ok: true as const,
    value: { investigation: { ...investigationOf(options.rereadStatus ?? 'open', 4), sourceState: options.reread ?? sourceState }, draft: { version: 1, layout: { schemaVersion: 1 as const, layout: 'force', nodes: [], edges: [], groups: [] }, queryContext: { schemaVersion: 1 as const, loaded: { nodes: [], edges: [] }, expansions: [], filters: { entityTypes: [], relTypes: [], time: null, properties: [] } }, notes: null, basedOnViewId: null }, save: { state: 'unsaved' as const, savedAt: null }, unmapped: { nodes: [], edges: [] } },
  });
  });
  let refusedOnce = false;
  let failing = options.rereadFails === true;
  let releaseReread: (() => void) | undefined;
  const answer = { ok: false as const, failure: options.detailed === false ? ({ ...refusal(sourceState), details: { reason: 'source-changed' } } as ApiFailure) : refusal(sourceState) };
  let release: (() => void) | undefined;
  const overrides = {
    saveDraft: async () => {
      writes.push(writes.length);
      if (options.hold === true) await new Promise<void>((resolve) => void (release = resolve));
      refusedOnce = true;
      return answer;
    },
    getInvestigation: rereads,
  };
  const sync = createDraftSync({ client: fakeClient(overrides), state, page, document: page });
  sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, writable: true });
  const shown = renderLifecycle(state, overrides, <DraftStatusLine sync={sync} />);
  const move = (x = 1): void => act(() => state.presentation.setPosition(elementKey(ref('demo', 'type-a', 'A')), { x, y: 0 }));
  return { state, sync, writes, page, move, rereads, banner: shown.banner, release: () => release?.(), releaseReread: () => releaseReread?.(), recover: () => void (failing = false) };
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

  it('does not send the refused edit when the refusal arrives after another investigation took its place', async () => {
    const { state, move, writes, sync, release } = rig('repointed', { hold: true });
    move(5);
    sync.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(writes).toHaveLength(1);
    act(() => state.show({ id: '0192f000-0000-7000-8000-0000000000b2', sourceId: 'demo', record: { title: 'Other', caseRef: null, status: 'open', readOnly: false, version: 1, save: { kind: 'unsaved' } }, resultKeys: [], nodeRefs: [], edgeRefs: [] }, []));
    release();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 4);
    expect(writes).toHaveLength(1);
    const cached = shownState('open');
    act(() => state.show({ id: ID, sourceId: 'demo', record: { title: 'T', caseRef: null, status: 'open', readOnly: false, version: 3, save: { kind: 'unsaved' }, sourceState: 'available' }, resultKeys: [], nodeRefs: cached.loadedGraph().nodes.map((node) => node.ref), edgeRefs: [] }, []));
    move(9);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 4);
    expect(writes).toHaveLength(1);
    expect(state.investigation.getState().record).toMatchObject({ sourceState: 'repointed', writeRefused: true });
    expect(bannerText()).toContain('Your latest changes in this tab were not saved.');
  });

  it('lets the edit be written when the investigation comes back and the server says the source is as it was', async () => {
    const { state, move, writes, release, sync } = rig('repointed', { hold: true, reread: 'available' });
    move(5);
    sync.flush();
    await vi.advanceTimersByTimeAsync(0);
    act(() => state.show({ id: '0192f000-0000-7000-8000-0000000000b2', sourceId: 'demo', record: { title: 'Other', caseRef: null, status: 'open', readOnly: false, version: 1, save: { kind: 'unsaved' } }, resultKeys: [], nodeRefs: [], edgeRefs: [] }, []));
    release();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    const cached = shownState('open');
    act(() => state.show({ id: ID, sourceId: 'demo', record: { title: 'T', caseRef: null, status: 'open', readOnly: false, version: 3, save: { kind: 'unsaved' }, sourceState: 'available' }, resultKeys: [], nodeRefs: cached.loadedGraph().nodes.map((node) => node.ref), edgeRefs: [] }, []));
    move(9);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 4);
    expect(writes.length).toBeGreaterThan(1);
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

  const lateRefusal = async (options: Parameters<typeof rig>[1]) => {
    const made = rig('repointed', { hold: true, ...options });
    made.move(5);
    made.sync.flush();
    await vi.advanceTimersByTimeAsync(0);
    act(() => made.state.show({ id: '0192f000-0000-7000-8000-0000000000b2', sourceId: 'demo', record: { title: 'Other', caseRef: null, status: 'open', readOnly: false, version: 1, save: { kind: 'unsaved' } }, resultKeys: [], nodeRefs: [], edgeRefs: [] }, []));
    made.release();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    const cached = shownState('open');
    act(() => made.state.show({ id: ID, sourceId: 'demo', record: { title: 'T', caseRef: null, status: 'open', readOnly: false, version: 3, save: { kind: 'unsaved' }, sourceState: 'available' }, resultKeys: [], nodeRefs: cached.loadedGraph().nodes.map((node) => node.ref), edgeRefs: [] }, []));
    return made;
  };

  it('releases the leave guard that the skipped write opened once the record says the source changed', async () => {
    const { sync, move, releaseReread } = await lateRefusal({ holdReread: true });
    move(9);
    const left = sync.settle();
    let settled = false;
    void left.then(() => void (settled = true));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    expect(sync.leaving.getState()).toBe(true);
    expect(settled).toBe(false);
    releaseReread();
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(true);
    expect(sync.leaving.getState()).toBe(false);
  });

  it('lets a waiting guard go when the record comes back available but closed, with nothing left to write', async () => {
    const { sync, move, releaseReread } = await lateRefusal({ holdReread: true, reread: 'available', rereadStatus: 'closed' });
    move(9);
    let settled = false;
    void sync.settle().then(() => void (settled = true));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    expect(sync.leaving.getState()).toBe(true);
    releaseReread();
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(true);
    expect(sync.leaving.getState()).toBe(false);
  });

  it('asks the server again when Save again is pressed at a guard that a failed read left waiting', async () => {
    const { sync, move, recover, rereads } = await lateRefusal({ rereadFails: true });
    move(9);
    let settled = false;
    void sync.settle().then(() => void (settled = true));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 4);
    expect(sync.leaving.getState()).toBe(true);
    const before = rereads.mock.calls.length;
    recover();
    sync.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(rereads.mock.calls.length).toBe(before + 1);
    expect(settled).toBe(true);
    expect(sync.leaving.getState()).toBe(false);
  });

  it('does not read the record again at every change while a read of it keeps failing', async () => {
    const { move, rereads } = await lateRefusal({ rereadFails: true });
    const before = rereads.mock.calls.length;
    for (let at = 10; at < 16; at += 1) {
      move(at);
      await vi.advanceTimersByTimeAsync(300);
    }
    expect(rereads.mock.calls.length - before).toBeLessThanOrEqual(1);
  });
});
