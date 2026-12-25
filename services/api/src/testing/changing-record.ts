import type { EffectiveRules } from '../mapping/type-rules.js';
import type { ReadRecordedRules } from '../type-rules/against-record.js';

/** A rule no fixture has: a record that holds it for a source holds other rules than the process under test. */
const OTHER: EffectiveRules[string] = { viewer: { entities: ['another_type'], labels: ['AnotherType'], relationships: [] } };

/** The record of the type rules as a test changes it under a running application, beginning as the mapping of a source with no rule has it. */
export function changingRecord(sourceId = 'demo') {
  let rules: EffectiveRules | undefined = {};
  let failure: Error | undefined;
  let reads = 0;
  const set = (next: EffectiveRules | undefined, down?: Error): void => {
    rules = next;
    failure = down;
  };
  const read: ReadRecordedRules = () => {
    reads += 1;
    return failure === undefined ? Promise.resolve(rules) : Promise.reject(failure);
  };
  return {
    read,
    differ: (): void => set({ [sourceId]: OTHER }),
    restore: (): void => set({}),
    fail: (): void => set(rules, new Error('the database is down')),
    noTable: (): void => set(undefined),
    /** How often the record has been asked. */
    reads: (): number => reads,
  };
}
