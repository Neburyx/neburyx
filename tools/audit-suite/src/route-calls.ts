import { ERROR_TABLE, readyResponseSchema } from '@neburyx/contracts';
import { expect, vi } from 'vitest';
import { rows } from '../../../services/api/src/testing/database.js';
import type { Installation, Mode } from '../../../services/api/src/testing/installation.js';
import { expectNothingMarked, loggedCount, loggedSince, markedIn } from './marked-events.js';
import { holdRows } from './refusing.js';
import type { Expected } from './route-events.js';

export type Answer = Awaited<ReturnType<Installation['call']>>;
export type Request = () => Promise<Answer>;

/** One call of a route over an installation, the status it answers with and the rows it has to add to the trail. */
export interface Call {
  readonly what: string;
  readonly mode?: Mode;
  /** The installation is configured for the break-glass account beside single sign-on. */
  readonly breakGlass?: boolean;
  /** The call reads nothing of a graph, so hiding a type adds no read of its own to what it writes. */
  readonly readsNoGraph?: boolean;
  /** Makes what the call needs, and gives the call itself, whose events are the ones counted. */
  readonly arrange: (app: Installation) => Promise<Request>;
  readonly status: number;
  /** The rows the call adds by the time it is answered, but for the queued ones, which follow it. */
  readonly events: readonly Expected[];
  /** The rows added by work that goes on after the answer. */
  readonly later?: readonly Expected[];
  /** Sees that work to its end. */
  readonly ran?: (answer: Answer) => Promise<void>;
  /** What else the answer has to be. */
  readonly answered?: (answer: Answer) => void;
  /** For a row, by name, whose loss the route does not answer as usual: what the answer has to be instead. The answer still has to wait until the writer gives the event up. */
  readonly unrecorded?: Readonly<Record<string, (answer: Answer) => void | Promise<void>>>;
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

export const callsOf = (group: readonly string[], calls: Calls) => group.flatMap((row) => [...(calls[row]?.success ?? []), ...(calls[row]?.refusal ?? [])].map((call) => ({ row, call, what: call.what })));

/** Waits until the application, whose readiness `ready` reads, has no event left in its queue. */
export const drained = (ready: () => Promise<{ readonly json: () => unknown }>) => vi.waitFor(async () => expect(readyResponseSchema.parse((await ready()).json()).audit.queued).toBe(0), { timeout: 10_000, interval: 50 });

export const settled = (app: Installation) => drained(() => app.call(undefined, { method: 'GET', url: '/readyz' }));

const nameOf = (event: { readonly action: unknown; readonly result: unknown }): string => `${String(event.action)} ${String(event.result)}`;
const named = (events: readonly { readonly action: unknown; readonly result: unknown }[]): readonly string[] => events.map(nameOf).sort();

/** How long an answer that waits on no held row is given: under the write timeout, after which a waited write fails and the answer comes anyway. */
const ANSWERS_WITHIN_MS = 4_000;

async function within<T>(promise: Promise<T>, ms: number, otherwise: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_resolve, reject) => (timer = setTimeout(() => reject(new Error(otherwise)), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

const storedIds = async (app: Installation): Promise<readonly unknown[]> => (await rows(app.database.ownerUrl, 'SELECT id FROM audit_events')).map((row) => row['id']);

async function addedSince(app: Installation, before: readonly unknown[]): Promise<readonly string[]> {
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

/**
 * Makes one call on a new installation and holds the rows it adds to the ones expected. The queued rows are kept from being stored until the answer
 * is in, so an answer that waits for one of them does not arrive; the rest are looked for at the answer, and all of them once the work has ended.
 */
export async function proveCall(app: Installation, call: Call): Promise<void> {
  const request = await call.arrange(app);
  await settled(app);
  const before = await storedIds(app);
  const logged = loggedCount();
  const first = call.events.filter((event) => event.path !== 'queued');
  const queuedRows = named(call.events.filter((event) => event.path === 'queued')).filter((row) => !named(first).includes(row));
  const hold = queuedRows.length === 0 ? undefined : await holdRows(app.database, queuedRows);
  const asked = Promise.resolve().then(request);
  asked.catch(() => undefined);
  let answer: Answer;
  try {
    answer = await within(asked, hold === undefined ? 30_000 : ANSWERS_WITHIN_MS, `the answer waits for a row that is only queued: ${queuedRows.join(', ')}`);
    expect(answer.statusCode, answer.body).toBe(call.status);
    expect(missingFrom(await addedSince(app, before), named(first)), 'not stored with the answer').toEqual([]);
    call.answered?.(answer);
  } finally {
    await hold?.release();
    // an answer that was waiting arrives once its row is stored, and ends before the installation does
    await within(asked, 30_000, 'no answer').catch(() => undefined);
  }
  await call.ran?.(answer);
  await settled(app);
  const all = [...call.events, ...(call.later ?? [])];
  expect(await addedSince(app, before)).toEqual(named(all));
  // a queued event has a line in the log sink too, so the lines searched below are the ones this call wrote
  expect(loggedSince(logged)).toEqual(expect.arrayContaining(all.filter((event) => event.path === 'queued').map((event) => event.action)));
  await expectNothingMarked(app.database);
}

/** Each row a group's calls write before their answer on the durable writer or inside a change, once for each route: with the first call that writes it. */
export function waitedOn(group: readonly string[], calls: Calls) {
  const seen = new Set<string>();
  return callsOf(group, calls).flatMap(({ row, what, call }) =>
    call.events.flatMap((event) => {
      const written = nameOf(event);
      if (event.path === 'queued' || seen.has(`${row} ${written}`)) return [];
      seen.add(`${row} ${written}`);
      return [{ row, what, call, written }];
    }),
  );
}

/** The answer that says the event could not be recorded: the code, its standing message, and nothing else. `sent` is what an outward lookup also says of the request (whether it was dispatched only when it left), and such a call is not offered again. */
export function expectUnrecorded(answer: Pick<Answer, 'statusCode' | 'body'>, row = 'the event', sent?: { readonly sent: false } | { readonly sent: true; readonly dispatched: 'yes' | 'no' }): void {
  expect(answer.statusCode, `answered without ${row} stored: ${answer.body}`).toBe(503);
  const body: unknown = JSON.parse(answer.body);
  const traceId: unknown = expect.stringMatching(/./u);
  const { message } = ERROR_TABLE.AUDIT_UNAVAILABLE;
  expect(body).toStrictEqual({ error: { code: 'AUDIT_UNAVAILABLE', message, retryable: sent === undefined, traceId, ...(sent === undefined ? {} : { details: sent }) } });
  expect(markedIn({ body: answer.body })).toEqual([]);
}

/** Under every time after which a held writer gives its event up, and far over the time of a call that waits for nothing. */
const WRITER_HELD_MS = 4_000;

/**
 * Makes the call while the database keeps one row, written before the answer, from being stored until the answer is in. An answer that waits for the row can then only say that it was not recorded,
 * once the writer has given up; the call's own answer means it did not wait, however long it took to come.
 */
export async function proveWaits(app: Installation, call: Call, written: string): Promise<void> {
  const request = await call.arrange(app);
  await settled(app);
  const hold = await holdRows(app.database, [written]);
  const asked = Promise.resolve().then(request);
  asked.catch(() => undefined);
  const since = performance.now();
  try {
    const answer = await within(asked, 30_000, 'no answer');
    const own = call.unrecorded?.[written];
    if (own === undefined) expectUnrecorded(answer, written);
    else {
      // an answer given without the event shows only by its time that it waited for the writer
      expect(performance.now() - since, `${written} was not waited for`).toBeGreaterThanOrEqual(WRITER_HELD_MS);
      await own(answer);
    }
    expect(await hold.reached(), `no writer of ${written} was seen`).toBe(true);
  } finally {
    await hold.release();
  }
  await settled(app);
}
