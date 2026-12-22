import type pg from 'pg';
import { serializeEvent, type SealableEvent } from './seal-hash.js';
import { MAX_TIME_MICROS, MIN_TIME_MICROS } from './time-forms.js';
import type { SealWindow } from './windows-due.js';

export const EVENT_PAGE_SIZE = 2000;
const MICROS_PER_SECOND = 1_000_000n;

/** A time in microseconds since the epoch as UTC text with six fraction digits; a time before 1970 keeps its microseconds, and a year outside 0001 to 9999 has no such text. */
export function isoOfMicros(micros: bigint): string {
  if (micros < MIN_TIME_MICROS || micros >= MAX_TIME_MICROS) throw new RangeError('a time outside the years 0001 to 9999');
  const remainder = micros % MICROS_PER_SECOND;
  const fraction = remainder < 0n ? remainder + MICROS_PER_SECOND : remainder;
  const wholeSeconds = (micros - fraction) / MICROS_PER_SECOND;
  const seconds = new Date(Number(wholeSeconds) * 1000).toISOString().slice(0, 19);
  return `${seconds}.${String(fraction).padStart(6, '0')}Z`;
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

/** The events of one window in (at, id) order, read a page at a time on the given connection, as the lines a window's hash is made of: the one definition the sealer and the check share. */
export async function* eventLinesOf(client: Pick<pg.PoolClient, 'query'>, window: SealWindow): AsyncGenerator<string> {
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
}
