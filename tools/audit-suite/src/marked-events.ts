import { afterAll, beforeAll, expect, vi } from 'vitest';
import { MARKER, markerPaths } from '../../../services/api/src/testing/audit-markers.js';
import { rows } from '../../../services/api/src/testing/database.js';
import type { TestDatabase } from '../../../services/api/src/testing/postgres.js';

/** The address every request of a marked installation comes from. Its range is reserved for documentation, so nothing else writes it. */
export const CLIENT_ADDRESS = '203.0.113.77';
const ADDRESS_ACTION = 'auth.break_glass.signin';
const TRAIL_TABLES = ['audit_events', 'pattern_events'] as const;

type Event = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Event => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A column of bytes reaches a row as hex text, which would hide what it holds. */
const readable = (value: unknown): unknown => (typeof value === 'string' && /^\\x(?:[0-9a-f]{2})*$/.test(value) ? Buffer.from(value.slice(2), 'hex').toString('utf8') : value);

/** The event without the one marked value the trail may hold: the client address of a sign-in of the break-glass account, succeeded or refused. */
function withoutAllowed(event: Event): Event {
  const { action, detail } = event;
  if (action !== ADDRESS_ACTION || !isRecord(detail) || detail['clientAddress'] !== CLIENT_ADDRESS) return event;
  const { clientAddress: _allowed, ...others } = detail;
  return { ...event, detail: others };
}

/** The paths of the fields of a stored event, or of a line of the log, that hold a marker, the client address or one of the secrets. */
export function markedIn(event: Event, secrets: readonly string[] = []): readonly string[] {
  const columns = Object.fromEntries(Object.entries(withoutAllowed(event)).map(([name, held]) => [name, readable(held)]));
  return markerPaths(columns, [MARKER, CLIENT_ADDRESS, ...secrets]);
}

const signInSecrets: string[] = [];
const lines: string[] = [];
let looked = 0;

function findings(where: string, event: unknown): readonly string[] {
  if (!isRecord(event)) throw new Error(`an event of ${where} is not an object`);
  return markedIn(event, signInSecrets).map((path) => `${where} ${String(event['action'])}: ${path}`);
}

export async function storedMarked(database: TestDatabase): Promise<readonly string[]> {
  const held = await Promise.all(
    TRAIL_TABLES.map(async (table) => {
      // a database that is not migrated yet has no trail
      const [named] = await rows(database.ownerUrl, 'SELECT to_regclass($1::text) IS NOT NULL AS present', [`public.${table}`]);
      if (named?.['present'] !== true) return [];
      // the whole row, so a column added to the table is read with the rest
      const stored = await rows(database.ownerUrl, `SELECT to_jsonb(t) AS event FROM public.${table} t`);
      return stored.flatMap(({ event }) => findings(table, event));
    }),
  );
  return held.flat();
}

function unreadMarked(): readonly string[] {
  const unread = lines.slice(looked);
  looked = lines.length;
  return unread.flatMap((line) => findings('log', JSON.parse(line)));
}

export const loggedCount = (): number => lines.length;

/** The actions of the lines the log sink wrote after the first `from` of them. */
export const loggedSince = (from: number): readonly string[] =>
  lines.slice(from).map((line) => {
    const event: unknown = JSON.parse(line);
    return isRecord(event) ? String(event['action']) : line;
  });

/** Takes the lines of the log sink as the application writes them, for the tests of one file; whatever else is written goes out as before. */
export function useLogSink(secrets: readonly string[]): void {
  let restore: (() => void) | undefined;
  beforeAll(() => {
    signInSecrets.push(...secrets);
    const write = process.stdout.write.bind(process.stdout);
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((...args: unknown[]) => {
      const [chunk] = args;
      if (typeof chunk !== 'string' || !chunk.startsWith('{"at":"')) return Reflect.apply(write, process.stdout, args) === true;
      lines.push(chunk);
      args.find((each): each is () => void => typeof each === 'function')?.();
      return true;
    });
    restore = () => spy.mockRestore();
  });
  // the lines written after the last look of the file are read here
  afterAll(() => {
    restore?.();
    expect(unreadMarked(), 'marked values logged').toEqual([]);
  });
}

/** No row of either table of the trail, and no line the log sink wrote since the last look, holds anything marked. */
export async function expectNothingMarked(database: TestDatabase): Promise<void> {
  const logged = unreadMarked();
  expect(await storedMarked(database), 'marked values stored').toEqual([]);
  expect(logged, 'marked values logged').toEqual([]);
}
