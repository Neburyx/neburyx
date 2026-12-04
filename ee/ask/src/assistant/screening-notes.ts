import { SCREENING_LINE } from '@neburyx/contracts';

/** What a turn says of the screenings that ran in it: the fixed line and the opaque ID of each, in order, or nothing when none ran. No match, count, list name or value. */
export const screeningNotesOf = (ids: readonly string[] | undefined): { readonly screenings: { readonly screeningId: string; readonly line: typeof SCREENING_LINE }[] } | Record<string, never> =>
  ids === undefined || ids.length === 0 ? {} : { screenings: ids.map((screeningId) => ({ screeningId, line: SCREENING_LINE })) };
