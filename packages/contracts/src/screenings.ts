import { z } from 'zod';
import { answerTagFields } from './answer-tags.js';
import { watchlistSummarySchema } from './watchlists.js';

/** The reasons an element was not screened at all. `unavailable` is one reason for an element that is gone, denied or unreadable, so that a masked or forbidden element is not told apart from a missing one. */
export const SCREENING_SKIP_REASONS = ['unavailable', 'masked', 'no-roles', 'nothing-to-compare', 'no-list-for-kind'] as const;

/** What was not compared of an element that was screened in part. */
export const SCREENING_NOT_COMPARED_REASONS = ['masked', 'empty-or-too-long', 'past-the-first-ten', 'no-list-for-kind', 'budget-spent', 'names-not-mapped', 'identifiers-not-mapped'] as const;

export const SCREENING_ELEMENT_STATES = ['screened', 'partly-screened', 'skipped', 'not-reached'] as const;

/** The path parameters of the screening route: the investigation and the opaque ID of the screening. */
export const screeningParamsSchema = z.strictObject({ id: z.string().min(1), screeningId: z.string().min(1).max(64) });

/** The query of the screening route: whether the caller's mask is on for this read; absent or `false` is off. */
export const screeningQuerySchema = z.strictObject({ mask: z.enum(['true', 'false']).optional() });

const label = z.strictObject({ quality: z.enum(['exact', 'lowerBound']), value: z.number().int().nonnegative(), scope: z.string().min(1) });

const listUsedSchema = watchlistSummarySchema.extend({ loadedAt: z.string().min(1) });

/** A possible match: where it was found and why, never a value of the list entry or of the element. The term is named by its kind. */
export const screeningMatchSchema = z.strictObject({
  listId: z.string().min(1),
  version: z.string().min(1),
  provenance: z.strictObject({ source: z.string().min(1), publishedAt: z.string().min(1).optional() }),
  entryId: z.string().min(1),
  term: z.strictObject({ kind: z.enum(['name', 'identifier']), identifierKind: z.string().min(1).optional() }),
  score: z.number(),
  reasons: z.array(z.strictObject({ code: z.string().min(1), detail: z.number().optional() })),
  explanation: z.string(),
});

export const screeningElementSchema = z.strictObject({
  /** The element's reference, as the view names it. */
  key: z.string().min(1),
  entityType: z.string().min(1).optional(),
  state: z.enum(SCREENING_ELEMENT_STATES),
  skipReason: z.enum(SCREENING_SKIP_REASONS).optional(),
  notCompared: z.array(z.strictObject({ reason: z.enum(SCREENING_NOT_COMPARED_REASONS), count: z.number().int().positive() })),
  /** The matches shown, up to the cap of the screening. */
  matches: z.array(screeningMatchSchema),
  /** The matches the element has in all: those shown and those the cap left out. */
  matchedCount: z.number().int().nonnegative(),
});

export const screeningCoverageSchema = z.strictObject({
  screened: label,
  partlyScreened: label,
  /** Elements with at least one possible match. */
  matched: label,
  skipped: label,
  skippedByReason: z.partialRecord(z.enum(SCREENING_SKIP_REASONS), label),
  notReached: label,
  matches: label,
  matchCap: z.number().int().positive(),
  matchesNotShown: label,
  comparisons: z.strictObject({ spent: z.number().int().nonnegative(), budget: z.number().int().nonnegative() }),
  /** False when the comparisons budget or the time of the turn stopped the run. */
  complete: z.boolean(),
  /** The list being scanned when the comparisons budget stopped the run. */
  stoppedIn: z.string().min(1).optional(),
});

/** What a result says of its run where the person's access hides a type: whether it finished, and no figure, since a figure could count elements the result does not hold. */
const screeningUncountedCoverageSchema = z.strictObject({ complete: screeningCoverageSchema.shape.complete });

/** `GET /v1/investigations/:id/screenings/:screeningId`: one screening as the person who ran it may read it now, with every element checked again against their access and mask. */
export const screeningResponseSchema = z.strictObject({
  ...answerTagFields,
  screeningId: z.string().min(1),
  lists: z.array(listUsedSchema),
  elements: z.array(screeningElementSchema),
  coverage: z.union([screeningCoverageSchema, screeningUncountedCoverageSchema]),
});

/** The line the server writes in the Assistant when screening ran: fixed text, never a model's, and nothing of what the screening found. */
export const SCREENING_LINE = 'Screening ran against the operator\'s lists. The results are in Screening.';

/** The variant of the fixed line, a closed set the server sets only from what it holds of the run: `nothing-compared` when no element of the run could be compared at all. Absent, the line is the plain one. The words of each variant are the client's. */
export const SCREENING_VARIANTS = ['nothing-compared'] as const;

const screeningVariantSchema = z.enum(SCREENING_VARIANTS);

/** What a turn carries of a screening that ran in it: the fixed line, the opaque ID the results are read by (`GET /v1/investigations/:id/screenings/:screeningId`) and, when the server holds one, the variant of the line. No match, count, list name or value. */
const screeningNoteSchema = z.strictObject({ screeningId: z.uuid(), line: z.literal(SCREENING_LINE), variant: screeningVariantSchema.optional() });

/** What a stored turn keeps of it: the ID and the variant, if any; the line is said again from the constant when the thread is read. */
const storedScreeningSchema = z.strictObject({ screeningId: z.uuid(), variant: screeningVariantSchema.optional() });

/** The most screenings one turn can point to: one for each step of the turn's loop. */
const MAX_SCREENINGS_PER_TURN = 32;

/** Every screening that ran in a turn, in order: the line and the ID of each, so that no screening a turn cites is out of reach. */
export const screeningNotesSchema = z.array(screeningNoteSchema).min(1).max(MAX_SCREENINGS_PER_TURN);

/** What a stored turn keeps of them: the IDs and the variants, if any. */
export const storedScreeningsSchema = z.array(storedScreeningSchema).min(1).max(MAX_SCREENINGS_PER_TURN);

/** The IDs a waiting turn keeps in its signed plan, so that the turn that goes on points to the screenings of both parts. */
export const planScreeningsSchema = z.array(z.uuid()).min(1).max(MAX_SCREENINGS_PER_TURN);

export type ScreeningVariant = (typeof SCREENING_VARIANTS)[number];
export type ScreeningNote = z.infer<typeof screeningNoteSchema>;
export type ScreeningResponse = z.infer<typeof screeningResponseSchema>;
export type ScreeningElement = z.infer<typeof screeningElementSchema>;
