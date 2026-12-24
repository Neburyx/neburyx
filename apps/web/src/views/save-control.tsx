import { useId, useRef, useState } from 'react';
import { SAVE_DISABLED, SAVE_DISABLED_SOURCE } from '../lifecycle/copy.js';
import { isSourceChanged } from '../state/investigation-state.js';
import { useClientState } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { useViewOnlyWhenProvided } from '../shell/shell-data.js';
import { OversightLocked, useOversightShown } from '../workspace/oversight-lock.js';
import { SAVE_CONTROL } from './copy.js';
import { SaveDialog } from './save-dialog.js';

/** The Save control of the header: it opens the Save investigation dialog, and the focus returns to it when the dialog closes. */
export function SaveControl() {
  const state = useClientState();
  const record = useStoreSelector(state.investigation, (current) => current.record);
  const sourceBound = useStoreSelector(state.investigation, (current) => current.sourceId !== null);
  const shown = record !== null;
  const readOnly = record?.readOnly === true;
  const viewOnly = useViewOnlyWhenProvided();
  const oversight = useOversightShown();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const reasonId = useId();
  if (oversight) return <OversightLocked className="primary header-save">{SAVE_CONTROL}</OversightLocked>;
  if (!shown) {
    return viewOnly && sourceBound ? (
      <button type="button" className="primary header-save" disabled>
        {SAVE_CONTROL}
      </button>
    ) : null;
  }
  // a changed source is the cause an operator must act on, so it is the reason given before a closed or archived status
  const sourceChanged = isSourceChanged(record.sourceState);
  const locked = readOnly || viewOnly;
  // a person who can save nothing is told by the banner, so the button carries no reason of its own
  const reason = sourceChanged ? SAVE_DISABLED_SOURCE : readOnly && !viewOnly ? SAVE_DISABLED : undefined;
  return (
    <>
      <button type="button" ref={button} className="primary header-save" aria-haspopup="dialog" disabled={locked} title={reason} aria-describedby={reason === undefined ? undefined : reasonId} onClick={() => setOpen(true)}>
        {SAVE_CONTROL}
      </button>
      {reason === undefined ? null : (
        <span id={reasonId} className="visually-hidden">
          {reason}
        </span>
      )}
      {open && !locked ? <SaveDialog onClose={() => setOpen(false)} /> : null}
    </>
  );
}
