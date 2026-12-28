import { IDLE_IN_TRANSACTION_TIMEOUT_MS } from '@neburyx/contracts';
import type { StoreContext } from '@neburyx/contracts';
import type { RejectedSentence } from '@neburyx-kit/grounded-answers';
import pg from 'pg';

/** The size of the pool the store keeps of its own: a record is a few short statements. */
const RUN_POOL_SIZE = 2;

/** What a failed write says: a fixed message, never the driver's text, the statement or a value. */
export class SummaryRunStoreError extends Error {
  readonly code = 'SUMMARY_RUN_WRITE_FAILED';

  constructor() {
    super('the record of the case summary could not be written');
    this.name = 'SummaryRunStoreError';
  }
}

interface SummaryRunStart {
  /** Made before the first call and kept in memory, so the click and Cancel know it before any record is written. */
  readonly id: string;
  readonly actorId: string;
  /** Only an id that is a UUID is kept: the column is one. */
  readonly investigationId?: string;
  readonly sourceId: string;
  readonly traceId: string;
  readonly startedAt: Date;
  readonly settings: Readonly<Record<string, unknown>>;
}

interface SummaryCallStart {
  readonly runId: string;
  readonly number: number;
  readonly startedAt: Date;
  readonly instructionsSha256: string;
  readonly instructionsText: string;
  readonly valuesText: string;
}

/** The sentences the checks removed from one reply of the run, in the order the reply held them. */
interface SummaryRemovals {
  readonly runId: string;
  readonly number: number;
  readonly rejected: readonly RejectedSentence[];
  /** Asked just before the sentences are written: false writes none. It never rejects. */
  readonly mayKeepText?: () => Promise<boolean>;
}

type SummaryCallStatus = 'answered' | 'refused' | 'failed' | 'cancelled';

export interface SummaryCallEnd {
  readonly runId: string;
  readonly number: number;
  readonly status: SummaryCallStatus;
  readonly failureKind?: string;
  /** The text the provider returned, where it returned any. */
  readonly replyText?: string;
  /** Asked just before the reply text is written: false leaves it out. It never rejects. */
  readonly mayKeepText?: () => Promise<boolean>;
  /** A call that was never sent: the values it would have held are not kept. */
  readonly unsent?: true;
  readonly tokensIn?: number;
  readonly tokensOut?: number;
  readonly durationMs: number;
}

/** The record of what a summary click sent to the model and what came back. Nothing reads it back: it is written, and removed after the retention period. */
export interface SummaryRunStore {
  /** Writes the run row with the id it carries; written again, it leaves one row. */
  begin(run: SummaryRunStart): Promise<void>;
  beginCall(call: SummaryCallStart): Promise<void>;
  endCall(call: SummaryCallEnd): Promise<void>;
  /** Keeps each removed sentence with its reason; a reply that lost none writes nothing. */
  recordRemovals(removals: SummaryRemovals): Promise<void>;
  finish(runId: string, outcome: string, calls: number, finishedAt: Date): Promise<void>;
  /** Removes the runs that started before the moment, with their calls; answers how many. */
  removeStartedBefore(moment: Date): Promise<number>;
  close(): Promise<void>;
}

/** One connection of the pool, held for a write that asks something once it has it. */
export interface SummaryClient {
  query(text: string, values: readonly unknown[]): Promise<{ readonly rowCount?: number | null }>;
  /** `destroy` closes the connection instead of giving it back to the pool. */
  release(destroy?: boolean): void;
}

export interface SummaryPool {
  query(text: string, values: readonly unknown[]): Promise<{ readonly rowCount?: number | null }>;
  connect(): Promise<SummaryClient>;
  end(): Promise<void>;
  on(event: 'error', listener: () => void): unknown;
}

interface Deps {
  readonly createPool: (config: pg.PoolConfig) => SummaryPool;
}

const defaultDeps: Deps = { createPool: (config) => new pg.Pool(config) };

const INSERT_RUN = 'INSERT INTO summary_runs (id, actor_id, investigation_id, source_id, trace_id, started_at, settings) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (id) DO NOTHING';
const INSERT_CALL =
  'INSERT INTO summary_run_calls (run_id, call_number, started_at, instructions_sha256, instructions_text, values_text) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (run_id, call_number) DO NOTHING';
const UPDATE_CALL =
  "UPDATE summary_run_calls SET status = $3, failure_kind = $4, reply_text = $5, tokens_in = $6, tokens_out = $7, duration_ms = $8, values_text = CASE WHEN $9 THEN '' ELSE values_text END WHERE run_id = $1 AND call_number = $2";
const INSERT_REMOVALS = 'INSERT INTO summary_run_removals (run_id, call_number, position, text, reason) VALUES ';
const ON_REMOVAL_CONFLICT = ' ON CONFLICT (run_id, call_number, position) DO NOTHING';
const UPDATE_RUN = 'UPDATE summary_runs SET outcome = $2, calls = $3, finished_at = $4 WHERE id = $1';
const DELETE_OLD = 'DELETE FROM summary_runs WHERE started_at < $1';

/** Keeps the records in `summary_runs` and `summary_run_calls` through the application's own database login, on a pool of its own. */
export function createPgSummaryRunStore(context: StoreContext, deps: Deps = defaultDeps): SummaryRunStore {
  const pool = deps.createPool({
    connectionString: context.databaseUrl,
    max: RUN_POOL_SIZE,
    ...(context.connectionStream === undefined ? {} : { stream: context.connectionStream }),
    connectionTimeoutMillis: context.connectionTimeoutMs,
    idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION_TIMEOUT_MS,
    statement_timeout: context.statementTimeoutMs,
    query_timeout: context.queryTimeoutMs,
  });
  pool.on('error', context.onConnectionError);
  let closing: Promise<void> | undefined;

  async function write(text: string, values: readonly unknown[], rows?: number, on: Pick<SummaryPool, 'query'> = pool): Promise<number> {
    let count: number;
    try {
      const result = await on.query(text, values);
      count = result.rowCount ?? 0;
    } catch {
      // the driver's error can hold the failing row, so only a fixed error leaves the store
      throw new SummaryRunStoreError();
    }
    // an update that found no row is a record that was not written
    if (rows !== undefined && count !== rows) throw new SummaryRunStoreError();
    return count;
  }

  /** A write of a text takes its connection first and asks on it, so that nothing is waited for between the look and the statement. */
  async function holding<T>(work: (client: SummaryClient) => Promise<T>): Promise<T> {
    let client: SummaryClient;
    try {
      client = await pool.connect();
    } catch {
      throw new SummaryRunStoreError();
    }
    let failed = true;
    try {
      const made = await work(client);
      failed = false;
      return made;
    } finally {
      // a connection whose statement failed is not used again, as the pool treats one of its own statements
      client.release(failed);
    }
  }

  return {
    async begin(run) {
      await write(INSERT_RUN, [run.id, run.actorId, run.investigationId ?? null, run.sourceId, run.traceId, run.startedAt, JSON.stringify(run.settings)]);
    },
    async beginCall(call) {
      await write(INSERT_CALL, [call.runId, call.number, call.startedAt, call.instructionsSha256, call.instructionsText, call.valuesText]);
    },
    async endCall(call) {
      const end = (replyText: string | null, on?: SummaryClient) =>
        write(UPDATE_CALL, [call.runId, call.number, call.status, call.failureKind ?? null, replyText, call.tokensIn ?? null, call.tokensOut ?? null, call.durationMs, call.unsent === true], 1, on);
      const { mayKeepText, replyText } = call;
      if (mayKeepText === undefined || replyText === undefined) await end(replyText ?? null);
      else await holding(async (client) => end((await mayKeepText()) ? replyText : null, client));
    },
    async recordRemovals(removals) {
      if (removals.rejected.length === 0) return;
      const rows = removals.rejected.map((each, position) => [removals.runId, removals.number, position, each.text, each.reason]);
      const places = rows.map((_, row) => '(' + [1, 2, 3, 4, 5].map((column) => '$' + String(row * 5 + column)).join(', ') + ')').join(', ');
      const keep = (on?: SummaryClient) => write(INSERT_REMOVALS + places + ON_REMOVAL_CONFLICT, rows.flat(), undefined, on);
      const { mayKeepText } = removals;
      if (mayKeepText === undefined) await keep();
      else await holding(async (client) => void ((await mayKeepText()) && (await keep(client))));
    },
    async finish(runId, outcome, calls, finishedAt) {
      await write(UPDATE_RUN, [runId, outcome, calls, finishedAt], 1);
    },
    removeStartedBefore: (moment) => write(DELETE_OLD, [moment]),
    close: () => (closing ??= pool.end()),
  };
}

export interface MemorySummaryRun {
  readonly id: string;
  readonly start: SummaryRunStart;
  outcome?: string;
  calls?: number;
  finishedAt?: Date;
  readonly callStarts: SummaryCallStart[];
  readonly callEnds: SummaryCallEnd[];
  readonly removals: SummaryRemovals[];
}

/** Only a test uses this: a store that keeps the records in memory and can be made to fail, so no database is needed. */
export function createMemorySummaryRunStore(options: { readonly failOn?: 'begin' | 'beginCall' | 'endCall' | 'recordRemovals' | 'finish' } = {}): SummaryRunStore & { readonly runs: MemorySummaryRun[] } {
  const runs: MemorySummaryRun[] = [];
  const check = (step: 'begin' | 'beginCall' | 'endCall' | 'recordRemovals' | 'finish'): void => {
    if (options.failOn === step) throw new SummaryRunStoreError();
  };
  const find = (runId: string): MemorySummaryRun => {
    const run = runs.find((candidate) => candidate.id === runId);
    if (run === undefined) throw new SummaryRunStoreError();
    return run;
  };
  return {
    runs,
    async begin(start) {
      check('begin');
      if (!runs.some((held) => held.id === start.id)) runs.push({ id: start.id, start, callStarts: [], callEnds: [], removals: [] });
    },
    async beginCall(call) {
      check('beginCall');
      find(call.runId).callStarts.push(call);
    },
    async endCall({ mayKeepText, unsent, ...call }) {
      check('endCall');
      const { callStarts, callEnds: ends } = find(call.runId);
      const end = mayKeepText === undefined || (await mayKeepText()) ? call : (({ replyText: _text, ...rest }) => rest)(call);
      const held = ends.findIndex((other) => other.number === call.number);
      if (held < 0) ends.push(end);
      else ends[held] = end;
      if (unsent === true) callStarts.splice(0, callStarts.length, ...callStarts.map((start) => (start.number === call.number ? { ...start, valuesText: '' } : start)));
    },
    async recordRemovals({ mayKeepText, ...removals }) {
      check('recordRemovals');
      if (removals.rejected.length === 0 || (mayKeepText !== undefined && !(await mayKeepText()))) return;
      find(removals.runId).removals.push(removals);
    },
    async finish(runId, outcome, calls, finishedAt) {
      check('finish');
      Object.assign(find(runId), { outcome, calls, finishedAt });
    },
    async removeStartedBefore(moment) {
      const kept = runs.filter((run) => run.start.startedAt.getTime() >= moment.getTime());
      const removed = runs.length - kept.length;
      runs.splice(0, runs.length, ...kept);
      return removed;
    },
    async close() {},
  };
}
