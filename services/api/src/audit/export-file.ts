import { actionName, AUDIT_RESOURCE_NAMES, AUDIT_ROLE_NAMES, csvCell, csvRow, SETTING_NAMES, type AdminAuditEvent, type AdminAuditExportRequest } from '@neburyx/contracts';

const BYTE_ORDER_MARK = '\uFEFF';
const LINE_END = '\r\n';

const COLUMNS = ['Timestamp (UTC)', 'User', 'Role', 'Action', 'Action code', 'Investigation', 'Source', 'Resource type', 'Resource', 'Status'] as const;

const AUDIT_EXPORT_METADATA_NOTE = 'Audit exports contain event metadata only.';
/** In every file: a line present only for some people would tell that something is hidden from them. */
const AUDIT_EXPORT_HIDDEN_NOTE = 'Where a source has something hidden from you, some refused and denied requests are not listed.';

export interface AuditFileHeader {
  readonly exportedBy: string;
  readonly exportedAt: Date;
  readonly from: string;
  readonly to: string;
  /** The name of the person filtered for, where one was and the events name them; their ID otherwise. */
  readonly actor?: string | undefined;
  readonly filters: Pick<AdminAuditExportRequest, 'action' | 'result'>;
}

function headerLines({ exportedBy, exportedAt, from, to, actor, filters }: AuditFileHeader, events: number): string[] {
  return [
    'audit log export',
    `exported by: ${exportedBy}`,
    `exported time: ${exportedAt.toISOString()}`,
    `range (UTC): ${from} to ${to}`,
    `user: ${actor ?? 'all'}`,
    `action: ${filters.action === undefined ? 'all' : `${actionName(filters.action)} (${filters.action})`}`,
    `status: ${filters.result ?? 'all'}`,
    `events: ${events}`,
    AUDIT_EXPORT_METADATA_NOTE,
    AUDIT_EXPORT_HIDDEN_NOTE,
  ].map((line) => csvCell(`# ${line}`));
}

function resourceCells({ resource, details }: AdminAuditEvent): [string, string] {
  if (resource === null) return ['', ''];
  const type = Object.hasOwn(AUDIT_RESOURCE_NAMES, resource.type) ? (AUDIT_RESOURCE_NAMES[resource.type] ?? resource.type) : resource.type;
  // a setting is told by its feature’s name, never by its key
  if (resource.type === 'setting') return ['Console setting', resource.ref !== null && Object.hasOwn(SETTING_NAMES, resource.ref) ? SETTING_NAMES[resource.ref as keyof typeof SETTING_NAMES] : ''];
  const name = resource.name ?? resource.ref ?? '';
  // the account that received a transfer has no column of its own, so it stands beside the one the work came from
  const received = resource.type === 'user' ? details.find((detail) => detail.field === 'toAccount')?.value : undefined;
  return [type, received === undefined ? name : `${name} → ${String(received)}`];
}

function cellsOf(event: AdminAuditEvent): string[] {
  return [
    new Date(event.at).toISOString(),
    event.actor.name,
    event.role === null ? 'No role' : AUDIT_ROLE_NAMES[event.role],
    actionName(event.action),
    event.action,
    event.caseRef ?? '',
    event.source?.name ?? '',
    ...resourceCells(event),
    // the page's word, so that a row of the file can be matched with its row there
    event.result,
  ];
}

/** The file of the events given, in the order given: the header lines, the column names and one row for each, every cell guarded as in the other CSV files. */
export function auditCsvOf(header: AuditFileHeader, events: readonly AdminAuditEvent[]): Buffer {
  const lines = [...headerLines(header, events.length), csvRow(COLUMNS), ...events.map((event) => csvRow(cellsOf(event)))];
  return Buffer.from(`${BYTE_ORDER_MARK}${lines.join(LINE_END)}${LINE_END}`, 'utf8');
}
