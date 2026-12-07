import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GraphNode, ReadRefsResponse } from '@neburyx/contracts';
import type { ApiClient } from '../api/client.js';
import type { ClientState } from '../state/client-state.js';
import { node } from '../state/test-data.js';
import { entityKey, leadOf, resultOf, SOURCE } from './leads-test-kit.js';
import { canvasKeyOf, drawnCount, namedProfile, ok, RECORD, renderLeads, readsAll, settle, stateWith } from './leads-view-kit.js';

afterEach(cleanup);

/** What a press must leave as it was: the loaded graph, the draft's results and the selection. */
const snapshot = (state: ClientState) => ({ graph: state.loadedGraph(), held: state.investigation.getState(), selection: [...state.presentation.view.getState().selection] });

const RANGE = resultOf([leadOf(1, [entityKey('r-1'), entityKey('r-2'), entityKey('r-3')]), leadOf(2, [entityKey('a-1')]), leadOf(3, [entityKey('b-1')]), leadOf(4, [entityKey('c-1')])]);

describe('the citations of a lead', () => {
  it('selects a drawn element on the canvas, changes nothing else and says so', async () => {
    const state = stateWith(['a-1']);
    await renderLeads(resultOf([leadOf(1, [entityKey('a-1')])]), { state });
    const before = snapshot(state);
    await userEvent.click(screen.getByRole('button', { name: 'Citation 1, a-1' }));
    expect([...state.presentation.view.getState().selection]).toEqual([canvasKeyOf('a-1')]);
    expect(state.loadedGraph()).toEqual(before.graph);
    expect(state.investigation.getState()).toBe(before.held);
    expect(await screen.findByText('Selected on the canvas.')).toBeTruthy();
  });

  it('opens a read-only card for an element that is not drawn: reading first, then its key properties, and nothing on the canvas changes', async () => {
    const all = readsAll();
    const waiting: Array<() => void> = [];
    const readRefs = vi.fn<ApiClient['readRefs']>(async (request, signal) => {
      if (readRefs.mock.calls.length > 1) await new Promise<void>((done) => waiting.push(done));
      const answer = await all(request, signal);
      if (!answer.ok) return answer;
      const withProperties = (each: GraphNode): GraphNode => ({ ...each, properties: [{ key: 'status', value: 'Active', dataClass: 'text', masked: false }] });
      return ok<ReadRefsResponse>({ ...answer.value, nodes: answer.value.nodes.map(withProperties) });
    });
    const state = stateWith();
    await renderLeads(resultOf([leadOf(1, [entityKey('a-1')])]), { state, readRefs });
    const before = snapshot(state);
    await userEvent.click(screen.getByRole('button', { name: 'Citation 1, a-1' }));
    const reading = screen.getByRole('dialog', { name: 'Reading…' });
    expect(within(reading).getByText('Reading this element…')).toBeTruthy();
    waiting.splice(0).forEach((done) => done());
    await settle();
    const card = screen.getByRole('dialog', { name: 'a-1' });
    expect(within(card).getByText('Not on the canvas')).toBeTruthy();
    expect(within(card).getByText('Read only. Nothing is added to the canvas until you press Add to canvas.')).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Add to canvas' })).toBeTruthy();
    expect(snapshot(state)).toEqual(before);
    expect(readRefs).toHaveBeenCalledTimes(2);
  });

  it('heads the card of an element that is not drawn with its type as the profile names it, and a range row the same', async () => {
    await renderLeads(RANGE, { profile: namedProfile() });
    await userEvent.click(screen.getByRole('button', { name: 'Citation 4, a-1, Type A' }));
    await settle();
    const card = screen.getByRole('dialog', { name: 'a-1' });
    expect(within(card).getByText('Type A')).toBeTruthy();
    expect(within(card).queryByText('type-a')).toBeNull();
    await userEvent.click(within(card).getByRole('button', { name: 'Close' }));
    await userEvent.click(screen.getByRole('button', { name: /^Citations 1 to 3/ }));
    await settle();
    const range = screen.getByRole('dialog');
    expect(within(range).getAllByText('Type A')).toHaveLength(3);
    expect(within(range).queryByText('type-a')).toBeNull();
  });

  it('adds the one element from its card, then shows it on the canvas with Select on canvas', async () => {
    const state = stateWith();
    await renderLeads(resultOf([leadOf(1, [entityKey('a-1'), entityKey('a-2')])]), { state });
    await userEvent.click(screen.getByRole('button', { name: 'Citation 1, a-1' }));
    await settle();
    const card = screen.getByRole('dialog', { name: 'a-1' });
    await userEvent.click(within(card).getByRole('button', { name: 'Add to canvas' }));
    await settle();
    expect(drawnCount(state)).toEqual({ nodes: 1, edges: 0 });
    expect(within(card).getByText('On canvas')).toBeTruthy();
    act(() => state.presentation.select([]));
    await userEvent.click(within(card).getByRole('button', { name: 'Select on canvas' }));
    expect([...state.presentation.view.getState().selection]).toEqual([canvasKeyOf('a-1')]);
  });

  it('says a masked card shows masked values only', async () => {
    await renderLeads(resultOf([leadOf(1, [entityKey('a-1')])]), { mask: true });
    await userEvent.click(screen.getByRole('button', { name: 'Citation 1, a-1' }));
    await settle();
    expect(screen.getByText('Masked values only. Source data is unchanged.')).toBeTruthy();
  });

  it('closes the card on Escape and gives the focus back to its marker', async () => {
    await renderLeads(resultOf([leadOf(1, [entityKey('a-1')])]));
    const marker = screen.getByRole('button', { name: 'Citation 1, a-1' });
    await userEvent.click(marker);
    await settle();
    expect(document.activeElement?.getAttribute('role')).toBe('dialog');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(marker);
  });

  it('shows the same not-available card for an element the read did not return, with no button', async () => {
    const readRefs = vi.fn<ApiClient['readRefs']>(async (request) =>
      ok<ReadRefsResponse>({ nodes: request.entities.filter((ref) => ref.stableId !== 'gone').map((ref) => node(SOURCE, ref.stableId)), edges: [], missing: { entities: [], edges: [] } }),
    );
    await renderLeads(resultOf([leadOf(1, [entityKey('a-1'), entityKey('gone')])]), { readRefs });
    await userEvent.click(screen.getByRole('button', { name: 'Citation 2, not available' }));
    const card = screen.getByRole('dialog', { name: 'Not available' });
    expect(card.textContent).toContain('This element is not available.');
    expect(card.textContent).toContain('Nothing on the canvas changed.');
    expect(within(card).queryByRole('button', { name: /Add/ })).toBeNull();
  });

  it('opens the range card for a range with elements not drawn, and adds those from it', async () => {
    const state = stateWith(['r-2']);
    await renderLeads(RANGE, { state });
    await userEvent.click(screen.getByRole('button', { name: 'Citations 1 to 3' }));
    const card = screen.getByRole('dialog', { name: 'Cited elements 1–3' });
    expect(within(card).getByText('2 not on the canvas · exact')).toBeTruthy();
    expect(within(card).getByText('Press an element to read it.')).toBeTruthy();
    expect(within(card).getAllByText('On canvas')).toHaveLength(1);
    await userEvent.click(within(card).getByRole('button', { name: 'Add 2 to canvas' }));
    await settle();
    expect(drawnCount(state)).toEqual({ nodes: 3, edges: 0 });
  });

  it('selects every element of a range that is all drawn and opens no card', async () => {
    const state = stateWith(['r-1', 'r-2', 'r-3']);
    await renderLeads(RANGE, { state });
    await userEvent.click(screen.getByRole('button', { name: 'Citations 1 to 3' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect([...state.presentation.view.getState().selection].sort()).toEqual(['r-1', 'r-2', 'r-3'].map(canvasKeyOf).sort());
  });

  it('opens an element of the range card in its own card', async () => {
    await renderLeads(RANGE, { state: stateWith() });
    await userEvent.click(screen.getByRole('button', { name: 'Citations 1 to 3' }));
    await userEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: /r-2/ })[0] as HTMLElement);
    await settle();
    expect(screen.getByRole('dialog', { name: 'r-2' })).toBeTruthy();
  });

  it('changes nothing on the canvas for any action but an add: markers, a range, show more and its collapse, the cards, Try again, Refresh, a mask change and hiding the view', async () => {
    const state = stateWith(['c-1'], { ...RECORD, sourceState: 'removed' });
    const getAgentRunResult = vi.fn<ApiClient['getAgentRunResult']>(async () => ({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }));
    const { view, remask } = await renderLeads(getAgentRunResult, { state });
    const before = snapshot(state);
    getAgentRunResult.mockImplementation(async () => ok(RANGE));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await settle();
    expect(snapshot(state)).toEqual(before);
    await userEvent.click(screen.getByRole('button', { name: 'Citations 1 to 3' }));
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'Citation 4, a-1' }));
    await settle();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'Show 1 more lead' }));
    await userEvent.click(screen.getByRole('button', { name: 'Show fewer leads' }));
    await userEvent.click(screen.getAllByRole('button', { name: 'Refresh' })[0] as HTMLElement);
    await settle();
    expect(snapshot(state)).toEqual(before);
    remask(true);
    await settle();
    expect(screen.getAllByRole('article').length).toBeGreaterThan(0);
    expect(snapshot(state)).toEqual(before);
    view.unmount();
    expect(snapshot(state)).toEqual(before);
  });

  it('opens a card with Enter and with Space on its marker, and a second press of the marker closes it', async () => {
    await renderLeads(resultOf([leadOf(1, [entityKey('a-1')])]));
    const marker = screen.getByRole('button', { name: 'Citation 1, a-1' });
    marker.focus();
    await userEvent.keyboard('{Enter}');
    await settle();
    expect(screen.getByRole('dialog', { name: 'a-1' })).toBeTruthy();
    await userEvent.click(marker);
    expect(screen.queryByRole('dialog')).toBeNull();
    marker.focus();
    await userEvent.keyboard(' ');
    await settle();
    expect(screen.getByRole('dialog', { name: 'a-1' })).toBeTruthy();
  });

  it('turns the card’s button off on a closed investigation, with the closed tip', async () => {
    await renderLeads(resultOf([leadOf(1, [entityKey('a-1')])]), { state: stateWith([], { ...RECORD, status: 'closed', readOnly: true }) });
    await userEvent.click(screen.getByRole('button', { name: 'Citation 1, a-1' }));
    await settle();
    const button = within(screen.getByRole('dialog')).getByRole('button', { name: 'Add to canvas' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById(button.getAttribute('aria-describedby') ?? '')?.textContent).toBe('This investigation is closed');
  });

  it('reads Adding… on the card’s button while it works, and the red line with the button on again when the add fails', async () => {
    const all = readsAll();
    const waiting: Array<() => void> = [];
    let calls = 0;
    const readRefs = vi.fn<ApiClient['readRefs']>(async (request, signal) => {
      calls += 1;
      if (calls < 3) return all(request, signal);
      await new Promise<void>((done) => waiting.push(done));
      return { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } };
    });
    const state = stateWith();
    await renderLeads(resultOf([leadOf(1, [entityKey('a-1')])]), { state, readRefs });
    await userEvent.click(screen.getByRole('button', { name: 'Citation 1, a-1' }));
    await settle();
    const card = screen.getByRole('dialog', { name: 'a-1' });
    await userEvent.click(within(card).getByRole('button', { name: 'Add to canvas' }));
    expect(within(card).getByRole('button', { name: 'Adding…' }).getAttribute('aria-disabled')).toBe('true');
    for (let round = 0; round < 3; round += 1) {
      waiting.splice(0).forEach((done) => done());
      await settle();
    }
    expect(within(card).getByRole('alert').textContent).toBe('Not added. Nothing on the canvas changed.');
    expect(within(card).getByRole('button', { name: 'Add to canvas' }).getAttribute('aria-disabled')).toBeNull();
    expect(drawnCount(state)).toEqual({ nodes: 0, edges: 0 });
  });

  it('says each selection again, also when it is the same', async () => {
    await renderLeads(resultOf([leadOf(1, [entityKey('a-1')])]), { state: stateWith(['a-1']) });
    const marker = screen.getByRole('button', { name: 'Citation 1, a-1' });
    await userEvent.click(marker);
    const region = await screen.findByText('Selected on the canvas.');
    await userEvent.click(marker);
    expect(region.textContent).toBe('');
    await waitFor(() => expect(region.textContent).toBe('Selected on the canvas.'));
  });
});
