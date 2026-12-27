import type { DownloadedFile } from '../api/client.js';
import { saveFile } from '../exports/save-file.js';
import type { ClientState } from '../state/client-state.js';
import { hold, judge, useIn, type Held } from './gate.js';
import { heldAccessOf } from './held-access.js';
import type { Made, OutOfDate } from './held-made.js';

/** What became of a file that was to be saved. One that could not be checked is kept; `not-wanted` is one nothing waits for any more. */
export type Released = { readonly saved: true } | { readonly saved: false; readonly why: 'unchecked'; readonly kept: Held<DownloadedFile> } | { readonly saved: false; readonly why: OutOfDate | 'not-wanted' };

/** The server does not see a press that saves a kept file, so nothing kept is released where a type is restricted: the file is asked for again. */
export const releasesKept = (state: ClientState, sourceId: string | null): boolean => !heldAccessOf(state).restricted(sourceId);

/** Saves a file that has just arrived, if the record still gives the access it was asked under. `wanted` is asked last. */
export async function saveArrived(state: ClientState | undefined, made: Made | undefined, file: DownloadedFile, wanted: () => boolean = () => true): Promise<Released> {
  // a view drawn without the app's state has no record to compare with
  if (state === undefined || made === undefined) {
    saveFile(file);
    return { saved: true };
  }
  const { withheld } = await judge(state, undefined, made, undefined, { arrived: true });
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
  return used.withheld === 'unchecked' ? { saved: false, why: 'unchecked', kept } : { saved: false, why: used.withheld };
}
