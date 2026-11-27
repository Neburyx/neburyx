import { TABLE_COPY } from './copy.js';

/** The bar under the tab strip that shows a note about a row. The note is announced by the drawer's own live region, so the words here are not read a second time. */
export function NoteBar({ note, onDismiss }: { readonly note: string; readonly onDismiss: () => void }) {
  return (
    <div className="table-note-bar">
      <span className="table-note-icon" aria-hidden="true" />
      <span className="table-note-words" aria-hidden="true">
        {note}
      </span>
      <button type="button" className="table-note-dismiss" aria-label={TABLE_COPY.dismissName} onClick={onDismiss}>
        <span aria-hidden="true">{TABLE_COPY.dismiss}</span>
      </button>
    </div>
  );
}
