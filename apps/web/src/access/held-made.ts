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

/** Why something made may no longer be shown at all. */
export type OutOfDate = 'changed' | 'repointed' | 'unresolved';
