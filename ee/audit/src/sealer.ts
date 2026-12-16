import { performance } from 'node:perf_hooks';
import { setTimeout as pause } from 'node:timers/promises';
import type pg from 'pg';
import { GENESIS_PREV_SEAL_HASH, SealHashError, createEventsHasher, sealHash, serializeEvent, type SealableEvent } from './seal-hash.js';
import { DEFAULT_WINDOW_MICROS, firstWindowStart, windowsDue, type SealWindow } from './windows-due.js';

export const MAX_WINDOWS_PER_RUN = 288;
export const WINDOWS_PER_WRITE = 12;
export const DEFAULT_LOCK_TIMEOUT_MS = 50;
export const DEFAULT_LOCK_ATTEMPTS = 5;
export const DEFAULT_LOCK_PAUSE_MS = 50;
const EVENT_PAGE_SIZE = 2000;
const LOCK_NOT_AVAILABLE = '55P03';
const MICROS_PER_MILLI = 1000n;
const MICROS_PER_SECOND = 1_000_000n;

export type SealerErrorCode = 'SEAL_LOCK_BUSY' | 'SEAL_CHANGED' | 'SEAL_SIGN_FAILED' | 'SEAL_FAILED';

const MESSAGES: Readonly<Record<SealerErrorCode, string>> = {
  SEAL_LOCK_BUSY: 'the audit seals could not be written: the audit lock stayed busy',
  SEAL_CHANGED: 'the audit seals could not be written: a window changed while it was being sealed',
  SEAL_SIGN_FAILED: 'the audit seals could not be written: a seal could not be signed',
  SEAL_FAILED: 'the audit seals could not be written',
};

/** What a failed run says: a fixed code and message, never an event, a hash, a key or the driver's text. */
export class SealerError extends Error {
  readonly code: SealerErrorCode;
  readonly sqlState: string | undefined;

  constructor(code: SealerErrorCode, sqlState?: string) {
    super(MESSAGES[code]);
    this.code = code;
    this.sqlState = sqlState;
  }
}

export interface SealedWindow {
  readonly seq: bigint;
  readonly sealHash: Buffer;
  readonly windowStartMicros: bigint;
  readonly windowEndMicros: bigint;
  readonly eventCount: number;
  readonly signed: boolean;
}

export interface SealRun {
  readonly instantMicros: bigint | null;
  readonly seals: readonly SealedWindow[];
  /** How long each hold of the exclusive lock lasted, in milliseconds, in the order they happened. */
  readonly lockHeldMs: readonly number[];
}

export interface SealerOptions {
  readonly windowMicros?: bigint;
  readonly maxWindowsPerRun?: number;
  readonly windowsPerWrite?: number;
  readonly lockTimeoutMs?: number;
  readonly lockAttempts?: number;
  readonly lockPauseMs?: number;
  readonly sign?: (sealHash: Buffer) => Promise<Uint8Array> | Uint8Array;
  readonly onSealed?: (seal: SealedWindow) => void;
  /** Runs after a batch has been read and hashed and before it is written; a test uses it to change the table at that moment. */
  readonly betweenReadAndWrite?: () => Promise<void>;
  readonly sleep?: (ms: number) => Promise<void>;
}

export type SealerPool = Pick<pg.Pool, 'connect'>;

interface Chain {
  readonly seq: bigint;
  readonly sealHash: Buffer;
  readonly endMicros: bigint;
}

interface Resolved {
  readonly windowMicros: bigint;
  readonly maxWindowsPerRun: number;
  readonly windowsPerWrite: number;
  readonly lockTimeoutMs: number;
  readonly lockAttempts: number;
  readonly lockPauseMs: number;
  readonly sleep: (ms: number) => Promise<void>;
}

interface PreparedSeal {
  readonly window: SealWindow;
  readonly seq: bigint;
  readonly prevSealHash: Buffer;
  readonly sealHash: Buffer;
  readonly eventCount: number;
  readonly eventsHash: Buffer;
  readonly signature: Buffer | null;
}

export function isoOfMicros(micros: bigint): string {
  const seconds = new Date(Number(micros / MICROS_PER_MILLI)).toISOString().slice(0, 19);
  return `${seconds}.${String(micros % MICROS_PER_SECOND).padStart(6, '0')}Z`;
}

function sqlStateOf(error: unknown): string | undefined {
  const code = typeof error === 'object' && error !== null ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
  return typeof code === 'string' && code.length === 5 ? code : undefined;
}

function wrap(error: unknown): SealerError {
  if (error instanceof SealerError) {
    return error;
  }
  return new SealerError('SEAL_FAILED', error instanceof SealHashError ? undefined : sqlStateOf(error));
}

async function rollbackQuietly(client: pg.PoolClient): Promise<void> {
  try {
    await client.query('ROLLBACK');
  } catch {
    // the connection is released below and a broken one is dropped by the pool
  }
}

async function tryLock(client: pg.PoolClient): Promise<boolean> {
  try {
    await client.query('SELECT pg_catalog.pg_advisory_xact_lock(public.audit_lock_key())');
    return true;
  } catch (error) {
    if (sqlStateOf(error) === LOCK_NOT_AVAILABLE) {
      return false;
    }
    throw error;
  }
}

/** Runs the work in a transaction that holds the audit lock exclusively. The lock is asked for with a short time limit and asked for again, so a writer that holds it for longer is never made to wait for the sealer. */
async function underExclusiveLock<T>(pool: SealerPool, settings: Resolved, heldMs: number[], work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  for (let attempt = 1; attempt <= settings.lockAttempts; attempt += 1) {
    const client = await pool.connect();
    let discard = false;
    try {
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      await client.query(`SELECT pg_catalog.set_config('lock_timeout', $1, true)`, [`${settings.lockTimeoutMs}ms`]);
      if (await tryLock(client)) {
        const heldFrom = performance.now();
        const value = await work(client);
        const ended = await client.query('COMMIT');
        if (ended.command !== 'COMMIT') {
          throw new SealerError('SEAL_FAILED');
        }
        heldMs.push(Math.round((performance.now() - heldFrom) * 100) / 100);
        return value;
      }
      await rollbackQuietly(client);
    } catch (error) {
      discard = sqlStateOf(error) === undefined;
      await rollbackQuietly(client);
      throw wrap(error);
    } finally {
      client.release(discard);
    }
    if (attempt < settings.lockAttempts) {
      await settings.sleep(settings.lockPauseMs);
    }
  }
  throw new SealerError('SEAL_LOCK_BUSY', LOCK_NOT_AVAILABLE);
}

async function scalar(pool: SealerPool, text: string, values: unknown[] = []): Promise<string | null> {
  const client = await pool.connect();
  try {
    const found = await client.query<{ value: string | null }>(text, values);
    return found.rows[0]?.value ?? null;
  } finally {
    client.release();
  }
}

async function readInstant(client: pg.PoolClient): Promise<bigint> {
  const found = await client.query<{ value: string }>(`SELECT floor(extract(epoch FROM pg_catalog.clock_timestamp()) * 1000000)::bigint::text AS value`);
  return BigInt(found.rows[0]?.value ?? '0');
}

async function readLatestSeal(client: Pick<pg.PoolClient, 'query'>): Promise<Chain | null> {
  const found = await client.query<{ seq: string; end_micros: string; seal_hash: Buffer }>(
    `SELECT seq, floor(extract(epoch FROM window_end) * 1000000)::bigint::text AS end_micros, seal_hash FROM public.audit_seals ORDER BY seq DESC LIMIT 1`,
  );
  const row = found.rows[0];
  return row === undefined ? null : { seq: BigInt(row.seq), sealHash: row.seal_hash, endMicros: BigInt(row.end_micros) };
}

async function readEarliestEvent(pool: SealerPool): Promise<bigint | null> {
  const value = await scalar(pool, `SELECT floor(extract(epoch FROM min(at)) * 1000000)::bigint::text AS value FROM public.audit_events`);
  return value === null ? null : BigInt(value);
}

interface EventRow {
  readonly id: string;
  readonly at: string;
  readonly actor_id: string;
  readonly actor_role: string | null;
  readonly action: string;
  readonly result: string;
  readonly source_id: string | null;
  readonly investigation_id: string | null;
  readonly resource_type: string | null;
  readonly resource_ref: string | null;
  readonly trace_id: string;
  readonly detail: string | null;
}

const PAGE_QUERY = `
  SELECT id::text, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at, actor_id::text, actor_role, action, result, source_id,
         investigation_id::text, resource_type, resource_ref, trace_id, detail::text AS detail
  FROM public.audit_events
  WHERE at >= $1::timestamptz AND at < $2::timestamptz AND ($3::timestamptz IS NULL OR (at, id) > ($3::timestamptz, $4::uuid))
  ORDER BY at, id
  LIMIT ${EVENT_PAGE_SIZE}`;

function toEvent(row: EventRow): SealableEvent {
  return {
    id: row.id,
    at: row.at,
    actorId: row.actor_id,
    actorRole: row.actor_role,
    action: row.action,
    result: row.result,
    sourceId: row.source_id,
    investigationId: row.investigation_id,
    resourceType: row.resource_type,
    resourceRef: row.resource_ref,
    traceId: row.trace_id,
    detail: row.detail,
  };
}

/** The events of one window in (at, id) order, read a page at a time, as the lines the hash is made of. */
async function* linesOfWindow(pool: SealerPool, window: SealWindow): AsyncGenerator<string> {
  const client = await pool.connect();
  let discard = false;
  try {
    let lastAt: string | null = null;
    let lastId: string | null = null;
    for (;;) {
      const page: { rows: EventRow[] } = await client.query<EventRow>(PAGE_QUERY, [isoOfMicros(window.startMicros), isoOfMicros(window.endMicros), lastAt, lastId]);
      for (const row of page.rows) {
        yield serializeEvent(toEvent(row));
      }
      const last = page.rows[page.rows.length - 1];
      if (page.rows.length < EVENT_PAGE_SIZE || last === undefined) {
        return;
      }
      lastAt = last.at;
      lastId = last.id;
    }
  } catch (error) {
    discard = sqlStateOf(error) === undefined;
    throw error;
  } finally {
    client.release(discard);
  }
}

async function hashWindow(pool: SealerPool, window: SealWindow): Promise<{ count: number; hash: Buffer }> {
  const hasher = createEventsHasher();
  let count = 0;
  for await (const line of linesOfWindow(pool, window)) {
    hasher.add(line);
    count += 1;
  }
  return { count, hash: hasher.digest() };
}

async function prepare(pool: SealerPool, windows: readonly SealWindow[], from: Chain | null, sign: SealerOptions['sign']): Promise<readonly PreparedSeal[]> {
  const prepared: PreparedSeal[] = [];
  let seq = from?.seq ?? 0n;
  let prev = from?.sealHash ?? GENESIS_PREV_SEAL_HASH;
  for (const window of windows) {
    const { count, hash } = await hashWindow(pool, window);
    seq += 1n;
    const digest = sealHash({ prevSealHash: prev, seq, windowStartMicros: window.startMicros, windowEndMicros: window.endMicros, eventCount: count, eventsHash: hash });
    let signature: Buffer | null = null;
    if (sign !== undefined) {
      try {
        signature = Buffer.from(await sign(digest));
      } catch {
        throw new SealerError('SEAL_SIGN_FAILED');
      }
    }
    prepared.push({ window, seq, prevSealHash: prev, sealHash: digest, eventCount: count, eventsHash: hash, signature });
    prev = digest;
  }
  return prepared;
}

function sameChain(found: Chain | null, expected: Chain | null): boolean {
  if (found === null || expected === null) {
    return found === expected;
  }
  return found.seq === expected.seq && found.sealHash.equals(expected.sealHash);
}

async function countOfWindow(client: pg.PoolClient, window: SealWindow): Promise<number> {
  const found = await client.query<{ total: string }>(`SELECT count(*)::text AS total FROM public.audit_events WHERE at >= $1::timestamptz AND at < $2::timestamptz`, [
    isoOfMicros(window.startMicros),
    isoOfMicros(window.endMicros),
  ]);
  return Number(found.rows[0]?.total ?? '0');
}

const INSERT_SEAL = `
  INSERT INTO public.audit_seals (seq, window_start, window_end, event_count, events_hash, prev_seal_hash, seal_hash, signature, sealed_at)
  VALUES ($1, $2::timestamptz, $3::timestamptz, $4, $5, $6, $7, $8, pg_catalog.clock_timestamp())`;

/** Step 3: under the lock again, checks that no other sealer has moved on and that no window changed since it was read, then writes the seals. Returns false when another sealer has moved on. */
async function writeSeals(client: pg.PoolClient, prepared: readonly PreparedSeal[], from: Chain | null): Promise<boolean> {
  if (!sameChain(await readLatestSeal(client), from)) {
    return false;
  }
  for (const seal of prepared) {
    if ((await countOfWindow(client, seal.window)) !== seal.eventCount) {
      throw new SealerError('SEAL_CHANGED');
    }
  }
  for (const seal of prepared) {
    await client.query(INSERT_SEAL, [
      seal.seq.toString(),
      isoOfMicros(seal.window.startMicros),
      isoOfMicros(seal.window.endMicros),
      seal.eventCount,
      seal.eventsHash,
      seal.prevSealHash,
      seal.sealHash,
      seal.signature,
    ]);
  }
  return true;
}

function resolve(options: SealerOptions): Resolved {
  return {
    windowMicros: options.windowMicros ?? DEFAULT_WINDOW_MICROS,
    maxWindowsPerRun: options.maxWindowsPerRun ?? MAX_WINDOWS_PER_RUN,
    windowsPerWrite: options.windowsPerWrite ?? WINDOWS_PER_WRITE,
    lockTimeoutMs: options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS,
    lockAttempts: options.lockAttempts ?? DEFAULT_LOCK_ATTEMPTS,
    lockPauseMs: options.lockPauseMs ?? DEFAULT_LOCK_PAUSE_MS,
    sleep: options.sleep ?? ((ms) => pause(ms)),
  };
}

async function readLatestSealOf(pool: SealerPool): Promise<Chain | null> {
  const client = await pool.connect();
  try {
    return await readLatestSeal(client);
  } finally {
    client.release();
  }
}

/** Seals every complete window that has ended, in order, from the last seal (or from the earliest event when there is none), at most one run's worth. */
export async function sealDueWindows(pool: SealerPool, options: SealerOptions = {}): Promise<SealRun> {
  const settings = resolve(options);
  const heldMs: number[] = [];
  const seals: SealedWindow[] = [];
  try {
    const instantMicros = await underExclusiveLock(pool, settings, heldMs, (client) => readInstant(client));
    let chain = await readLatestSealOf(pool);
    let lastEnd = chain?.endMicros ?? null;
    if (lastEnd === null) {
      const earliest = await readEarliestEvent(pool);
      lastEnd = earliest === null ? null : firstWindowStart(earliest, settings.windowMicros);
    }
    let remaining = settings.maxWindowsPerRun;
    while (lastEnd !== null && remaining > 0) {
      const due = windowsDue({ lastEndMicros: lastEnd, instantMicros, windowMicros: settings.windowMicros, limit: Math.min(settings.windowsPerWrite, remaining) });
      if (due.length === 0) {
        break;
      }
      const prepared = await prepare(pool, due, chain, options.sign);
      await options.betweenReadAndWrite?.();
      const from = chain;
      const written = await underExclusiveLock(pool, settings, heldMs, (client) => writeSeals(client, prepared, from));
      if (!written) {
        break;
      }
      for (const seal of prepared) {
        const sealed: SealedWindow = {
          seq: seal.seq,
          sealHash: seal.sealHash,
          windowStartMicros: seal.window.startMicros,
          windowEndMicros: seal.window.endMicros,
          eventCount: seal.eventCount,
          signed: seal.signature !== null,
        };
        seals.push(sealed);
        options.onSealed?.(sealed);
      }
      const last = prepared[prepared.length - 1];
      if (last === undefined) {
        break;
      }
      chain = { seq: last.seq, sealHash: last.sealHash, endMicros: last.window.endMicros };
      lastEnd = last.window.endMicros;
      remaining -= prepared.length;
    }
    return { instantMicros, seals, lockHeldMs: heldMs };
  } catch (error) {
    throw wrap(error);
  }
}
