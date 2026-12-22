import { Link } from 'react-router';
import { useClientState } from '../state/context.js';
import type { InvestigationState } from '../state/investigation-state.js';
import { useStoreSelector } from '../state/store.js';
import { saveStateText } from './save-state-text.js';
import { ARCHIVED_PILL, CHANGES_NOT_SAVED_SUFFIX, CLOSED_PILL, SOURCE_CHANGED_PILL, VIEW_ONLY_PILL } from '../lifecycle/copy.js';
import { isSourceChanged } from '../state/investigation-state.js';
import { unsavedChangesOf } from '../draft/draft-sync.js';
import { Slot } from './slots.js';

const NO_INVESTIGATION_OPEN = 'No investigation open';

// the state, which the pill always shows whole, and the note that may follow it, which gives way in a narrow header
function pillTextOf(record: NonNullable<InvestigationState['record']>, unsavedChanges: boolean): { readonly state: string; readonly note: string } {
  if (record.viewOnly === true && !isSourceChanged(record.sourceState)) return { state: VIEW_ONLY_PILL, note: '' };
  if (!record.readOnly) return { state: saveStateText(record.save), note: '' };
  // a changed source is the cause an operator must act on, so its pill is the one shown; nothing is saved, so there are no unsaved changes to name
  if (isSourceChanged(record.sourceState)) return { state: SOURCE_CHANGED_PILL, note: '' };
  return { state: record.status === 'archived' ? ARCHIVED_PILL : CLOSED_PILL, note: unsavedChanges ? CHANGES_NOT_SAVED_SUFFIX : '' };
}

export function InvestigationIdentity() {
  const state = useClientState();
  const record = useStoreSelector(state.investigation, (held) => held.record);
  const sourceBound = useStoreSelector(state.investigation, (held) => held.sourceId !== null);
  const unsavedChanges = useStoreSelector(unsavedChangesOf(state), (value) => value);
  const pill = record === null ? { state: '', note: '' } : pillTextOf(record, unsavedChanges);
  return (
    <div className="header-identity">
      <nav aria-label="Breadcrumb">
        <Link to="/investigations">Investigations</Link>
        <span aria-hidden="true"> /</span>
      </nav>
      {record === null ? (
        sourceBound ? (
          <h1 className="header-title header-title-empty">{NO_INVESTIGATION_OPEN}</h1>
        ) : null
      ) : (
        <>
          <h1 className="header-title">
            <span className="header-title-text">{record.title}</span>
          </h1>
          {record.caseRef === null ? null : (
            <span className="header-reference" title={record.caseRef}>
              <span className="header-reference-text">{record.caseRef}</span>
            </span>
          )}
          {/* the tip is the wrapper's, so the status keeps no name of its own and is read by its text */}
          <span className="header-pill" title={`${pill.state}${pill.note}`}>
            <span role="status" className={isSourceChanged(record.sourceState) ? 'pill pill-caution' : record.save.kind === 'saved' && !record.readOnly ? 'pill pill-success' : 'pill pill-neutral'}>
              <span className="header-pill-state">{pill.state}</span>
              {pill.note === '' ? null : <span className="header-pill-note">{pill.note}</span>}
            </span>
          </span>
          <Slot name="investigation-menu" />
        </>
      )}
    </div>
  );
}
