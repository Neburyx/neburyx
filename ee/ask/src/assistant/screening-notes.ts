import { SCREENING_LINE, type ScreeningNote, type ScreeningVariant } from '@neburyx/contracts';

/** The variant of the line a held screening has, from the run itself: none when the store no longer holds it. */
export type VariantOf = (screeningId: string) => ScreeningVariant | undefined;

/** What a turn says of the screenings that ran in it: the fixed line, the opaque ID of each, in order, and the variant of the line the server holds for it; or nothing when none ran. No match, count, list name or value. */
export const screeningNotesOf = (ids: readonly string[] | undefined, variantOf?: VariantOf): { readonly screenings: ScreeningNote[] } | Record<string, never> =>
  ids === undefined || ids.length === 0
    ? {}
    : {
        screenings: ids.map((screeningId): ScreeningNote => {
          const variant = variantOf?.(screeningId);
          return { screeningId, line: SCREENING_LINE, ...(variant === undefined ? {} : { variant }) };
        }),
      };
