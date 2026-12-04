export type WatchlistErrorCode =
  | 'invalid-shape'
  | 'too-many-entries'
  | 'too-many-values'
  | 'value-too-long'
  | 'duplicate-entry'
  | 'empty-normalized-value'
  | 'checksum-mismatch'
  | 'file-missing'
  | 'file-unreadable'
  | 'file-too-large'
  | 'duplicate-list-id'
  | 'invalid-approval'
  | 'invalid-file-name'
  | 'duplicate-approval'
  | 'too-many-lists';

/** A refusal at start-up: one plain sentence that names the file and the reason, and never a value from a list. */
export class WatchlistError extends Error {
  readonly code: WatchlistErrorCode;

  constructor(code: WatchlistErrorCode, sentence: string) {
    super(`invalid watchlists: ${sentence}`);
    this.code = code;
  }
}
