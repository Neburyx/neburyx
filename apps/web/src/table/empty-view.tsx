import { useMemo } from 'react';
import { leaveFocus } from '../canvas/focus-commands.js';
import { showOnlyStepOf, undoShowOnly } from '../canvas/show-only.js';
import { FailureNotice } from '../failure-notice.js';
import { useClientState, useLoadedGraph, useSessionMask } from '../state/context.js';
import { filteredRelationshipsOf } from '../state/filtered-relationships.js';
import { filteredKeys, outsideFocusKeys } from '../state/loaded-graph.js';
import { useStoreSelector } from '../state/store.js';
import { useUtcDay } from '../state/utc-day.js';
import { UNDO, UNDO_SHOW_ONLY } from '../workspace/scope-text.js';
import { noRowsSentence, readingLine, showHidden, TABLE_COPY, type Items } from './copy.js';
import { entityCauses, relationshipCauses, type Causes } from './empty-causes.js';
import { gridColumns, skeletonBar, type ColumnSpec } from './columns.js';
import type { TablePhase } from './use-table-phase.js';

const NO_STEP: ReadonlySet<string> = new Set();

/** The causes that leave the loaded items of one tab off the canvas, read from the same view state the canvas draws from. */
function useCauses(items: Items): Causes | undefined {
  const state = useClientState();
  const view = state.presentation.view;
  const step = useStoreSelector(showOnlyStepOf(state), (current) => current?.keys ?? NO_STEP);
  const hidden = useStoreSelector(view, (current) => current.hidden);
  const focus = useStoreSelector(view, (current) => current.neighborhoodFocus);
  const typeFilter = useStoreSelector(view, (current) => current.typeFilter);
  const graph = useLoadedGraph();
  const day = useUtcDay();
  return useMemo(() => {
    const timedOut = filteredRelationshipsOf(graph, typeFilter).relationships;
    const left = { hidden, step, filtered: filteredKeys(graph, typeFilter), outside: outsideFocusKeys(graph, focus, hidden), relationships: (key: string, type: string) => typeFilter.offRelationshipTypes.has(type) || timedOut.has(key) };
    return items === 'entity' ? entityCauses(graph, left) : relationshipCauses(graph, left);
  }, [items, graph, hidden, step, focus, typeFilter, day]);
}

/** What stands in the table in place of rows: nothing loaded, or why every loaded item is off the canvas with the canvas's own ways back. */
export function EmptyView({ items, onAct }: { readonly items: Items; readonly onAct: () => void }) {
  const state = useClientState();
  const loaded = useLoadedGraph().nodes.length;
  const causes = useCauses(items);
  if (loaded === 0) {
    return (
      <div className="table-empty">
        <p className="table-empty-text">{TABLE_COPY.nothingLoaded}</p>
        <p className="table-empty-hint">{TABLE_COPY.nothingLoadedHint}</p>
      </div>
    );
  }
  if (causes === undefined || (!causes.filtered && !causes.focus && causes.hidden === 0 && !causes.step)) {
    return (
      <div className="table-empty table-empty-unrelated">
        <p className="table-empty-text">{TABLE_COPY.noRelationship}</p>
      </div>
    );
  }
  const act = (run: () => void) => (): void => {
    onAct();
    run();
  };
  return (
    <div className="table-empty table-empty-caused">
      <p className="table-empty-text">{noRowsSentence(items, causes)}</p>
      <div className="table-empty-controls">
        {causes.filtered ? (
          <button
            type="button"
            className="secondary"
            onClick={act(() => {
              state.presentation.resetTypeFilter();
              state.setTimeWindow(undefined);
            })}
          >
            {TABLE_COPY.resetFilters}
          </button>
        ) : null}
        {causes.focus ? (
          <button type="button" className="secondary" onClick={act(() => leaveFocus(state))}>
            {TABLE_COPY.leaveFocus}
          </button>
        ) : null}
        {causes.hidden > 0 ? (
          <button type="button" className="secondary" onClick={act(() => state.presentation.showAllHidden())}>
            {showHidden(causes.hidden)}
          </button>
        ) : null}
        {causes.step ? (
          <button type="button" className="secondary" aria-label={UNDO_SHOW_ONLY} onClick={act(() => undoShowOnly(state))}>
            {UNDO}
          </button>
        ) : null}
      </div>
    </div>
  );
}

const SKELETON_ROWS = ['first', 'second'];

/** The table being read, or why it could not be; the reading state's bars stand under the chosen columns. */
export function UnreadView({ phase, shown }: { readonly phase: Exclude<TablePhase, { readonly kind: 'ready' }>; readonly shown: readonly ColumnSpec[] }) {
  const masking = useSessionMask();
  if (phase.kind === 'failed') {
    return (
      <div className="table-empty table-failed" role="group" aria-label={TABLE_COPY.failedName}>
        <FailureNotice failure={phase.failure} />
        <button type="button" className="secondary table-retry" onClick={phase.retry}>
          {TABLE_COPY.tryAgain}
        </button>
      </div>
    );
  }
  return (
    <div className="table-reading" style={gridColumns(shown)}>
      <div aria-hidden="true">
        {SKELETON_ROWS.map((row) => (
          <div key={row} className="table-row table-skeleton-row">
            {shown.map((spec) => (
              <span key={spec.id} className={`table-skeleton table-skeleton-${skeletonBar(spec.id)}`} />
            ))}
          </div>
        ))}
      </div>
      <p role="status" className="table-reading-line">
        {readingLine(masking)}
      </p>
    </div>
  );
}
