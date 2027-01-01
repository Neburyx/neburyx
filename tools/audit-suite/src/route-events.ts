import type { AuditRule } from '../../../services/api/src/audit/route-rules.js';

/** One row a call has to add to the trail, and the path it takes there. */
export interface Expected {
  readonly action: string;
  readonly result: 'success' | 'refused' | 'denied' | 'partial' | 'failed';
  readonly path: 'durable' | 'privileged' | 'queued';
}

/** What the calls of one row expect: each call that succeeds, and each that is refused. */
export interface RowExpectations {
  readonly success: readonly CallExpectations[];
  readonly refusal?: readonly CallExpectations[];
}

interface CallExpectations {
  readonly events: readonly Expected[];
  readonly later?: readonly Expected[];
}

const allOf = (call: CallExpectations): readonly Expected[] => [...call.events, ...(call.later ?? [])];

/**
 * Events written only for a person something is hidden from, for whom stored elements are read again. The calls of a route are made of a person from whom nothing is hidden; the successful ones of
 * these rows are made again where a type is hidden, with these events added.
 */
export const HIDDEN_ONLY: Readonly<Record<string, readonly string[]>> = {
  'GET /v1/investigations/:id': ['graph.read_refs durable'],
  'GET /v1/investigations/:id/oversight': ['graph.read_refs durable'],
  'PUT /v1/investigations/:id': ['graph.read_refs durable'],
  'POST /v1/investigations/:id/status': ['graph.read_refs durable'],
  'PUT /v1/investigations/:id/draft': ['graph.read_refs durable'],
  'POST /v1/investigations/:id/restore': ['graph.read_refs durable'],
  'POST /v1/investigations/:id/views/:viewId/restore': ['graph.read_refs durable'],
  'GET /v1/assistant/investigations/:id/thread': ['graph.read_refs durable'],
  'GET /v1/exports/:id': ['graph.read_refs durable'],
  'GET /v1/exports/:id/download': ['graph.read_refs durable'],
  'GET /v1/evidence-packs/:id': ['graph.read_refs durable'],
  'GET /v1/evidence-packs/:id/download': ['graph.read_refs durable'],
};

/** What a read by references writes of its own, for which the `graph.read_refs` of its row stands. */
const BY_REFERENCE = ['entity.load', 'edge.load', 'edge.aggregate_summary', 'edge.aggregate_sample', 'edge.derived_support', 'entity.degree_preview'];

/** The routes that run one named read: their events are the ones a row that runs asked reads may write without naming them. */
const NAMED_READ_ROUTES = [
  'GET /v1/entities/:sourceId/:entityType/:stableId',
  'GET /v1/edges/:ref',
  'POST /v1/search/entities',
  'POST /v1/graph/expand',
  'POST /v1/graph/preview-expansion',
  'POST /v1/graph/derived-neighbors',
  'POST /v1/graph/paths',
  'POST /v1/graph/coverage',
  'POST /v1/templates/:id/run',
  'POST /v1/patterns/run',
];

const namesOf = (rule: AuditRule | undefined): readonly string[] => (rule !== undefined && 'events' in rule ? rule.events.map((event) => event.name) : []);

/**
 * An event the table says stands without being named, judged among the events of its own call: the first read of a source writes the index read's event beside that read, a row that reads by
 * references names `graph.read_refs` alone for what the same read writes, a row that runs asked reads does not name theirs again, and a person who asks a route of a source for values without
 * the mask has `sensitive.access` written first.
 */
function unnamed(event: Expected, call: readonly Expected[], rule: AuditRule, rules: Readonly<Record<string, AuditRule>>): boolean {
  const named = namesOf(rule);
  if (event.path !== 'durable' || named.length === 0) return false;
  // a replay reads no source, whichever row lists it
  const askedRead = (action: string): boolean => action !== 'request.replay' && NAMED_READ_ROUTES.some((route) => namesOf(rules[route]).includes(action));
  if (event.action === 'source.schema_indexes') return call.some((other) => other.path === 'durable' && (other.action === 'graph.read_refs' || BY_REFERENCE.includes(other.action) || askedRead(other.action)));
  if (event.action === 'sensitive.access') return rule.releases === 'source';
  if (BY_REFERENCE.includes(event.action) && named.includes('graph.read_refs') && call.some((other) => other.action === 'graph.read_refs')) return true;
  return rule.runsAskedReads === true && askedRead(event.action);
}

const says = (event: Expected, call: readonly Expected[], rule: AuditRule, rules: Readonly<Record<string, AuditRule>>): boolean =>
  ('events' in rule && rule.events.some((listed) => listed.name === event.action && listed.path === event.path)) || unnamed(event, call, rule, rules);

/** The rows whose requests only change a run that goes on: what the run writes after them is held to the row that starts runs. */
const FOLLOWS: Readonly<Record<string, string>> = {
  'POST /v1/agent/investigations/:id/runs/:runId/cancel': 'POST /v1/agent/investigations/:id/runs',
  'POST /v1/agent/investigations/:id/runs/:runId/continuation': 'POST /v1/agent/investigations/:id/runs',
};

/** What only the start of a run writes, which a request that follows it does not. */
const STARTS_ONLY = ['agent.run.started', 'request.replay'];

/** Events of a row that no call here reaches, with the test that proves each. */
export const PROVED_BY_A_UNIT_TEST = {
  // a heavy stop in a turn waits for a decision, so no turn here offers a continue
  'POST /v1/assistant/turns': {
    events: ['assistant.continue durable'],
    test: { file: 'ee/ask/src/assistant/turn-ask.test.ts', title: 'reads one bounded first page, with no router call, and answers the cited result; the token works again until it expires' },
  },
} as const;

/**
 * Where the calls of a group and the rule table disagree: a row with no call that succeeds, a call with no row, a success
 * that expects, with any result, another event or another path than its row says, an event of the row that no success expects and that is not one no call reaches, and an event said to be reached by no call that the row does not list or a success expects. What a refused call records as done is judged as a success is;
 * its refusal events are not compared, because the table lists none.
 */
export function eventProblems(rows: readonly string[], calls: Readonly<Record<string, RowExpectations>>, rules: Readonly<Record<string, AuditRule>>, unreached: Readonly<Record<string, readonly string[]>> = {}): readonly string[] {
  const uncalled = rows.filter((row) => (calls[row]?.success.length ?? 0) === 0).map((row) => `${row}: no call`);
  const unknown = Object.keys(calls)
    .filter((row) => !rows.includes(row))
    .map((row) => `${row}: a call with no row`);
  const differing = rows.flatMap((row) => {
    const rule = rules[row];
    const found = calls[row];
    if (rule === undefined || found === undefined) return [];
    const listed = 'events' in rule ? rule.events.map((event) => `${event.name} ${event.path}`) : [];
    const expected = found.success.flatMap(allOf);
    const follows = rules[FOLLOWS[row] ?? ''];
    const done = [...found.success.map((call) => ({ call, events: allOf(call) })), ...(found.refusal ?? []).map((call) => ({ call, events: allOf(call).filter((event) => event.result === 'success') }))];
    const unsaid = done.flatMap(({ call, events }) =>
      events.filter((event) => !says(event, allOf(call), rule, rules) && !(follows !== undefined && !STARTS_ONLY.includes(event.action) && says(event, allOf(call), follows, rules))),
    );
    const reached = expected.map((event) => `${event.action} ${event.path}`);
    const beyond = unreached[row] ?? [];
    return [
      ...unsaid.map((event) => `${row}: expects ${event.action} ${event.path}, which the table does not say`),
      ...listed.filter((event) => !reached.includes(event) && !beyond.includes(event)).map((event) => `${row}: no call expects ${event}`),
      ...beyond.filter((event) => !listed.includes(event) || reached.includes(event)).map((event) => `${row}: ${event} is said to be reached by no call, and is not so`),
    ];
  });
  return [...uncalled, ...unknown, ...differing];
}

/** The words that end a paragraph of the guide which lists the actions of the refusals it says are queued, outside the table. */
const LISTED_OUTSIDE = 'are listed here and not in the table above';

/**
 * The events `docs/audit-events.md` says, each action with a result, or `any`, and the path it takes: the rows of its events table, and a queued `denied` for each action a paragraph names among the
 * refusals it keeps outside the table.
 */
export function documentedEvents(guide: string): readonly { readonly action: string; readonly result: string; readonly path: string }[] {
  const table = [...guide.matchAll(/^\| `([a-z0-9_.-]+)` \| (success|denied|refused|failed|partial|any) \| (durable|privileged|queued) \|/gmu)].flatMap(([, action, result, path]) =>
    action === undefined || result === undefined || path === undefined ? [] : [{ action, result, path }],
  );
  const listed = guide
    .split('\n')
    .filter((paragraph) => paragraph.includes(LISTED_OUTSIDE))
    .flatMap((paragraph) => [...paragraph.matchAll(/`([a-z0-9_-]+(?:\.[a-z0-9_-]+)+)`/gu)].flatMap(([, action]) => (action === undefined ? [] : [{ action, result: 'denied', path: 'queued' }])));
  return [...table, ...listed];
}

/** What the AI route gate, the opening of an investigation and a request for unmasked values record a refusal under, on the routes that have them. */
const AI_REFUSED = 'ai.route_refused';
const OPENED = 'investigation.open';
const UNMASKED = 'sensitive.access';

const under = (action: string, rows: readonly string[]) => Object.fromEntries(rows.map((row) => [row, [action]]));

/** The actions a refusal of a row is recorded under beside the actions of its events. A request that names nobody, or lacks what the role needs, is `access.denied` on every row. */
const REFUSED_UNDER: Readonly<Record<string, readonly string[]>> = {
  ...under(AI_REFUSED, ['POST /v1/ask', 'POST /v1/ask/continue', 'POST /v1/assistant/turns', 'GET /v1/assistant/investigations/:id/thread', 'GET /v1/assistant/threads', 'POST /v1/assistant/threads/lookup', 'POST /v1/assistant/investigations/:id/thread/clear', 'GET /v1/investigations/:id/screenings/:screeningId', 'POST /v1/investigations/:id/draft/ai-notes']),
  ...under(OPENED, ['PUT /v1/investigations/:id', 'DELETE /v1/investigations/:id', 'POST /v1/investigations/:id/status', 'POST /v1/investigations/:id/restore', 'PUT /v1/investigations/:id/draft', 'GET /v1/investigations/:id/views', 'POST /v1/investigations/:id/views', 'PUT /v1/investigations/:id/views/:viewId', 'POST /v1/investigations/:id/views/:viewId/delete', 'POST /v1/investigations/:id/views/:viewId/restore']),
  ...under(UNMASKED, ['GET /v1/entities/:sourceId/:entityType/:stableId', 'POST /v1/entities/lookup', 'GET /v1/edges/:ref', 'GET /v1/source-links/:ref', 'POST /v1/search/entities', 'POST /v1/search/entities/more', 'POST /v1/graph/expand', 'POST /v1/graph/preview-expansion', 'POST /v1/graph/derived-neighbors', 'POST /v1/graph/coverage', 'POST /v1/graph/paths', 'POST /v1/graph/read-refs', 'POST /v1/lookup/send', 'POST /v1/patterns/run', 'POST /v1/patterns/:id/run']),
  'GET /v1/exports/:id': ['export.download', 'audit.export.download'],
  'POST /v1/summary': ['ai.case-summary.read', AI_REFUSED],
  'GET /v1/investigations/:id/draft/ai-notes': [OPENED, AI_REFUSED],
  'POST /v1/agent/investigations/:id/runs': ['agent.run.refused'],
  'GET /v1/agent/investigations/:id/runs/:runId': ['agent.run.status.read'],
  'POST /v1/agent/investigations/:id/runs/:runId/cancel': ['agent.run.cancel'],
  'GET /v1/agent/investigations/:id/runs/:runId/continuation': ['agent.run.continuation.read'],
  'POST /v1/agent/investigations/:id/runs/:runId/continuation': ['agent.run.decision-refused', 'agent.run.closed'],
  'POST /v1/investigations/:id/checked-lists': ['checked-list.save.refused'],
  'GET /v1/sources/:id/profile': ['source.profile'],
  'POST /v1/sources/:id/test': ['source.test'],
  'GET /v1/templates': ['template.list'],
  'POST /v1/templates/:id/run': ['entity.template_run', UNMASKED],
  'GET /v1/lookup/destinations': ['lookup.destinations'],
  'POST /v1/lookup/prepare': ['lookup.prepare', UNMASKED],
  'POST /v1/patterns/validate': ['pattern.validate'],
  'POST /v1/patterns/preview': ['pattern.preview'],
};

/** The rows that write an event when they do what they are for and whose refusals write none of their own, with the reason. */
const REFUSED_FOR_THE_CALLER_ONLY: Readonly<Record<string, string>> = {
  'GET /v1/admin/audit': 'the permission check refuses the person before any stored event is read',
  'POST /v1/admin/audit/exports': 'the permission check refuses the person before any stored event is read, and the refusal of a repeat under changed access is proved by the tests of the export',
  'GET /v1/admin/sources': 'the permission check refuses the person before any stored list or test result is read',
  'GET /v1/admin/overview': 'the permission check refuses the person before anything is read',
  'GET /v1/admin/teams': 'the permission check refuses the person before any team is read',
  'GET /v1/admin/teams/:id/members': 'the permission check refuses the person before any team is read',
  'POST /v1/admin/teams': 'the permission check refuses the person before any team is read',
  'PUT /v1/admin/teams/:id': 'the permission check refuses the person before any team is read',
  'DELETE /v1/admin/teams/:id': 'the permission check refuses the person before any team is read',
  'POST /v1/admin/teams/:id/members': 'the permission check refuses the person before any team is read',
  'DELETE /v1/admin/teams/:id/members/:userId': 'the permission check refuses the person before any team is read',
  'GET /v1/admin/users': 'the permission check refuses the person before any account is read',
  'GET /v1/admin/invites': 'the permission check refuses the person before any invite is read',
  'DELETE /v1/admin/invites/:id': 'the permission check refuses the person before any invite is touched',
  'GET /v1/admin/users/:id/grants': 'the permission check refuses the person before any grant is read',
  'PUT /v1/admin/users/:id/grants': 'the permission check refuses the person before any grant is changed',
  'PUT /v1/admin/users/:id/role': 'the permission check refuses the person before any account is read',
  'POST /v1/admin/users/:id/disable': 'the permission check refuses the person before any account is read',
  'POST /v1/admin/users/:id/reset-password': 'the permission check refuses the person before any account is read',
  'POST /v1/admin/users/:id/reset-mfa': 'the permission check refuses the person before any account is read',
  'POST /v1/admin/users/:id/enable': 'the permission check refuses the person before any account is read',
  'POST /v1/admin/users/:id/transfer-investigations': 'the permission check refuses the person before any account is read',
  'POST /v1/admin/users': 'the permission check refuses the person before any invite is made',
  'POST /v1/auth/local/links/redeem': 'a link that does not work names no account',
  'POST /v1/auth/logout': 'the only refusal is of a request with no session',
  'POST /v1/me/password': 'a wrong current password is counted towards the lockout, whose own event is written when the account is locked',
  'POST /v1/lookup/deny': 'a token that was not issued names no request to turn down',
  'PUT /v1/admin/settings/:key': 'the permission check refuses the person before the setting is read, and a refused change writes nothing',
  'PUT /v1/admin/policies/limits': 'the permission check refuses the person before a limit is read, and a refused save writes nothing',
  'POST /v1/admin/ai-data/connection-test': 'the permission check refuses the person before a model is called, and a refused repeat calls nothing and writes nothing',
};

const ANY_ROW = 'access.denied';

/**
 * Where the calls of a group, the events table and the rule table disagree on refusals: an expected event with no row of its action, result and path; a refusal under an action that is not one of
 * its row; a row with events of its own and no refusal that writes one, or with no refused call at all, unless a reason is given; and a reason given that is not so.
 */
export function documentProblems(rows: readonly string[], calls: Readonly<Record<string, RowExpectations>>, guide: string, rules: Readonly<Record<string, AuditRule>>, notRefused: Readonly<Record<string, string>> = {}, refusedUnder = REFUSED_UNDER, callerOnly = REFUSED_FOR_THE_CALLER_ONLY): readonly string[] {
  const table = documentedEvents(guide);
  return rows.flatMap((row) => {
    const found = calls[row];
    const refusals = found?.refusal ?? [];
    const unsaid = [...(found?.success ?? []), ...refusals]
      .flatMap(allOf)
      .filter((event) => !table.some((listed) => listed.action === event.action && listed.path === event.path && (listed.result === event.result || listed.result === 'any')))
      .map((event) => `${row}: expects ${event.action} ${event.result} ${event.path}, which the events table does not say`);
    const own = [...namesOf(rules[row]), ...(refusedUnder[row] ?? [])];
    const refused = refusals.flatMap(allOf).filter((event) => event.result !== 'success' && event.action !== ANY_ROW);
    const foreign = refused.filter((event) => !own.includes(event.action)).map((event) => `${row}: refuses with ${event.action}, which is not an action of this route`);
    const missing = refusals.length === 0 && notRefused[row] === undefined ? [`${row}: no call that is refused`] : [];
    const excused = refusals.length > 0 && notRefused[row] !== undefined ? [`${row}: is said to have no refusal, and has a call that is refused`] : [];
    const silent = refusals.length > 0 && own.length > 0 && refused.length === 0 && callerOnly[row] === undefined ? [`${row}: no refusal writes an event of this route`] : [];
    const spoken = refused.length > 0 && callerOnly[row] !== undefined ? [`${row}: is said to refuse the caller only, and a refusal writes an event of its own`] : [];
    return [...new Set(unsaid), ...new Set(foreign), ...missing, ...excused, ...silent, ...spoken];
  });
}
