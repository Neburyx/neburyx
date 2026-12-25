import type { AuditRule } from '../../../services/api/src/audit/route-rules.js';

/** One row a call has to add to the trail, and the path it takes there. */
export interface Expected {
  readonly action: string;
  readonly result: 'success' | 'refused' | 'denied' | 'partial' | 'failed';
  readonly path: 'durable' | 'privileged' | 'queued';
}

/** What the calls of one row expect: each call that succeeds, and each that is refused. */
export interface RowExpectations {
  readonly success: readonly { readonly events: readonly Expected[] }[];
  readonly refusal?: readonly { readonly events: readonly Expected[] }[];
}

/**
 * Where the calls of a group and the rule table disagree: a row with no call that succeeds, a call with no row, a success
 * that expects, with any result, another event or another path than its row says, and an event of the row that no success expects. The calls that are refused are not compared: the table lists no
 * refusal events.
 */
export function eventProblems(rows: readonly string[], calls: Readonly<Record<string, RowExpectations>>, rules: Readonly<Record<string, AuditRule>>): readonly string[] {
  const uncalled = rows.filter((row) => (calls[row]?.success.length ?? 0) === 0).map((row) => `${row}: no call`);
  const unknown = Object.keys(calls)
    .filter((row) => !rows.includes(row))
    .map((row) => `${row}: a call with no row`);
  const differing = rows.flatMap((row) => {
    const rule = rules[row];
    const found = calls[row];
    if (rule === undefined || found === undefined) return [];
    const listed = 'events' in rule ? rule.events.map((event) => `${event.name} ${event.path}`) : [];
    const expected = found.success.flatMap((call) => call.events);
    return [
      ...expected.filter((event) => !listed.includes(`${event.action} ${event.path}`)).map((event) => `${row}: expects ${event.action} ${event.path}, which the table does not say`),
      ...listed.filter((event) => !expected.some((one) => `${one.action} ${one.path}` === event)).map((event) => `${row}: no call expects ${event}`),
    ];
  });
  return [...uncalled, ...unknown, ...differing];
}
