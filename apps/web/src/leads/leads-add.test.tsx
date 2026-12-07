import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReadRefsResponse } from '@neburyx/contracts';
import type { ApiClient, ApiResult } from '../api/client.js';
import { setMaskKeepingView } from '../state/test-data.js';
import { LIVE_TEXT_DELAY_MS } from './live-status.js';
import { entityKey, leadOf, relationshipKey, resultOf, SOURCE } from './leads-test-kit.js';
import { canvasEdgeKeyOf, canvasKeyOf, drawnCount, RECORD, renderLeads, readsAll, settle, stateWith } from './leads-view-kit.js';

afterEach(cleanup);

const ONE = resultOf([leadOf(1, [entityKey('a-1'), entityKey('a-2')])]);

/** A read that the test lets go once the view has read its leads: the first `free` calls answer at once, the rest wait. */
function heldReads(free: number) {
  const all = readsAll();
  const waiting: Array<() => void> = [];
  let calls = 0;
  const readRefs = vi.fn<ApiClient['readRefs']>(async (request, signal) => {
    calls += 1;
    if (calls <= free) return all(request, signal);
    await new Promise<void>((done) => waiting.push(done));
    return all(request, signal);
  });
  return { readRefs, release: () => waiting.splice(0).forEach((done) => done()) };
}

describe('adding a lead to the canvas', () => {
  it('reads only the cited elements, merges them, selects the fresh ones and says what was added', async () => {
    const reads = readsAll();
    const { state } = await renderLeads(ONE, { readRefs: reads });
    reads.mockClear();
    await userEvent.click(screen.getByRole('button', { name: 'Add to canvas' }));
    await settle();
    expect(reads).toHaveBeenCalledTimes(1);
    expect(reads.mock.calls[0]?.[0]).toMatchObject({ entities: [{ stableId: 'a-1' }, { stableId: 'a-2' }], edges: [] });
    expect(drawnCount(state)).toEqual({ nodes: 2, edges: 0 });
    expect([...state.presentation.view.getState().selection].sort()).toEqual([canvasKeyOf('a-1'), canvasKeyOf('a-2')].sort());
    expect(await screen.findByText('Added 2 entities and 0 relationships.')).toBeTruthy();
    expect(screen.getByText('On canvas')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add to canvas' })).toBeNull();
  });

  it('adds a cited relationship with the ends it needs to be drawn', async () => {
    const { state } = await renderLeads(resultOf([leadOf(1, [relationshipKey('r-1', 'e-1', 'e-2')])]));
    await userEvent.click(screen.getByRole('button', { name: 'Add to canvas' }));
    await settle();
    expect(drawnCount(state)).toEqual({ nodes: 2, edges: 1 });
    expect(state.presentation.view.getState().selection).toContain(canvasEdgeKeyOf('r-1', 'e-1', 'e-2'));
  });

  it('adds once however often it is pressed, and reads Adding… while it works', async () => {
    const { readRefs, release } = heldReads(1);
    const { state } = await renderLeads(ONE, { readRefs });
    const button = screen.getByRole('button', { name: 'Add to canvas' });
    await userEvent.click(button);
    expect(button.textContent).toBe('Adding…');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    await userEvent.click(button);
    await userEvent.click(button);
    expect(readRefs).toHaveBeenCalledTimes(2);
    release();
    await settle();
    expect(drawnCount(state)).toEqual({ nodes: 2, edges: 0 });
  });

  it('leaves the canvas as it was when a chunk cannot be read, turns the button on again and says so', async () => {
    const reads = readsAll();
    let calls = 0;
    const readRefs = vi.fn<ApiClient['readRefs']>(async (request, signal) => {
      calls += 1;
      return calls === 1 ? reads(request, signal) : ({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } } as ApiResult<ReadRefsResponse>);
    });
    const { state } = await renderLeads(ONE, { readRefs });
    const before = state.loadedGraph();
    await userEvent.click(screen.getByRole('button', { name: 'Add to canvas' }));
    await settle();
    expect(state.loadedGraph()).toEqual(before);
    expect(screen.getByRole('alert').textContent).toBe('Not added. Nothing on the canvas changed.');
    expect(screen.getByRole('button', { name: 'Add to canvas' }).getAttribute('aria-disabled')).toBeNull();
  });

  it.each([
    [
      'the session’s mask',
      async (rig: Awaited<ReturnType<typeof renderLeads>>) => {
        act(() => setMaskKeepingView(rig.state, true));
        rig.remask(true);
      },
    ],
    [
      'the source',
      async (rig: Awaited<ReturnType<typeof renderLeads>>) => {
        act(() => rig.state.describeInvestigation({ ...RECORD, sourceState: 'removed' }));
      },
    ],
    [
      'the investigation shown',
      async (rig: Awaited<ReturnType<typeof renderLeads>>) => {
        act(() => void rig.state.show({ id: 'inv-2', sourceId: SOURCE, record: RECORD, resultKeys: [], nodeRefs: [], edgeRefs: [] }, []));
      },
    ],
  ])('drops the add when %s changes while it works, changes nothing and says so', async (_name, change) => {
    const { readRefs, release } = heldReads(1);
    const rig = await renderLeads(ONE, { readRefs });
    await userEvent.click(screen.getByRole('button', { name: 'Add to canvas' }));
    await change(rig);
    await settle();
    release();
    await settle();
    expect(drawnCount(rig.state)).toEqual({ nodes: 0, edges: 0 });
    expect(screen.getByText('Not added. This changed while it was working. Nothing on the canvas changed.')).toBeTruthy();
  });

  it('makes no write of its own and stores nothing of the lead: only the reads of the route and of the references reach the client', async () => {
    const calls: string[] = [];
    const reads = readsAll();
    const { client } = await renderLeads(ONE, { readRefs: reads });
    for (const name of Object.keys(client) as Array<keyof ApiClient>) {
      const original = client[name] as (...args: unknown[]) => unknown;
      (client as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => {
        calls.push(name);
        return original(...args);
      };
    }
    const stored = { local: window.localStorage.length, session: window.sessionStorage.length };
    await userEvent.click(screen.getByRole('button', { name: 'Add to canvas' }));
    await settle();
    expect(screen.getByText('On canvas')).toBeTruthy();
    expect(new Set(calls)).toEqual(new Set(['readRefs']));
    expect({ local: window.localStorage.length, session: window.sessionStorage.length }).toEqual(stored);
  });

  it('presses Add to canvas with Space and with Enter from the keyboard', async () => {
    const { state } = await renderLeads(resultOf([leadOf(1, [entityKey('a-1')]), leadOf(2, [entityKey('b-1')])]));
    const [first, second] = screen.getAllByRole('button', { name: 'Add to canvas' }) as [HTMLElement, HTMLElement];
    first.focus();
    await userEvent.keyboard(' ');
    await settle();
    second.focus();
    await userEvent.keyboard('{Enter}');
    await settle();
    expect(drawnCount(state)).toEqual({ nodes: 2, edges: 0 });
  });

  it('shows the chip for a lead whose cited elements are all drawn, and how many are drawn for one drawn in part', async () => {
    await renderLeads(resultOf([leadOf(1, [entityKey('a-1')]), leadOf(2, [entityKey('b-1'), entityKey('b-2'), entityKey('b-3')])]), { state: stateWith(['a-1', 'b-1', 'b-2']) });
    const [whole, part] = screen.getAllByRole('article') as [HTMLElement, HTMLElement];
    expect(within(whole).getByText('On canvas')).toBeTruthy();
    expect(within(whole).queryByRole('button', { name: 'Add to canvas' })).toBeNull();
    expect(within(part).getByText('2 of 3 on the canvas · exact')).toBeTruthy();
    await userEvent.click(within(part).getByRole('button', { name: 'Add to canvas' }));
    await settle();
    expect(within(part).getByText('On canvas')).toBeTruthy();
    expect(within(part).queryByText(/on the canvas · exact/)).toBeNull();
  });

  it('turns the button off on a closed investigation with the closed tip as its description, and adds nothing', async () => {
    const reads = readsAll();
    const { state } = await renderLeads(ONE, { state: stateWith([], { ...RECORD, status: 'closed', readOnly: true }), readRefs: reads });
    reads.mockClear();
    const button = screen.getByRole('button', { name: 'Add to canvas' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.getAttribute('aria-describedby')).not.toBeNull();
    expect(document.getElementById(button.getAttribute('aria-describedby') ?? '')?.textContent).toBe('This investigation is closed');
    await userEvent.click(button);
    await settle();
    expect(reads).not.toHaveBeenCalled();
    expect(drawnCount(state)).toEqual({ nodes: 0, edges: 0 });
  });

  it('says the leads are out of date where the source changed, never that it is closed, and Refresh reads them again', async () => {
    const getAgentRunResult = vi.fn(async () => ({ ok: true, value: ONE }) as const);
    await renderLeads(getAgentRunResult, { state: stateWith([], { ...RECORD, sourceState: 'removed' }) });
    const button = screen.getByRole('button', { name: 'Add to canvas' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById(button.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Out of date. Refresh the leads to add.');
    expect(screen.queryByText('This investigation is closed')).toBeNull();
    expect(screen.getByText(/These leads were read before something changed\./)).toBeTruthy();
    getAgentRunResult.mockClear();
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await settle();
    expect(getAgentRunResult).toHaveBeenCalledTimes(1);
  });

  it('says an add once, says the same words again for a second add, and says nothing stale when the tab is shown again', async () => {
    const rig = await renderLeads(resultOf([leadOf(1, [entityKey('a-1')]), leadOf(2, [entityKey('b-1')])]));
    const [first, second] = screen.getAllByRole('button', { name: 'Add to canvas' });
    await userEvent.click(first as HTMLElement);
    await settle();
    const region = await screen.findByText('Added 1 entity and 0 relationships.');
    await userEvent.click(second as HTMLElement);
    await settle();
    expect(region.textContent).toBe('');
    await waitFor(() => expect(region.textContent).toBe('Added 1 entity and 0 relationships.'));
    rig.view.unmount();
    await renderLeads(resultOf([leadOf(1, [entityKey('a-1')]), leadOf(2, [entityKey('b-1')])]), { state: rig.state });
    await new Promise((done) => setTimeout(done, LIVE_TEXT_DELAY_MS * 2));
    expect(screen.queryByText(/^Added /)).toBeNull();
    expect(screen.getAllByRole('status').every((each) => each.textContent === '')).toBe(true);
  });

  it('keeps the out-of-date mark and its words after Refresh, until the source matches again', async () => {
    const getAgentRunResult = vi.fn(async () => ({ ok: true, value: ONE }) as const);
    const rig = await renderLeads(getAgentRunResult, { state: stateWith([], { ...RECORD, sourceState: 'removed' }) });
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await settle();
    expect(getAgentRunResult).toHaveBeenCalledTimes(2);
    const button = screen.getByRole('button', { name: 'Add to canvas' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById(button.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Out of date. Refresh the leads to add.');
    expect(screen.getByText(/These leads were read before something changed\./)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeTruthy();
    act(() => rig.state.describeInvestigation(RECORD));
    await settle();
    const matched = screen.getByRole('button', { name: 'Add to canvas' });
    expect(matched.getAttribute('aria-disabled')).toBeNull();
    expect(matched.getAttribute('aria-describedby')).toBeNull();
    expect(screen.queryByText(/These leads were read before something changed\./)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
  });
});
