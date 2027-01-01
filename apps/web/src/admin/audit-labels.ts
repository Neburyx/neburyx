import { actionName, ACTION_NAMES, ADMIN_AUDIT_MAX_DAYS, AUDIT_ROLE_NAMES, type AdminAuditDetail, type AdminAuditEvent } from '@neburyx/contracts';
import { LIMIT_NAMES } from './limit-names.js';

export { actionName };

const SHARED_NAMES: ReadonlySet<string> = new Set(Object.values(ACTION_NAMES).filter((name, index, all) => all.indexOf(name) !== index));

/** The name in a list of actions to choose from: its code is added where the name alone would not tell it from another. */
export const actionChoiceName = (action: string): string => (SHARED_NAMES.has(actionName(action)) ? `${actionName(action)} · ${action}` : actionName(action));

export const roleName = (role: AdminAuditEvent['role']): string => (role === null ? 'No role' : AUDIT_ROLE_NAMES[role]);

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
  change: 'Change', viewSensitive: 'Sensitive values', fromRole: 'Role before', toRole: 'Role after', fromAccount: 'From account', toAccount: 'To account', added: 'Memberships added', removed: 'Memberships ended', teamVersion: 'Team version', personId: 'Person ID', cleared: 'Thread cleared', clientAddress: 'Client address',
  threadRule: 'Chat rule', ruleOrigin: 'Rule set by', settingBefore: 'From', settingAfter: 'To', settingVersion: 'Version', durationMs: 'Duration (ms)',
  limitsVersion: 'Limits version', maxPage: LIMIT_NAMES.maxPage, maxHops: LIMIT_NAMES.maxHops, timeoutMs: `${LIMIT_NAMES.timeoutMs} (ms)`, pathResultsCap: LIMIT_NAMES.pathResultsCap, userConcurrency: LIMIT_NAMES.userConcurrency,
  sourceConcurrency: LIMIT_NAMES.sourceConcurrency, queueWaitMs: `${LIMIT_NAMES.queueWaitMs} (ms)`, heavyOpThreshold: LIMIT_NAMES.heavyOpThreshold,
};

export function detailName({ field, role }: AdminAuditDetail): string {
  return role === undefined ? FIELD_NAMES[field] : `${FIELD_NAMES[field]} (${AUDIT_ROLE_NAMES[role]})`;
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
