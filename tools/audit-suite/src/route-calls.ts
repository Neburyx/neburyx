import { readyResponseSchema } from '@neburyx/contracts';
import { expect, vi } from 'vitest';
import { rows, testPool } from '../../../services/api/src/testing/database.js';
import type { Installation, Mode } from '../../../services/api/src/testing/installation.js';
import type { TestDatabase } from '../../../services/api/src/testing/postgres.js';
import { expectNothingMarked, loggedCount, loggedSince } from './marked-events.js';
import { refuseEvents } from './refusing.js';
import type { Expected } from './route-events.js';

export type Answer = Awaited<ReturnType<Installation['call']>>;
export type Request = () => Promise<Answer>;

/** One call of a route over an installation, the status it answers with and the rows it has to add to the trail. */
export interface Call {
  readonly what: string;
  readonly mode?: Mode;
  /** The installation is configured for the break-glass account beside single sign-on. */
  readonly breakGlass?: boolean;
  /** Makes what the call needs, and gives the call itself, whose events are the ones counted. */
  readonly arrange: (app: Installation) => Promise<Request>;
  readonly status: number;
  readonly events: readonly Expected[];
  /** What else the answer has to be. */
  readonly answered?: (answer: Answer) => void;
}

/** The calls of a group, by the row of the rule table each calls. */
export type Calls = Readonly<Record<string, { readonly success: readonly Call[]; readonly refusal?: readonly Call[] }>>;

export const privileged = (action: string, result: Expected['result'] = 'success'): Expected => ({ action, result, path: 'privileged' });
export const durable = (action: string, result: Expected['result'] = 'success'): Expected => ({ action, result, path: 'durable' });
export const queued = (action: string, result: Expected['result'] = 'success'): Expected => ({ action, result, path: 'queued' });
export const DENIED = queued('access.denied', 'denied');

/** A call with no session or proof, which a route that needs one refuses. */
export const unsigned = (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, payload?: object): Call => ({
  what: 'with no session',
  arrange: async (app) => () => app.call(undefined, { method, url, ...(payload === undefined ? {} : { payload }) }),
  status: 401,
  events: [DENIED],
});

/** Every call of the rows, for one test each. */
export const callsOf = (group: readonly string[], calls: Calls) => group.flatMap((row) => [...(calls[row]?.success ?? []), ...(calls[row]?.refusal ?? [])].map((call) => ({ row, call, what: call.what })));

/** Keeps every writer of the trail waiting until the returned release is called. */
async function holdTrail(database: TestDatabase): Promise<() => Promise<void>> {
  const pool = testPool(database.ownerUrl);
  const held = await pool.connect();
  await held.query('BEGIN');
  await held.query('LOCK TABLE audit_events IN EXCLUSIVE MODE');
  return async () => {
    await held.query('COMMIT');
    held.release(true);
    await pool.end();
  };
}

/** Waits until the application, whose readiness `ready` reads, has no event left in its queue. */
export const drained = (ready: () => Promise<{ readonly json: () => unknown }>) => vi.waitFor(async () => expect(readyResponseSchema.parse((await ready()).json()).audit.queued).toBe(0), { timeout: 10_000, interval: 50 });

export const settled = (app: Installation) => drained(() => app.call(undefined, { method: 'GET', url: '/readyz' }));

const named = (events: readonly { readonly action: unknown; readonly result: unknown }[]): readonly string[] => events.map((event) => `${String(event.action)} ${String(event.result)}`).sort();

/** The ids of the rows stored now. */
export const storedIds = async (app: Installation): Promise<readonly unknown[]> => (await rows(app.database.ownerUrl, 'SELECT id FROM audit_events')).map((row) => row['id']);

export async function addedSince(app: Installation, before: readonly unknown[]): Promise<readonly string[]> {
  const added = await rows(app.database.ownerUrl, 'SELECT action, result FROM audit_events WHERE NOT (id = ANY ($1::uuid[]))', [before]);
  return named(added.map((row) => ({ action: row['action'], result: row['result'] })));
}

/** The rows of `wanted` that `stored` does not hold as often. */
export function missingFrom(stored: readonly string[], wanted: readonly string[]): readonly string[] {
  const left = [...stored];
  return wanted.filter((row) => {
    const at = left.indexOf(row);
    if (at === -1) return true;
    left.splice(at, 1);
    return false;
  });
}

/** Makes one call on a new installation and holds the rows it adds to the ones expected: with the answer where the table says the event goes first, and once the writer is let go where it is queued. */
export async function proveCall(app: Installation, call: Call): Promise<void> {
  const request = await call.arrange(app);
  await settled(app);
  const before = await storedIds(app);
  const logged = loggedCount();
  const onlyQueued = call.events.length > 0 && call.events.every((event) => event.path === 'queued');
  const release = onlyQueued ? await holdTrail(app.database) : undefined;
  try {
    const answer = await request();
    expect(answer.statusCode, answer.body).toBe(call.status);
    call.answered?.(answer);
    const withTheAnswer = await addedSince(app, before);
    if (release === undefined) expect(missingFrom(withTheAnswer, named(call.events.filter((event) => event.path !== 'queued'))), 'not stored with the answer').toEqual([]);
    else expect(withTheAnswer).toEqual([]);
  } finally {
    await release?.();
  }
  await settled(app);
  expect(await addedSince(app, before)).toEqual(named(call.events));
  // a queued event has a line in the log sink too, so the lines searched below are the ones this call wrote
  expect(loggedSince(logged)).toEqual(expect.arrayContaining(call.events.filter((event) => event.path === 'queued').map((event) => event.action)));
  await expectNothingMarked(app.database);
}

/** Each queued event written beside one that goes with the answer, which `proveCall` cannot hold back without holding the others. */
export const besideTheAnswer = (group: readonly string[], calls: Calls) =>
  callsOf(group, calls).flatMap(({ row, what, call }) => (call.events.every((event) => event.path === 'queued') ? [] : call.events.filter((event) => event.path === 'queued').map((event) => ({ row, what, call, action: event.action }))));

/** Makes the call while the database refuses its queued event: the answer is the same and that event alone is missing, so it is not one the answer waits on. */
export async function proveQueuedBeside(app: Installation, call: Call, action: string): Promise<void> {
  const request = await call.arrange(app);
  await settled(app);
  const before = await storedIds(app);
  const release = await refuseEvents(app.database, [action]);
  try {
    const answer = await request();
    expect(answer.statusCode, answer.body).toBe(call.status);
    call.answered?.(answer);
    await settled(app);
    expect(await addedSince(app, before)).toEqual(named(call.events.filter((event) => event.action !== action)));
  } finally {
    await release();
  }
  await expectNothingMarked(app.database);
}
