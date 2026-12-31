import { SEAL_TASK_NAME, createAuditSealExtension, eventsHash, sealDueWindows, sealHash, type Finding } from '@neburyx/ee-audit';
import pg from 'pg';
import { createLogger } from '../logger.js';
import { rows } from './database.js';
import { expectedSeal, GENESIS_HEX, insertEvents, sealerDatabase, sealerPool, sealsOf, seconds } from './seal-fixtures.js';
import type { TestDatabase, TestPostgres } from './postgres.js';

export interface SealedTrailOptions {
  /** Makes the database's time zone one other than UTC. */
  readonly nonUtc?: boolean;
  /** Adds more events, as the owner, before the sealer runs. */
  readonly prepare?: (database: TestDatabase) => Promise<void>;
  /** More months to make a partition for before any event is inserted, as the first day of each (`2026-02-01`); the sealer tests' month is always there. */
  readonly months?: readonly string[];
  /** Signs each seal's hash, as the sealer does in the product; absent, the seals are unsigned. */
  readonly sign?: (sealHash: Buffer) => Promise<Uint8Array> | Uint8Array;
  /** The length of a window, in microseconds; absent, five minutes. */
  readonly windowMicros?: bigint;
}

export interface SealedTrail {
  readonly database: TestDatabase;
  readonly sealed: number;
}

/**
 * A migrated database whose events, one in each of the named windows (counted from the start of the sealer tests' month, 5 minutes each), were sealed by the real sealer, as many windows as asked for.
 * The sealer runs with the application's login, as it does in the product.
 */
export async function sealedTrail(postgres: TestPostgres, eventWindows: readonly number[], windows: number, options: SealedTrailOptions = {}): Promise<SealedTrail> {
  const database = await sealerDatabase(postgres, options.nonUtc === true ? { nonUtc: true } : {});
  for (const month of options.months ?? []) {
    await asOwner(database, 'SELECT public.audit_partition_ensure($1::date)', [month]);
  }
  await insertEvents(
    database,
    eventWindows.map((window) => ({ at: seconds(window, 7, '000123') })),
  );
  await options.prepare?.(database);
  const pool = sealerPool(database);
  try {
    const run = await sealDueWindows(pool, { maxWindowsPerRun: windows, ...(options.windowMicros === undefined ? {} : { windowMicros: options.windowMicros }), ...(options.sign === undefined ? {} : { sign: options.sign }) });
    return { database, sealed: run.seals.length };
  } finally {
    await pool.end();
  }
}

/** Runs a statement as the owner of the tables: what someone who owns them can do and the application's login cannot. */
export async function asOwner(database: TestDatabase, sql: string, values: readonly unknown[] = []): Promise<void> {
  await rows(database.ownerUrl, sql, [...values]);
}

/** The end of a five-minute window of the sealer tests' month, in microseconds since the epoch. */
export function endOfWindow(window: number): bigint {
  return BigInt(Date.parse(seconds(window + 1, 0, '000000'))) * 1000n;
}

export interface PoolWatch {
  /** Called with the text of each statement before it runs. */
  readonly onStatement?: (text: string) => void;
  /** Awaited after each statement has run, whether it succeeded or failed. */
  readonly afterStatement?: (text: string, client: pg.PoolClient) => Promise<void>;
  /** Called with the argument of each `release`. */
  readonly onRelease?: (discard: boolean | undefined) => void;
}

type PlainQuery = (text: string, ...rest: unknown[]) => Promise<unknown>;

/** A pool whose connections are the real ones, with what each statement and each release does made visible to a test. */
export function watchedPool(pool: Pick<pg.Pool, 'connect'>, watch: PoolWatch): Pick<pg.Pool, 'connect'> {
  return {
    connect: async () => {
      const client = await pool.connect();
      // the driver types `query` with overloads that cannot be forwarded as they are; the wrapper only passes its arguments on
      const query = client.query.bind(client) as PlainQuery;
      const release = client.release.bind(client);
      Object.assign(client, {
        query: async (text: string, ...rest: unknown[]) => {
          if (typeof text === 'string') watch.onStatement?.(text);
          try {
            return await query(text, ...rest);
          } finally {
            if (typeof text === 'string') await watch.afterStatement?.(text, client);
          }
        },
        release: (discard?: boolean) => {
          watch.onRelease?.(discard);
          release(discard);
        },
      });
      return client;
    },
  };
}

/** The queries a pool's connections run, as text, so a test can count what was read. */
export function recordingPool(pool: Pick<pg.Pool, 'connect'>, seen: string[]): Pick<pg.Pool, 'connect'> {
  return watchedPool(pool, { onStatement: (text) => void seen.push(text) });
}

/**
 * Seals the first `windows` windows with the real sealing extension, as the job runs it, and returns what the application's own logger wrote while it did: one JSON line for each log record, as a log file holds them.
 */
export async function sealAndLog(database: TestDatabase, windows: number, env: Readonly<Record<string, string | undefined>> = {}, { windowMicros }: Pick<SealedTrailOptions, 'windowMicros'> = {}): Promise<readonly string[]> {
  const lines: string[] = [];
  const logger = createLogger({ write: (line: string) => void lines.push(line.trimEnd()) });
  const extension = createAuditSealExtension({
    createPool: (config) => new pg.Pool(config),
    seal: (pool, options) => sealDueWindows(pool, { ...options, maxWindowsPerRun: windows, ...(windowMicros === undefined ? {} : { windowMicros }) }),
  });
  // the sealing extension does not read the application's configuration, the audit trail or the stores it is handed here
  await extension.configure?.({} as never, env, {} as never);
  const stores = extension.openStores?.({ databaseUrl: database.appUrl, poolSize: 2, connectionTimeoutMs: 5000, statementTimeoutMs: 20_000, queryTimeoutMs: 20_000, newId: () => 'id', onConnectionError: () => undefined });
  try {
    const tasks = extension.maintenanceTasks?.({ audit: {} as never, logger, auditRetention: () => Promise.resolve({ days: 365, origin: 'default' }) }) ?? [];
    for (const task of tasks.filter((entry) => entry.name === SEAL_TASK_NAME)) await task.run();
  } finally {
    await stores?.close();
  }
  return lines;
}

/** What a finding counted, when it counts: the events sealed and the events found. */
export function countsOf(finding: Finding): { stored: number | null; found: number | null } {
  return { stored: 'stored' in finding ? finding.stored : null, found: 'found' in finding ? finding.found : null };
}

export interface ForgedSealOptions {
  /** 0: the window after the last seal; otherwise a window that ends this many hours from now. */
  readonly endsInHours: number;
  /** The SQL for `sealed_at`. */
  readonly sealedAtSql: string;
}

/** Adds, with the application's own login, which may insert a seal, a seal with no events that follows the last one correctly and carries no signature. */
export async function forgeSeal(database: TestDatabase, options: ForgedSealOptions): Promise<void> {
  const last = (await sealsOf(database)).at(-1);
  if (last === undefined) throw new Error('no seal');
  const seq = BigInt(last.seq) + 1n;
  const start = BigInt(Date.parse(last.window_end)) * 1000n;
  const empty = eventsHash([]);
  const windowEndMicros = options.endsInHours === 0 ? start + 300_000_000n : BigInt(Date.now()) * 1000n + BigInt(options.endsInHours) * 3_600_000_000n;
  const prev = Buffer.from(last.seal_hash, 'hex');
  const hash = sealHash({ prevSealHash: prev, seq, windowStartMicros: start, windowEndMicros, eventCount: 0, eventsHash: empty });
  const client = new pg.Client({ connectionString: database.appUrl });
  await client.connect();
  try {
    await client.query(
      `INSERT INTO audit_seals (seq, window_start, window_end, event_count, events_hash, prev_seal_hash, seal_hash, sealed_at)
       VALUES ($1, to_timestamp($2::numeric / 1000000), to_timestamp($3::numeric / 1000000), 0, $4, $5, $6, ${options.sealedAtSql})`,
      [seq.toString(), start.toString(), windowEndMicros.toString(), empty, prev, hash],
    );
  } finally {
    await client.end();
  }
}

/**
 * What someone who owns the tables can do: writes the seals from `fromSeq` on again, from the events as they are now, each linked to the one before and with the signature it had left as it was.
 * The chain then holds together; only a key or a log kept elsewhere tells it from the one that was written first.
 */
export async function resealFrom(database: TestDatabase, fromSeq: number): Promise<void> {
  const seals = await sealsOf(database);
  let previous = fromSeq <= 1 ? GENESIS_HEX : (seals.find((seal) => Number(seal.seq) === fromSeq - 1)?.seal_hash ?? GENESIS_HEX);
  for (const seal of seals.filter((candidate) => Number(candidate.seq) >= fromSeq)) {
    const rewritten = await expectedSeal(database, Number(seal.seq), seal.window_start, seal.window_end, previous);
    await asOwner(database, `UPDATE audit_seals SET event_count = $2, events_hash = decode($3, 'hex'), prev_seal_hash = decode($4, 'hex'), seal_hash = decode($5, 'hex') WHERE seq = $1`, [seal.seq, rewritten.count, rewritten.eventsHash, previous, rewritten.sealHash]);
    previous = rewritten.sealHash;
  }
}
