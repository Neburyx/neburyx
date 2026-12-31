import { adminSettingSchema, adminSettingsResponseSchema, type AiStatusResponse } from '@neburyx/contracts';
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { changeSetting } from './change.js';
import type { SettingsStore } from '../db/settings-repository.js';
import { AppError } from '../errors.js';
import { principalOf } from '../identity/request-principal.js';
import { requireAdministrator } from '../investigations/oversight-list.js';
import type { AiEnablement } from '../profile/ai-enablement.js';
import type { AuditSink, Seams } from '../seams/seams.js';
import { settingStates } from './state.js';

export const ADMIN_SETTINGS_URL = '/v1/admin/settings';

export interface SettingsRoutesDeps {
  /** Whether a console exists: a person can sign in. */
  readonly signIn: boolean;
  readonly seams: Pick<Seams, 'policy' | 'audit'>;
  /** The trail a change is recorded in, through the change's own transaction. */
  readonly changeAudit: AuditSink;
  /** Looks at the person again, as the last thing before a change is kept. */
  readonly beforeWriteOf: (request: FastifyRequest) => () => Promise<void>;
  readonly logger: FastifyBaseLogger;
  readonly store: SettingsStore;
  readonly enablement: AiEnablement;
  readonly configured: () => AiStatusResponse;
}

const ACTION = 'access.denied';
const noQuerySchema = z.strictObject({});

async function requireConsole(deps: SettingsRoutesDeps, request: FastifyRequest): Promise<void> {
  const principal = principalOf(request);
  // the local workspace principal has the Administrator role too, but it has no signed-in person
  if (!deps.signIn || principal.grantsVersion === undefined) {
    await deps.seams.audit.record({ actorId: principal.id, actorRole: principal.role, action: ACTION, result: 'denied', traceId: request.id }).catch(() => undefined);
    throw new AppError('ACCESS_DENIED');
  }
  await requireAdministrator({ policy: deps.seams.policy, refusalAudit: deps.seams.audit, logger: deps.logger }, { principal, traceId: request.id, action: ACTION });
}

export function mountSettingsRoutes(app: FastifyInstance, deps: SettingsRoutesDeps): void {
  app.get(ADMIN_SETTINGS_URL, { exposeHeadRoute: false, config: { permission: 'principal' } }, async (request) => {
    await requireConsole(deps, request);
    if (!noQuerySchema.safeParse(request.query).success) throw new AppError('INVALID_REQUEST');
    const [saved, changes] = await Promise.all([deps.store.readSettings(), deps.store.readSettingChanges()]);
    return adminSettingsResponseSchema.parse({ items: settingStates({ enablement: deps.enablement, configured: deps.configured(), saved }), changes });
  });
  app.put(`${ADMIN_SETTINGS_URL}/:key`, { config: { permission: 'principal' } }, async (request) => {
    await requireConsole(deps, request);
    return adminSettingSchema.parse(await changeSetting(deps, request));
  });
}
