import { COMMAND_RULES, ROUTE_RULES, type AuditRule } from '../../../services/api/src/audit/route-rules.js';
import { declares } from '@neburyx/test-register';

/**
 * A row of the rule table, a route or a host command, is marked when its action must not take effect unless its event is stored: every row with an
 * event written in the change's transaction, and every row listed in {@link DURABLE_CHANGES}. Each of those events of a marked row has a case in this
 * suite, in which the database refuses it, or a named test that does so; so has each scheduled job marked in {@link JOBS}.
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
  'POST /v1/admin/ai-data/connection-test': ['ai.connection.test_attempted'],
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

/** The routes the route cases of this suite run, each with the events its case has the database refuse, one at a time. */
export const ROUTE_CASES = {
  'GET /v1/auth/oidc/callback': ['auth.signin'],
  'DELETE /v1/investigations/:id': ['investigation.delete'],
  'PUT /v1/admin/settings/:key': ['admin.settings.update'],
  'POST /v1/admin/ai-data/connection-test': ['ai.connection.test_attempted'],
  'PUT /v1/admin/policies/limits': ['admin.limits.update'],
  'PUT /v1/investigations/:id': ['graph.read_refs'],
  'PUT /v1/investigations/:id/draft': ['graph.read_refs'],
  'POST /v1/investigations/:id/status': ['investigation.close', 'investigation.archive', 'investigation.reopen'],
  'POST /v1/investigations/:id/restore': ['investigation.restore'],
  'POST /v1/investigations/:id/views/:viewId/restore': ['investigation.view.restore'],
  'POST /v1/investigations/:id/exports': ['export.create'],
  'GET /v1/exports/:id/download': ['export.download'],
  'POST /v1/investigations/:id/evidence-packs': ['evidence.pack.create'],
  'POST /v1/investigations/:id/checked-lists': ['checked-list.save'],
  'POST /v1/investigations': ['entity.load'],
  'POST /v1/sources/:id/test': ['source.capabilities'],
  'POST /v1/lookup/send': ['lookup.send'],
  'POST /v1/agent/investigations/:id/runs': ['agent.run.started'],
  'POST /v1/agent/investigations/:id/runs/:runId/continuation': ['agent.run.decision'],
  'POST /v1/investigations/:id/draft/ai-notes': ['ai.case-summary.copy_attempted'],
  'POST /v1/assistant/turns': ['assistant.turn.closed'],
} as const satisfies Readonly<Record<string, readonly string[]>>;

/** The host commands the command cases of this suite run, each with the events its case has the database refuse. */
export const COMMAND_CASES = {
  grant: ['admin.grants.update'],
  revoke: ['admin.grants.update'],
  'test-source': ['source.capabilities'],
  'test-source --write-probe': ['source.write_probe'],
} as const satisfies Readonly<Record<string, readonly string[]>>;

export interface NamedTest {
  readonly file: string;
  readonly title: string;
  /** Text of the file that must stay in it: the row of a table-driven test that refuses this event. */
  readonly holds?: string;
}

const identity = (file: string, title: string, holds?: string): NamedTest => ({ file: `services/api/src/identity/${file}.integration.test.ts`, title, ...(holds === undefined ? {} : { holds }) });
const auditExport = (title: string): NamedTest => ({ file: 'services/api/src/audit/admin-export.integration.test.ts', title });
const recoveryLink = identity('recovery-link', 'changes nothing and prints no link for a new %s when its event cannot be written', "it.each(['password', 'authenticator'])('changes nothing and prints no link for a new %s");
const disabledNothing = (row: string) => identity('account-commands', 'changes nothing of %s', row);
const linksKept = identity('admin-recovery', 'stay, with the role and status, when they are %s and the event cannot be stored', "it.each(ways)('stay, with the role and status, when they are %s");

/** The events that need no case here, by row and event: a test of their own has the database refuse that event. */
const NAMED: Readonly<Record<string, Readonly<Record<string, readonly NamedTest[]>>>> = {
  'PUT /v1/admin/settings/:key': { 'assistant.thread.removed': [identity('admin-settings', 'saves and removes nothing when the event %s cannot be written', "it.each(['admin.settings.update', 'assistant.thread.removed'])")] },
  'POST /v1/admin/audit/exports': {
    'audit.export.create': [auditExport('keeps no ready export when the database refuses its event')],
  },
  'GET /v1/exports/:id/download': {
    'audit.export.download': [auditExport('sends no byte of a download when the database refuses its event')],
  },
  'GET /v1/auth/oidc/callback': {
    'user.role.changed': [identity('sso-sign-in', 'leaves everything as it was when %s cannot be stored', "WHEN (NEW.action = 'user.role.changed')")],
  },
  'POST /v1/auth/local/mfa': {
    'auth.signin': [identity('local-sign-in', 'leaves no session and no cookie when its event cannot be written')],
    'auth.break_glass.signin': [identity('break-glass', 'leaves no session when its event cannot be stored')],
  },
  'POST /v1/auth/local/links/redeem': {
    'user.invite.redeem': [identity('redeem', 'stores nothing when the event cannot be written, and the link stays usable')],
    'user.password_reset.redeem': [identity('recovery', 'changes nothing and keeps the link and the code when its event cannot be written')],
    'user.authenticator_reset.redeem': [identity('recovery', 'is a dead link when expired or the account is disabled, succeeds once of two, and stays when its event cannot be written')],
  },
  'POST /v1/me/password': { 'user.password.change': [identity('password-change', 'changes nothing, and uses no code, where the change %s')] },
  'admin invite': { 'user.invite': [identity('invite', 'leaves no invite and prints no link when the audit event cannot be written')] },
  'type-rules record': { 'source.type_rules.record': [identity('type-rules', 'records nothing and exits 1 while the database refuses the event, and records once it takes it')] },
  'admin recovery-link': { 'user.password_reset': [recoveryLink], 'user.authenticator_reset': [recoveryLink] },
  'admin disable': {
    'user.disable': [identity('account-service', 'leaves the account active when its event cannot be written'), disabledNothing("refusing the event of the account', true, 'user.disable'")],
    'user.invite.revoke': [disabledNothing("['the invite alone', false, 'user.invite.revoke']")],
    'user.recovery_link.revoke': [identity('admin-recovery', 'are revoked when the host disables them, and stay when that event cannot be stored')],
  },
  'admin enable': { 'user.enable': [identity('account-service', 'leaves the account disabled when its event cannot be written')] },
  'admin break-glass': {
    'user.break_glass.create': [identity('break-glass', 'saves nothing when its event cannot be stored')],
    'user.break_glass.replace': [identity('break-glass', 'leaves the sessions and a sign-in in progress usable when it cannot be recorded')],
    'user.break_glass.unlock': [identity('break-glass', 'leaves the limit when its event cannot be stored')],
  },
  'PUT /v1/admin/users/:id/grants': { 'admin.grants.update': [identity('person-grants', 'gives nothing and changes nothing when the event cannot be stored')] },
  'PUT /v1/admin/users/:id/role': { 'user.role.changed': [identity('admin-roles', 'changes nothing and ends no session when the event cannot be stored')], 'user.invite.revoke': [identity('admin-status', 'keeps the role and the invites when %s cannot be stored on a demotion', "it.each(['user.role.changed', 'user.invite.revoke'])('keeps the role and the invites when %s")], 'user.recovery_link.revoke': [linksKept] },
  'POST /v1/admin/users/:id/disable': { 'user.disable': [identity('admin-status', 'changes nothing and ends no session when %s cannot be stored', "it.each(['user.disable', 'user.invite.revoke'])('changes nothing and ends no session when %s")], 'user.invite.revoke': [identity('admin-status', 'changes nothing and ends no session when %s cannot be stored', "it.each(['user.disable', 'user.invite.revoke'])('changes nothing and ends no session when %s")], 'user.recovery_link.revoke': [linksKept] },
  'POST /v1/admin/users/:id/reset-password': { 'user.password_reset': [identity('admin-recovery', 'makes no link, keeps the earlier one and every session when %s cannot be stored', "it.each(['user.password_reset', 'user.authenticator_reset'])('makes no link, keeps the earlier one and every session when %s")] },
  'POST /v1/admin/users/:id/reset-mfa': { 'user.authenticator_reset': [identity('admin-recovery', 'makes no link, keeps the earlier one and every session when %s cannot be stored', "it.each(['user.password_reset', 'user.authenticator_reset'])('makes no link, keeps the earlier one and every session when %s")] },
  'POST /v1/admin/users/:id/enable': { 'user.enable': [identity('admin-status', 'leaves the account disabled when the event cannot be stored')] },
  'POST /v1/admin/users/:id/transfer-investigations': { 'user.investigations.transfer': [identity('admin-transfer', 'moves nothing when %s cannot be stored', "it.each([\n    ['the event of the accounts'")], 'investigation.transfer': [identity('admin-transfer', 'moves nothing when %s cannot be stored', "it.each([\n    ['the event of the accounts'")] },
  'DELETE /v1/admin/invites/:id': { 'user.invite.revoke': [identity('user-invites', 'keeps an invite open when its revocation cannot be written')] },
  'POST /v1/admin/teams': { 'team.create': [identity('admin-teams', 'changes nothing when %s cannot be stored', "it.each(['team.create', 'team.rename', 'team.delete'])('changes nothing when %s")] },
  'PUT /v1/admin/teams/:id': { 'team.rename': [identity('admin-teams', 'changes nothing when %s cannot be stored', "it.each(['team.create', 'team.rename', 'team.delete'])('changes nothing when %s")] },
  'DELETE /v1/admin/teams/:id': { 'team.delete': [identity('admin-teams', 'changes nothing when %s cannot be stored', "it.each(['team.create', 'team.rename', 'team.delete'])('changes nothing when %s")] },
  'POST /v1/admin/teams/:id/members': { 'team.member.add': [identity('admin-teams', 'changes no member when %s cannot be stored', "it.each(['team.member.add', 'team.member.remove'])('changes no member when %s")] },
  'DELETE /v1/admin/teams/:id/members/:userId': { 'team.member.remove': [identity('admin-teams', 'changes no member when %s cannot be stored', "it.each(['team.member.add', 'team.member.remove'])('changes no member when %s")] },
  'POST /v1/admin/users': { 'user.invite': [identity('user-invites', 'stores nothing and gives no link when its event cannot be written')] },
  'source rebind': { 'source.rebind': [{ file: 'services/api/src/source-rebind/rebind.integration.test.ts', title: 'changes no investigation and exits 1 when the event cannot be written' }] },
};

/** For a write of the console, and the test of a source: the test of a request that is stale or used up, or why the write has no such request. */
export const STALE: Readonly<Record<string, NamedTest | { readonly none: string }>> = {
  'POST /v1/admin/audit/exports': { file: 'services/api/src/audit/admin-export.test.ts', title: 'refuses the same key with another request' },
  'POST /v1/admin/ai-data/connection-test': { none: 'it stores nothing, so there is nothing for a request to be behind' },
  'PUT /v1/admin/settings/:key': identity('admin-settings', 'keeps one of two changes of the same version'),
  'PUT /v1/admin/policies/limits': identity('source-limits', 'stores one of two saves made at once from the same version, the first ones too'),
  'PUT /v1/admin/users/:id/grants': identity('person-grants', 'refuses a save at an older version, also of another source, and lets one of two saves at once through'),
  'POST /v1/admin/users': identity('user-invites', 'is refused for a name in use or already invited, and for a bad field, storing nothing'),
  'DELETE /v1/admin/invites/:id': identity('user-invites', 'ends the link with one event, and leaves a used, expired or unknown one as it is'),
  'PUT /v1/admin/users/:id/role': identity('admin-roles', 'refuses a change made against an older version, raised also by a change that did not come from here'),
  'POST /v1/admin/users/:id/disable': identity('admin-status', 'refuses to %s for anyone but an Administrator, an account this mode does not list, an older version and a body it does not take'),
  'POST /v1/admin/users/:id/enable': identity('admin-status', 'refuses to %s for anyone but an Administrator, an account this mode does not list, an older version and a body it does not take'),
  'POST /v1/admin/users/:id/reset-password': identity('admin-recovery', 'leaves exactly one link open after two issues at the same moment'),
  'POST /v1/admin/users/:id/reset-mfa': identity('admin-recovery', 'leaves exactly one link open after two issues at the same moment'),
  'POST /v1/admin/users/:id/transfer-investigations': identity('admin-transfer', 'changes and records nothing, whatever the reason'),
  'POST /v1/admin/teams': identity('admin-teams', 'refuses a name already used, a version behind, an unknown team and a malformed request, changing nothing'),
  'PUT /v1/admin/teams/:id': identity('admin-teams', 'refuses a name already used, a version behind, an unknown team and a malformed request, changing nothing'),
  'DELETE /v1/admin/teams/:id': identity('admin-teams', 'refuses a name already used, a version behind, an unknown team and a malformed request, changing nothing'),
  'POST /v1/admin/teams/:id/members': identity('admin-teams', 'refuses a version behind, an unknown team, a malformed request and anyone who may not, changing nothing'),
  'DELETE /v1/admin/teams/:id/members/:userId': identity('admin-teams', 'refuses a version behind, an unknown team, a malformed request and anyone who may not, changing nothing'),
  'POST /v1/sources/:id/test': { none: 'it tests the source as it is when asked, and takes nothing an earlier answer gave' },
};

/** What is wrong with that column against the writes that have to have it, one sentence each. */
export function staleProblems(writes: readonly string[], stale: typeof STALE, rows: Readonly<Record<string, unknown>>): string[] {
  return [
    ...writes.filter((write) => !(write in stale)).map((write) => `${write} names no test of a stale or used-up request, nor why it has none`),
    ...Object.keys(stale)
      .filter((row) => !writes.includes(row))
      .map((row) => `${row} is listed as a write and is none`),
    ...writes.filter((write) => !(write in rows)).map((write) => `${write} has no case or named test of a refused record`),
    ...Object.entries(stale).flatMap(([row, entry]) => ('none' in entry && entry.none === '' ? [`${row} gives no reason`] : [])),
  ];
}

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
  'remove-kept-assistant-chats': {
    events: ['assistant.thread.removed'],
    named: { file: 'services/api/src/migrate/thread-tables.integration.test.ts', title: 'removes nothing when the event of the removal cannot be stored' },
  },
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
  readonly cases: Readonly<Record<string, readonly string[]>>;
  readonly named: Readonly<Record<string, Readonly<Record<string, readonly NamedTest[]>>>>;
  readonly jobs: Readonly<Record<string, Job>>;
}

export const HELD: Held = { rows: RULE_ROWS, changes: DURABLE_CHANGES, reads: DURABLE_READS, cases: { ...ROUTE_CASES, ...COMMAND_CASES }, named: NAMED, jobs: JOBS };

/** What is wrong with the lists beside the rule table, one sentence each, naming the row. */
export function markedProblems({ rows, changes, reads, cases, named, jobs }: Held): string[] {
  const found: string[] = [];
  const marked = markedRows(rows, changes).filter((row) => row !== RUNS_THE_JOBS);
  const stopped = (row: string): readonly string[] => [...new Set([...(rows[row] === undefined ? [] : eventsOn(rows[row], 'privileged')), ...(changes[row] ?? [])])];
  const proved = (row: string): readonly string[] => [...(cases[row] ?? []), ...Object.entries(named[row] ?? {}).flatMap(([event, tests]) => (tests.length === 0 ? [] : [event]))];
  for (const row of marked) {
    for (const event of stopped(row)) if (!proved(row).includes(event)) found.push(`${row} writes ${event} with no case and no named test that has it refused`);
    for (const event of proved(row)) if (!stopped(row).includes(event)) found.push(`${row} has a case or a named test for ${event}, which is not an event that has to stop it`);
  }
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
  for (const row of new Set([...Object.keys(cases), ...Object.keys(named)])) if (!marked.includes(row)) found.push(`${row} has a case or a named test and is not marked`);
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
    ...Object.entries(named).flatMap(([row, events]) => Object.entries(events).flatMap(([event, tests]) => tests.map((test) => ({ name: `${row}, ${event}`, ...test })))),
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
  return source !== undefined && declares(source, test.title) && (test.holds === undefined || source.includes(test.holds));
}
