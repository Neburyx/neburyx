/** What a source allowed the person when something was made, and which source it was: opaque tags, compared and never read. */
export interface HeldUnder {
  readonly allowance: string;
  readonly identity: string;
}

/** The source something was made from, and the tags it was made under. */
export interface Made {
  readonly sourceId: string | null;
  readonly under: HeldUnder | undefined;
  /** Set on something asked for while its source gave no tag: it was stamped with none, so once one is given nothing can say it may be shown. */
  readonly unstamped?: true;
}

/** Whether both say what they were made under, and they differ. */
export const madeUnderOther = (made: Made | undefined, other: Made | undefined): boolean =>
  made?.under !== undefined && other?.under !== undefined && (made.under.identity !== other.under.identity || made.under.allowance !== other.under.allowance);

/** Why something made may no longer be shown at all. */
export type OutOfDate = 'changed' | 'repointed' | 'unresolved';

/** Why what was made from both may not be shown: the two say what they were made under, and differ. */
export const mixedAs = (made: Made, other: Made): OutOfDate | undefined => (madeUnderOther(made, other) ? (made.under?.identity === other.under?.identity ? 'changed' : 'repointed') : undefined);
