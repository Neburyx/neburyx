import { useMemo } from 'react';
import { leaveFocus } from '../canvas/focus-commands.js';
import { FailureNotice } from '../failure-notice.js';
import { useClientState, useLoadedGraph, useSessionMask } from '../state/context.js';
import { filteredRelationshipsOf } from '../state/filtered-relationships.js';
import { filteredKeys, outsideFocusKeys } from '../state/loaded-graph.js';
import { useStoreSelector } from '../state/store.js';
import { useUtcDay } from '../state/utc-day.js';
import { noRowsSentence, readingLine, showHidden, TABLE_COPY, type Items } from './copy.js';
import { entityCauses, relationshipCauses, type Causes } from './empty-causes.js';
import type { TablePhase } from './use-table-phase.js';

/** The causes that leave the loaded items of one tab off the canvas, read from the same view state the canvas draws from. */
function useCauses(items: Items): Causes | undefined {
  const view = useClientState().presentation.view;
  const hidden = useStoreSelector(view, (current) => current.hidden);
  const focus = useStoreSelector(view, (current) => current.neighborhoodFocus);
  const typeFilter = useStoreSelector(view, (current) => current.typeFilter);
  const graph = useLoadedGraph();
  const day = useUtcDay();
  return useMemo(() => {
    const timedOut = filteredRelationshipsOf(graph, typeFilter).relationships;
    const left = { hidden, filtered: filteredKeys(graph, typeFilter), outside: outsideFocusKeys(graph, focus, hidden), relationships: (key: string, type: string) => typeFilter.offRelationshipTypes.has(type) || timedOut.has(key) };
    return items === 'entity' ? entityCauses(graph, left) : relationshipCauses(graph, left);
  }, [items, graph, hidden, focus, typeFilter, day]);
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
  if (causes === undefined || (!causes.filtered && !causes.focus && causes.hidden === 0)) {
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
      </div>
    </div>
  );
}

const SKELETON_ROWS = ['first', 'second'];
const SKELETON_BARS = ['id', 'type', 'key', 'time'];

/** The table while the view is read again, or after that read failed. */
export function UnreadView({ phase }: { readonly phase: Exclude<TablePhase, { readonly kind: 'ready' }> }) {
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
    <div className="table-reading">
      <div aria-hidden="true">
        {SKELETON_ROWS.map((row) => (
          <div key={row} className="table-row table-skeleton-row">
            {SKELETON_BARS.map((bar) => (
              <span key={bar} className={`table-skeleton table-skeleton-${bar}`} />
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
