import { layoutDocumentSchema, queryContextDocumentSchema, type InvestigationSave } from '@neburyx/contracts';
import type { SaveBasis, SavedWork } from '../db/investigations-repository.js';
import { contentHashOf } from './draft.js';
import type { RestrictedView } from './restricted-view.js';

/** Whether a draft and another state of it, or its named view, are the same as the person asking is shown them; there is none for a person nothing is hidden from. */
export type ShownAlike = (one: SavedWork, other: SavedWork) => boolean;

function shownHash(restricted: RestrictedView, work: SavedWork): string {
  const layout = restricted.layout(layoutDocumentSchema.parse(work.layout));
  return contentHashOf({ layout, queryContext: restricted.queryContext(queryContextDocumentSchema.parse(work.queryContext)) }, work.notes, work.aiNotes);
}

export function alikeFor(restricted: RestrictedView | undefined): ShownAlike | undefined {
  return restricted === undefined ? undefined : (one, other) => shownHash(restricted, one) === shownHash(restricted, other);
}

/**
 * The save state the person is answered. For a person something is hidden from, work is saved where the draft and its named view are the same as they are shown them, so that what they are not shown never says
 * "unsaved". Work that is stored alike is shown alike, so it is not read again.
 */
export async function answeredSave(stored: InvestigationSave, alike: ShownAlike | undefined, readBasis: () => Promise<SaveBasis | undefined>): Promise<InvestigationSave> {
  if (alike === undefined || stored.state === 'saved') return stored;
  const basis = await readBasis();
  return basis !== undefined && alike(basis.draft, basis.view) ? { state: 'saved', savedAt: basis.view.savedAt } : stored;
}
