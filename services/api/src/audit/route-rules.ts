import type { PersistedPayload } from './persisted-payloads.js';

interface RuleEvent {
  readonly name: string;
  /** As the path column of docs/audit-events.md says it. */
  readonly path: 'durable' | 'privileged' | 'queued';
}

/**
 * What a route or a host command hands out, and the record it leaves when it does what it is for: the events, why there is none, or the entry of the
 * stored-answer list that decides it. A row with that entry and events writes them for what a parameter adds. The events of refusals are not listed. `note` says when a listed event is not written. `refusesHidden` is set where
 * the route itself sees to the record of a refusal of a source or a type hidden from the person: it writes it, or tells the gate that the request names one. A read by references also writes the gate’s own
 * events (`entity.load`, `edge.load`, the other edge actions and `entity.degree_preview` for its counts), for which its `graph.read_refs` stands. Any first read of a source also writes `source.schema_indexes`,
 * which only the rows of the source test name, and a signed-in person who may see values and asks a route for them without the mask has `sensitive.access` written first, once for each turn of the mask switch: that holds on every route that takes `mask`, a row with `none` or one that releases only `application` included. `runsAskedReads` is set where a question or a plan names the reads that run: each writes the event of the route that runs it by itself, and those are not listed again.
 */
export type AuditRule = { readonly releases: 'source' | 'application' | 'nothing'; readonly note?: string; readonly refusesHidden?: 'source' | 'type'; readonly runsAskedReads?: true; readonly refusalWithoutCredential?: 'unrecorded' } & ({ readonly events: readonly RuleEvent[]; readonly storedAnswer?: PersistedPayload['id'] } | { readonly none: string } | { readonly storedAnswer: PersistedPayload['id'] });

const durable = (...names: string[]): RuleEvent[] => names.map((name) => ({ name, path: 'durable' }));
const privileged = (...names: string[]): RuleEvent[] => names.map((name) => ({ name, path: 'privileged' }));
const queued = (...names: string[]): RuleEvent[] => names.map((name) => ({ name, path: 'queued' }));

const PERSONS_OWN_FACTS = 'the person’s own facts: no source and nobody else’s data';
const PERSONS_OWN_SETTINGS = 'the person’s own settings';
const VIEW_LIST = 'a list of saved views: no source is read';
const PACK_LIST = 'a list of packs by title and case reference: no element of a source; opening a pack is recorded';
const AVAILABILITY = 'which features are available';
const NOTHING_READ = 'it answers from the mapping and the definition: no source is read';

const AGENT_RUN = '/v1/agent/investigations/:id/runs/:runId';
const SOURCE_TEST_READS = durable('source.capabilities', 'source.privileges', 'source.schema_tokens', 'source.schema_indexes', 'source.stable_id_duplicates', 'source.degree_probe');

/** Every registered route. A `HEAD` route follows its `GET` and has no row; the web build's file routes are not API routes and have none either. */
export const ROUTE_RULES: Readonly<Record<string, AuditRule>> = {
  'GET /healthz': { releases: 'nothing', none: 'a probe: no person and no source data' },
  'GET /readyz': { releases: 'nothing', none: 'a probe: counts of the process, no person and no source data' },
  'GET /v1/auth/sign-in': { releases: 'application', none: 'how to sign in: nothing of a person or a source' },
  'POST /v1/auth/local/login': { releases: 'application', none: 'only a challenge: the event of a sign-in is written at the code step' },
  'POST /v1/auth/local/mfa': { releases: 'application', events: privileged('auth.signin', 'auth.break_glass.signin') },
  'POST /v1/auth/local/links/redeem': { releases: 'application', events: privileged('user.invite.redeem', 'user.password_reset.redeem', 'user.authenticator_reset.redeem'), note: 'reading what a link is for, and a link that no longer works, write nothing' },
  'POST /v1/auth/links/verify': { releases: 'application', events: queued('link.verify') },
  'POST /v1/auth/oidc/login': { releases: 'nothing', none: 'a redirect to the identity provider: the event of a sign-in is written when the person comes back' },
  'GET /v1/auth/oidc/callback': { releases: 'application', events: [...privileged('auth.signin', 'user.role.changed'), ...queued('team.membership.changed')] },
  'GET /v1/auth/oidc/logout': { releases: 'nothing', none: 'a redirect after the session ended' },
  'POST /v1/auth/logout': { releases: 'nothing', events: queued('auth.signout') },
  // every page asks this to learn whether anyone is signed in, so a refusal of a request that carries no credential is no event; every other refusal of it is
  'GET /v1/me': { releases: 'application', none: PERSONS_OWN_FACTS, refusalWithoutCredential: 'unrecorded' },
  'POST /v1/me/password': { releases: 'nothing', events: privileged('user.password.change') },
  'GET /v1/me/preferences': { releases: 'application', none: PERSONS_OWN_SETTINGS },
  'PUT /v1/me/preferences': { releases: 'application', none: PERSONS_OWN_SETTINGS },
  'GET /v1/ai/status': { releases: 'application', none: AVAILABILITY },
  'GET /v1/evidence-packs/status': { releases: 'application', none: AVAILABILITY },

  'GET /v1/admin/audit': { releases: 'application', events: durable('audit.list'), note: 'for every page, before release' },
  'POST /v1/admin/audit/exports': { releases: 'application', events: privileged('audit.export.create'), note: 'the event is inserted with the completion of the export; no source is read' },
  'GET /v1/admin/ai-data': { releases: 'application', none: 'what the deployment configures for the AI features: no source is read' },
  'POST /v1/admin/ai-data/connection-test': { releases: 'application', events: durable('ai.connection.test_attempted', 'ai.connection.test'), note: 'one of each for each model called, the first stored before anything is sent; where no model is configured none is written; no source is read' },
  'GET /v1/admin/settings': { releases: 'application', none: 'the console’s own settings and who changed them: no source is read' },
  'PUT /v1/admin/settings/:key': { releases: 'application', events: privileged('admin.settings.update', 'assistant.thread.removed'), note: 'written in the change’s own transaction; the second where saving that chats are cleared also deletes the kept ones: no source is read' },
  'GET /v1/admin/sources': { releases: 'source', events: durable('source.list'), note: 'for every non-empty page, before release' },
  'GET /v1/admin/overview': { releases: 'application', events: durable('admin.overview.read'), note: 'for every answer, before release' },
  'DELETE /v1/admin/invites/:id': { releases: 'application', events: privileged('user.invite.revoke'), note: 'in the transaction that revokes; a refused request writes nothing' },
  'GET /v1/admin/invites': { releases: 'application', events: durable('user.invite.list'), note: 'for every page, before release' },
  'GET /v1/admin/teams': { releases: 'application', events: durable('team.list'), note: 'for every page, before release' },
  'GET /v1/admin/teams/:id/members': { releases: 'application', events: durable('team.members.read'), note: 'for every page, before release' },
  'POST /v1/admin/teams': { releases: 'application', events: privileged('team.create'), note: 'in the transaction of the change; a refused request, or one that changes nothing, writes nothing' },
  'PUT /v1/admin/teams/:id': { releases: 'application', events: privileged('team.rename'), note: 'in the transaction of the change; a refused request, or one that changes nothing, writes nothing' },
  'DELETE /v1/admin/teams/:id': { releases: 'application', events: privileged('team.delete'), note: 'in the transaction of the change; a refused request, or one that changes nothing, writes nothing' },
  'POST /v1/admin/teams/:id/members': { releases: 'application', events: privileged('team.member.add'), note: 'in the transaction of the change; a refused request, or one that changes nothing, writes none' },
  'DELETE /v1/admin/teams/:id/members/:userId': { releases: 'application', events: privileged('team.member.remove'), note: 'in the transaction of the change; a refused request, or one that changes nothing, writes none' },
  'GET /v1/admin/users': { releases: 'application', events: durable('user.list'), note: 'for every page, before release' },
  'POST /v1/admin/users': { releases: 'application', events: privileged('user.invite'), note: 'in the transaction of the invite; a refused request writes nothing' },
  'PUT /v1/admin/users/:id/role': { releases: 'application', events: privileged('user.role.changed', 'user.invite.revoke', 'user.recovery_link.revoke'), note: 'in the transaction of the change, one more for each invite and recovery link it revokes; a refused request, or one that changes nothing, writes nothing' },
  'POST /v1/admin/users/:id/disable': { releases: 'application', events: privileged('user.disable', 'user.invite.revoke', 'user.recovery_link.revoke'), note: 'in the transaction of the change, one more for each invite and recovery link it revokes; a refused request, or one that changes nothing, writes nothing' },
  'POST /v1/admin/users/:id/reset-password': { releases: 'application', events: privileged('user.password_reset'), note: 'in the transaction that stores the link; a refused request writes nothing' },
  'POST /v1/admin/users/:id/reset-mfa': { releases: 'application', events: privileged('user.authenticator_reset'), note: 'in the transaction that stores the link; a refused request writes nothing' },
  'POST /v1/admin/users/:id/enable': { releases: 'application', events: privileged('user.enable'), note: 'in the transaction of the change; a refused request, or one that changes nothing, writes nothing' },
  'GET /v1/admin/users/:id/grants': { releases: 'application', events: durable('user.grants.read'), note: 'before release' },
  'PUT /v1/admin/users/:id/grants': { releases: 'application', events: privileged('admin.grants.update'), note: 'one for each source changed, in the transaction of the change; a save that changes nothing writes nothing' },
  'GET /v1/sources': { releases: 'source', storedAnswer: 'sources.stored-check' },
  'GET /v1/sources/:id/profile': { releases: 'application', none: 'the mapping of the source: no source is read', refusesHidden: 'source' },
  'POST /v1/sources/:id/test': { releases: 'source', events: SOURCE_TEST_READS },
  'GET /v1/templates': { releases: 'application', none: 'the built-in templates a source supports: no source is read', refusesHidden: 'source' },
  'POST /v1/templates/:id/run': { releases: 'source', events: durable('entity.shared_attribute_count', 'entity.shared_attribute_run', 'entity.linked_entities_count', 'entity.linked_entities_run', 'request.replay'), refusesHidden: 'type' },
  'GET /v1/watchlists': { releases: 'application', none: 'the names of the registered watchlists: no source is read' },
  'GET /v1/entities/:sourceId/:entityType/:stableId': { releases: 'source', events: durable('entity.load') },
  'POST /v1/entities/lookup': { releases: 'source', events: durable('entity.load') },
  'GET /v1/edges/:ref': { releases: 'source', events: durable('edge.load', 'edge.aggregate_summary', 'edge.aggregate_sample', 'edge.derived_support'), refusesHidden: 'type' },
  'POST /v1/admin/users/:id/transfer-investigations': { releases: 'application', events: privileged('user.investigations.transfer', 'investigation.transfer'), note: 'in the transaction of the transfer, one for the accounts and one for each investigation; a refused request writes nothing' },
  'GET /v1/source-links/:ref': { releases: 'source', events: durable('source.link', 'entity.load', 'edge.load'), refusesHidden: 'type' },
  'POST /v1/search/entities': { releases: 'source', events: durable('entity.search', 'entity.search_facets', 'entity.search_context', 'entity.search_evidence', 'entity.search_related'), refusesHidden: 'type' },
  'POST /v1/search/entities/more': { releases: 'source', events: durable('entity.search', 'entity.search_context', 'entity.search_evidence', 'entity.search_related'), refusesHidden: 'type' },
  'POST /v1/graph/expand': { releases: 'source', events: durable('graph.expand', 'entity.load'), refusesHidden: 'type', note: '`entity.load` is written when the expand finds nothing and the start is read to say whether it is there' },
  'POST /v1/graph/preview-expansion': { releases: 'source', events: durable('entity.degree_preview', 'entity.load'), refusesHidden: 'type', note: '`entity.load` is written for a type with no mapped relationship, whose start is read in place of a count' },
  'POST /v1/graph/derived-neighbors': { releases: 'source', events: durable('entity.derived_rule_run', 'entity.load'), refusesHidden: 'type', note: '`entity.load` is written when no rule finds a neighbor and the start is read to say whether it is there' },
  'POST /v1/graph/coverage': { releases: 'source', events: durable('entity.degree_preview'), refusesHidden: 'type' },
  'POST /v1/graph/paths': { releases: 'source', events: durable('graph.shortest_paths_count', 'graph.shortest_paths_run'), refusesHidden: 'type' },
  'POST /v1/graph/read-refs': { releases: 'source', events: durable('graph.read_refs') },
  'GET /v1/lookup/destinations': { releases: 'application', none: 'the destinations the mapping declares: no source is read', refusesHidden: 'source' },
  'POST /v1/lookup/prepare': { releases: 'source', events: durable('entity.load'), refusesHidden: 'type' },
  'POST /v1/lookup/send': { releases: 'source', events: durable('entity.load', 'lookup.send', 'lookup.outcome') },
  'POST /v1/lookup/deny': { releases: 'nothing', events: queued('lookup.approval') },

  'POST /v1/investigations': { releases: 'source', events: durable('entity.load', 'investigation.open'), refusesHidden: 'type' },
  'GET /v1/investigations': { releases: 'source', storedAnswer: 'investigations.list', events: durable('investigation.list.oversight'), note: 'written only with `oversight=true`, for an Administrator, before the page is answered; the person’s own list writes nothing' },
  'GET /v1/investigations/:id': { releases: 'source', events: durable('investigation.open', 'graph.read_refs'), note: 'the read event is written only for a person something is hidden from, whose stored elements are read again for the answer' },
  'GET /v1/investigations/:id/oversight': { releases: 'source', events: durable('investigation.open.oversight', 'graph.read_refs'), note: 'the read event is written only for an Administrator something is hidden from, whose stored elements are read again for the answer' },
  'PUT /v1/investigations/:id': { releases: 'application', events: durable('graph.read_refs'), note: 'the read event is written only for a person something is hidden from, whose start is read again for the answer; the rename itself writes none: a person’s new title for their own investigation changes nothing kept of the case and releases nothing' },
  'DELETE /v1/investigations/:id': { releases: 'application', events: privileged('investigation.delete') },
  'POST /v1/investigations/:id/status': { releases: 'application', events: [...privileged('investigation.close', 'investigation.archive', 'investigation.reopen'), ...durable('graph.read_refs')], note: 'the read event is written only for a person something is hidden from, whose start is read again for the answer' },
  'POST /v1/investigations/:id/restore': { releases: 'source', events: [...privileged('investigation.restore'), ...durable('graph.read_refs')], note: 'the read is written only for a person something is hidden from, whose stored elements are read again before the restore' },
  'PUT /v1/investigations/:id/draft': { releases: 'application', events: durable('graph.read_refs'), note: 'written only for a person something is hidden from, whose save reads the stored and the sent elements again; anyone else’s autosave writes nothing: it is written again and again as the person works, and the named views kept from it are recorded' },
  'GET /v1/views': { releases: 'source', none: VIEW_LIST },
  'GET /v1/investigations/:id/views': { releases: 'source', none: VIEW_LIST },
  'POST /v1/investigations/:id/views': { releases: 'application', events: queued('investigation.view.save') },
  'PUT /v1/investigations/:id/views/:viewId': { releases: 'application', events: queued('investigation.view.rename') },
  'POST /v1/investigations/:id/views/:viewId/delete': { releases: 'application', events: queued('investigation.view.delete') },
  'POST /v1/investigations/:id/views/:viewId/restore': { releases: 'source', events: [...privileged('investigation.view.restore'), ...durable('graph.read_refs')], note: 'the read event is written only for a person something is hidden from, for whom what the view holds is read again first; for anyone else stored references are put back and no source is read' },

  'GET /v1/patterns': { releases: 'source', events: durable('pattern.list') },
  'POST /v1/patterns': { releases: 'application', events: queued('pattern.save'), refusesHidden: 'type' },
  'PUT /v1/patterns/:id': { releases: 'application', events: queued('pattern.change', 'pattern.share', 'pattern.unshare'), refusesHidden: 'type' },
  'DELETE /v1/patterns/:id': { releases: 'application', events: queued('pattern.delete'), refusesHidden: 'type' },
  'POST /v1/patterns/:id/copy': { releases: 'application', events: queued('pattern.copy'), refusesHidden: 'type' },
  'POST /v1/patterns/validate': { releases: 'application', none: NOTHING_READ, refusesHidden: 'type' },
  'POST /v1/patterns/preview': { releases: 'application', none: NOTHING_READ, refusesHidden: 'type' },
  'POST /v1/patterns/run': { releases: 'source', events: durable('pattern.count', 'pattern.run', 'request.replay'), refusesHidden: 'type' },
  'POST /v1/patterns/:id/run': { releases: 'source', events: durable('pattern.count', 'pattern.run', 'request.replay'), refusesHidden: 'type' },

  'POST /v1/investigations/:id/exports': { releases: 'source', events: [...durable('graph.read_refs', 'entity.degree_preview', 'request.replay'), ...privileged('export.create')] },
  'GET /v1/exports/:id': { releases: 'application', storedAnswer: 'exports.metadata', events: durable('graph.read_refs'), note: 'for a person something is hidden from, what the file names is read again first, as for its download, and that read is written as graph.read_refs; a refusal is written as export.download, or audit.export.download for an export of the audit log' },
  'GET /v1/exports/:id/download': { releases: 'source', events: [...durable('graph.read_refs'), ...privileged('export.download'), ...privileged('audit.export.download')], note: 'the read is written only for a person something is hidden from, whose file is checked against what they see now' },
  'GET /v1/evidence-packs': { releases: 'source', none: PACK_LIST },
  'GET /v1/investigations/:id/evidence-packs': { releases: 'source', none: PACK_LIST },
  'POST /v1/investigations/:id/evidence-packs': { releases: 'source', events: [...durable('graph.read_refs', 'request.replay'), ...privileged('evidence.pack.create')] },
  'GET /v1/evidence-packs/:id': { releases: 'source', events: durable('graph.read_refs', 'evidence.pack.read'), note: 'the read by references is written only for a person something is hidden from, whose pack is checked against what they see now' },
  'GET /v1/evidence-packs/:id/download': { releases: 'source', events: durable('graph.read_refs', 'evidence.pack.download'), note: 'the read by references as for the summary of the pack' },
  'GET /v1/investigations/:id/screenings/:screeningId': { releases: 'source', events: durable('graph.read_refs', 'screening.read') },

  'POST /v1/ask': { releases: 'source', events: durable('ask.classify', 'ask.question', 'graph.read_refs', 'ask.file_query'), runsAskedReads: true, note: '`ask.file_query` is written when the question names a query of the operator’s own folder' },
  'POST /v1/ask/continue': { releases: 'source', events: durable('ask.continue'), runsAskedReads: true },
  'POST /v1/summary': { releases: 'source', events: [...durable('graph.read_refs', 'ai.case-summary', 'request.replay'), ...queued('ai.case-summary.closed')] },
  'POST /v1/assistant/turns': {
    releases: 'source',
    events: [
      ...durable('assistant.route', 'assistant.agent', 'assistant.view', 'assistant.overview', 'assistant.turn.step', 'assistant.turn.part', 'assistant.thread.context', 'assistant.ask', 'assistant.continue', 'ask.file_query', 'graph.read_refs', 'ai.case-summary', 'assistant.turn.closed'),
      ...queued('assistant.confirmation', 'ai.case-summary.closed'),
    ],
    runsAskedReads: true,
    note: 'each is written when the turn does that thing, and a turn always ends in `assistant.turn.closed`: a model call (route, agent, view, overview, summary), a step, a part of a streamed answer, earlier answer text given to the model, a run of Ask, a continue, a file query, a read by reference, and a confirmation that waits or is decided',
  },
  'GET /v1/assistant/investigations/:id/thread': { releases: 'source', events: durable('graph.read_refs', 'assistant.thread.read'), note: 'the read event is written only for a person something is hidden from, whose stored elements are read again for the answer' },
  'GET /v1/assistant/threads': { releases: 'source', events: durable('assistant.thread.listed') },
  'POST /v1/assistant/threads/lookup': { releases: 'application', none: 'which of the named investigations have a thread of the person: identifiers only' },
  'POST /v1/assistant/investigations/:id/thread/clear': { releases: 'nothing', events: queued('assistant.thread.cleared') },
  'GET /v1/investigations/:id/draft/ai-notes': { releases: 'source', events: durable('graph.read_refs', 'ai.notes.read') },
  'POST /v1/investigations/:id/draft/ai-notes': { releases: 'source', events: [...durable('ai.case-summary.copy_attempted'), ...queued('ai.case-summary.copied')] },
  'GET /v1/agent/plan': { releases: 'application', none: 'the steps a run would take: no source is read' },
  'POST /v1/agent/investigations/:id/runs': { releases: 'source', events: durable('agent.run.started', 'assistant.turn.step', 'graph.read_refs', 'agent.run.closed', 'agent.run.expired', 'request.replay'), runsAskedReads: true, note: 'the run reads and ends after the request is answered, so its steps, its reads and its closing event follow the answer. `agent.run.expired` is written when the record of a run goes: at the end of one with no result, and past its expiry when a run starts, ends or is read' },
  [`GET ${AGENT_RUN}`]: { releases: 'source', none: 'counts of the steps only, which the events of the run and of its reads already record' },
  [`GET ${AGENT_RUN}/result`]: { releases: 'source', events: durable('graph.read_refs', 'agent.run.result.read') },
  [`GET ${AGENT_RUN}/checked-list`]: { releases: 'source', events: durable('graph.read_refs', 'checked-list.read') },
  [`POST ${AGENT_RUN}/cancel`]: { releases: 'source', none: 'asks a run to stop: the end of the run is recorded by its closing event' },
  [`GET ${AGENT_RUN}/continuation`]: { releases: 'source', none: 'the step that waits for a decision: nothing is read from the source for the answer' },
  [`POST ${AGENT_RUN}/continuation`]: { releases: 'application', events: durable('agent.run.decision') },
  'POST /v1/investigations/:id/checked-lists': { releases: 'application', events: [...durable('graph.read_refs'), ...privileged('checked-list.save')] },
  'GET /v1/investigations/:id/checked-list': { releases: 'source', events: durable('graph.read_refs', 'checked-list.read') },
  'GET /v1/admin/policies/limits': { releases: 'application', events: durable('admin.limits.read') },
  'PUT /v1/admin/policies/limits': { releases: 'application', events: privileged('admin.limits.update'), note: 'the event is written in the save’s own transaction: nothing of the source is read' },
};

/** Every command of the `neburyx` command line, by its words. */
export const COMMAND_RULES: Readonly<Record<string, AuditRule>> = {
  api: { releases: 'nothing', events: privileged('investigation.purge', 'pattern.purge', 'evidence.pack.purge', 'audit.partition.drop', 'audit.pattern_events.purge', 'assistant.thread.removed'), note: 'the routes have their own rows; these are the events of the scheduled removals' },
  migrate: { releases: 'nothing', none: 'it makes the store an event would be written to' },
  init: { releases: 'source', none: 'it reads a source’s schema before any store is set up for the audit' },
  'test-source': { releases: 'source', events: SOURCE_TEST_READS },
  'test-source --write-probe': { releases: 'source', events: [...SOURCE_TEST_READS, ...durable('source.write_probe')], note: 'the test of the source, then the probe’s own event, stored before the write transaction opens, so it says the probe was about to run; a probe that is not run writes none' },
  'source rebind': { releases: 'application', events: privileged('source.rebind'), note: 'a rebind that changes nothing, or is refused, writes nothing' },
  'type-rules': { releases: 'application', none: 'it compares the mapping file with the recorded rules and changes nothing: no source is read' },
  'type-rules record': { releases: 'application', events: privileged('source.type_rules.record'), note: 'one for each source whose recorded rules change; a run that changes nothing, or is refused, writes nothing' },
  'admin invite': { releases: 'application', events: privileged('user.invite') },
  'admin recovery-link': { releases: 'application', events: privileged('user.password_reset', 'user.authenticator_reset') },
  'admin disable': { releases: 'application', events: privileged('user.disable', 'user.invite.revoke', 'user.recovery_link.revoke') },
  'admin enable': { releases: 'application', events: privileged('user.enable') },
  'admin break-glass': { releases: 'application', events: privileged('user.break_glass.create', 'user.break_glass.replace', 'user.break_glass.unlock') },
  grant: { releases: 'application', events: privileged('admin.grants.update') },
  revoke: { releases: 'application', events: privileged('admin.grants.update') },
  grants: { releases: 'application', none: 'the operator reads their own database' },
  link: { releases: 'application', none: 'a signed link grants nothing; opening it is recorded as link.verify' },
  'verify-audit': { releases: 'application', none: 'a check that only reads the trail' },
  'verify-pack': { releases: 'application', none: 'a check of a file the person already holds' },
};
