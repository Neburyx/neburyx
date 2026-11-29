import { useLayoutEffect, useRef, useState } from 'react';
import { useProfileWhenProvided } from '../canvas/profile-context.js';
import { useClientState, useSessionMask, useVisibleGraph } from '../state/context.js';
import { drawnKeys } from '../state/loaded-graph.js';
import { useStoreSelector } from '../state/store.js';
import { runSelectionCommand } from '../canvas/selection-commands.js';
import { copySelectionIds, copyStatusText, type CopyStatus } from './copy-selection-ids.js';
import { formatNumber } from './scope-text.js';
import { useSelectionActions } from './selection-actions.js';
import { keepBarClear } from './selection-bar-keep-clear.js';

const MIN_ITEMS = 2;

export function SelectionBar() {
  const state = useClientState();
  const graph = useVisibleGraph();
  const actions = useSelectionActions();
  const profile = useProfileWhenProvided();
  const mask = useSessionMask();
  const selection = useStoreSelector(state.presentation.view, (current) => current.selection);
  useStoreSelector(state.presentation.view, (current) => current.pins);
  const requests = useRef(0);
  const [actionNote, setActionNote] = useState<{ readonly selection: ReadonlySet<string>; readonly text: string } | undefined>(undefined);
  const [copy, setCopy] = useState<{ readonly selection: ReadonlySet<string>; readonly status: CopyStatus } | undefined>(undefined);
  const drawn = drawnKeys(graph);
  const selected = [...selection].filter((key) => drawn.has(key));
  const bar = useRef<HTMLDivElement>(null);
  const shown = selected.length >= MIN_ITEMS;
  useLayoutEffect(() => (shown && bar.current !== null ? keepBarClear(bar.current) : undefined), [shown, selected.length]);
  if (!shown) return null;
  const status = copy?.selection === selection ? copy.status : undefined;

  const copyIds = async (): Promise<void> => {
    const request = (requests.current += 1);
    const status = await copySelectionIds(graph, selected, profile, mask);
    if (request === requests.current) setCopy({ selection, status });
  };

  return (
    <div ref={bar} className="selection-bar" role="toolbar" aria-label="Selection actions">
      <span className="selection-count">{formatNumber(selected.length)} selected</span>
      <span className="selection-separator" aria-hidden="true" />
      {actions.map((action) => {
        const label = typeof action.label === 'function' ? action.label(selected, state) : action.label;
        return (
          <button
            key={action.id}
            type="button"
            className="selection-action"
            title={label}
            onClick={() => {
              const note = action.run(selected);
              setActionNote(typeof note === 'string' ? { selection, text: note } : undefined);
            }}
          >
            {action.icon}
            <span className="selection-action-label">{label}</span>
          </button>
        );
      })}
      <button type="button" className="selection-action" title="Copy IDs" onClick={() => void copyIds()}>
        <span className="icon icon-copy" aria-hidden="true" />
        <span className="selection-action-label">Copy IDs</span>
      </button>
      <span className="selection-separator" aria-hidden="true" />
      <button type="button" className="selection-action selection-clear" aria-label="Clear selection" onClick={() => runSelectionCommand(state, 'clear-selection')}>
        <span className="icon icon-clear" aria-hidden="true" />
      </button>
      {actionNote?.selection === selection ? (
        <span className="selection-refusal" role="status">
          {actionNote.text}
        </span>
      ) : null}
      {status === undefined ? null : (
        <span className="selection-status" role={status.kind === 'failed' ? 'alert' : 'status'}>
          {copyStatusText(status)}
        </span>
      )}
    </div>
  );
}
