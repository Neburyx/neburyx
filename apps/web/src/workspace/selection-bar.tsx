import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useProfileWhenProvided } from '../canvas/profile-context.js';
import { useClientState, useVisibleGraph } from '../state/context.js';
import { drawnKeys } from '../state/loaded-graph.js';
import { useStoreSelector } from '../state/store.js';
import { runSelectionCommand } from '../canvas/selection-commands.js';
import { CopyRefusalAlert, CopyResultAlone, CopyResultBox, useCopyResult } from './copy-result-box.js';
import { copySelectionIds, dismissCopyResult } from './copy-selection-ids.js';
import { formatNumber } from './scope-text.js';
import { useDrawnSelectionActions, useFocusKeptIn } from './selection-actions.js';
import { keepBarClear } from './selection-bar-keep-clear.js';

const MIN_ITEMS = 2;

export function SelectionBar() {
  const state = useClientState();
  const graph = useVisibleGraph();
  const actions = useDrawnSelectionActions(state);
  const profile = useProfileWhenProvided();
  const selection = useStoreSelector(state.presentation.view, (current) => current.selection);
  useStoreSelector(state.presentation.view, (current) => current.pins);
  const [actionNote, setActionNote] = useState<{ readonly selection: ReadonlySet<string>; readonly text: string } | undefined>(undefined);
  const copied = useCopyResult();
  const drawn = drawnKeys(graph);
  const selected = [...selection].filter((key) => drawn.has(key));
  const bar = useRef<HTMLDivElement>(null);
  useFocusKeptIn(bar, actions);
  const shown = selected.length >= MIN_ITEMS;
  useLayoutEffect(() => (shown && bar.current !== null ? keepBarClear(bar.current) : undefined), [shown, selected.length]);
  // one message at a time: a copy's result takes the place of an action's note, which does not come back after it
  const serial = copied?.serial;
  useEffect(() => {
    if (serial !== undefined) setActionNote(undefined);
  }, [serial]);
  return (
    <>
      <CopyRefusalAlert result={copied} />
      {!shown && copied !== undefined ? <CopyResultAlone result={copied} /> : null}
      {!shown ? null : (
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
                  // only a message takes the copy's place: an action that says nothing leaves the result standing
                  if (typeof note === 'string') dismissCopyResult(state);
                  setActionNote(typeof note === 'string' ? { selection, text: note } : undefined);
                }}
              >
                {action.icon}
                <span className="selection-action-label">{label}</span>
              </button>
            );
          })}
          <button type="button" className="selection-action" title="Copy IDs" onClick={() => void copySelectionIds(state, selected, profile)}>
            <span className="icon icon-copy" aria-hidden="true" />
            <span className="selection-action-label">Copy IDs</span>
          </button>
          <span className="selection-separator" aria-hidden="true" />
          <button type="button" className="selection-action selection-clear" aria-label="Clear selection" onClick={() => runSelectionCommand(state, 'clear-selection')}>
            <span className="icon icon-clear" aria-hidden="true" />
          </button>
          {actionNote?.selection === selection && copied === undefined ? (
            <span className="selection-refusal" role="status">
              {actionNote.text}
            </span>
          ) : null}
          {copied === undefined ? null : <CopyResultBox result={copied} />}
        </div>
      )}
    </>
  );
}
