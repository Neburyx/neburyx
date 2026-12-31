import { AUDIT_RETENTION_KEY, DAY_RETENTION_KEYS, DELETED_RETENTION_KEY, EXPORT_RETENTION_KEY, auditRetentionWriteRequestSchema, dayRetentionWriteRequestSchema, THREAD_RETENTION_KEY, threadRetentionWriteRequestSchema, type ThreadRetention, type ThreadRetentionSetting, type DayRetentionSetting, settingKeySchema, settingWriteRequestSchema, type AdminSetting, type DayRetentionKey, type AuditDetail, type AuditTransaction, type AuditRetentionSetting, type SettingKey } from '@neburyx/contracts';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { retentionOf } from '../mapping/retention.js';
import { removeKeptChatsOn } from '../db/thread-removal-repository.js';
import { AppError } from '../errors.js';
import { principalOf } from '../identity/request-principal.js';
import type { SettingsRoutesDeps } from './routes.js';
import { settingState } from './state.js';

type AuditSettingChange = Extract<AuditDetail, { setting: unknown }>['setting'];

const noQuerySchema = z.strictObject({});
const UNCHANGEABLE = { deployment: 'setting-pinned', 'no-provider': 'setting-no-provider', 'not-configured': 'setting-not-configured' } as const;
const paramsSchema = z.strictObject({ key: z.union([settingKeySchema, z.literal(AUDIT_RETENTION_KEY), z.literal(EXPORT_RETENTION_KEY), z.literal(DELETED_RETENTION_KEY), z.literal(THREAD_RETENTION_KEY)]) });
const isDayKey = (key: string): key is DayRetentionKey => (DAY_RETENTION_KEYS as readonly string[]).includes(key);

/** A person confirmed the change to clearing, so what was kept goes with it, in the same transaction: nothing is saved unless all of it goes and is recorded. */
async function removeAtSave(deps: SettingsRoutesDeps, request: FastifyRequest, transaction: AuditTransaction): Promise<void> {
  if ((await removeKeptChatsOn(transaction)) === 0) return;
  const principal = principalOf(request);
  await deps.changeAudit.record({ actorId: principal.id, actorRole: principal.role, action: 'assistant.thread.removed', result: 'success', traceId: request.id, detail: { threadRemoval: { rule: 'clear', origin: 'console' } } }, { transaction }).catch(() => {
    throw new AppError('AUDIT_UNAVAILABLE');
  });
}

async function changeThreadRetention(deps: SettingsRoutesDeps, request: FastifyRequest): Promise<ThreadRetentionSetting> {
  if (!(await deps.store.hasAssistantChats())) throw new AppError('NOT_FOUND');
  const body = threadRetentionWriteRequestSchema.safeParse(request.body);
  if (!noQuerySchema.safeParse(request.query).success || !body.success) throw new AppError('INVALID_REQUEST');
  if (deps.pinnedThreadRetention !== undefined) throw new AppError('CONFLICT', { reason: UNCHANGEABLE.deployment });
  const { value, expectedVersion } = body.data;
  const written = await writeAudited(deps, request, THREAD_RETENTION_KEY, body.data);
  const version = written ?? expectedVersion;
  const saved = version === 1 ? null : value;
  return { rule: value, origin: saved === null ? 'default' : 'console', saved, savedUnreadable: false, version, changeable: true };
}

/** The change and its event, which commit together or not at all. Returns the version written, or nothing when the value asked for is the one in force. */
async function writeAudited(deps: SettingsRoutesDeps, request: FastifyRequest, key: SettingKey | typeof AUDIT_RETENTION_KEY | DayRetentionKey | typeof THREAD_RETENTION_KEY, { value, expectedVersion }: { readonly value: boolean | number | ThreadRetention; readonly expectedVersion: number }): Promise<number | undefined> {
  const principal = principalOf(request);
  const look = deps.beforeWriteOf(request);
  let written: number | undefined;
  const outcome = await deps.store.writeSetting({
    key,
    value,
    expectedVersion,
    userId: principal.id,
    async beforeCommit({ from, version }, transaction) {
      // the person first: a refusal records its own event, which would wait for this one's transaction
      await look();
      written = version;
      // the key decides the kind of both values, and the schema of the event refuses a mismatch
      const event = { actorId: principal.id, actorRole: principal.role, action: 'admin.settings.update', result: 'success', resourceType: 'setting', resourceRef: key, traceId: request.id, detail: { setting: { key, from, to: value, version } as AuditSettingChange } } as const;
      await deps.changeAudit.record(event, { transaction }).catch(() => {
        throw new AppError('AUDIT_UNAVAILABLE');
      });
      if (key === THREAD_RETENTION_KEY && value === 'clear') await removeAtSave(deps, request, transaction);
    },
  });
  if (outcome === 'stale') throw new AppError('CONFLICT');
  return written;
}

async function changeRetention(deps: SettingsRoutesDeps, request: FastifyRequest): Promise<AuditRetentionSetting> {
  const body = auditRetentionWriteRequestSchema.safeParse(request.body);
  if (!noQuerySchema.safeParse(request.query).success || !body.success) throw new AppError('INVALID_REQUEST');
  if (deps.pinnedRetention !== undefined) throw new AppError('CONFLICT', { reason: UNCHANGEABLE.deployment });
  const { value, expectedVersion } = body.data;
  const written = await writeAudited(deps, request, AUDIT_RETENTION_KEY, body.data);
  // answered from the write itself, as for a switch: nothing to write leaves the version the change was made from
  const version = written ?? expectedVersion;
  const saved = version === 1 ? null : value;
  return { days: value, origin: saved === null ? 'default' : 'console', saved, savedUnreadable: false, version, changeable: true, asOf: new Date().toISOString() };
}

async function changeDayRetention(deps: SettingsRoutesDeps, request: FastifyRequest, key: DayRetentionKey): Promise<DayRetentionSetting> {
  const body = dayRetentionWriteRequestSchema.safeParse(request.body);
  if (!noQuerySchema.safeParse(request.query).success || !body.success) throw new AppError('INVALID_REQUEST');
  if (retentionOf(deps.mapping).pinned?.includes(key) === true) throw new AppError('CONFLICT', { reason: UNCHANGEABLE.deployment });
  const { value, expectedVersion } = body.data;
  const written = await writeAudited(deps, request, key, body.data);
  const version = written ?? expectedVersion;
  const saved = version === 1 ? null : value;
  return { days: value, origin: saved === null ? 'default' : 'console', saved, savedUnreadable: false, version, changeable: true };
}

async function stateNow(deps: SettingsRoutesDeps, key: SettingKey): Promise<AdminSetting> {
  return settingState(key, { enablement: deps.enablement, configured: deps.configured(), saved: await deps.store.readSettings() });
}

export async function changeSetting(deps: SettingsRoutesDeps, request: FastifyRequest): Promise<AdminSetting | AuditRetentionSetting | DayRetentionSetting | ThreadRetentionSetting> {
  const params = paramsSchema.safeParse(request.params);
  if (!params.success) throw new AppError('NOT_FOUND');
  const { key } = params.data;
  if (key === AUDIT_RETENTION_KEY) return changeRetention(deps, request);
  if (isDayKey(key)) return changeDayRetention(deps, request, key);
  if (key === THREAD_RETENTION_KEY) return changeThreadRetention(deps, request);
  const body = settingWriteRequestSchema.safeParse(request.body);
  if (!noQuerySchema.safeParse(request.query).success || !body.success) throw new AppError('INVALID_REQUEST');
  const before = await stateNow(deps, key);
  const { reason } = before;
  if (reason !== null && reason !== 'console') throw new AppError('CONFLICT', { reason: UNCHANGEABLE[reason] });
  // answered from the write itself: a read after the commit could fail and tell the person that a saved change was not
  const written = await writeAudited(deps, request, key, body.data);
  // nothing to write leaves the setting as it was read
  if (written === undefined) return before;
  return settingState(key, { enablement: deps.enablement, configured: deps.configured(), saved: { [key]: { value: body.data.value, version: written } } });
}
