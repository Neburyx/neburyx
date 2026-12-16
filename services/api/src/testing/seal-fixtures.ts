import { IDLE_IN_TRANSACTION_TIMEOUT_MS } from '@neburyx/contracts';
import { eventsHash, sealHash, serializeEvent, type SealableEvent } from '@neburyx/ee-audit';
import pg from 'pg';
import { migratePlain, rowsInUtc, useZoneOtherThanUtc } from './audit-fixtures.js';
import { rows } from './database.js';
import type { TestDatabase, TestPostgres } from './postgres.js';

/** The month the sealer tests keep their events in: long past, so every window of it has ended on the database's clock. */
const SEAL_MONTH = '2026-03-01';
const ACTOR_ID = '0192f000-0000-7000-8000-00000000ffff';
const WINDOW_SECONDS = 300;

export async function sealerDatabase(postgres: TestPostgres, options: { readonly nonUtc?: boolean } = {}): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  if (options.nonUtc === true) {
    await useZoneOtherThanUtc(database);
  }
  expectCode(await migratePlain(database));
  await rows(database.ownerUrl, `SELECT public.audit_partition_ensure($1::date)`, [SEAL_MONTH]);
  return database;
}

function expectCode(result: { readonly code: number }): void {
  if (result.code !== 0) {
    throw new Error('the migration failed');
  }
}

/** A pool of the application's own login, the way the sealer gets one. */
export function sealerPool(database: TestDatabase, max = 4): pg.Pool {
  return new pg.Pool({ connectionString: database.appUrl, max, idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION_TIMEOUT_MS });
}

export interface PlainEvent {
  readonly at: string;
  readonly id?: string;
  readonly detail?: string | null;
}

let counter = 0;

/** Inserts events as the owner, with the given times and ids; the other columns are fixed. */
export async function insertEvents(database: TestDatabase, events: readonly PlainEvent[]): Promise<void> {
  for (const event of events) {
    counter += 1;
    const id = event.id ?? `0192f000-0000-7000-8000-${String(counter).padStart(12, '0')}`;
    await rows(
      database.ownerUrl,
      `INSERT INTO audit_events (id, at, actor_id, actor_role, action, result, trace_id, detail) VALUES ($1, $2::timestamptz, $3, 'investigator', 'graph.expand', 'success', $4, $5::jsonb)`,
      [id, event.at, ACTOR_ID, `trace-${counter}`, event.detail === undefined ? JSON.stringify({ n: counter }) : event.detail],
    );
  }
}

interface StoredEvent {
  readonly id: string;
  readonly at: string;
  readonly actor_id: string;
  readonly actor_role: string;
  readonly action: string;
  readonly result: string;
  readonly source_id: string | null;
  readonly investigation_id: string | null;
  readonly resource_type: string | null;
  readonly resource_ref: string | null;
  readonly trace_id: string;
  readonly detail: string | null;
}

/** The events of a window read the plain way (the owner, UTC, the time as the database prints it), as the story-1 functions take them. */
export async function eventsOfWindow(database: TestDatabase, start: string, end: string): Promise<readonly SealableEvent[]> {
  const found = await rowsInUtc(
    database.ownerUrl,
    `SELECT id::text, at::text AS at, actor_id::text, actor_role, action, result, source_id, investigation_id::text, resource_type, resource_ref, trace_id, detail::text AS detail
     FROM audit_events WHERE at >= '${start}'::timestamptz AND at < '${end}'::timestamptz ORDER BY at, id`,
  );
  return (found as unknown as readonly StoredEvent[]).map((row) => ({
    id: row.id,
    at: row.at.replace(' ', 'T').replace(/(\.\d+)?\+00$/, (_match, fraction: string | undefined) => `${(fraction ?? '.').padEnd(7, '0')}Z`),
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
  }));
}

export interface StoredSeal {
  readonly seq: string;
  readonly window_start: string;
  readonly window_end: string;
  readonly event_count: number;
  readonly events_hash: string;
  readonly prev_seal_hash: string;
  readonly seal_hash: string;
  readonly signature: string | null;
  readonly sealed_at: string;
}

export async function sealsOf(database: TestDatabase): Promise<readonly StoredSeal[]> {
  return (await rowsInUtc(
    database.ownerUrl,
    `SELECT seq, to_char(window_start AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS window_start, to_char(window_end AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS window_end,
            event_count, encode(events_hash, 'hex') AS events_hash, encode(prev_seal_hash, 'hex') AS prev_seal_hash, encode(seal_hash, 'hex') AS seal_hash,
            encode(signature, 'hex') AS signature, sealed_at::text AS sealed_at
     FROM audit_seals ORDER BY seq`,
  )) as unknown as readonly StoredSeal[];
}

function microsOf(iso: string): bigint {
  return BigInt(Date.parse(iso)) * 1000n;
}

export const GENESIS_HEX = '00'.repeat(32);

/** The seal the story-1 functions give for a window and its events: what a stored seal has to equal. */
export async function expectedSeal(database: TestDatabase, seq: number, start: string, end: string, prevHex: string): Promise<{ readonly eventsHash: string; readonly sealHash: string; readonly count: number }> {
  const events = await eventsOfWindow(database, start, end);
  const hash = eventsHash(events.map((event) => serializeEvent(event)));
  const digest = sealHash({ prevSealHash: Buffer.from(prevHex, 'hex'), seq: BigInt(seq), windowStartMicros: microsOf(start), windowEndMicros: microsOf(end), eventCount: events.length, eventsHash: hash });
  return { eventsHash: hash.toString('hex'), sealHash: digest.toString('hex'), count: events.length };
}

/** The time of a window: the start of the first window of the month plus whole windows and a number of seconds into it. */
export function seconds(window: number, within = 0, micros = '000000'): string {
  const base = Date.parse(`${SEAL_MONTH}T00:00:00Z`) + window * WINDOW_SECONDS * 1000 + within * 1000;
  return new Date(base).toISOString().replace(/\.\d{3}Z$/, `.${micros}Z`);
}

export function windowBounds(window: number): { readonly start: string; readonly end: string } {
  const base = Date.parse(`${SEAL_MONTH}T00:00:00Z`);
  const iso = (ms: number): string => new Date(ms).toISOString().replace('.000Z', 'Z');
  return { start: iso(base + window * WINDOW_SECONDS * 1000), end: iso(base + (window + 1) * WINDOW_SECONDS * 1000) };
}

/** What is wrong with the stored chain, found by recomputing every seal from its events with the story-1 functions; empty when it holds. */
export async function chainProblems(database: TestDatabase): Promise<readonly string[]> {
  const problems: string[] = [];
  let prev = GENESIS_HEX;
  let previousEnd: string | null = null;
  let expectedSeq = 1;
  for (const stored of await sealsOf(database)) {
    if (stored.seq !== String(expectedSeq)) problems.push(`seq ${stored.seq} is not ${expectedSeq}`);
    if (previousEnd !== null && stored.window_start !== previousEnd) problems.push(`seal ${stored.seq} does not start where the one before ends`);
    if (stored.prev_seal_hash !== prev) problems.push(`seal ${stored.seq} does not chain to the one before`);
    const expected = await expectedSeal(database, Number(stored.seq), stored.window_start, stored.window_end, prev);
    if (stored.events_hash !== expected.eventsHash || stored.seal_hash !== expected.sealHash || stored.event_count !== expected.count) problems.push(`seal ${stored.seq} is not the hash of its events`);
    prev = stored.seal_hash;
    previousEnd = stored.window_end;
    expectedSeq += 1;
  }
  return problems;
}

const APPEND = `SELECT audit_append($1, $2, 'investigator', 'graph.expand', 'success', null, null, null, null, $3, null) AS at`;

/** Calls `audit_append` on the given client (inside whatever transaction it has open) and reports the time it returned or the SQLSTATE it raised. */
export async function appendOn(client: pg.Client, id: string): Promise<{ readonly at?: Date; readonly code?: string }> {
  try {
    const found = await client.query<{ at: Date }>(APPEND, [id, ACTOR_ID, `trace-${id}`]);
    return { at: found.rows[0]?.at };
  } catch (error) {
    return { code: (error as { code?: string }).code ?? 'unknown' };
  }
}

export async function connect(database: TestDatabase): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: database.appUrl });
  await client.connect();
  return client;
}

/** Waits until the wall clock is past the end of the current second, so the second an append was stamped in has ended. */
export async function pastTheSecond(): Promise<void> {
  const wait = 1000 - (Date.now() % 1000) + 30;
  await new Promise((resolve) => setTimeout(resolve, wait));
}

export function uuidOf(number: number): string {
  return `0192f000-0000-7000-8001-${String(number).padStart(12, '0')}`;
}
