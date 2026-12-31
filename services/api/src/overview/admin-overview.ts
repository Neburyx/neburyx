import { ADMIN_AUDIT_MAX_DAYS, ADMIN_OVERVIEW_ACTIVE_DAYS, ADMIN_OVERVIEW_CHANGES, adminOverviewResponseSchema, type AdminAuditEvent, type AdminOverviewResponse, type OverviewDenied, type OverviewEmergencySignIns, type OverviewUsers, type ProfileExtension } from '@neburyx/contracts';
import { auditEventOf, auditScopeOf, seenUnder, stampOf, type AuditScope } from '../audit/admin-view.js';
import { recordDelivery } from '../audit/delivery.js';
import type { AuditViewStore } from '../db/audit-view-repository.js';
import { AppError } from '../errors.js';
import type { DeclaredTypesOf } from '../identity/source-decision.js';
import type { MappingModel } from '../mapping/model.js';
import type { AuditSink, PolicyProvider, Principal } from '../seams/seams.js';
import { CHANGE_ACTIONS } from './change-actions.js';
import { READ_ACTIONS } from './read-actions.js';

/** The longest one part of the overview may take to read; past it the part is unknown. */
export const OVERVIEW_PART_TIMEOUT_MS = 5_000;
/** The longest the parts may take together, well within what a browser waits for an answer. */
export const OVERVIEW_TIMEOUT_MS = 10_000;

const DAY_MS = 86_400_000;
const EMERGENCY_SIGN_IN = 'auth.break_glass.signin';

interface Deps {
  readonly directory: ProfileExtension['userDirectory'];
  readonly store: AuditViewStore;
  readonly mapping: MappingModel;
  readonly policy: PolicyProvider;
  readonly declaredTypesOf?: DeclaredTypesOf | undefined;
  /** The durable sink: the overview is answered only once its event is stored. */
  readonly audit: AuditSink;
  readonly logger: { warn(fields: object, message: string): void };
  readonly clock: () => number;
  readonly timeoutMs?: number;
}

interface Call {
  readonly principal: Principal;
  readonly traceId: string;
  /** Looks at the person again, so that nothing is released to one whose role or grants changed meanwhile. */
  readonly confirm: () => Promise<void>;
}

/** The overview of the console. The caller is an Administrator already; this reads the application's database only. */
export async function adminOverview(deps: Deps, { principal, traceId, confirm }: Call): Promise<AdminOverviewResponse> {
  const partMs = deps.timeoutMs ?? OVERVIEW_PART_TIMEOUT_MS;
  const until = Date.now() + OVERVIEW_TIMEOUT_MS;

  /** A part that fails or takes too long is null, never a zero; one there is no time left for is not started. */
  async function part<T>(name: string, read: (timeoutMs: number) => Promise<T>): Promise<T | null> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeoutMs = Math.min(partMs, until - Date.now());
      if (timeoutMs <= 0) throw new Error('no time left');
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timed out')), timeoutMs);
      });
      return await Promise.race([read(timeoutMs), late]);
    } catch {
      deps.logger.warn({ event: 'overview.part_failed', part: name, traceId }, 'a part of the overview could not be read');
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  const readUsers = () => part('users', async (timeoutMs): Promise<OverviewUsers> => {
    if (deps.directory === undefined) throw new Error('no user directory');
    const activeSince = new Date(deps.clock() - ADMIN_OVERVIEW_ACTIVE_DAYS * DAY_MS).toISOString();
    const read = await deps.directory({ after: undefined, limit: 0, readable: [], activeSince, timeoutMs });
    if (read.active === undefined) throw new Error('the directory counted no activity');
    return { total: read.total, active: read.active };
  });
  // the numbers of the trail are of what the Audit log would list for this person, decided once for them all
  let scope: Promise<AuditScope> | undefined;
  const scopeNow = () => (scope ??= auditScopeOf(deps, principal));
  const now = deps.clock();
  const today = new Date(now).setUTCHours(0, 0, 0, 0);
  const rangeOf = async (since: number, before: number) => ({ ...seenUnder(await scopeNow()), since: new Date(since).toISOString(), before: new Date(before).toISOString() });

  const readReadsToday = () => part('reads', async (timeoutMs): Promise<number> => (await deps.store.countTrail({ ...(await rangeOf(today, today + DAY_MS)), actions: READ_ACTIONS, results: ['success', 'partial'], peopleOnly: true, timeoutMs })).requests);

  const readDenied = () => part('denied', async (timeoutMs): Promise<OverviewDenied> => {
    // an event stored this millisecond is inside the last day
    const range = await rangeOf(now - DAY_MS, now + 1);
    const { events } = await deps.store.countTrail({ ...range, results: ['denied'], timeoutMs });
    const [newest] = await deps.store.listTrailEvents({ ...range, result: 'denied', after: undefined, limit: 1, timeoutMs });
    if (newest === undefined) return { count: events, last: null };
    const { role, action, at } = auditEventOf(deps.mapping, newest, await scopeNow());
    return { count: events, last: { role, action, at } };
  });

  const readRecentChanges = () => part('changes', async (timeoutMs): Promise<AdminAuditEvent[]> => {
    // the days the Audit log can show at once, so that each change can be opened there
    const range = await rangeOf(today - (ADMIN_AUDIT_MAX_DAYS - 1) * DAY_MS, today + DAY_MS);
    const found = await deps.store.listTrailEvents({ ...range, actions: CHANGE_ACTIONS, result: 'success', after: undefined, limit: ADMIN_OVERVIEW_CHANGES, timeoutMs });
    const seen = await scopeNow();
    return found.map((row) => auditEventOf(deps.mapping, row, seen));
  });

  const readEmergencySignIns = () => part('emergency-sign-ins', async (timeoutMs): Promise<OverviewEmergencySignIns> => {
    // the whole retained history: an old sign-in with the emergency account is no less one to have noticed
    const range = await rangeOf(0, now + DAY_MS);
    const months = await deps.store.listTrailMonths({ ...range, actions: [EMERGENCY_SIGN_IN], results: ['success'], timeoutMs });
    const [newest] = await deps.store.listTrailEvents({ ...range, action: EMERGENCY_SIGN_IN, result: 'success', after: undefined, limit: 1, timeoutMs });
    if (newest === undefined) return { newest: null, months: [] };
    const { at, details } = auditEventOf(deps.mapping, newest, await scopeNow());
    const address = details.find((detail) => detail.field === 'clientAddress')?.value;
    const more = months.reduce((total, month) => total + month.events, 0) > 1;
    return { newest: { at, clientAddress: typeof address === 'string' ? address : null }, months: more ? months.map(({ month }) => month) : [] };
  });

  // one after another, so that a slow database has one connection of this view to give and not the pool; the dearest last
  const users = await readUsers();
  const denied = await readDenied();
  const recentChanges = await readRecentChanges();
  const readsToday = await readReadsToday();
  const emergencySignIns = await readEmergencySignIns();
  const answer = adminOverviewResponseSchema.parse({ users, readsToday, denied, recentChanges, emergencySignIns });
  await confirm();
  if (scope !== undefined) {
    const read = await scope.catch(() => undefined);
    if (read !== undefined && stampOf(await auditScopeOf(deps, principal)) !== stampOf(read)) throw new AppError('CONFLICT', { reason: 'read-access-changed' });
  }
  await recordDelivery(deps.audit, { actorId: principal.id, actorRole: principal.role, action: 'admin.overview.read', result: 'success', traceId }, deps.logger);
  return answer;
}
