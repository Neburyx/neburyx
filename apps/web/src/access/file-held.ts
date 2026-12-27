import type { ApiClient, DownloadedFile } from '../api/client.js';
import { saveFile } from '../exports/save-file.js';
import type { ClientState } from '../state/client-state.js';
import { hold, judge, madeBy, useIn, type Held, type NamedRefs } from './gate.js';
import { heldAccessOf } from './held-access.js';
import { mixedAs, type Made, type OutOfDate } from './held-made.js';
import { markUntagged } from './held-record.js';

/** What became of a file that was to be saved. One that could not be checked is kept; `not-wanted` is one nothing waits for any more. */
export type Released = { readonly saved: true } | { readonly saved: false; readonly why: 'unchecked'; readonly kept: Held<DownloadedFile> } | { readonly saved: false; readonly why: OutOfDate | 'not-wanted' };

/** The server does not see a press that saves a kept file, so nothing kept is released where a type is restricted: the file is asked for again. */
export const releasesKept = (state: ClientState, sourceId: string | null): boolean => !heldAccessOf(state).restricted(sourceId);

/**
 * What a file, or a pack, was made under: what the reply that made it says, never what it was asked under. Out of date where the two differ, as what went with the request was drawn under the earlier one.
 */
export function madeUnderReply(state: ClientState, asked: Made, reply: object): Made | OutOfDate {
  if (!heldAccessOf(state).watched()) return asked;
  const made = markUntagged(madeBy(asked.sourceId, reply));
  return mixedAs(asked, made) ?? made;
}

/**
 * Saves a file that has just arrived, if the record still gives the access it was made under. `drawn` names what a picture drawn in the browser shows: the server has not judged those bytes, so all of it is
 * read again first where a type is restricted. `wanted` is asked last.
 */
export async function saveArrived(state: ClientState | undefined, made: Made | undefined, file: DownloadedFile, wanted: () => boolean = () => true, drawn?: { readonly client: ApiClient; readonly named: NamedRefs }): Promise<Released> {
  // a view drawn without the app's state has no record to compare with
  if (state === undefined || made === undefined) {
    saveFile(file);
    return { saved: true };
  }
  const { withheld } = await judge(state, drawn?.client, made, drawn?.named, { arrived: drawn === undefined });
  if (!wanted()) return { saved: false, why: 'not-wanted' };
  if (withheld === 'unchecked') return { saved: false, why: withheld, kept: hold(made, file) };
  if (withheld !== undefined) return { saved: false, why: withheld };
  saveFile(file);
  return { saved: true };
}

/** Saves a file kept since it arrived, on a press of its own. */
export async function saveKept(state: ClientState, kept: Held<DownloadedFile>, wanted: () => boolean = () => true): Promise<Released> {
  const used = await useIn(state, undefined, kept, (file) => {
    const still = wanted();
    if (still) saveFile(file);
    return still;
  });
  if (used.done) return used.value ? { saved: true } : { saved: false, why: 'not-wanted' };
  if (!wanted()) return { saved: false, why: 'not-wanted' };
  return used.withheld === 'unchecked' ? { saved: false, why: 'unchecked', kept } : { saved: false, why: used.withheld };
}
