import { ADMIN_AUDIT_MAX_DAYS, type AdminAuditDetail, type AdminAuditEvent } from '@neburyx/contracts';

/** A name for every action of `docs/audit-events.md`: it says no more than the event records, so an action written only for a refusal is told as an attempt. */
export const ACTION_NAMES: Readonly<Record<string, string>> = {
  'access.denied': 'Access denied',
  'admin-sources.stored-check': 'Read stored admin source check',
  'admin.grants.update': 'Updated permissions',
  'admin.limits.read': 'Viewed query limits',
  'admin.settings.update': 'Changed a console setting',
  'agent.run.answer-not-kept': 'Agent run answer not stored',
  'agent.run.cancel': 'Tried to cancel agent run',
  'agent.run.closed': 'Ended agent run',
  'agent.run.continuation.read': 'Tried to read waiting agent step',
  'agent.run.decision': 'Decided agent step',
  'agent.run.decision-refused': 'Refused agent decision',
  'agent.run.expired': 'Removed agent run record',
  'agent.run.refused': 'Refused agent run',
  'agent.run.removal-failed': 'Failed to remove agent run',
  'agent.run.result.read': 'Read agent run result',
  'agent.run.started': 'Started agent run',
  'agent.run.status.read': 'Tried to read agent run status',
  'agent.run.unconfirmed': 'Agent run end not recorded',
  'ai.case-summary': 'AI case summary',
  'ai.case-summary.closed': 'AI case summary',
  'ai.case-summary.copied': 'Copied summary to notes',
  'ai.case-summary.copy_attempted': 'Tried to copy summary',
  'ai.case-summary.read': 'Refused AI case summary',
  'ai.notes.read': 'Read AI notes',
  'ai.route_refused': 'Refused AI request',
  'ask.classify': 'Classified question',
  'ask.continue': 'Continued question',
  'ask.file_query': 'Ran file query',
  'ask.question': 'Asked question',
  'assistant.agent': 'Assistant agent model call',
  'assistant.ask': 'Asked assistant',
  'assistant.confirmation': 'Assistant confirmation',
  'assistant.continue': 'Continued assistant answer',
  'assistant.overview': 'Assistant overview draft',
  'assistant.route': 'Routed assistant turn',
  'assistant.thread.cleared': 'Cleared assistant thread',
  'assistant.thread.context': 'Sent chat history to model',
  'assistant.thread.listed': 'Listed assistant threads',
  'assistant.thread.read': 'Read assistant thread',
  'assistant.turn.closed': 'Assistant turn',
  'assistant.turn.part': 'Showed assistant step',
  'assistant.turn.step': 'Assistant step',
  'assistant.view': 'Assistant answer from view',
  'audit.list': 'Read audit log',
  'audit.partition.drop': 'Removed old audit events',
  'audit.pattern_events.purge': 'Removed old pattern events',
  'auth.break_glass.alert': 'Raised emergency sign-in alert',
  'auth.break_glass.signin': 'Signed in with emergency account',
  'auth.lockout': 'Locked account',
  'auth.signin': 'Sign-in',
  'auth.signout': 'Signed out',
  'checked-list.read': 'Read checked list',
  'checked-list.save': 'Saved checked list',
  'checked-list.save.refused': 'Checked list not saved',
  'edge.aggregate_sample': 'Loaded sample of grouped relationships',
  'edge.aggregate_summary': 'Summarized grouped relationships',
  'edge.derived_support': 'Loaded derived relationship support',
  'edge.load': 'Loaded relationship',
  'entity.degree_preview': 'Previewed neighbor counts',
  'entity.derived_rule_run': 'Ran derived relationship rule',
  'entity.linked_entities_count': 'Counted linked entities',
  'entity.linked_entities_run': 'Listed linked entities',
  'entity.load': 'Loaded entity',
  'entity.search': 'Searched entity',
  'entity.search_context': 'Loaded search context',
  'entity.search_evidence': 'Loaded search evidence',
  'entity.search_facets': 'Loaded search facets',
  'entity.search_related': 'Loaded related results',
  'entity.shared_attribute_count': 'Counted shared attributes',
  'entity.shared_attribute_run': 'Listed shared attributes',
  'entity.template_run': 'Tried to run template',
  'evidence.pack.create': 'Exported evidence',
  'evidence.pack.download': 'Downloaded evidence pack',
  'evidence.pack.purge': 'Removed evidence pack',
  'evidence.pack.read': 'Read evidence pack',
  'export.create': 'Exported evidence',
  'export.download': 'Downloaded export',
  'exports.metadata': 'Read export details',
  'gate.read': 'Read source',
  'graph.expand': 'Expanded graph',
  'graph.read_refs': 'Loaded saved elements',
  'graph.shortest_paths_count': 'Counted shortest paths',
  'graph.shortest_paths_run': 'Found shortest paths',
  'investigation.archive': 'Archived investigation',
  'investigation.close': 'Closed investigation',
  'investigation.delete': 'Deleted investigation',
  'investigation.list.oversight': 'Listed investigations (oversight)',
  'investigation.open': 'Opened investigation',
  'investigation.open.oversight': 'Opened investigation (oversight)',
  'investigation.purge': 'Purged investigation',
  'investigation.reopen': 'Reopened investigation',
  'investigation.restore': 'Restored investigation',
  'investigation.view.delete': 'Deleted saved view',
  'investigation.view.rename': 'Renamed saved view',
  'investigation.view.restore': 'Restored saved view',
  'investigation.view.save': 'Saved view',
  'investigations.list': 'Listed investigations',
  'investigations.restore': 'Reloaded restored investigation',
  'investigations.snapshot': 'Loaded investigation',
  'link.verify': 'Checked deep link',
  'lookup.approval': 'Lookup not sent',
  'lookup.destinations': 'Tried to list lookup services',
  'lookup.outcome': 'Recorded lookup result',
  'lookup.prepare': 'Tried to prepare lookup',
  'lookup.send': 'Started sending lookup',
  'lookup.unconfirmed': 'Lookup result not recorded',
  'pattern.change': 'Changed pattern',
  'pattern.copy': 'Copied pattern',
  'pattern.count': 'Counted pattern matches',
  'pattern.delete': 'Deleted pattern',
  'pattern.list': 'Listed patterns',
  'pattern.preview': 'Tried to preview pattern',
  'pattern.purge': 'Purged pattern',
  'pattern.run': 'Ran pattern',
  'pattern.save': 'Saved pattern',
  'pattern.share': 'Shared pattern',
  'pattern.unshare': 'Unshared pattern',
  'pattern.validate': 'Tried to validate pattern',
  'request.replay': 'Repeated request',
  'request.withheld': 'Withheld answer',
  'screening.read': 'Read screening result',
  'sensitive.access': 'Viewed sensitive property',
  'source.capabilities': 'Checked source features',
  'source.connectivity': 'Checked source connection',
  'source.degree_probe': 'Checked neighbor counting',
  'source.link': 'Opened source record',
  'source.list': 'Listed sources',
  'source.privileges': 'Checked source login rights',
  'source.profile': 'Tried to read source profile',
  'source.rebind': 'Moved investigations to re-pointed source',
  'source.schema_draft_constraints': 'Drafted mapping from constraints',
  'source.schema_draft_indexes': 'Drafted mapping from indexes',
  'source.schema_draft_tokens': 'Drafted mapping from names',
  'source.schema_indexes': 'Read source indexes',
  'source.schema_tokens': 'Read source schema names',
  'source.stable_id_duplicates': 'Checked duplicate IDs',
  'source.test': 'Tried to test source connection',
  'source.type_rules.record': 'Recorded type restrictions',
  'source.write_probe': 'Tested source write access',
  'sources.stored-check': 'Read stored source check',
  'team.membership.changed': 'Changed team membership',
  'template.list': 'Tried to list templates',
  'user.authenticator_reset': 'Issued authenticator reset link',
  'user.authenticator_reset.redeem': 'Redeemed authenticator reset',
  'user.break_glass.create': 'Created emergency account',
  'user.break_glass.replace': 'Replaced emergency account',
  'user.break_glass.unlock': 'Unlocked emergency account',
  'user.disable': 'Disabled user',
  'user.enable': 'Enabled user',
  'user.invite': 'Issued invite',
  'user.invite.redeem': 'Redeemed invite',
  'user.invite.revoke': 'Revoked invite',
  'user.list': 'Listed users',
  'user.password.change': 'Changed password',
  'user.password_reset': 'Issued password reset link',
  'user.password_reset.redeem': 'Redeemed password reset',
  'user.role.changed': 'Updated permissions',
};

/** The name an action is shown under; an action with no name is shown by its code. */
export const actionName = (action: string): string => (Object.hasOwn(ACTION_NAMES, action) ? (ACTION_NAMES[action] ?? action) : action);

const SHARED_NAMES: ReadonlySet<string> = new Set(Object.values(ACTION_NAMES).filter((name, index, all) => all.indexOf(name) !== index));

/** The name in a list of actions to choose from: its code is added where the name alone would not tell it from another. */
export const actionChoiceName = (action: string): string => (SHARED_NAMES.has(actionName(action)) ? `${actionName(action)} · ${action}` : actionName(action));

const ROLE_NAMES = { administrator: 'Administrator', investigator: 'Investigator', viewer: 'Viewer', system: 'System' } as const;

export const roleName = (role: AdminAuditEvent['role']): string => (role === null ? 'No role' : ROLE_NAMES[role]);

const FIELD_NAMES: Readonly<Record<AdminAuditDetail['field'], string>> = {
  model: 'Model reference', promptId: 'Prompt', promptVersion: 'Prompt version', tokensIn: 'Tokens in', tokensOut: 'Tokens out', cacheReadTokens: 'Cache tokens read', cacheWriteTokens: 'Cache tokens written',
  failureClass: 'Failure class', failureCode: 'Failure code', calls: 'Model calls', outcome: 'Outcome', elements: 'Element count', sentencesKept: 'Sentences kept', sentencesRemoved: 'Sentences removed',
  route: 'Route', cause: 'Cause', failureKind: 'Failure kind', template: 'Template', modelCalls: 'Model calls', propertyValuesSent: 'Property values sent', intent: 'Intent', steps: 'Steps',
  citedElements: 'Cited elements', tableRowsShown: 'Table rows shown', tableRowsDropped: 'Table rows removed', tableRowsNotShown: 'Table rows not shown', listItemsShown: 'List items shown',
  listItemsDropped: 'List items removed', selectedElements: 'Selected elements', kind: 'Kind', valueKind: 'Value kind', rows: 'Rows', coverage: 'Coverage', codes: 'Completion codes', ceiling: 'Ceiling',
  tool: 'Tool', operation: 'Operation', reads: 'Reads', pages: 'Pages', timeMs: 'Time (ms)', phase: 'Phase', state: 'State', reason: 'Reason', decision: 'Decision', refusedSteps: 'Refused steps',
  unconfirmedSteps: 'Unconfirmed steps', schemaReads: 'Schema reads', readLimit: 'Read limit', timeLimitMs: 'Time limit (ms)', stepLimit: 'Step limit', rowLimit: 'Row limit', referenceLimit: 'Reference limit',
  alreadyCopied: 'Already copied', copied: 'Sentences copied', notCopied: 'Sentences not copied', checksCompleted: 'Checks completed', checksPartial: 'Checks partial', checksFailed: 'Checks failed',
  checksNotRun: 'Checks not run', format: 'Format', tab: 'Table tab', refusal: 'Refusal', columns: 'Columns', entities: 'Entities', relationships: 'Relationships', maskedFields: 'Masked fields',
  nodes: 'Entities', edges: 'Relationships', sizeBytes: 'Size (bytes)', missing: 'Not found', items: 'Items', byteLimit: 'Value limit (bytes)', valuesCut: 'Values cut', destination: 'Destination',
  code: 'Code', dispatched: 'Dispatched', fields: 'Sensitive fields', target: 'Target', type: 'Type', hiddenEntityTypes: 'Entity types now hidden', hiddenRelationshipTypes: 'Relationship types now hidden',
  shownEntityTypes: 'Entity types now shown', shownRelationshipTypes: 'Relationship types now shown', investigations: 'Investigations', month: 'Month', signatures: 'Signature check', status: 'Status asked for',
  change: 'Change', viewSensitive: 'Sensitive values', fromRole: 'Role before', toRole: 'Role after', added: 'Memberships added', removed: 'Memberships ended', cleared: 'Thread cleared', clientAddress: 'Client address',
  settingBefore: 'From', settingAfter: 'To', settingVersion: 'Version',
};

export function detailName({ field, role }: AdminAuditDetail): string {
  return role === undefined ? FIELD_NAMES[field] : `${FIELD_NAMES[field]} (${ROLE_NAMES[role]})`;
}

export function detailValue({ value }: AdminAuditDetail): string {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return value.toLocaleString('en-US');
  if (typeof value === 'string') return value;
  return value.length === 0 ? 'None' : value.join(', ');
}

/** The line under an action's name: the route of an assistant turn. */
export function actionNote(event: AdminAuditEvent): string | undefined {
  const route = event.details.find((detail) => detail.field === 'route');
  return route === undefined ? undefined : `route: ${detailValue(route)}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** `30 Oct 2026` of a day or an ISO-8601 time in UTC. */
export function utcDay(iso: string): string {
  const date = new Date(iso);
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()] ?? ''} ${date.getUTCFullYear()}`;
}

/** `10:17:36` of an ISO-8601 time in UTC; the caller adds the word UTC. */
export const utcClock = (iso: string): string => new Date(iso).toISOString().slice(11, 19);

export const rangeName = (from: string, to: string): string => (from === to ? utcDay(from) : `${utcDay(from)} – ${utcDay(to)}`);

/** Why two days cannot be asked for, or nothing where they can. */
export function rangeRefusal(from: string, to: string): string | undefined {
  if (from === '' || to === '') return 'Choose both days.';
  if (to < from) return 'The last day is before the first.';
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 >= ADMIN_AUDIT_MAX_DAYS) return `A range holds at most ${ADMIN_AUDIT_MAX_DAYS} days.`;
  return undefined;
}
