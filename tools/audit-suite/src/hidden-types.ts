import { DEFAULT_ENTITIES } from './marked-installations.js';
import { durable, waitedOn, type Calls } from './route-calls.js';
import { HIDDEN_ONLY } from './route-events.js';

/** A type that no call reads, so that hiding it changes nothing of what a call is answered with. */
const UNREAD = { type: 'sprocket', label: 'Sprocket', stable_id: 'sprocketId' };
const RULE = { entities: [UNREAD.type] };

/** Declarations under which each person is someone something is hidden from. */
export const WHERE_A_TYPE_IS_HIDDEN = { entities: [...DEFAULT_ENTITIES, UNREAD], hidden_types: { administrator: RULE, investigator: RULE, viewer: RULE } };

/** What that read by references writes of its own: each of these rows reads entities, and the first read a request makes of a source also writes the read of its indexes. */
const OF_THAT_READ = ['entity.load', 'source.schema_indexes'];

const addedTo = (row: string): readonly string[] => [...(HIDDEN_ONLY[row] ?? []).map((event) => event.replace(/ durable$/u, '')), ...OF_THAT_READ];

/** The successful calls of the rows of a group that write more for a person something is hidden from, each expecting that too. */
export function whereHidden(group: readonly string[], calls: Calls): Calls {
  return Object.fromEntries(
    group
      .filter((row) => row in HIDDEN_ONLY)
      .map((row) => [row, { success: (calls[row]?.success ?? []).map((call) => ({ ...call, events: [...call.events, ...(call.readsNoGraph === true ? [] : addedTo(row)).map((action) => durable(action))] })) }]),
  );
}

/** Of those calls, the rows that are written only where a type is hidden and have to be stored before the answer. */
export const waitedOnWhereHidden = (group: readonly string[], calls: Calls) =>
  waitedOn(group, calls).filter(({ row, written }) => addedTo(row).some((action) => written === `${action} success`));
