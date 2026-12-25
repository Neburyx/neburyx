import { COMMAND_RULES, ROUTE_RULES, type AuditRule } from '../../../services/api/src/audit/route-rules.js';
import { declares } from '@neburyx/test-register';

/**
 * A row of the rule table, a route or a host command, is marked when its action must not take effect unless its event is stored: every row with an
 * event written in the change's transaction, and every row listed in {@link DURABLE_CHANGES}. Each marked row has a case in this suite, in which the
 * database refuses the event, or a named test that does so; so has each scheduled job marked in {@link JOBS}. Two rows are an exception to that, stated at their entry in {@link NAMED}.
 */
const RULE_ROWS: Readonly<Record<string, AuditRule>> = { ...ROUTE_RULES, ...COMMAND_RULES };

/** Rows that write their event on its own, outside a change's transaction, and that change what is stored or send something out: the events that have to be stored first. */
const DURABLE_CHANGES: Readonly<Record<string, readonly string[]>> = {
  'POST /v1/investigations': ['entity.load'],
  'PUT /v1/investigations/:id': ['graph.read_refs'],
  'PUT /v1/investigations/:id/draft': ['graph.read_refs'],
  'POST /v1/sources/:id/test': ['source.capabilities'],
  'POST /v1/lookup/send': ['lookup.send'],
  'POST /v1/agent/investigations/:id/runs': ['agent.run.started'],
  'POST /v1/agent/investigations/:id/runs/:runId/continuation': ['agent.run.decision'],
  'POST /v1/investigations/:id/draft/ai-notes': ['ai.case-summary.copy_attempted'],
  'POST /v1/assistant/turns': ['assistant.turn.closed'],
  'test-source': ['source.capabilities'],
  'test-source --write-probe': ['source.write_probe'],
};

/** The reads that call the model service before their event: the cases of this suite hold that a refused one gives and keeps nothing the model said. */
export const MODEL_CALL_READS = ['POST /v1/ask', 'POST /v1/summary'] as const;

/**
 * The other rows that write an event on its own, a `GET` aside, which is a read by its method: they read and answer, and leave nothing a person keeps.
 * A call to the model service does not make a row a change: the event of a question or a summary says what came of the call, so it is written after
 * the call, and refusing it holds the answer back but cannot undo the call.
 */
const DURABLE_READS: readonly string[] = [
  'POST /v1/templates/:id/run',
  'POST /v1/entities/lookup',
  'POST /v1/search/entities',
  'POST /v1/search/entities/more',
  'POST /v1/graph/expand',
  'POST /v1/graph/preview-expansion',
  'POST /v1/graph/derived-neighbors',
  'POST /v1/graph/coverage',
  'POST /v1/graph/paths',
  'POST /v1/graph/read-refs',
  'POST /v1/lookup/prepare',
  'POST /v1/patterns/run',
  'POST /v1/patterns/:id/run',
  'POST /v1/ask',
  'POST /v1/ask/continue',
  'POST /v1/summary',
];

/** The routes the route cases of this suite run. */
export const ROUTE_CASES = [
  'GET /v1/auth/oidc/callback',
  'DELETE /v1/investigations/:id',
  'POST /v1/investigations/:id/status',
  'POST /v1/investigations/:id/restore',
  'POST /v1/investigations/:id/views/:viewId/restore',
  'POST /v1/investigations/:id/exports',
  'GET /v1/exports/:id/download',
  'POST /v1/investigations/:id/evidence-packs',
  'POST /v1/investigations/:id/checked-lists',
  'POST /v1/investigations',
  'POST /v1/sources/:id/test',
  'POST /v1/lookup/send',
  'POST /v1/agent/investigations/:id/runs',
  'POST /v1/agent/investigations/:id/runs/:runId/continuation',
  'POST /v1/investigations/:id/draft/ai-notes',
  'POST /v1/assistant/turns',
] as const;

/** The host commands the command cases of this suite run. */
export const COMMAND_CASES = ['grant', 'revoke', 'test-source', 'test-source --write-probe'] as const;

export interface NamedTest {
  readonly file: string;
  readonly title: string;
}

const identity = (file: string, title: string): NamedTest => ({ file: `services/api/src/identity/${file}.integration.test.ts`, title });
const LOCAL_SIGN_IN = identity('local-sign-in', 'leaves no session and no cookie when its event cannot be written');
const BREAK_GLASS_SIGN_IN = identity('break-glass', 'leaves no session when its event cannot be stored');

/** Rows that need no case here: a test of their own has the database refuse the event. */
const NAMED: Readonly<Record<string, readonly NamedTest[]>> = {
  'POST /v1/auth/local/mfa': [LOCAL_SIGN_IN, BREAK_GLASS_SIGN_IN],
  'POST /v1/auth/local/links/redeem': [
    identity('redeem', 'stores nothing when the event cannot be written, and the link stays usable'),
    identity('recovery', 'changes nothing and keeps the link and the code when its event cannot be written'),
  ],
  'POST /v1/me/password': [identity('password-change', 'changes nothing, and uses no code, where the change %s')],
  'admin invite': [identity('invite', 'leaves no invite and prints no link when the audit event cannot be written')],
  'admin recovery-link': [identity('recovery-link', 'changes nothing and prints no link when its event cannot be written')],
  'admin disable': [identity('account-service', 'leaves the account active when its event cannot be written'), identity('account-commands', 'changes nothing of %s')],
  'admin enable': [identity('account-service', 'leaves the account disabled when its event cannot be written')],
  'admin break-glass': [identity('break-glass', 'saves nothing when its event cannot be stored'), identity('break-glass', 'leaves the limit when its event cannot be stored')],
  'source rebind': [{ file: 'services/api/src/source-rebind/rebind.integration.test.ts', title: 'changes no investigation and exits 1 when the event cannot be written' }],
  // The two named tests in which the writer refuses and not the database. The reads of a rename and of a save have an event only for a person something is hidden from, and the application as it starts
  // hides no type from anyone, so no case can reach them over the built application (nor the same read of a view restore). Once a type can be hidden, these routes get their cases here.
  'PUT /v1/investigations/:id': [{ file: 'services/api/src/investigations/hidden-types-reopen.test.ts', title: 'sends nothing and writes nothing when a read cannot be recorded' }],
  'PUT /v1/investigations/:id/draft': [{ file: 'services/api/src/investigations/restricted-save.test.ts', title: 'is refused with AUDIT_UNAVAILABLE, and stores nothing, where the event of its read cannot be stored' }],
};

export interface Job {
  /** The events that have to be stored before the job's change takes effect; none for a job whose work needs no record. */
  readonly events: readonly string[];
  /** A test of its own that has the database refuse the event; without one, a case of this suite runs the job. */
  readonly named?: NamedTest;
}

/** Every scheduled job the application registers. */
export const JOBS: Readonly<Record<string, Job>> = {
  'purge-deleted-investigations': { events: ['investigation.purge'] },
  'remove-purged-files': { events: [] },
  'purge-deleted-patterns': { events: ['pattern.purge'] },
  'expire-exports': { events: [] },
  'audit-partitions': { events: [] },
  'purge-pattern-history': {
    events: ['audit.pattern_events.purge'],
    named: { file: 'services/api/src/patterns/pattern-events-table.integration.test.ts', title: 'removes nothing when its event cannot be written' },
  },
  'audit-seals': { events: [] },
  'audit-retention': {
    events: ['audit.partition.drop'],
    named: { file: 'services/api/src/audit/retention-drop.integration.test.ts', title: 'when the event that records its drop cannot be written' },
  },
  'delete-dead-sessions': { events: [] },
  'purge-expired-evidence-packs': {
    events: ['evidence.pack.purge'],
    named: {
      file: 'services/api/src/migrate/evidence-purge.integration.test.ts',
      title: 'loads the period from the mapping file, runs the real task once without an override, recovers the same job after the audit store comes back, and keeps the newer pack',
    },
  },
};

/** The commands whose row lists the events of the scheduled removals, which the job list answers for. */
const RUNS_THE_JOBS = 'api';

const eventsOn = (rule: AuditRule, path: 'durable' | 'privileged'): readonly string[] => ('events' in rule ? rule.events.filter((event) => event.path === path).map((event) => event.name) : []);

/** The marked rows: a change's own transaction, or a listed change that writes its event on its own. */
export function markedRows(rows: Readonly<Record<string, AuditRule>>, changes: Readonly<Record<string, readonly string[]>>): readonly string[] {
  return Object.entries(rows)
    .filter(([row, rule]) => eventsOn(rule, 'privileged').length > 0 || row in changes)
    .map(([row]) => row);
}

export interface Held {
  readonly rows: Readonly<Record<string, AuditRule>>;
  readonly changes: Readonly<Record<string, readonly string[]>>;
  readonly reads: readonly string[];
  readonly cases: readonly string[];
  readonly named: Readonly<Record<string, readonly NamedTest[]>>;
  readonly jobs: Readonly<Record<string, Job>>;
}

export const HELD: Held = { rows: RULE_ROWS, changes: DURABLE_CHANGES, reads: DURABLE_READS, cases: [...ROUTE_CASES, ...COMMAND_CASES], named: NAMED, jobs: JOBS };

/** What is wrong with the lists beside the rule table, one sentence each, naming the row. */
export function markedProblems({ rows, changes, reads, cases, named, jobs }: Held): string[] {
  const found: string[] = [];
  const marked = markedRows(rows, changes).filter((row) => row !== RUNS_THE_JOBS);
  for (const row of marked) if (!cases.includes(row) && (named[row] ?? []).length === 0) found.push(`${row} changes what is stored and has no case and no named test`);
  for (const [row, rule] of Object.entries(rows)) {
    if (row.startsWith('GET ') || eventsOn(rule, 'durable').length === 0 || eventsOn(rule, 'privileged').length > 0) continue;
    if (row in changes && reads.includes(row)) found.push(`${row} is listed as a change and as a read`);
    else if (!(row in changes) && !reads.includes(row)) found.push(`${row} is listed neither as a change nor as a read`);
  }
  for (const row of [...Object.keys(changes), ...reads]) if (!(row in rows)) found.push(`${row} is listed and is not a row of the table`);
  for (const [row, events] of Object.entries(changes)) {
    const rule = rows[row];
    if (rule === undefined) continue;
    for (const event of events) if (!eventsOn(rule, 'durable').includes(event)) found.push(`${row} names an event its row does not have: ${event}`);
  }
  for (const row of [...cases, ...Object.keys(named)]) if (!marked.includes(row)) found.push(`${row} has a case or a named test and is not marked`);
  const removals = rows[RUNS_THE_JOBS];
  if (removals !== undefined) {
    const jobEvents = Object.values(jobs).flatMap((job) => job.events);
    for (const event of eventsOn(removals, 'privileged')) if (!jobEvents.includes(event)) found.push(`no listed job writes ${event}`);
  }
  return found;
}

/** The tests named for rows and jobs, with what each is named for. */
export function namedTests({ named, jobs }: Held): readonly (NamedTest & { readonly name: string })[] {
  return [
    ...Object.entries(named).flatMap(([name, tests]) => tests.map((test) => ({ name, ...test }))),
    ...Object.entries(jobs).flatMap(([name, job]) => (job.named === undefined ? [] : [{ name, ...job.named }])),
  ];
}

/** What is wrong with the jobs the application registers against the list, one sentence each. */
export function jobProblems(registered: readonly string[], jobs: Readonly<Record<string, Job>>): string[] {
  return [
    ...registered.filter((name) => !(name in jobs)).map((name) => `the job ${name} is registered and not listed`),
    ...Object.keys(jobs)
      .filter((name) => !registered.includes(name))
      .map((name) => `the job ${name} is listed and no longer registered`),
  ];
}

/** Whether the file declares the named test where it runs. */
export function declaresNamed(test: NamedTest, read: (file: string) => string | undefined): boolean {
  const source = read(test.file);
  return source !== undefined && declares(source, test.title);
}
