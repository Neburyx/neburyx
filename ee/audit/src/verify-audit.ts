import type { KeyObject } from 'node:crypto';
import type pg from 'pg';
import { anchorFinding, type AnchorIndex } from './anchor-log.js';
import { eventLinesOf, isoOfMicros } from './event-lines.js';
import { createChainChecker, linkOf, soundOf, windowOf, type ChainChecker, type ChainLink, type SoundSeal, type StoredSeal } from './seal-chain.js';
import { createEventsHasher } from './seal-hash.js';
import { readPublicKeys, signatureFinding } from './seal-proof.js';
import { MAX_TIME_MICROS, MIN_TIME_MICROS } from './time-forms.js';
import { AuditVerifyError, type AuditVerification, type Finding } from './verify-findings.js';

/** The most seals read at a time. */
export const DEFAULT_SEAL_PAGE_SIZE = 500;

export type VerifyPool = Pick<pg.Pool, 'connect'>;

export interface VerifyOptions {
  /** How many seals are read at a time: 1 to 500. */
  readonly sealPageSize?: number;
  /** A window is in the range when it ends after this instant (microseconds since the epoch, in the years 0001 to 9999); absent, from the first seal. */
  readonly fromMicros?: bigint;
  /** A window is in the range when it ends at or before this instant; absent, to the last seal. A range whose start is not before its end holds nothing. A seal whose window end is not a finite time is in every other range, and malformed. */
  readonly toMicros?: bigint;
  /** PEM public keys; when given, every seal in the range must carry a signature that one of them made. */
  readonly publicKeys?: readonly string[];
  /**
   * With keys: a seal whose window starts before this instant needs no signature. When the range holds such a seal without a good signature, the seals are followed beyond the range, in the same snapshot, to a later one whose signature one of the keys made; `signing` of the result says how that went.
   */
  readonly signedFromMicros?: bigint;
  /** What the logs said about the seals written; when given, every seal in the range must have been logged, and no seal the logs name in the range may be missing from the table. */
  readonly anchors?: AnchorIndex;
}

interface SealRow {
  readonly seq: string;
  readonly start_micros: string | null;
  readonly end_micros: string | null;
  readonly event_count: number | null;
  readonly events_hash: Buffer | null;
  readonly prev_seal_hash: Buffer | null;
  readonly seal_hash: Buffer | null;
  readonly signature: Buffer | null;
  readonly sealed_micros: string | null;
}

// the epoch is read as exact numeric text, never cast to bigint, so that a time the database accepts and bigint cannot hold still reads
const micros = (column: string, alias: string): string => `CASE WHEN isfinite(${column}) THEN trunc(extract(epoch FROM ${column}) * 1000000)::text END AS ${alias}`;
// a binary value of the wrong length is not sent: null for a hash, a one-byte value for a signature, so that a forged row cannot make a page large
const hash = (column: string): string => `CASE WHEN length(${column}) = 32 THEN ${column} END AS ${column.slice(2)}`;
const SIGNATURE = `CASE WHEN s.signature IS NULL THEN NULL WHEN length(s.signature) = 64 THEN s.signature ELSE '\\x00'::bytea END AS signature`;

const SEAL_COLUMNS = `s.seq::text AS seq, ${micros('s.window_start', 'start_micros')}, ${micros('s.window_end', 'end_micros')}, s.event_count, ${hash('s.events_hash')}, ${hash('s.prev_seal_hash')}, ${hash('s.seal_hash')}, ${SIGNATURE}, ${micros('s.sealed_at', 'sealed_micros')}`;

const SEAL_PAGE_QUERY = `
  SELECT ${SEAL_COLUMNS}
  FROM public.audit_seals AS s
  WHERE ($1::bigint IS NULL OR s.seq > $1::bigint)
    AND NOT $5::boolean
    AND (NOT isfinite(s.window_end) OR (($3::timestamptz IS NULL OR s.window_end > $3::timestamptz) AND ($4::timestamptz IS NULL OR s.window_end <= $4::timestamptz)))
  ORDER BY s.seq
  LIMIT $2`;

const SEAL_BY_SEQ_QUERY = `SELECT ${SEAL_COLUMNS} FROM public.audit_seals AS s WHERE s.seq = $1::bigint`;

// the bounds are text that the database writes in its own time zone and date style, which the run has set to UTC and ISO before this runs
const PARTITIONS_QUERY = `
  SELECT trunc(extract(epoch FROM bounds[1]::timestamptz) * 1000000)::text AS lower, trunc(extract(epoch FROM bounds[2]::timestamptz) * 1000000)::text AS upper
  FROM (
    SELECT regexp_match(pg_catalog.pg_get_expr(child.relpartbound, child.oid), 'FROM \\(''(.+?)''\\) TO \\(''(.+?)''\\)') AS bounds
    FROM pg_catalog.pg_inherits AS link
    JOIN pg_catalog.pg_class AS child ON child.oid = link.inhrelid
    WHERE link.inhparent = 'public.audit_events'::regclass
  ) AS partitions`;

const EVENTS_BEFORE_QUERY = 'SELECT count(*)::text AS found FROM public.audit_events WHERE at < $1::timestamptz';

const SNAPSHOT_QUERY = `SELECT set_config('TimeZone', 'UTC', true), set_config('DateStyle', 'ISO, YMD', true), floor(extract(epoch FROM pg_catalog.clock_timestamp()) * 1000000)::text AS instant`;

const bigintOf = (text: string | null): bigint | null => (text === null ? null : BigInt(text));

function toSeal(row: SealRow): StoredSeal {
  return {
    seq: BigInt(row.seq),
    windowStartMicros: bigintOf(row.start_micros),
    windowEndMicros: bigintOf(row.end_micros),
    eventCount: row.event_count,
    eventsHash: row.events_hash,
    prevSealHash: row.prev_seal_hash,
    sealHash: row.seal_hash,
    signature: row.signature,
    sealedAtMicros: bigintOf(row.sealed_micros),
  };
}

function hasSqlState(error: unknown): boolean {
  const code = typeof error === 'object' && error !== null ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
  return typeof code === 'string' && code.length === 5;
}

async function rolledBack(client: pg.PoolClient): Promise<boolean> {
  try {
    await client.query('ROLLBACK');
    return true;
  } catch {
    return false;
  }
}

function exactCount(text: string | undefined): number {
  const count = Number(text);
  if (!Number.isSafeInteger(count) || count < 0) throw new AuditVerifyError('VERIFY_FAILED');
  return count;
}

interface Kept {
  readonly lowerMicros: bigint;
  readonly upperMicros: bigint;
}

/** The time that the attached partitions hold. A partition whose bounds cannot be read refuses the check: its events could be the ones a seal covers. */
async function readKept(client: pg.PoolClient): Promise<readonly Kept[]> {
  const found = await client.query<{ lower: string | null; upper: string | null }>(PARTITIONS_QUERY);
  return found.rows.map((row) => {
    if (row.lower === null || row.upper === null) throw new AuditVerifyError('VERIFY_FAILED');
    return { lowerMicros: BigInt(row.lower), upperMicros: BigInt(row.upper) };
  });
}

/** A month is kept when an attached partition's bounds hold the start of the window, whatever the partition is called. */
const isKept = (kept: readonly Kept[], startMicros: bigint): boolean => kept.some((range) => startMicros >= range.lowerMicros && startMicros < range.upperMicros);

async function eventFindings(client: pg.PoolClient, stored: StoredSeal, seal: SoundSeal): Promise<readonly Finding[]> {
  const hasher = createEventsHasher();
  let found = 0;
  for await (const line of eventLinesOf(client, { startMicros: seal.windowStartMicros, endMicros: seal.windowEndMicros })) {
    hasher.add(line);
    found += 1;
  }
  const place = { seq: stored.seq, windowStartMicros: stored.windowStartMicros, windowEndMicros: stored.windowEndMicros, stored: seal.eventCount, found };
  if (found < seal.eventCount) return [{ code: 'events-missing', ...place }];
  if (found > seal.eventCount) return [{ code: 'events-added', ...place }];
  return hasher.digest().equals(seal.eventsHash) ? [] : [{ code: 'events-changed', ...place }];
}

async function readSeals(client: pg.PoolClient, after: string | null, options: VerifyOptions, pageSize: number): Promise<SealRow[]> {
  const from = options.fromMicros === undefined ? null : isoOfMicros(options.fromMicros);
  const to = options.toMicros === undefined ? null : isoOfMicros(options.toMicros);
  const empty = options.fromMicros !== undefined && options.toMicros !== undefined && options.fromMicros >= options.toMicros;
  return (await client.query<SealRow>(SEAL_PAGE_QUERY, [after, pageSize, from, to, empty])).rows;
}

interface Start {
  readonly before: ChainLink | null;
  readonly findings: readonly Finding[];
}

/** Events with a time before the first seal's window are in no seal: the chain starts at seal 1 only when nothing lies before it. */
async function eventsBeforeChain(client: pg.PoolClient, first: StoredSeal, nowMicros: bigint): Promise<readonly Finding[]> {
  const sound = soundOf(first);
  if (sound === undefined || sound.windowEndMicros > nowMicros) return [];
  const found = await client.query<{ found: string }>(EVENTS_BEFORE_QUERY, [isoOfMicros(sound.windowStartMicros)]);
  const count = exactCount(found.rows[0]?.found);
  return count === 0 ? [] : [{ code: 'events-before-chain', seq: null, windowStartMicros: null, windowEndMicros: sound.windowStartMicros, found: count }];
}

/**
 * What the range starts from. A range with no `from` starts at the chain's start, so its first seal must be seal 1. A range from a time starts after the stored seal before its first seal, which is trusted as it is stored: only the fields that tie the next seal to it are required.
 */
async function startOf(client: pg.PoolClient, first: StoredSeal, bounded: boolean, nowMicros: bigint): Promise<Start> {
  if (!bounded || first.seq <= 1n) return { before: null, findings: first.seq === 1n ? await eventsBeforeChain(client, first, nowMicros) : [] };
  const missing = first.seq - 1n;
  const row = (await client.query<SealRow>(SEAL_BY_SEQ_QUERY, [missing.toString()])).rows[0];
  if (row === undefined) return { before: null, findings: [{ code: 'seal-missing', seq: missing, windowStartMicros: null, windowEndMicros: null }] };
  const stored = toSeal(row);
  const link = linkOf(stored);
  return link === undefined ? { before: null, findings: [windowOf(stored, 'seal-malformed')] } : { before: link, findings: [] };
}

interface Run {
  readonly keys: readonly KeyObject[];
  readonly nowMicros: bigint;
  readonly pageSize: number;
}

/**
 * A seal that the logs name in the range and the range does not hold: it is missing from the table, or the table holds it with other bounds, which the range then does not select.
 */
async function lostSeal(client: pg.PoolClient, seq: bigint): Promise<Finding> {
  const row = (await client.query<SealRow>(SEAL_BY_SEQ_QUERY, [seq.toString()])).rows[0];
  return row === undefined ? { code: 'seal-missing', seq, windowStartMicros: null, windowEndMicros: null } : windowOf(toSeal(row), 'anchor-mismatch');
}

/** The lost seal to report when the logs name `seq`. A range from the chain's start needs seal 1 first: when the table has none, it is the one reported, whatever seq the logs begin at. */
async function firstLost(client: pg.PoolClient, seq: bigint, fromStart: boolean): Promise<Finding> {
  if (fromStart && seq > 1n) {
    const genesis = await lostSeal(client, 1n);
    if (genesis.code === 'seal-missing') return genesis;
  }
  return lostSeal(client, seq);
}

/** Whether a seal is let off its signature: one is wanted, this one has none that holds, and its window starts before the signing date. */
function isExcused(seal: SoundSeal, signature: readonly Finding[], signedFromMicros: bigint | undefined): boolean {
  return signature.length > 0 && signedFromMicros !== undefined && seal.windowStartMicros < signedFromMicros;
}

/**
 * Follows the chain from the last seal of the range to the first later one that carries a good signature, checking each on the way by its fields, its link, its number and its window; no events are read.
 * A seal on or after the signing date without a good signature ends it with that finding. `false`: the chain ends before any signed seal.
 */
async function signedLater(client: pg.PoolClient, checker: ChainChecker, after: bigint, options: VerifyOptions, run: Run): Promise<boolean | readonly Finding[]> {
  let last = after.toString();
  for (;;) {
    const page = (await client.query<SealRow>(SEAL_PAGE_QUERY, [last, run.pageSize, null, null, false])).rows;
    for (const row of page) {
      const seal = toSeal(row);
      const { sound, findings } = checker.check(seal);
      if (sound === undefined || findings.length > 0) return findings;
      const signature = signatureFinding(seal, sound, run.keys);
      if (signature.length === 0) return true;
      if (!isExcused(sound, signature, options.signedFromMicros)) return signature;
      last = row.seq;
    }
    if (page.length < run.pageSize) return false;
  }
}

async function checkSeals(client: pg.PoolClient, options: VerifyOptions, run: Run): Promise<AuditVerification> {
  const { keys, nowMicros, pageSize } = run;
  const fromStart = options.fromMicros === undefined || options.fromMicros <= 0n;
  let page = await readSeals(client, null, options, pageSize);
  const firstRow = page[0];
  if (firstRow === undefined) {
    const lost = options.anchors?.firstOutside(null, options.fromMicros, options.toMicros);
    if (lost !== undefined) return { outcome: 'findings', findings: [await firstLost(client, lost, fromStart)], sealsCheckedBefore: 0 };
    const found = await client.query<{ held: boolean }>('SELECT EXISTS (SELECT 1 FROM public.audit_events) AS held');
    return { outcome: 'nothing-to-check', trailHoldsEvents: found.rows[0]?.held === true };
  }
  // a seal lost below the first one that was selected comes before anything found in the selected ones
  const earliest = options.anchors?.firstOutside(null, options.fromMicros, options.toMicros);
  if (earliest !== undefined && earliest < toSeal(firstRow).seq) return { outcome: 'findings', findings: [await firstLost(client, earliest, fromStart)], sealsCheckedBefore: 0 };
  const start = await startOf(client, toSeal(firstRow), !fromStart, nowMicros);
  if (start.findings.length > 0) return { outcome: 'findings', findings: start.findings, sealsCheckedBefore: 0 };
  const checker = createChainChecker(start.before, nowMicros);
  const kept = await readKept(client);
  const notKept = new Set<string>();
  let notChecked = 0;
  let checked = 0;
  let firstSeq: bigint | null = null;
  let lastSeq = 0n;
  let lastSealHash: Buffer = Buffer.alloc(0);
  let excused = 0;
  let excusedAt = 0n;
  let signedAt = 0n;
  for (;;) {
    for (const row of page) {
      const seal = toSeal(row);
      const { sound, findings } = checker.check(seal);
      const all: Finding[] = [...findings];
      if (sound !== undefined) {
        // a window that had not ended by the database's time has no complete events to read; a seal that only says it was sealed early still has them
        if (sound.windowEndMicros <= nowMicros) {
          if (isKept(kept, sound.windowStartMicros)) {
            all.push(...(await eventFindings(client, seal, sound)));
          } else {
            notChecked += 1;
            notKept.add(isoOfMicros(sound.windowStartMicros).slice(0, 7));
          }
        }
        const signature = signatureFinding(seal, sound, keys);
        if (isExcused(sound, signature, options.signedFromMicros)) {
          excused += 1;
          excusedAt = sound.seq;
        } else {
          all.push(...signature);
          if (keys.length > 0 && signature.length === 0) signedAt = sound.seq;
        }
        if (options.anchors !== undefined) all.push(...anchorFinding(seal, sound, options.anchors));
      }
      if (all.length > 0) return { outcome: 'findings', findings: all, sealsCheckedBefore: checked };
      checked += 1;
      firstSeq ??= seal.seq;
      lastSeq = seal.seq;
      if (sound !== undefined) lastSealHash = sound.sealHash;
    }
    const last = page[page.length - 1];
    if (page.length < pageSize || last === undefined) break;
    page = await readSeals(client, last.seq, options, pageSize);
  }
  const lost = options.anchors?.firstOutside(firstSeq === null ? null : { first: firstSeq, last: lastSeq }, options.fromMicros, options.toMicros);
  if (lost !== undefined) return { outcome: 'findings', findings: [await lostSeal(client, lost)], sealsCheckedBefore: checked };
  // a signed seal after the last excused one vouches for it: its hash holds the hashes of all before it
  let vouched: boolean | readonly Finding[] = signedAt > excusedAt;
  if (excused > 0 && !vouched) vouched = await signedLater(client, checker, lastSeq, options, run);
  if (typeof vouched !== 'boolean') return { outcome: 'findings', findings: vouched, sealsCheckedBefore: checked };
  return {
    outcome: 'ok',
    ...(options.signedFromMicros === undefined ? {} : { signing: { excused, vouched: excused === 0 || vouched } }),
    sealsChecked: checked,
    firstSeq: firstSeq ?? lastSeq,
    lastSeq,
    lastSealHash,
    eventsNotChecked: { seals: notChecked, months: [...notKept].sort() },
    signaturesChecked: keys.length > 0,
    anchorsChecked: options.anchors !== undefined,
  };
}

function validated(options: VerifyOptions): number {
  const pageSize = options.sealPageSize ?? DEFAULT_SEAL_PAGE_SIZE;
  const inRange = (value: bigint | undefined): boolean => value === undefined || (value >= MIN_TIME_MICROS && value < MAX_TIME_MICROS);
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > DEFAULT_SEAL_PAGE_SIZE || !inRange(options.fromMicros) || !inRange(options.toMicros) || !inRange(options.signedFromMicros)) throw new AuditVerifyError('OPTIONS_INVALID');
  return pageSize;
}

/**
 * Checks the seals of the audit trail against each other and against the events they cover, in one read-only snapshot that keeps a partition from being dropped under it.
 * The transaction takes the table lock first, then its snapshot and the database's time in one statement, and sets the time zone and date style to UTC and ISO for everything it reads.
 * A mismatch is a result, never a thrown error; an error means the check could not be made, and its message holds no value.
 */
export async function verifyAuditRange(pool: VerifyPool, options: VerifyOptions = {}): Promise<AuditVerification> {
  const pageSize = validated(options);
  const keys = readPublicKeys(options.publicKeys ?? []);
  let client: pg.PoolClient;
  try {
    client = await pool.connect();
  } catch {
    throw new AuditVerifyError('VERIFY_FAILED');
  }
  let connectionFailed = false;
  const onError = (): void => {
    connectionFailed = true;
  };
  client.on('error', onError);
  let discard = false;
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query('LOCK TABLE public.audit_events IN ACCESS SHARE MODE');
    const instant = await client.query<{ instant: string }>(SNAPSHOT_QUERY);
    const result = await checkSeals(client, options, { keys, nowMicros: BigInt(instant.rows[0]?.instant ?? '0'), pageSize });
    await client.query('ROLLBACK');
    if (connectionFailed) throw new AuditVerifyError('VERIFY_FAILED');
    return result;
  } catch (error) {
    // a failure with no SQLSTATE came from the connection or the driver and the connection is dropped; one with it is rolled back, and dropped if that fails
    discard = !hasSqlState(error) || !(await rolledBack(client));
    throw new AuditVerifyError('VERIFY_FAILED');
  } finally {
    client.removeListener('error', onError);
    client.release(discard || connectionFailed);
  }
}
