import { ACTION_NAMES, AUDIT_RESULTS } from '@neburyx/contracts';
import type { AdminAuditFilters } from '../api/client.js';
import { ADMIN_AUDIT_PATH } from '../shell/navigation.js';
import { rangeRefusal } from './audit-labels.js';

type Narrowing = Pick<AdminAuditFilters, 'from' | 'to' | 'action' | 'result'>;

/** The address of the Audit log showing these days, action and status. */
export const auditAddress = (narrowing: Narrowing): string => `${ADMIN_AUDIT_PATH}?${new URLSearchParams(Object.entries(narrowing)).toString()}`;

// the years the server reads as a day
const isDay = (text: string) => /^(19[7-9]\d|[2-9]\d{3})-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text)) && new Date(text).toISOString().startsWith(text);

/** What an address asks the Audit log to show. One that cannot be read in every part asks for nothing: today, unfiltered. */
export function narrowingOfAddress(search: string): Narrowing {
  const asked = new URLSearchParams(search);
  const from = asked.get('from');
  const to = asked.get('to');
  const action = asked.get('action');
  const status = asked.get('result');
  const result = AUDIT_RESULTS.find((each) => each === status);
  if ((from === null) !== (to === null)) return {};
  if (from !== null && to !== null && (!isDay(from) || !isDay(to) || rangeRefusal(from, to) !== undefined)) return {};
  if (action !== null && !Object.hasOwn(ACTION_NAMES, action)) return {};
  if (status !== null && result === undefined) return {};
  return { ...(from === null || to === null ? {} : { from, to }), ...(action === null ? {} : { action }), ...(result === undefined ? {} : { result }) };
}
