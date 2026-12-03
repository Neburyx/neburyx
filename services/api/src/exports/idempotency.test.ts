import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../errors.js';
import type { Principal } from '../seams/seams.js';
import { runOnce } from './idempotency.js';

const principal = { id: 'u-1', role: 'investigator' } as unknown as Principal;

function deps(started: { outcome: 'replay'; statusCode: number; response: unknown; policyVersion: string }) {
  return {
    store: { startIdempotent: vi.fn(async () => started), finishIdempotent: vi.fn(async () => undefined), forgetIdempotent: vi.fn(async () => undefined) },
    policy: { authorizeSource: async () => ({ allowed: true as const }) },
    policyVersion: () => 'v1',
  };
}

const call = (onReplay?: () => Promise<void>) => ({ principal, sourceId: 'demo', key: 'k'.repeat(16), fingerprint: 'f', stillReadable: async () => true, ...(onReplay === undefined ? {} : { onReplay }) });
const never = (): Promise<never> => Promise.reject(new Error('the work must not run on a replay'));

describe('runOnce on a replay', () => {
  it('hands out a stored answer only after the event of the delivery has been stored, and leaves the record in place when that fails', async () => {
    const order: string[] = [];
    const held = deps({ outcome: 'replay', statusCode: 200, response: { data: 1 }, policyVersion: 'v1' });
    const answer = await runOnce(held, call(async () => void order.push('event')), never, () => undefined);
    expect(answer).toEqual({ statusCode: 200, body: { data: 1 }, replayed: true });
    expect(order).toEqual(['event']);
    const refused = deps({ outcome: 'replay', statusCode: 200, response: { data: 1 }, policyVersion: 'v1' });
    await expect(runOnce(refused, call(() => Promise.reject(new AppError('AUDIT_UNAVAILABLE'))), never, () => undefined)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(refused.store.forgetIdempotent).not.toHaveBeenCalled();
    expect(refused.store.finishIdempotent).not.toHaveBeenCalled();
  });

  it('does not ask for an event when the stored answer is a refusal, which holds no data, and asks after the access check, not before', async () => {
    const onReplay = vi.fn(async () => undefined);
    const refusal = deps({ outcome: 'replay', statusCode: 404, response: { error: {} }, policyVersion: 'v1' });
    expect((await runOnce(refusal, call(onReplay), never, () => undefined)).statusCode).toBe(404);
    expect(onReplay).not.toHaveBeenCalled();
    const denied = { ...deps({ outcome: 'replay', statusCode: 200, response: {}, policyVersion: 'v1' }), policy: { authorizeSource: async () => ({ allowed: false as const, reason: 'no' }) } };
    await expect(runOnce(denied, call(onReplay), never, () => undefined)).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    expect(onReplay).not.toHaveBeenCalled();
  });
});
