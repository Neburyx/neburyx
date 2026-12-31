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
