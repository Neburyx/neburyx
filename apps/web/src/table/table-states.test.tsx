import { act, fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ApiResult } from '../api/client.js';
import type { ReadRefsResponse } from '@neburyx/contracts';
import { maskSwitchOf } from '../mask/mask-switch.js';
import { elementKey } from '../state/keys.js';
import { PACKS, packEdge, packNode, packOf } from './table-kit.js';
import { open, press, rowTitles, settle, tabNames, tableWorkspace, toggle } from './table-workspace-kit.js';
import { drawnText } from '../test-utils.js';

const buttons = (): string[] => {
  const holder = document.querySelector('.table-empty-controls');
  return holder === null ? [] : within(holder as HTMLElement).getAllByRole('button').map((button) => button.textContent ?? '');
};
const sentence = (): string | null => document.querySelector('.table-empty-text')?.textContent ?? null;

describe.each(PACKS)('the empty table of the %s pack', (name) => {
  const pack = packOf(name);
  const [first, second] = pack.types;
  const a = packNode('e1', first.type);
  const b = packNode('e2', second.type);
  const edges = [packEdge('r1', a, b)];
  const everyType = [first.type, second.type];

  it('says that nothing is loaded, with no control', async () => {
    await tableWorkspace(pack, [], []);
    open();
    expect(sentence()).toBe('Nothing is loaded yet.');
    expect(screen.getByText('Search for an entity or open a saved view. Rows appear as items load.')).toBeTruthy();
    expect(buttons()).toEqual([]);
    expect(screen.getAllByRole('columnheader')).toHaveLength(5);
  });

  it('names filters as the cause, and Reset filters brings back the rows and moves the focus to the first', async () => {
    const { state, calls } = await tableWorkspace(pack, [a, b], edges);
    open();
    press(state, (current) => {
      for (const type of everyType) current.setEntityTypeOff(type, true);
      current.setTimeWindow({ days: 7 });
    });
    expect(sentence()).toBe('No rows: every loaded entity is filtered out on the canvas.');
    expect(buttons()).toEqual(['Reset filters']);
    const before = [...calls];
    fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
    expect(state.presentation.view.getState().typeFilter.offEntityTypes.size).toBe(0);
    expect(state.presentation.view.getState().typeFilter.time).toBeUndefined();
    expect(rowTitles()).toEqual(['Title e1', 'Title e2']);
    expect(document.activeElement?.getAttribute('data-row')).toBe('0');
    expect(calls).toEqual(before);
  });

  it('names hidden entities as the cause and shows them all again', async () => {
    const { state } = await tableWorkspace(pack, [a, b], edges);
    open();
    press(state, (current) => current.hide([elementKey(a.ref), elementKey(b.ref)]));
    expect(sentence()).toBe('No rows: every loaded entity is hidden on the canvas.');
    expect(buttons()).toEqual(['Show 2']);
    fireEvent.click(screen.getByRole('button', { name: 'Show 2' }));
    expect(rowTitles()).toEqual(['Title e1', 'Title e2']);
    expect(state.presentation.view.getState().hidden.size).toBe(0);
  });

  it('offers each cause its own control, in the order of the frame, and keeps those that still apply', async () => {
    const { state } = await tableWorkspace(pack, [a, b], edges);
    open();
    press(state, (current) => {
      current.hide([elementKey(a.ref)]);
      current.setEntityTypeOff(second.type, true);
    });
    expect(sentence()).toBe('No rows: every loaded entity is hidden or filtered out on the canvas.');
    expect(buttons()).toEqual(['Reset filters', 'Show 1']);
    fireEvent.click(screen.getByRole('button', { name: 'Show 1' }));
    expect(rowTitles()).toEqual(['Title e1']);
  });

  it('names neighborhood focus as the cause of an empty relationships tab and leaves it', async () => {
    const lone = packNode('e3', second.type);
    const { state } = await tableWorkspace(pack, [a, b, lone], edges);
    open();
    press(state, (current) => current.focusOn(elementKey(lone.ref)));
    fireEvent.click(screen.getByRole('tab', { name: 'Relationships 0' }));
    expect(sentence()).toBe('No rows: neighborhood focus leaves no loaded relationship on the canvas.');
    expect(buttons()).toEqual(['Leave focus']);
    fireEvent.click(within(screen.getByRole('region', { name: 'Table' })).getByRole('button', { name: 'Leave focus' }));
    expect(state.presentation.view.getState().neighborhoodFocus).toBeUndefined();
    expect(rowTitles()).toEqual(['link-a']);
    expect(document.activeElement?.getAttribute('data-row')).toBe('0');
  });

  it('keeps the focus on a control that remains when others still apply', async () => {
    const other = packNode('e3', second.type);
    const { state } = await tableWorkspace(pack, [a, b, other], [packEdge('r1', a, b), packEdge('r2', a, other, undefined, 'link-b')]);
    open();
    fireEvent.click(screen.getByRole('tab', { name: 'Relationships 2' }));
    press(state, (current) => {
      current.setRelationshipTypeOff('link-a', true);
      current.hide([elementKey(other.ref)]);
    });
    expect(buttons()).toEqual(['Reset filters', 'Show 1']);
    fireEvent.click(screen.getByRole('button', { name: 'Show 1' }));
    expect(rowTitles()).toEqual(['link-b']);
  });

  it('says why no relationship is drawn while entities are, with the control of that cause', async () => {
    const { state } = await tableWorkspace(pack, [a, b], edges);
    open();
    press(state, (current) => current.setRelationshipTypeOff('link-a', true));
    fireEvent.click(screen.getByRole('tab', { name: 'Relationships 0' }));
    expect(sentence()).toBe('No rows: every loaded relationship is filtered out on the canvas.');
    expect(buttons()).toEqual(['Reset filters']);
    press(state, (current) => {
      current.setRelationshipTypeOff('link-a', false);
      current.hide([elementKey(b.ref)]);
    });
    expect(sentence()).toBe('No rows: every loaded relationship is hidden on the canvas.');
    expect(buttons()).toEqual(['Show 1']);
  });

  it('says only that no relationship is shown when none is loaded, or each has an end that is not loaded', async () => {
    await tableWorkspace(pack, [a], [packEdge('r1', a, b)]);
    open();
    fireEvent.click(screen.getByRole('tab', { name: 'Relationships 0' }));
    expect(sentence()).toBe('No relationship is shown on the canvas.');
    expect(buttons()).toEqual([]);
  });

  it('writes no count while the view is read again, never that nothing is loaded, and brings the rows back after a failure and a retry', async () => {
    const answers: ((answer: ApiResult<ReadRefsResponse>) => void)[] = [];
    const { state, client } = await tableWorkspace(pack, [a, b], edges, { readRefs: () => new Promise((resolve) => answers.push(resolve)) });
    open();
    const maskSwitch = maskSwitchOf(state, client);
    await act(async () => maskSwitch.turn(true));
    expect(tabNames()).toEqual(['Entities …', 'Relationships …']);
    expect(drawnText(toggle())).toBe('Table · …[triangle-down]');
    expect(screen.getByText('Reading again…')).toBeTruthy();
    expect(screen.getByText('Reading again with masking on…')).toBeTruthy();
    expect(sentence()).toBeNull();
    await act(async () => answers.at(-1)?.({ ok: false, failure: { code: 'SOURCE_BUSY', message: 'x', retryable: true, traceId: 'tr-9' } }));
    await settle();
    expect(tabNames()).toEqual(['Entities', 'Relationships']);
    expect(drawnText(toggle())).toBe('Table[triangle-down]');
    expect(screen.queryByText('Synced with the graph')).toBeNull();
    expect(screen.queryByText('Reading again…')).toBeNull();
    const failed = screen.getByRole('group', { name: 'Reading again failed' });
    expect(failed.textContent).toContain('tr-9');
    expect(screen.queryByText('Nothing is loaded yet.')).toBeNull();
    fireEvent.click(within(failed).getByRole('button', { name: 'Try again' }));
    expect(answers).toHaveLength(2);
    const nothingMissing = { entities: [], edges: [] };
    await act(async () => answers.at(-1)?.({ ok: true, value: { nodes: [a, b], edges: [], missing: nothingMissing } }));
    await settle();
    await act(async () => answers.at(-1)?.({ ok: true, value: { nodes: [], edges, missing: nothingMissing } }));
    await settle();
    expect(rowTitles()).toEqual(['Title e1', 'Title e2']);
    expect(drawnText(toggle())).toBe('Table · 2[triangle-down]');
  });
});
