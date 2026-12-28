import type { OwnedView } from '@neburyx/contracts';
import { heldUnderOf, tagsKeyOf } from '../access/held-access.js';

/** What the Saved views tab leaves in the address state of the investigation it opens: the view to offer to restore. */
export interface RestoreViewIntent {
  /** `under` is the access the name was answered under: the address state outlives the page that left it. */
  readonly restoreView: { readonly id: string; readonly name: string; readonly under?: string };
}

export function intentOf(view: Pick<OwnedView, 'id' | 'name' | 'investigation'>): RestoreViewIntent {
  const under = tagsKeyOf(heldUnderOf(view.investigation));
  return { restoreView: { id: view.id, name: view.name, ...(under === undefined ? {} : { under }) } };
}

/** The view an address state asks to restore, or `undefined` for any other state. */
export function restoreIntentOf(state: unknown): RestoreViewIntent['restoreView'] | undefined {
  if (typeof state !== 'object' || state === null || !('restoreView' in state)) return undefined;
  const view = state.restoreView;
  if (typeof view !== 'object' || view === null || !('id' in view) || !('name' in view)) return undefined;
  if (typeof view.id !== 'string' || typeof view.name !== 'string') return undefined;
  const under = 'under' in view && typeof view.under === 'string' ? view.under : undefined;
  return { id: view.id, name: view.name, ...(under === undefined ? {} : { under }) };
}
