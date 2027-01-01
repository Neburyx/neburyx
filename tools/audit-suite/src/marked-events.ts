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
let unfinished = '';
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

/** The event a written line holds, and none for a line that is not a JSON object with an action. */
function eventOf(line: string): Event | undefined {
  try {
    const parsed: unknown = JSON.parse(line);
    return isRecord(parsed) && typeof parsed['action'] === 'string' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** What the lines written since the last look hold that is marked: an event is searched field by field, and any other line, or the start of one, as text. */
export function loggedMarked(): readonly string[] {
  const unread = [...lines.slice(looked), ...(unfinished === '' ? [] : [unfinished])];
  looked = lines.length;
  return unread.flatMap((line) => {
    const event = eventOf(line);
    return event === undefined ? markedIn({ line }, signInSecrets).map(() => `log: ${line}`) : findings('log', event);
  });
}

export const loggedCount = (): number => lines.length;

export const loggedSince = (from: number): readonly string[] => lines.slice(from).map((line) => String(eventOf(line)?.['action'] ?? line));

/** Takes every byte written to standard output, for the tests of one file, and keeps it line by line; a write that holds nothing but whole events is not printed. */
export function useLogSink(secrets: readonly string[]): void {
  let restore: (() => void) | undefined;
  beforeAll(() => {
    signInSecrets.push(...secrets);
    const write = process.stdout.write.bind(process.stdout);
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((...args: unknown[]) => {
      const [chunk] = args;
      const text = typeof chunk === 'string' ? chunk : chunk instanceof Uint8Array ? Buffer.from(chunk).toString('utf8') : '';
      const whole = (unfinished + text).split('\n');
      const rest = whole.pop() ?? '';
      const eventsOnly = unfinished === '' && rest === '' && whole.length > 0 && whole.every((line) => eventOf(line) !== undefined);
      unfinished = rest;
      lines.push(...whole);
      if (!eventsOnly) return Reflect.apply(write, process.stdout, args) === true;
      args.find((each): each is () => void => typeof each === 'function')?.();
      return true;
    });
    restore = () => spy.mockRestore();
  });
  // the lines written after the last look of the file are read here
  afterAll(() => {
    restore?.();
    expect(loggedMarked(), 'marked values logged').toEqual([]);
  });
}

/** No row of either table of the trail, and no line the log sink wrote since the last look, holds anything marked. */
export async function expectNothingMarked(database: TestDatabase): Promise<void> {
  const logged = loggedMarked();
  expect(await storedMarked(database), 'marked values stored').toEqual([]);
  expect(logged, 'marked values logged').toEqual([]);
}

/** Every line written to standard output since the sink was put on, as it was written. */
export const writtenLines = (): readonly string[] => [...lines, ...(unfinished === '' ? [] : [unfinished])];
