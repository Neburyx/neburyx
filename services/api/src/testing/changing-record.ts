import type { EffectiveRules } from '../mapping/type-rules.js';
import type { ReadRecordedRules } from '../type-rules/against-record.js';

/** A rule no fixture has: a record that holds it for a source holds other rules than the process under test. */
const OTHER: EffectiveRules[string] = { viewer: { entities: ['another_type'], labels: ['AnotherType'], relationships: [] } };

const recordOf = (rules: EffectiveRules | undefined, unreadable: readonly string[] = []) => (rules === undefined ? undefined : { rules, unreadable: new Set(unreadable) });

/** The record of the type rules as a test changes it under a running application, beginning as the mapping of a source with no rule has it. */
export function changingRecord(sourceId = 'demo') {
  let rules: EffectiveRules | undefined = {};
  let failure: Error | undefined;
  let reads = 0;
  let damaged = false;
  const set = (next: EffectiveRules | undefined, down?: Error): void => {
    rules = next;
    failure = down;
    damaged = false;
  };
  let once: { readonly at: number; readonly how: 'differ' | 'fail' } | undefined;
  const read: ReadRecordedRules = () => {
    reads += 1;
    if (reads === once?.at) return once.how === 'fail' ? Promise.reject(new Error('the database is down')) : Promise.resolve(recordOf({ [sourceId]: OTHER }));
    return failure === undefined ? Promise.resolve(recordOf(rules, damaged ? [sourceId] : [])) : Promise.reject(failure);
  };
  return {
    read,
    /** Makes the `nth` read from now, and no other, fail or find other rules. */
    disturb: (nth: number, how: 'differ' | 'fail'): { readonly reached: () => boolean } => {
      const at = reads + nth;
      once = { at, how };
      return { reached: () => reads >= at };
    },
    /** No read from now on is disturbed. */
    calm: (): void => void (once = undefined),
    differ: (): void => set({ [sourceId]: OTHER }),
    restore: (): void => set({}),
    fail: (): void => set(rules, new Error('the database is down')),
    /** The row of the source is of another shape from now on; the other sources' rows are read as before. */
    damage: (): void => void (damaged = true),
    noTable: (): void => set(undefined),
    /** How often the record has been asked. */
    reads: (): number => reads,
  };
}

/** What each way of going wrong is answered with. */
export const DISTURBED = {
  fail: { status: 500, code: 'INTERNAL_ERROR' },
  differ: { status: 503, code: 'SOURCE_UNAVAILABLE' },
} as const;

/**
 * Sends with the first read of the record it makes going wrong, then with the second, and so on, until a send makes no further read. Each disturbed answer goes to `disturbedAnswer`, and the answer of the undisturbed send is given.
 */
export async function disturbingEachRead<T>(record: ReturnType<typeof changingRecord>, how: keyof typeof DISTURBED, send: () => Promise<T>, disturbedAnswer: (answer: T, nth: number) => void | Promise<void>): Promise<T> {
  for (let nth = 1; nth < 200; nth += 1) {
    const disturbed = record.disturb(nth, how);
    const answer = await send();
    record.calm();
    if (!disturbed.reached()) return answer;
    await disturbedAnswer(answer, nth);
  }
  throw new Error('the reads of the record have no end');
}
