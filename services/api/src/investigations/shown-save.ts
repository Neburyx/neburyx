import { layoutDocumentSchema, queryContextDocumentSchema, type InvestigationSave } from '@neburyx/contracts';
import type { SaveBasis, SavedWork } from '../db/investigations-repository.js';
import { contentHashOf } from './draft.js';
import type { RestrictedView } from './restricted-view.js';

function shownHash(restricted: RestrictedView, work: SavedWork): string {
  const layout = restricted.layout(layoutDocumentSchema.parse(work.layout));
  return contentHashOf({ layout, queryContext: restricted.queryContext(queryContextDocumentSchema.parse(work.queryContext)) }, work.notes, work.aiNotes);
}

/** Whether a draft and a view are the same as a person with a restriction is shown them. */
export function shownAlike(restricted: RestrictedView, draft: SavedWork, view: SavedWork): boolean {
  return shownHash(restricted, draft) === shownHash(restricted, view);
}

/**
 * The save state the person is answered. For a person something is hidden from, work is saved where the draft and its named view are the same as they are shown them, so that what they are not shown never says
 * "unsaved". Work that is stored alike is shown alike, so it is not read again.
 */
export async function answeredSave(stored: InvestigationSave, restricted: RestrictedView | undefined, readBasis: () => Promise<SaveBasis | undefined>): Promise<InvestigationSave> {
  if (restricted === undefined || stored.state === 'saved') return stored;
  const basis = await readBasis();
  return basis !== undefined && shownAlike(restricted, basis.draft, basis.view) ? { state: 'saved', savedAt: basis.view.savedAt } : stored;
}
