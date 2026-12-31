import { adminAiConnectionTestResponseSchema, adminAiDataResponseSchema, adminSettingSchema, adminSettingsResponseSchema, auditRetentionSettingSchema, dayRetentionSettingSchema, threadRetentionSettingSchema, EXPORT_RETENTION_KEY, DELETED_RETENTION_KEY, type AiConnectionProbe, type AiDataFacts, type AiFeature, type AiStatusResponse, type ThreadRetention } from '@neburyx/contracts';
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { aiDataPolicyOf } from './ai-data.js';
import { shownThreadRetention, threadRetentionSetting } from './thread-retention.js';
import { changeSetting } from './change.js';
import { ADMIN_AI_CONNECTION_TEST_URL, createConnectionTestSlot, testConnection } from './connection-test.js';
import type { SettingsStore } from '../db/settings-repository.js';
import type { AssistantChatPresence } from '../db/thread-removal-repository.js';
import { AppError } from '../errors.js';
import { principalOf } from '../identity/request-principal.js';
import { requireAdministrator } from '../investigations/oversight-list.js';
import type { AiEnablement } from '../profile/ai-enablement.js';
import type { AuditSink, Seams } from '../seams/seams.js';
import { shownDayRetention } from './day-retention.js';
import type { MappingModel } from '../mapping/model.js';
import { shownRetention } from './retention.js';
import { settingStates } from './state.js';

export const ADMIN_SETTINGS_URL = '/v1/admin/settings';
export const ADMIN_AI_DATA_URL = '/v1/admin/ai-data';

export interface SettingsRoutesDeps {
  /** Whether a console exists: a person can sign in. */
  readonly signIn: boolean;
  readonly seams: Pick<Seams, 'policy' | 'audit'>;
  /** The trail a change is recorded in, through the change's own transaction. */
  readonly changeAudit: AuditSink;
  /** Looks at the person again, as the last thing before a change is kept. */
  readonly beforeWriteOf: (request: FastifyRequest) => () => Promise<void>;
  readonly logger: FastifyBaseLogger;
  readonly store: SettingsStore & AssistantChatPresence;
  readonly enablement: AiEnablement;
  readonly configured: () => AiStatusResponse;
  /** Absent when no AI feature is part of this deployment. */
  readonly aiData: (() => AiDataFacts) | undefined;
  /** Absent with `aiData`. */
  readonly probes: ((features: readonly AiFeature[]) => readonly AiConnectionProbe[]) | undefined;
  /** The writer that stores the events of a connection test before it returns. */
  readonly testAudit: AuditSink;
  readonly signalOf: (request: FastifyRequest) => AbortSignal;
  /** The days of the retention variable when the deployment sets it. */
  readonly pinnedRetention: number | undefined;
  /** The chat rule of the variable when the deployment sets it. */
  readonly pinnedThreadRetention?: ThreadRetention | undefined;
  readonly mapping: MappingModel;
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
    const [saved, changes, retention, exportRetention, deletedRetention] = await Promise.all([deps.store.readSettings(), deps.store.readSettingChanges(), shownRetention(deps.pinnedRetention, deps.store), shownDayRetention(deps, EXPORT_RETENTION_KEY), shownDayRetention(deps, DELETED_RETENTION_KEY)]);
    const threadRetention = (await deps.store.hasAssistantChats()) ? await threadRetentionSetting({ pinned: deps.pinnedThreadRetention, store: deps.store }) : undefined;
    return adminSettingsResponseSchema.parse({ threadRetention, items: settingStates({ enablement: deps.enablement, configured: deps.configured(), saved }), retention, exportRetention, deletedRetention, changes });
  });
  app.get(ADMIN_AI_DATA_URL, { exposeHeadRoute: false, config: { permission: 'principal' } }, async (request) => {
    await requireConsole(deps, request);
    if (!noQuerySchema.safeParse(request.query).success) throw new AppError('INVALID_REQUEST');
    const threadRetention = await shownThreadRetention({ pinned: deps.pinnedThreadRetention, store: deps.store });
    return adminAiDataResponseSchema.parse({ policy: aiDataPolicyOf({ facts: deps.aiData?.(), enablement: deps.enablement, configured: deps.configured(), threadRetention }) });
  });
  const testSlot = createConnectionTestSlot();
  app.post(ADMIN_AI_CONNECTION_TEST_URL, { config: { permission: 'principal' } }, async (request) => {
    await requireConsole(deps, request);
    if (!noQuerySchema.safeParse(request.query).success || request.body !== undefined) throw new AppError('INVALID_REQUEST');
    const policy = aiDataPolicyOf({ facts: deps.aiData?.(), enablement: deps.enablement, configured: deps.configured() });
    const configured = policy?.features.flatMap((item) => (item.state === 'configured' ? [item.feature] : [])) ?? [];
    const probes = configured.length === 0 ? [] : (deps.probes?.(configured) ?? []);
    return adminAiConnectionTestResponseSchema.parse(await testConnection({ slot: testSlot, probes, audit: deps.testAudit, beforeSend: deps.beforeWriteOf(request), principal: principalOf(request), traceId: request.id, signal: deps.signalOf(request) }));
  });
  app.put(`${ADMIN_SETTINGS_URL}/:key`, { config: { permission: 'principal' } }, async (request) => {
    await requireConsole(deps, request);
    return z.union([adminSettingSchema, auditRetentionSettingSchema, dayRetentionSettingSchema, threadRetentionSettingSchema]).parse(await changeSetting(deps, request));
  });
}
