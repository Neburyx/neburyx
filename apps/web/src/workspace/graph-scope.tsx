import { Fragment, useEffect, useMemo, useRef, type ReactNode, type RefObject } from 'react';
import type { Count } from '@neburyx/contracts';
import type { NotRetrieved } from '../api/coverage-store.js';
import { createStore, readable, useStoreSelector, type ReadableStore } from '../state/store.js';
import type { RequestState } from '../api/use-request.js';
import { useClientState, useLoadedGraph, useSessionMask } from '../state/context.js';
import { elementKey } from '../state/keys.js';
import { neighborhoodOf, outsideFocusKeys, filteredKeys, partitionEdges, type LoadedGraph } from '../state/loaded-graph.js';
import { coverageEntitiesOf } from './coverage-input.js';
import { useCoverageStoreWhenProvided } from './coverage-context.js';
import { usePreviewAnswers } from './preview-context.js';
import { showHiddenAndFocusCanvas } from '../canvas/hide-commands.js';
import { showOnlyStepOf, undoShowOnlyAndFocusCanvas } from '../canvas/show-only.js';
import { leaveFocusAndFocusCanvas } from '../canvas/focus-commands.js';
import { useUtcDay } from '../state/utc-day.js';
import { isNotReadEdge, isNotReadNode } from '../draft/unmapped.js';
import { isSourceChanged } from '../state/investigation-state.js';
import { useNothingAnswered } from './use-nothing-answered.js';
import { filteredOnlyCount, hiddenByFiltersLine, hiddenByShowOnlyLine, hiddenFromViewLine, outsideFocusLine, formatNumber, loadedBeforeChangeLine, loadedLine, notDrawnLine, remainderAfterChangeLine, remainderLine, savedLayoutLine, savedLayoutShownLine, shownCount, UNDO, UNDO_SHOW_ONLY, UNKNOWN_REMAINDER } from './scope-text.js';

const NOTHING_ASKED: ReadableStore<RequestState<NotRetrieved>> = readable(createStore<RequestState<NotRetrieved>>({ phase: 'idle' }));

/** What is not yet retrieved of the loaded graph, as the graph scope lines show it. */
export function useNotRetrieved(): NotRetrieved {
  const graph = useLoadedGraph();
  const mask = useSessionMask();
  const coverage = useCoverageStoreWhenProvided();
  const previewAnswers = usePreviewAnswers();
  const entities = useMemo(() => coverageEntitiesOf(graph), [graph]);
  const [first] = graph.nodes;
  const request = coverage?.forGraph({ sourceId: first?.ref.sourceId, mask, previewAnswers, entities });
  const state = useStoreSelector(request ?? NOTHING_ASKED, (current) => current);
  return state.phase === 'ready' ? state.data : UNKNOWN_REMAINDER;
}

const NO_KEYS: ReadonlySet<string> = new Set();
const SCOPE_BOTTOM = '--scope-bottom';

/** Gives the canvas region the distance from its top to the bottom of the scope lines, so what stands under them (the tool strip) can start below them when they wrap to more lines. */
function usePublishedBottom(scope: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const element = scope.current;
    if (element === null) return undefined;
    const region = element.parentElement;
    if (region === null) return undefined;
    const publish = (): void => {
      const box = element.getBoundingClientRect();
      region.style.setProperty(SCOPE_BOTTOM, `${Math.ceil(box.bottom - region.getBoundingClientRect().top)}px`);
    };
    publish();
    const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(publish);
    sizes?.observe(element);
    return () => {
      sizes?.disconnect();
      region.style.removeProperty(SCOPE_BOTTOM);
    };
  }, [scope]);
}

/** The last Show only these: what it hid, and the way back from it alone. */
interface Step {
  readonly keys: ReadonlySet<string>;
  readonly onUndo: () => void;
}

export function GraphScopeLines({ graph, hidden, filtered, outside = NO_KEYS, onLeaveFocus, notRetrieved, onShowHidden, savedLayout = false, sourceChanged = false, step }: { readonly step?: Step | undefined; readonly savedLayout?: boolean; /** The source was re-pointed or removed: the lines say what was loaded before and that no source reads run, unless every item is a saved one that was never read. */ readonly sourceChanged?: boolean; readonly graph: LoadedGraph; readonly hidden: ReadonlySet<string>; readonly filtered: ReadonlySet<string>; readonly outside?: ReadonlySet<string>; readonly onLeaveFocus?: () => void; readonly notRetrieved: NotRetrieved; readonly onShowHidden?: () => void }) {
  const loaded = graph.nodes.map((node) => elementKey(node.ref));
  const hiddenCount = loaded.filter((key) => hidden.has(key)).length;
  const stepCount = step === undefined ? 0 : loaded.filter((key) => step.keys.has(key) && hidden.has(key)).length;
  // while the step's line stands, line one counts what was hidden by hand outside it, and the one Show is the step line's
  const byHand = hiddenCount - stepCount;
  const show =
    hiddenCount === 0 || onShowHidden === undefined ? null : (
      <button type="button" className="graph-scope-show" aria-label={`Show ${formatNumber(hiddenCount)} hidden ${hiddenCount === 1 ? 'entity' : 'entities'}`} onClick={onShowHidden}>
        Show {formatNumber(hiddenCount)}
      </button>
    );
  const parts: ReactNode[] = [
    savedLayout ? savedLayoutLine(graph) : sourceChanged ? loadedBeforeChangeLine(graph, { entities: graph.nodes.filter(isNotReadNode).length, relationships: graph.edges.filter(isNotReadEdge).length }) : loadedLine(graph),
    hiddenFromViewLine(byHand) === undefined ? undefined : (
      <Fragment key="hidden">
        {hiddenFromViewLine(byHand)}
        {show === null || stepCount > 0 ? null : <> · {show}</>}
      </Fragment>
    ),
    onLeaveFocus === undefined ? undefined : (
      <Fragment key="focus">
        {outsideFocusLine(outside.size)} ·{' '}
        <button type="button" className="graph-scope-show" onClick={onLeaveFocus}>
          Leave focus
        </button>
      </Fragment>
    ),
    hiddenByFiltersLine(filteredOnlyCount(loaded, hidden, filtered, outside)),
    notDrawnLine(partitionEdges(graph).notDrawable.length),
  ].filter((part) => part !== undefined);
  const element = useRef<HTMLDivElement>(null);
  usePublishedBottom(element);
  return (
    <div ref={element} className="graph-scope" role="group" aria-label="Graph scope">
      <p>
        {parts.flatMap((part, at) => (at === 0 ? [part] : [' · ', part]))}
      </p>
      <p>{savedLayout ? savedLayoutShownLine(shownCount(loaded, hidden, filtered, outside)) : sourceChanged ? remainderAfterChangeLine(shownCount(loaded, hidden, filtered, outside), notRetrieved) : remainderLine(shownCount(loaded, hidden, filtered, outside), notRetrieved)}</p>
      {step === undefined || stepCount === 0 ? null : (
        <p>
          {hiddenByShowOnlyLine(stepCount)} ·{' '}
          <button type="button" className="graph-scope-show" aria-label={UNDO_SHOW_ONLY} onClick={step.onUndo}>
            {UNDO}
          </button>
          {show === null ? null : <> · {show}</>}
        </p>
      )}
    </div>
  );
}

export function GraphScope() {
  const state = useClientState();
  const hidden = useStoreSelector(state.presentation.view, (current) => current.hidden);
  const neighborhoodFocus = useStoreSelector(state.presentation.view, (current) => current.neighborhoodFocus);
  const typeFilter = useStoreSelector(state.presentation.view, (current) => current.typeFilter);
  const graph = useLoadedGraph();
  const sourceChanged = useStoreSelector(state.investigation, (held) => isSourceChanged(held.record?.sourceState));
  // the saved-layout lines are for a graph of items that were never read; a graph read before the change keeps its own
  const savedLayout = sourceChanged && graph.nodes.every(isNotReadNode) && graph.edges.every(isNotReadEdge);
  const focusing = neighborhoodFocus !== undefined && neighborhoodOf(graph, neighborhoodFocus).size > 0;
  const outside = useMemo(() => outsideFocusKeys(graph, neighborhoodFocus, hidden), [graph, neighborhoodFocus, hidden]);
  const day = useUtcDay();
  const filtered = useMemo(() => filteredKeys(graph, typeFilter), [graph, typeFilter, day]);
  const shownOnly = useStoreSelector(showOnlyStepOf(state), (current) => current);
  const step = shownOnly === undefined ? undefined : { keys: shownOnly.keys, onUndo: () => undoShowOnlyAndFocusCanvas(state) };
  const notRetrieved = useNotRetrieved();
  if (useNothingAnswered()) return null;
  return <GraphScopeLines step={step} savedLayout={savedLayout} sourceChanged={sourceChanged} graph={graph} hidden={hidden} filtered={filtered} outside={outside} notRetrieved={notRetrieved} onShowHidden={() => showHiddenAndFocusCanvas(state)} onLeaveFocus={focusing ? () => leaveFocusAndFocusCanvas(state) : undefined} />;
}
