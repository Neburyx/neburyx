import type { EdgeRef, GraphEdge } from '@neburyx/contracts';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClientState, type ClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { edgeKey, elementKey } from '../state/keys.js';
import { edge, edgeRef, key, node, ref } from '../state/test-data.js';
import { createSelectionActionRegistry, SelectionActionsProvider, type SelectionAction, type SelectionActionRegistry } from './selection-actions.js';
import { copySelectionIds } from './copy-selection-ids.js';
import { SelectionBar } from './selection-bar.js';

const a = ref('a', 'type-a', 'n1');
const b = ref('a', 'type-a', 'n2');
const c = ref('a', 'type-a', 'n3');
const withRef = (id: string, edgeRef: EdgeRef): GraphEdge => ({ ...edge('a', id, 'n1', 'n2'), ref: edgeRef });
const stored = edge('a', 'e1', 'n1', 'n2');
const unknownOrigin: GraphEdge = { ...withRef('e2', edgeRef('a', 'e2')), semantics: 'unknown' };
const aggregate = withRef('g', { sourceId: 'a', aggregate: { type: 'rel-a', from: a, to: b } });
const derived: GraphEdge = { ...withRef('d', { sourceId: 'a', derived: { ruleId: 'rule-1', from: a, to: b } }), semantics: 'derived' };
const dangling = edge('a', 'e9', 'n1', 'n9');

function loaded(): ClientState {
  const state = createClientState();
  const edges = [stored, unknownOrigin, aggregate, derived, dangling];
  state.bindSource('a');
  state.putResult(key('a'), { sourceId: 'a', nodes: [node('a', 'n1'), node('a', 'n2'), node('a', 'n3')], edges });
  state.setLoaded([key('a')], [a, b, c], edges.map((item) => item.ref));
  return state;
}

function show(state: ClientState, registry: SelectionActionRegistry = createSelectionActionRegistry()) {
  return render(
    <ClientStateProvider state={state}>
      <SelectionActionsProvider registry={registry}>
        <SelectionBar />
      </SelectionActionsProvider>
    </ClientStateProvider>,
  );
}

const select = (state: ClientState, ...keys: string[]): void => act(() => state.presentation.select(keys));
const node1 = elementKey(a);
const node2 = elementKey(b);
const node3 = elementKey(c);
const button = (name: string) => screen.getByRole('button', { name });
/** What a copy says politely, through the canvas's status, and as an alert. */
const said = (state: ClientState) => ({ status: state.presentation.view.getState().moveNote?.text ?? '', alert: screen.queryByRole('alert')?.textContent ?? '' });
const box = () => document.querySelector<HTMLElement>('.copy-result');

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the selection action bar', () => {
  it('is absent with nothing or one item selected and appears at two, named as a toolbar, with the count, Copy IDs and Clear selection', () => {
    const state = loaded();
    show(state);
    expect(screen.queryByRole('toolbar')).toBeNull();
    select(state, node1);
    expect(screen.queryByRole('toolbar')).toBeNull();
    select(state, node1, node2);
    expect(screen.getByRole('toolbar', { name: 'Selection actions' })).not.toBeNull();
    expect(screen.getByText('2 selected')).not.toBeNull();
    expect(button('Copy IDs')).not.toBeNull();
    expect(button('Clear selection')).not.toBeNull();
    select(state, node1, node2, node3);
    expect(screen.getByText('3 selected')).not.toBeNull();
  });

  it('does not count a selected relationship that is loaded but not drawn', () => {
    const state = loaded();
    show(state);
    select(state, node1, edgeKey(dangling.ref));
    expect(screen.queryByRole('toolbar')).toBeNull();
  });

  it('shows registered actions before Copy IDs in registration order, runs one with the selected keys, and drops it when it is taken out', async () => {
    const state = loaded();
    const registry = createSelectionActionRegistry();
    const ran: Array<readonly string[]> = [];
    const expand: SelectionAction = { id: 'expand', label: 'Expand', icon: <span aria-hidden="true">+</span>, run: (selection) => void ran.push(selection) };
    const hide: SelectionAction = { id: 'hide', label: 'Hide', icon: null, run: () => undefined };
    const removeExpand = registry.register(expand);
    registry.register(hide);
    show(state, registry);
    select(state, node1, node2);
    expect(screen.getAllByRole('button').map((item) => item.textContent)).toEqual(['+Expand', 'Hide', 'Copy IDs', '']);
    await userEvent.setup().click(button('Expand'));
    expect(ran).toEqual([[node1, node2]]);
    act(() => removeExpand());
    expect(screen.queryByRole('button', { name: 'Expand' })).toBeNull();
    expect(button('Hide')).not.toBeNull();
  });

  it('clears the selection with Clear selection and goes away', async () => {
    const state = loaded();
    show(state);
    select(state, node1, node2);
    await userEvent.setup().click(button('Clear selection'));
    expect(state.presentation.view.getState().selection.size).toBe(0);
    expect(screen.queryByRole('toolbar')).toBeNull();
  });
});

describe('Copy IDs in the selection action bar', () => {
  it('writes the stable IDs of the selected entities, one per line in selection order, and says how many', async () => {
    const state = loaded();
    const user = userEvent.setup();
    const write = vi.spyOn(navigator.clipboard, 'writeText');
    show(state);
    select(state, node2, node1, node3);
    await user.click(button('Copy IDs'));
    expect(write).toHaveBeenCalledWith('n2\nn1\nn3');
    expect(said(state)).toEqual({ status: 'Copied 3 IDs', alert: '' });
  });

  it('copies a stored relationship of unknown origin, skips an aggregate and a derived one, and says how many had no ID', async () => {
    const state = loaded();
    const user = userEvent.setup();
    const write = vi.spyOn(navigator.clipboard, 'writeText');
    show(state);
    select(state, node1, edgeKey(unknownOrigin.ref), edgeKey(aggregate.ref), edgeKey(derived.ref));
    await user.click(button('Copy IDs'));
    expect(write).toHaveBeenCalledWith('n1\ne2');
    expect(said(state)).toEqual({ status: 'Copied 2 IDs (2 selected items have no ID)', alert: '' });
    expect(box()?.dataset.tone).toBe('success');
  });

  it('writes nothing and says so when no selected item has an ID', async () => {
    const state = loaded();
    const user = userEvent.setup();
    const write = vi.spyOn(navigator.clipboard, 'writeText');
    show(state);
    select(state, edgeKey(aggregate.ref), edgeKey(derived.ref));
    await user.click(button('Copy IDs'));
    expect(write).not.toHaveBeenCalled();
    expect(said(state)).toEqual({ status: 'No IDs to copy', alert: '' });
    expect(box()?.dataset.tone).toBe('neutral');
  });

  it('says the copy was refused, as an alert, when the write is refused, and keeps the selection and the bar', async () => {
    const state = loaded();
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
    show(state);
    select(state, node1, node2);
    await user.click(button('Copy IDs'));
    expect(said(state)).toEqual({ status: '', alert: 'Could not copy. Nothing was copied.' });
    expect(box()?.dataset.tone).toBe('refused');
    expect(state.presentation.view.getState().selection.size).toBe(2);
    expect(screen.getByRole('toolbar')).not.toBeNull();
  });

  it('says the copy was refused when the browser has no clipboard', async () => {
    const state = loaded();
    const user = userEvent.setup();
    show(state);
    select(state, node1, node2);
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    await user.click(button('Copy IDs'));
    expect(said(state)).toEqual({ status: '', alert: 'Could not copy. Nothing was copied.' });
    expect(box()?.dataset.tone).toBe('refused');
  });

  it('shows the result of the latest request when an earlier one finishes after it', async () => {
    const state = loaded();
    const user = userEvent.setup();
    const pending: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
    vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(() => new Promise<void>((resolve, reject) => void pending.push({ resolve, reject })));
    show(state);
    select(state, node1, node2);
    await user.click(button('Copy IDs'));
    await user.click(button('Copy IDs'));
    expect(pending).toHaveLength(2);
    await act(async () => pending[1]?.resolve());
    expect(said(state)).toEqual({ status: 'Copied 2 IDs', alert: '' });
    await act(async () => pending[0]?.reject(new Error('denied')));
    expect(said(state)).toEqual({ status: 'Copied 2 IDs', alert: '' });
  });
});

describe('the box a copy’s result is shown in', () => {
  const answers = (ok: boolean) => vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(async () => (ok ? undefined : Promise.reject(new Error('denied'))));
  const copy = async (): Promise<void> => void (await act(async () => button('Copy IDs').click()));
  const pass = async (ms: number): Promise<void> => void (await act(async () => void (await vi.advanceTimersByTimeAsync(ms))));

  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('hangs in the bar, hidden from assistive technology, and takes no focus', async () => {
    const state = loaded();
    answers(true);
    show(state);
    select(state, node1, node2);
    button('Copy IDs').focus();
    await copy();
    expect(box()?.parentElement).toBe(screen.getByRole('toolbar'));
    expect(box()?.getAttribute('aria-hidden')).toBe('true');
    expect(box()?.querySelector('button, a, [tabindex]')).toBeNull();
    expect(document.activeElement).toBe(button('Copy IDs'));
    expect(document.querySelectorAll('.copy-result')).toHaveLength(1);
  });

  it.each([
    ['a success', true, node1],
    ['nothing to copy', true, edgeKey(derived.ref)],
  ])('takes %s away after 4 seconds', async (_, ok, first) => {
    const state = loaded();
    answers(ok);
    show(state);
    select(state, first, edgeKey(aggregate.ref));
    await copy();
    await pass(3999);
    expect(box()).not.toBeNull();
    await pass(1);
    expect(box()).toBeNull();
  });

  it('keeps a refusal, with no timer, until a copy succeeds', async () => {
    const state = loaded();
    const write = answers(false);
    show(state);
    select(state, node1, node2);
    await copy();
    await pass(60_000);
    expect(box()?.textContent).toBe('Could not copy. Nothing was copied.');
    write.mockResolvedValue(undefined);
    await copy();
    expect(box()?.textContent).toBe('Copied 2 IDs');
    expect(said(state)).toEqual({ status: 'Copied 2 IDs', alert: '' });
  });

  it('gives each result its own 4 seconds, and says the same words again as a new message', async () => {
    const state = loaded();
    answers(true);
    show(state);
    select(state, node1, node2);
    await copy();
    const serial = (): number => state.presentation.view.getState().moveNote?.serial ?? 0;
    const first = serial();
    await pass(3000);
    await copy();
    expect(serial()).toBeGreaterThan(first);
    await pass(3000);
    expect(box()).not.toBeNull();
    await pass(1000);
    expect(box()).toBeNull();
  });

  it('goes when the selection changes, and stays away when the same items are selected again', async () => {
    const state = loaded();
    answers(false);
    show(state);
    select(state, node1, node2);
    await copy();
    select(state, node1, node3);
    expect(box()).toBeNull();
    expect(said(state)).toEqual({ status: '', alert: '' });
    select(state, node1, node2);
    expect(box()).toBeNull();
  });

  it('stands on its own, where the bar would, once fewer than two drawn items are selected', async () => {
    const state = loaded();
    answers(true);
    show(state);
    select(state, node1);
    await act(async () => copySelectionIds(state, [node1], undefined));
    expect(screen.queryByRole('toolbar')).toBeNull();
    expect(box()?.parentElement?.className).toBe('copy-result-alone');
    expect(said(state)).toEqual({ status: 'Copied 1 ID', alert: '' });
  });

  it('goes when another source is shown', async () => {
    const state = loaded();
    answers(false);
    show(state);
    select(state, node1, node2);
    await copy();
    act(() => state.bindSource('b'));
    expect(box()).toBeNull();
  });

  it('leaves a result standing through an action that says nothing', async () => {
    const state = loaded();
    const registry = createSelectionActionRegistry();
    const ran = vi.fn();
    registry.register({ id: 'pin', label: 'Pin', icon: null, run: () => void ran() });
    answers(false);
    show(state, registry);
    select(state, node1, node2);
    await copy();
    await act(async () => button('Pin').click());
    expect(ran).toHaveBeenCalledOnce();
    expect(box()?.textContent).toBe('Could not copy. Nothing was copied.');
    expect(said(state).alert).toBe('Could not copy. Nothing was copied.');
  });

  it('takes the place of an action’s note, which does not come back, and gives way to the next note', async () => {
    const state = loaded();
    const registry = createSelectionActionRegistry();
    registry.register({ id: 'refuse', label: 'Refuse', icon: null, run: () => 'Not these.' });
    answers(false);
    show(state, registry);
    select(state, node1, node2);
    const note = () => document.querySelector('.selection-refusal')?.textContent;
    await act(async () => button('Refuse').click());
    expect(note()).toBe('Not these.');
    await copy();
    expect(note()).toBeUndefined();
    expect(box()).not.toBeNull();
    await act(async () => button('Refuse').click());
    expect(box()).toBeNull();
    expect(note()).toBe('Not these.');
    answers(true);
    await copy();
    await pass(4000);
    expect(note()).toBeUndefined();
  });
});

describe('the keyboard in the selection action bar', () => {
  it('reaches the buttons in order with Tab, and acts on Enter and Space', async () => {
    const state = loaded();
    const registry = createSelectionActionRegistry();
    const ran: string[] = [];
    registry.register({ id: 'expand', label: 'Expand', icon: null, run: () => void ran.push('expand') });
    const user = userEvent.setup();
    const write = vi.spyOn(navigator.clipboard, 'writeText');
    show(state, registry);
    select(state, node1, node2);
    await user.tab();
    expect(document.activeElement).toBe(button('Expand'));
    await user.keyboard('{Enter}');
    await user.keyboard(' ');
    await user.tab();
    expect(document.activeElement).toBe(button('Copy IDs'));
    await user.keyboard('{Enter}');
    await user.tab();
    expect(document.activeElement).toBe(button('Clear selection'));
    await user.keyboard(' ');
    expect(ran).toEqual(['expand', 'expand']);
    expect(write).toHaveBeenCalledOnce();
    expect(state.presentation.view.getState().selection.size).toBe(0);
  });
});
