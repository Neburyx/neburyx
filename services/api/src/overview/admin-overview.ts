import { ADMIN_OVERVIEW_ACTIVE_DAYS, adminOverviewResponseSchema, type AdminOverviewResponse, type OverviewUsers, type ProfileExtension } from '@neburyx/contracts';
import { recordDelivery } from '../audit/delivery.js';
import type { AuditSink, Principal } from '../seams/seams.js';

/** The longest one part of the overview may take to read; past it the part is unknown. */
export const OVERVIEW_PART_TIMEOUT_MS = 5_000;

const DAY_MS = 86_400_000;

interface Deps {
  readonly directory: ProfileExtension['userDirectory'];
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
  const timeoutMs = deps.timeoutMs ?? OVERVIEW_PART_TIMEOUT_MS;

  /** A part that fails or takes too long is null, never a zero. */
  async function part<T>(name: string, read: () => Promise<T>): Promise<T | null> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timed out')), timeoutMs);
      });
      return await Promise.race([read(), late]);
    } catch {
      deps.logger.warn({ event: 'overview.part_failed', part: name, traceId }, 'a part of the overview could not be read');
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  const users = await part('users', async (): Promise<OverviewUsers> => {
    if (deps.directory === undefined) throw new Error('no user directory');
    const activeSince = new Date(deps.clock() - ADMIN_OVERVIEW_ACTIVE_DAYS * DAY_MS).toISOString();
    const read = await deps.directory({ after: undefined, limit: 0, readable: [], activeSince, timeoutMs });
    if (read.active === undefined) throw new Error('the directory counted no activity');
    return { total: read.total, active: read.active };
  });
  const answer = adminOverviewResponseSchema.parse({ users });
  await confirm();
  await recordDelivery(deps.audit, { actorId: principal.id, actorRole: principal.role, action: 'admin.overview.read', result: 'success', traceId }, deps.logger);
  return answer;
}
