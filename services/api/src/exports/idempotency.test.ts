import { communityDecision } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../errors.js';
import type { Principal } from '../seams/seams.js';
import { runOnce } from './idempotency.js';

const principal = { id: 'u-1', role: 'investigator' } as unknown as Principal;

function deps(started: { outcome: 'replay'; statusCode: number; response: unknown; policyVersion: string }) {
  return {
    store: { startIdempotent: vi.fn(async () => started), finishIdempotent: vi.fn(async () => undefined), forgetIdempotent: vi.fn(async () => undefined) },
    policy: { authorizeSource: async () => ({ allowed: true as const }) },
  };
}

const call = (onReplay?: () => Promise<void>) => ({ principal, sourceId: 'demo', key: 'k'.repeat(16), fingerprint: 'f', stillReadable: async () => true, ...(onReplay === undefined ? {} : { onReplay }) });
const never = (): Promise<never> => Promise.reject(new Error('the work must not run on a replay'));

describe('a stored answer made before the version of the source was kept', () => {
  const stored = { outcome: 'replay' as const, statusCode: 200, response: { data: 1 }, policyVersion: 'none' };
  const signedIn = { ...principal, grantsVersion: 1 };
  const version = 'investigator.g1.s0.m0';
  const roles = {
    authorizeSource: async () => ({ allowed: true as const }),
    decidePerson: async () => ({ ...communityDecision(), policyVersion: 'investigator.g1' }),
    decideSource: async () => ({ ...communityDecision(), sensitiveGrant: false, policyVersion: version }),
  };

  it('is not replayed to a signed-in person', async () => {
    const held = { ...deps(stored), policy: roles };
    await expect(runOnce(held, { ...call(), principal: signedIn }, never, () => undefined)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(held.store.startIdempotent).toHaveBeenCalledWith(expect.objectContaining({ policyVersion: version }));
  });

  it('is replayed to a person no sign-in resolved', async () => {
    await expect(runOnce(deps(stored), call(), never, () => undefined)).resolves.toMatchObject({ replayed: true });
  });
});

describe('runOnce on a replay', () => {
  it('hands out a stored answer only after the event of the delivery has been stored, and leaves the record in place when that fails', async () => {
    const order: string[] = [];
    const held = deps({ outcome: 'replay', statusCode: 200, response: { data: 1 }, policyVersion: 'none' });
    const answer = await runOnce(held, call(async () => void order.push('event')), never, () => undefined);
    expect(answer).toEqual({ statusCode: 200, body: { data: 1 }, replayed: true });
    expect(order).toEqual(['event']);
    const refused = deps({ outcome: 'replay', statusCode: 200, response: { data: 1 }, policyVersion: 'none' });
    await expect(runOnce(refused, call(() => Promise.reject(new AppError('AUDIT_UNAVAILABLE'))), never, () => undefined)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(refused.store.forgetIdempotent).not.toHaveBeenCalled();
    expect(refused.store.finishIdempotent).not.toHaveBeenCalled();
  });

  it('does not ask for an event when the stored answer is a refusal, which holds no data, and asks after the access check, not before', async () => {
    const onReplay = vi.fn(async () => undefined);
    const refusal = deps({ outcome: 'replay', statusCode: 404, response: { error: {} }, policyVersion: 'none' });
    expect((await runOnce(refusal, call(onReplay), never, () => undefined)).statusCode).toBe(404);
    expect(onReplay).not.toHaveBeenCalled();
    const denied = { ...deps({ outcome: 'replay', statusCode: 200, response: {}, policyVersion: 'none' }), policy: { authorizeSource: async () => ({ allowed: false as const, reason: 'no' }) } };
    await expect(runOnce(denied, call(onReplay), never, () => undefined)).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    expect(onReplay).not.toHaveBeenCalled();
  });
});
