import type pg from 'pg';
import { isoOfMicros } from './event-lines.js';

export type RetentionPool = Pick<pg.Pool, 'connect'>;

/** A month that has a partition: its bounds in microseconds since the epoch, and its name as `YYYY-MM`. */
export interface AuditMonth {
  readonly month: string;
  readonly lowerMicros: bigint;
  readonly upperMicros: bigint;
}

/** The fields of a stored seal that say what time it covers; a bound that is not a finite time is absent. */
export interface MonthSeal {
  readonly seq: bigint;
  readonly startMicros: bigint | null;
  readonly endMicros: bigint | null;
}

/** The seal the removal of a month is tied to, with the hash the verification read. */
export interface SealReference {
  readonly seq: bigint;
  readonly sealHash: Buffer;
  readonly endMicros: bigint | null;
}

export type SignatureState = 'checked' | 'not-checked-signing-date' | 'not-checked-no-key';

export interface DropRequest {
  readonly month: AuditMonth;
  readonly retentionDays: number;
  readonly reference: SealReference;
  readonly signatures: SignatureState;
  readonly eventId: string;
  readonly traceId: string;
}

export interface RetentionStore {
  /** Says that a run has started: until it says it ended, there is no result. */
  recordStart(runId: string): Promise<void>;
  /** The months the run could not remove; kept only while no later run has started. */
  recordEnd(runId: string, blockedMonths: number): Promise<void>;
  /** The months whose end is at least the retention before the database's time, oldest first. A partition whose bounds cannot be read fails the whole list. */
  expiredMonths(retentionDays: number): Promise<readonly AuditMonth[]>;
  /** The seals whose window touches the month, in the order of their numbers. */
  sealsOfMonth(month: AuditMonth): Promise<readonly MonthSeal[]>;
  firstSeal(): Promise<MonthSeal | undefined>;
  /** Removes the month and says how many events went with it; `undefined` when no partition holds exactly that month. */
  drop(request: DropRequest): Promise<number | undefined>;
}

const micros = (column: string, alias: string): string => `CASE WHEN isfinite(${column}) THEN trunc(extract(epoch FROM ${column}) * 1000000)::bigint::text END AS ${alias}`;

/** The windows of the longest month, and one more: a month with more seals than windows is not covered by them. */
const MAX_SEALS_OF_MONTH = 31 * 288 + 1;

/** What the database is given to count a month and remove it: a month holds millions of events, far beyond the time of one audit write. */
const DROP_TIMEOUT_MS = 600_000;
/** How much longer the client waits than the database, so the database's own answer arrives. */
const DROP_ANSWER_MS = 5_000;

// the bounds are text that the database writes in its own time zone and date style, which the transaction has set to UTC and ISO before this runs
const EXPIRED_MONTHS = `
  SELECT months.from_time IS NULL OR months.to_time IS NULL AS unreadable, to_char(months.from_time AT TIME ZONE 'UTC', 'YYYY-MM') AS month, ${micros('months.from_time', 'lower_micros')}, ${micros('months.to_time', 'upper_micros')}
  FROM (
    SELECT partitions.bounds[1]::timestamptz AS from_time, partitions.bounds[2]::timestamptz AS to_time
    FROM (
      SELECT regexp_match(pg_catalog.pg_get_expr(child.relpartbound, child.oid), 'FROM \\(''(.+?)''\\) TO \\(''(.+?)''\\)') AS bounds
      FROM pg_catalog.pg_inherits AS link
      JOIN pg_catalog.pg_class AS child ON child.oid = link.inhrelid
      WHERE link.inhparent = 'public.audit_events'::regclass
    ) AS partitions
  ) AS months
  WHERE months.from_time IS NULL OR months.to_time IS NULL OR floor(extract(epoch FROM pg_catalog.clock_timestamp() - months.to_time))::bigint >= $1::bigint * 86400
  ORDER BY months.from_time`;

const SEAL_COLUMNS = `seals.seq::text AS seq, ${micros('seals.window_start', 'start_micros')}, ${micros('seals.window_end', 'end_micros')}`;
const SEALS_OF_MONTH = `SELECT ${SEAL_COLUMNS} FROM public.audit_seals AS seals WHERE seals.window_end > $1::timestamptz AND seals.window_start < $2::timestamptz ORDER BY seals.seq LIMIT $3`;
const FIRST_SEAL = `SELECT ${SEAL_COLUMNS} FROM public.audit_seals AS seals WHERE seals.seq = 1`;
const RUN_STARTED = `
  INSERT INTO public.audit_retention_state (run_id, started_at) VALUES ($1, pg_catalog.clock_timestamp())
  ON CONFLICT (single) DO UPDATE SET run_id = excluded.run_id, started_at = excluded.started_at, completed_at = NULL, blocked_months = NULL`;
const RUN_ENDED = `UPDATE public.audit_retention_state SET completed_at = pg_catalog.clock_timestamp(), blocked_months = $2 WHERE run_id = $1`;
const DROP = `SELECT public.audit_drop_partition($1::date, $2, $3::bigint, $4, $5, $6, $7)::text AS events`;

interface SealRow {
  readonly seq: string;
  readonly start_micros: string | null;
  readonly end_micros: string | null;
}

const bigintOf = (text: string | null): bigint | null => (text === null ? null : BigInt(text));

const toSeal = (row: SealRow): MonthSeal => ({ seq: BigInt(row.seq), startMicros: bigintOf(row.start_micros), endMicros: bigintOf(row.end_micros) });

/** Runs the work on a connection of its own; the connection goes back to the pool unless the work failed or changed its settings. */
async function onConnection<T>(pool: RetentionPool, work: (client: pg.PoolClient) => Promise<T>, settings: 'kept' | 'changed' = 'kept'): Promise<T> {
  const client = await pool.connect();
  // a lost connection is reported by the query that was on it
  const onError = (): void => undefined;
  client.on('error', onError);
  let discard = settings === 'changed';
  try {
    return await work(client);
  } catch (error) {
    discard = true;
    throw error;
  } finally {
    client.removeListener('error', onError);
    client.release(discard);
  }
}

export function createRetentionStore(pool: RetentionPool): RetentionStore {
  return {
    recordStart: (runId) => onConnection(pool, async (client) => void (await client.query(RUN_STARTED, [runId]))),
    recordEnd: (runId, blockedMonths) => onConnection(pool, async (client) => void (await client.query(RUN_ENDED, [runId, blockedMonths]))),
    expiredMonths: (retentionDays) =>
      onConnection(pool, async (client) => {
        await client.query('BEGIN READ ONLY');
        await client.query(`SELECT set_config('TimeZone', 'UTC', true), set_config('DateStyle', 'ISO, YMD', true)`);
        const found = await client.query<{ unreadable: boolean; month: string; lower_micros: string; upper_micros: string }>(EXPIRED_MONTHS, [retentionDays]);
        await client.query('ROLLBACK');
        if (found.rows.some((row) => row.unreadable)) throw new Error('a partition of the audit trail has bounds that cannot be read');
        return found.rows.map((row) => ({ month: row.month, lowerMicros: BigInt(row.lower_micros), upperMicros: BigInt(row.upper_micros) }));
      }),
    sealsOfMonth: (month) => onConnection(pool, async (client) => (await client.query<SealRow>(SEALS_OF_MONTH, [isoOfMicros(month.lowerMicros), isoOfMicros(month.upperMicros), MAX_SEALS_OF_MONTH])).rows.map(toSeal)),
    firstSeal: () =>
      onConnection(pool, async (client) => {
        const row = (await client.query<SealRow>(FIRST_SEAL)).rows[0];
        return row === undefined ? undefined : toSeal(row);
      }),
    drop: ({ month, retentionDays, reference, signatures, eventId, traceId }) =>
      onConnection(pool, async (client) => {
        // set for the session, so the removal is one statement that commits by itself: no round trip lies between its exclusive locks and the commit
        await client.query(`SELECT pg_catalog.set_config('statement_timeout', $1, false)`, [`${DROP_TIMEOUT_MS}ms`]);
        const request: pg.QueryConfig & { readonly query_timeout: number } = {
          text: DROP,
          values: [`${month.month}-01`, retentionDays, reference.seq.toString(), reference.sealHash, signatures, eventId, traceId],
          query_timeout: DROP_TIMEOUT_MS + DROP_ANSWER_MS,
        };
        const found = await client.query<{ events: string | null }>(request);
        const events = found.rows[0]?.events;
        return events === null || events === undefined ? undefined : Number(events);
      }, 'changed'),
  };
}
