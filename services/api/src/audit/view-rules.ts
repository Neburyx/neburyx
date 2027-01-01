/**
 * How each audit action stands with the ids it records. `checked`: a successful or partial event names only an investigation that was checked for the person who acted. `unchecked`: an event can carry the id the
 * caller sent, so it is shown only while that investigation is live on the event's source. `none`: the action records no investigation. A denied, refused or failed event is unchecked whatever its action, except
 * those of `CHECKED_ON_EVERY_RESULT`.
 * Every action of `docs/audit-events.md` is listed, so a new one has to say which it is; one that is not listed is read as unchecked.
 */
export const INVESTIGATION_IDS = {
  'access.denied': 'none',
  'admin-sources.stored-check': 'none',
  'admin.grants.update': 'none',
  'admin.limits.read': 'none',
  'admin.limits.update': 'none',
  'admin.overview.read': 'none',
  'admin.settings.update': 'none',
  'ai.connection.test': 'none',
  'ai.connection.test_attempted': 'none',
  'agent.run.answer-not-kept': 'checked',
  'agent.run.cancel': 'checked',
  'agent.run.closed': 'checked',
  'agent.run.continuation.read': 'checked',
  'agent.run.decision': 'checked',
  'agent.run.decision-refused': 'checked',
  'agent.run.expired': 'checked',
  'agent.run.refused': 'checked',
  'agent.run.removal-failed': 'checked',
  'agent.run.result.read': 'checked',
  'agent.run.started': 'checked',
  'agent.run.status.read': 'checked',
  'agent.run.unconfirmed': 'checked',
  'ai.case-summary': 'checked',
  'ai.case-summary.closed': 'checked',
  'ai.case-summary.copied': 'checked',
  'ai.case-summary.copy_attempted': 'checked',
  'ai.case-summary.read': 'checked',
  'ai.notes.read': 'checked',
  'ai.route_refused': 'none',
  'ask.classify': 'none',
  'ask.continue': 'none',
  'ask.file_query': 'none',
  'ask.question': 'none',
  'assistant.agent': 'checked',
  'assistant.ask': 'none',
  'assistant.confirmation': 'checked',
  'assistant.continue': 'none',
  'assistant.overview': 'checked',
  'assistant.route': 'checked',
  'assistant.thread.cleared': 'checked',
  'assistant.thread.context': 'checked',
  'assistant.thread.listed': 'none',
  'assistant.thread.read': 'checked',
  'assistant.thread.removed': 'none',
  'assistant.turn.closed': 'checked',
  'assistant.turn.part': 'checked',
  'assistant.turn.step': 'checked',
  'assistant.view': 'checked',
  'audit.export.create': 'none',
  'audit.export.download': 'none',
  'audit.list': 'none',
  'audit.partition.drop': 'none',
  'audit.pattern_events.purge': 'none',
  'auth.break_glass.alert': 'none',
  'auth.break_glass.signin': 'none',
  'auth.lockout': 'none',
  'auth.signin': 'none',
  'auth.signout': 'none',
  'checked-list.read': 'checked',
  'checked-list.save': 'checked',
  'checked-list.save.refused': 'checked',
  'edge.aggregate_sample': 'none',
  'edge.aggregate_summary': 'none',
  'edge.derived_support': 'none',
  'edge.load': 'none',
  'entity.degree_preview': 'none',
  'entity.derived_rule_run': 'none',
  'entity.linked_entities_count': 'none',
  'entity.linked_entities_run': 'none',
  'entity.load': 'none',
  'entity.search': 'none',
  'entity.search_context': 'none',
  'entity.search_evidence': 'none',
  'entity.search_facets': 'none',
  'entity.search_related': 'none',
  'entity.shared_attribute_count': 'none',
  'entity.shared_attribute_run': 'none',
  'entity.template_run': 'none',
  'evidence.pack.create': 'checked',
  'evidence.pack.download': 'checked',
  'evidence.pack.purge': 'checked',
  'evidence.pack.read': 'checked',
  'export.create': 'checked',
  'export.download': 'checked',
  'exports.metadata': 'none',
  'gate.read': 'none',
  'graph.expand': 'none',
  'graph.read_refs': 'none',
  'graph.shortest_paths_count': 'none',
  'graph.shortest_paths_run': 'none',
  'investigation.archive': 'none',
  'investigation.close': 'none',
  'investigation.delete': 'none',
  'investigation.list.oversight': 'none',
  'investigation.open': 'checked',
  'investigation.open.oversight': 'checked',
  'investigation.purge': 'none',
  'investigation.reopen': 'none',
  'investigation.restore': 'none',
  'investigation.transfer': 'unchecked',
  'investigation.view.delete': 'checked',
  'investigation.view.rename': 'checked',
  'investigation.view.restore': 'checked',
  'investigation.view.save': 'checked',
  'investigations.list': 'none',
  'investigations.restore': 'none',
  'investigations.snapshot': 'none',
  'link.verify': 'none',
  'lookup.approval': 'checked',
  'lookup.destinations': 'none',
  'lookup.outcome': 'checked',
  'lookup.prepare': 'none',
  'lookup.send': 'checked',
  'lookup.unconfirmed': 'checked',
  'pattern.change': 'none',
  'pattern.copy': 'none',
  'pattern.count': 'none',
  'pattern.delete': 'none',
  'pattern.list': 'none',
  'pattern.preview': 'none',
  'pattern.purge': 'none',
  'pattern.run': 'none',
  'pattern.save': 'none',
  'pattern.share': 'none',
  'pattern.unshare': 'none',
  'pattern.validate': 'none',
  'request.replay': 'checked',
  'request.withheld': 'checked',
  'screening.read': 'checked',
  'sensitive.access': 'none',
  'source.capabilities': 'none',
  'source.connectivity': 'none',
  'source.degree_probe': 'none',
  'source.link': 'none',
  'source.list': 'none',
  'source.privileges': 'none',
  'source.profile': 'none',
  'source.rebind': 'none',
  'source.schema_draft_constraints': 'none',
  'source.schema_draft_indexes': 'none',
  'source.schema_draft_tokens': 'none',
  'source.schema_indexes': 'none',
  'source.schema_tokens': 'none',
  'source.stable_id_duplicates': 'none',
  'source.test': 'none',
  'source.type_rules.record': 'none',
  'source.write_probe': 'none',
  'sources.stored-check': 'none',
  'team.membership.changed': 'none',
  'template.list': 'none',
  'user.authenticator_reset': 'none',
  'user.authenticator_reset.redeem': 'none',
  'user.break_glass.create': 'none',
  'user.break_glass.replace': 'none',
  'user.break_glass.unlock': 'none',
  'user.disable': 'none',
  'user.enable': 'none',
  'user.invite': 'none',
  'user.investigations.transfer': 'none',
  'user.invite.list': 'none',
  'user.invite.redeem': 'none',
  'user.invite.revoke': 'none',
  'user.recovery_link.revoke': 'none',
  'user.grants.read': 'none',
  'team.list': 'none',
  'team.members.read': 'none',
  'team.create': 'none',
  'team.rename': 'none',
  'team.delete': 'none',
  'team.member.add': 'none',
  'team.member.remove': 'none',
  'user.list': 'none',
  'user.password.change': 'none',
  'user.password_reset': 'none',
  'user.password_reset.redeem': 'none',
  'user.role.changed': 'none',
} as const satisfies Record<string, 'checked' | 'unchecked' | 'none'>;

/** The actions whose every event, a refusal included, names only an investigation that is the person's who acted: their writers leave any other out. */
export const CHECKED_ON_EVERY_RESULT: readonly string[] = ['export.create', 'export.download'];

export const CHECKED_ACTIONS: readonly string[] = Object.entries(INVESTIGATION_IDS)
  .filter(([, ids]) => ids === 'checked')
  .map(([action]) => action);

/**
 * The actions whose events are shown although they name no source: none of them leaves the source out on one path and records it on another for the same request, so its absence says nothing of which sources
 * are configured. `access.denied` does for some people, which the query handles by the role stored with the event.
 */
export const SOURCELESS_ACTIONS: readonly string[] = [
  'access.denied',
  'ai.route_refused',
  'source.list',
  'user.grants.read',
  'user.invite.list',
  'user.list',
  'team.list',
  'team.members.read',
  'team.create',
  'team.rename',
  'team.delete',
  'team.member.add',
  'team.member.remove',
  'admin.overview.read',
  'assistant.thread.listed',
  'assistant.thread.removed',
  'investigation.list.oversight',
  'audit.export.create',
  'audit.export.download',
  'audit.list',
  'audit.partition.drop',
  'audit.pattern_events.purge',
  'admin.settings.update',
  'ai.connection.test',
  'ai.connection.test_attempted',
  'auth.signin',
  'auth.signout',
  'auth.break_glass.signin',
  'auth.break_glass.alert',
  'auth.lockout',
  'link.verify',
  'team.membership.changed',
  'user.authenticator_reset.redeem',
  'user.authenticator_reset',
  'user.break_glass.create',
  'user.break_glass.replace',
  'user.break_glass.unlock',
  'user.disable',
  'user.enable',
  'user.investigations.transfer',
  'user.invite.redeem',
  'user.invite.revoke',
  'user.recovery_link.revoke',
  'user.invite',
  'user.password.change',
  'user.password_reset.redeem',
  'user.password_reset',
  'user.role.changed',
];

/** The resource types an event is told with. `shown`: its reference is an id of the application's own. `mapping`: a name from the source's mapping. `none`: the reference is not released. */
export const RESOURCE_TYPES: Readonly<Record<string, 'shown' | 'mapping' | 'none'>> = {
  user: 'shown',
  user_invite: 'shown',
  team: 'shown',
  'audit.export.create': 'none',
  view: 'shown',
  pattern: 'shown',
  'lookup-approval': 'shown',
  'agent-run': 'shown',
  'checked-list': 'shown',
  screening: 'shown',
  evidence_pack: 'shown',
  audit_partition: 'shown',
  // the reference is the key of a setting of the console
  setting: 'shown',
  'ask-intent': 'mapping',
  // shown only while the investigation is live on the event's source, which the query says
  investigation: 'none',
  entity: 'none',
  // the reason a read was refused for, with no reference
  'ranked-read-too-costly': 'none',
};

export interface ResourceOf {
  readonly type: string | null;
  readonly ref: string | null;
  /** The reference names an investigation that is live on the event's source. */
  readonly live: boolean;
  /** Something of the event's source is not known or not shown to the reader. */
  readonly restricted: boolean;
}

/** The resource as it may be told: a route as `request`, an unknown type as nothing. */
export function resourceShown({ type, ref, live, restricted }: ResourceOf): { readonly type: string; readonly ref: string | null } | null {
  if (type === null) return null;
  if (type.startsWith('/')) return { type: 'request', ref: null };
  const rule = Object.hasOwn(RESOURCE_TYPES, type) ? RESOURCE_TYPES[type] : undefined;
  if (rule === undefined) return null;
  const released = rule === 'shown' || (rule === 'mapping' && !restricted) || (type === 'investigation' && live);
  return { type, ref: released ? ref : null };
}

/**
 * The denied and refused events that are seen on a source with something hidden from the reader too: for every writer of each, neither the outcome, the detail nor
 * whether there is an event can depend on a type or property name the caller chose, so the event cannot tell a hidden name from an undeclared one. `detail` narrows
 * an action with other writers to the events that say which one wrote them. An action added here needs a case in `view-refusals.test.ts`, and a new writer of a
 * listed action has to be held to the same.
 */
export const KEPT_REFUSALS: Readonly<Record<string, object>> = {
  // the account, the role or the request itself
  'access.denied': {},
  // no grant on the source, and the oversight open of an investigation by its id
  'investigation.open': {},
  'investigation.open.oversight': {},
  // the file of an export, asked for by its id
  'export.download': {},
  // a source that cannot be read, asked for by its id
  'source.profile': {},
  'template.list': {},
  'lookup.destinations': {},
  // a role that may not take data out, refused before the request's handler runs
  'export.create': { export: { refusal: 'export-not-allowed' } },
  'lookup.prepare': { lookup: { reason: 'lookup-not-allowed' } },
  'lookup.send': { lookup: { reason: 'lookup-not-allowed' } },
};
