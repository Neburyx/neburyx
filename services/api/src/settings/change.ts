import { settingKeySchema, settingWriteRequestSchema, type AdminSetting, type SettingKey } from '@neburyx/contracts';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '../errors.js';
import { principalOf } from '../identity/request-principal.js';
import type { SettingsRoutesDeps } from './routes.js';
import { settingState } from './state.js';

const noQuerySchema = z.strictObject({});
const UNCHANGEABLE = { deployment: 'setting-pinned', 'no-provider': 'setting-no-provider', 'not-configured': 'setting-not-configured' } as const;
const paramsSchema = z.strictObject({ key: settingKeySchema });

async function stateNow(deps: SettingsRoutesDeps, key: SettingKey): Promise<AdminSetting> {
  return settingState(key, { enablement: deps.enablement, configured: deps.configured(), saved: await deps.store.readSettings() });
}

export async function changeSetting(deps: SettingsRoutesDeps, request: FastifyRequest): Promise<AdminSetting> {
  const principal = principalOf(request);
  const params = paramsSchema.safeParse(request.params);
  if (!params.success) throw new AppError('NOT_FOUND');
  const body = settingWriteRequestSchema.safeParse(request.body);
  if (!noQuerySchema.safeParse(request.query).success || !body.success) throw new AppError('INVALID_REQUEST');
  const { key } = params.data;
  const before = await stateNow(deps, key);
  const { reason } = before;
  if (reason !== null && reason !== 'console') throw new AppError('CONFLICT', { reason: UNCHANGEABLE[reason] });
  const look = deps.beforeWriteOf(request);
  let written: number | undefined;
  const outcome = await deps.store.writeSetting({
    key,
    ...body.data,
    userId: principal.id,
    async beforeCommit({ from, version }, transaction) {
      // the person first: a refusal records its own event, which would wait for this one's transaction
      await look();
      written = version;
      const event = { actorId: principal.id, actorRole: principal.role, action: 'admin.settings.update', result: 'success', resourceType: 'setting', resourceRef: key, traceId: request.id, detail: { setting: { key, from, to: body.data.value, version } } } as const;
      await deps.changeAudit.record(event, { transaction }).catch(() => {
        throw new AppError('AUDIT_UNAVAILABLE');
      });
    },
  });
  if (outcome === 'stale') throw new AppError('CONFLICT');
  // answered from the write itself: a read after the commit could fail and tell the person that a saved change was not
  // nothing to write leaves the setting as it was read
  if (written === undefined) return before;
  return settingState(key, { enablement: deps.enablement, configured: deps.configured(), saved: { [key]: { value: body.data.value, version: written } } });
}
