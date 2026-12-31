import { ADMIN_AUDIT_MAX_DAYS, type AdminAuditDetail, type AdminAuditEvent } from '@neburyx/contracts';

const ACTION_NAMES: Readonly<Record<string, string>> = {
  'admin.grants.update': 'Updated permissions',
  'user.role.changed': 'Updated permissions',
  'sensitive.access': 'Viewed sensitive property',
  'export.create': 'Exported evidence',
  'evidence.pack.create': 'Exported evidence',
  'ai.case-summary': 'AI case summary',
  'ai.case-summary.closed': 'AI case summary',
  'assistant.turn.closed': 'Assistant turn',
  'pattern.run': 'Ran pattern',
  'graph.expand': 'Expanded graph',
  'entity.search': 'Searched entity',
  'investigation.open': 'Opened investigation',
};

/** The name an action is shown under; an action with no name is shown by its code. */
export const actionName = (action: string): string => (Object.hasOwn(ACTION_NAMES, action) ? (ACTION_NAMES[action] ?? action) : action);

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
