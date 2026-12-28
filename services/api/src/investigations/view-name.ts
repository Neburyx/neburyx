import { WITHHELD_TITLE } from './restricted-view.js';
import type { StoredReferences, TitledRow } from './stored-references.js';

/** Whether the name is the title the investigation shows while nobody wrote one. */
const isShownTitle = (references: StoredReferences, row: TitledRow, name: string): boolean => row.titleSource !== 'typed' && (name === row.title || name === references.title(row));

/**
 * Whether a view saved now is named by the title the application made, as the saver had it on screen. A client names the investigation anew when the name differs from the title it shows, so a save that does not is at that title,
 * which for a keyed type may be shown anew since the row was written, or have been replaced since the client read it.
 */
export function savedAsGenerated(references: StoredReferences, row: TitledRow, name: string, retitled: boolean): boolean {
  if (isShownTitle(references, row, name)) return true;
  const keyed = references.keyedTypeName(row);
  return !retitled && name !== row.title && keyed !== undefined && name.startsWith(`${keyed} `);
}

/**
 * A view's name as it is answered. Where the investigation's made title is withheld from the person, a name that is that title is answered as the plain title too, also once the investigation was named by a person.
 * A name a person wrote stays, and so does a made one they edited.
 */
export function viewNameFor(references: StoredReferences, row: TitledRow, view: { readonly name: string; readonly nameGenerated: boolean }, withheld: boolean): string {
  if (!withheld) return view.name;
  return view.nameGenerated || isShownTitle(references, row, view.name) || view.name === references.madeTitle(row) ? WITHHELD_TITLE : view.name;
}
