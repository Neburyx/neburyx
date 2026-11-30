import type { ClientState } from '../state/client-state.js';
import { edgeKey, elementKey } from '../state/keys.js';
import { filteredKeys, outsideFocusKeys } from '../state/loaded-graph.js';
import { filteredRelationshipsOf } from '../state/filtered-relationships.js';
import { createStore, readable, type ReadableStore } from '../state/store.js';
import { hideEntities } from './hide-commands.js';

/** What the last Show only these hid, while all of it is still hidden. */
export interface ShowOnlyStep {
  readonly keys: ReadonlySet<string>;
}

interface Held {
  readonly step: ReturnType<typeof createStore<ShowOnlyStep | undefined>>;
  readonly view: ReadableStore<ShowOnlyStep | undefined>;
}

const held = new WeakMap<ClientState, Held>();

/**
 * The step of one session, made the first time it is asked for. It goes once any entity of it is no longer hidden (shown again, unloaded, or the hidden set replaced by a saved view or a reload) and with another investigation. Nothing of it is
 * saved.
 */
function holderOf(state: ClientState): Held {
  const known = held.get(state);
  if (known !== undefined) return known;
  const step = createStore<ShowOnlyStep | undefined>(undefined);
  const holder: Held = { step, view: readable(step) };
  held.set(state, holder);
  state.presentation.view.subscribe(() => {
    const current = step.getState();
    if (current === undefined) return;
    const { hidden } = state.presentation.view.getState();
    if ([...current.keys].some((key) => !hidden.has(key))) step.setState(undefined);
  });
  let investigation = state.investigation.getState().id;
  state.investigation.subscribe(() => {
    const { id } = state.investigation.getState();
    if (id === investigation) return;
    investigation = id;
    step.setState(undefined);
  });
  return holder;
}

export const showOnlyStepOf = (state: ClientState): ReadableStore<ShowOnlyStep | undefined> => holderOf(state).view;

/** The entities the canvas draws: those not hidden, filtered out or outside the neighborhood focus. */
function drawnEntities(state: ClientState): ReadonlySet<string> {
  const graph = state.loadedGraph();
  const { hidden, typeFilter, neighborhoodFocus } = state.presentation.view.getState();
  const filtered = filteredKeys(graph, typeFilter);
  const outside = outsideFocusKeys(graph, neighborhoodFocus, hidden);
  return new Set(graph.nodes.map((node) => elementKey(node.ref)).filter((key) => !hidden.has(key) && !filtered.has(key) && !outside.has(key)));
}

/**
 * Keeps the selected entities the canvas draws and the ends of the selected relationships it draws, and hides every other drawn entity in one step, as Hide does. Nothing happens where there is nothing to keep or nothing to hide. No read is made.
 */
export function showOnlyThese(state: ClientState, selection: readonly string[]): void {
  const drawn = drawnEntities(state);
  const chosen = new Set(selection);
  const graph = state.loadedGraph();
  const { typeFilter } = state.presentation.view.getState();
  const timedOut = filteredRelationshipsOf(graph, typeFilter).relationships;
  const kept = new Set(selection.filter((key) => drawn.has(key)));
  for (const edge of graph.edges) {
    const key = edgeKey(edge.ref);
    const [from, to] = [elementKey(edge.from), elementKey(edge.to)];
    if (!chosen.has(key) || !drawn.has(from) || !drawn.has(to) || typeFilter.offRelationshipTypes.has(edge.type) || timedOut.has(key)) continue;
    kept.add(from).add(to);
  }
  const rest = [...drawn].filter((key) => !kept.has(key));
  if (kept.size === 0 || rest.length === 0) return;
  const { step } = holderOf(state);
  hideEntities(state, rest);
  step.setState({ keys: new Set(rest) });
}

/** Shows exactly what the step hid, so entities hidden before it stay hidden. Tells whether there was a step to undo. */
export function undoShowOnly(state: ClientState): boolean {
  const current = holderOf(state).step.getState();
  if (current === undefined) return false;
  state.presentation.showHidden([...current.keys]);
  return true;
}

/** Undo from the scope line: the focus goes to the canvas, since the control that was used goes with the line. */
export function undoShowOnlyAndFocusCanvas(state: ClientState): void {
  if (undoShowOnly(state)) document.querySelector<HTMLElement>('[data-key-scope="canvas"]')?.focus();
}
