import type { UnavailableReason } from '../errors.js';
import type { Params, Plan, Row } from './types.js';

export interface ExecuteCall {
  readonly sourceId: string;
  readonly templateId: string;
  readonly templateVersion: string;
  readonly cypher: string;
  readonly parameters: Params;
  readonly integerParameters?: readonly string[];
  /** True for a template that profiles its read; the outcome then carries the plan. */
  readonly profile?: boolean;
  readonly accessMode: 'READ';
  /** True for a template that keeps the rows streamed before a timeout: the outcome of a timed-out read then carries them. */
  readonly partialOnTimeout?: true;
  readonly timeoutMs: number;
  /** The slot wait and slots of the source this read is held to; absent, those of its mapping. */
  readonly slots?: { readonly queueWaitMs: number; readonly sourceConcurrency: number };
  readonly rowLimit: number;
  readonly deadlineAt: number;
  readonly traceId: string;
  /** Aborted when the request is cancelled: the adapter closes the read's session at once and ends the read as `cancelled`. */
  readonly signal?: AbortSignal;
  /**
   * Told, no later than the read settles (with an outcome or an error), of a promise that settles when the read's connection is back: its session closed, or the close given up.
   * The gate keeps the read's lease until then. An executor that holds no connection after answering need not call it.
   */
  readonly onClosed?: (closed: Promise<void>) => void;
  /** True for a read whose context is wanted: the adapter commits its read-only transaction when it completed and answers where it ran (`ReadContext`). Absent, the read is rolled back as always and no context is asked for. */
  readonly withContext?: true;
}

/** Where a read ran: the database, the server's own version text (`unknown` when it was not given) and the bookmarks of the committed transaction (none when it was not committed). */
export interface ReadContext {
  readonly database: string;
  readonly serverVersion: string;
  readonly bookmarks: readonly string[];
  /** True when the commit of a completed read failed; the rows were answered all the same, with no bookmark. */
  readonly commitFailed?: true;
}

export type ExecuteOutcome =
  | { readonly status: 'rows'; readonly rows: readonly Row[]; readonly plan?: Plan; readonly readContext?: ReadContext }
  | { readonly status: 'timeout'; /** The rows a read of a template that keeps a partial outcome had streamed when it timed out (see `ExecuteCall.partialOnTimeout`); absent when none was kept. */ readonly rows?: readonly Row[]; readonly readContext?: ReadContext }
  | { readonly status: 'cancelled' }
  | { readonly status: 'unavailable'; readonly reason: UnavailableReason };

export interface ReadExecutor {
  execute(call: ExecuteCall): Promise<ExecuteOutcome>;
}
