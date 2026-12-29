import { createHash } from 'node:crypto';
import { communityDecision } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import { replayRefusal } from '../audit/delivery.js';
import { AppError } from '../errors.js';
import type { Principal } from '../seams/seams.js';
import { notingRefusals } from '../seams/refusal-note.js';
import { memoryExports } from '../testing/memory-exports.js';
import { sourceVersionOf } from '../identity/source-decision.js';
import { changingRule } from '../testing/changing-rule.js';
import { hiddenMapping, markedEntities } from '../testing/hidden-types-fixtures.js';
import { fingerprintOf, replayedSourceOf, runOnce, type ReplayedUnder } from './idempotency.js';

type Refused = { readonly event: { readonly action: string } | undefined; readonly sourceConfigured: boolean };

const principal = { id: 'u-1', role: 'investigator' } as unknown as Principal;

function deps(started: { outcome: 'replay'; statusCode: number; response: unknown; policyVersion: string }) {
  return {
    store: { startIdempotent: vi.fn(async () => started), finishIdempotent: vi.fn(async () => undefined), forgetIdempotent: vi.fn(async () => undefined) },
    policy: { authorizeSource: async () => ({ allowed: true as const }) },
  };
}

const call = (onReplay?: () => Promise<void>, onRefused: (refused: Refused) => void = () => undefined) => ({ traceId: 't', principal, sourceId: 'demo', key: 'k'.repeat(16), fingerprint: 'f', sourceConfigured: async () => true, stillReadable: async (): Promise<boolean | 'unavailable'> => true, onRefused, ...(onReplay === undefined ? {} : { onReplay }) });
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

describe('a stored answer made under another rule', () => {
  const person: Principal = { ...principal, role: 'investigator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] };
  const vault = { entityTypes: ['vault'], relationshipTypes: [] };
  const item = { entityTypes: ['item'], relationshipTypes: [] };

  it.each([
    ['a rule that was added', undefined, vault],
    ['a rule that hides something else', vault, item],
    ['a rule that was taken back', vault, undefined],
  ])('is not replayed after %s', async (_name, made, asked) => {
    const rule = changingRule(hiddenMapping(), made);
    const stored = { outcome: 'replay' as const, statusCode: 200, response: { data: 1 }, policyVersion: await sourceVersionOf(rule.policy, { principal: person, sourceId: 'demo' }, rule.declaredTypesOf) };
    const held = { ...deps(stored), policy: rule.policy, declaredTypesOf: rule.declaredTypesOf };
    // what the stored success holds may be shown, so that only the version decides
    const repeat = () => runOnce(held, { ...call(), principal: person, shownUnderRestriction: async () => true }, never, () => undefined);
    await expect(repeat()).resolves.toMatchObject({ replayed: true });
    rule.change(asked);
    await expect(repeat()).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});

describe('a stored answer made under other personal marks', () => {
  const person: Principal = { ...principal, role: 'investigator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] };

  it('is not replayed once a property is newly marked, and neither the refusal nor what is told of it holds a value of the stored answer', async () => {
    const rule = changingRule(hiddenMapping());
    const made = await sourceVersionOf(rule.policy, { principal: person, sourceId: 'demo' }, rule.declaredTypesOf);
    const held = { ...deps({ outcome: 'replay', statusCode: 200, response: { alias: 'CANARY-VALUE' }, policyVersion: made }), policy: rule.policy, declaredTypesOf: rule.declaredTypesOf };
    const delivered = vi.fn(async () => undefined);
    const refused = vi.fn();
    await expect(runOnce(held, { ...call(delivered, refused), principal: person }, never, () => undefined)).resolves.toMatchObject({ replayed: true, body: { alias: 'CANARY-VALUE' } });
    delivered.mockClear();
    rule.remark(hiddenMapping(markedEntities({ person: ['alias'] })));
    const error = await runOnce(held, { ...call(delivered, refused), principal: person }, never, () => undefined).catch((thrown: unknown) => thrown);
    expect(error).toMatchObject({ code: 'CONFLICT' });
    expect(JSON.stringify([error, String(error), refused.mock.calls])).not.toContain('CANARY-VALUE');
    expect(delivered).not.toHaveBeenCalled();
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
    await expect(runOnce(denied, call(onReplay), never, () => undefined)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(onReplay).not.toHaveBeenCalled();
  });
});

describe('a repeated request that is refused', () => {
  const noPolicy = { authorizeSource: async () => ({ allowed: false as const, reason: 'no' }) };
  const kept = (statusCode: number, action?: string, policyVersion = 'none') => ({ outcome: 'replay' as const, statusCode, response: { kept: statusCode }, policyVersion, ...(action === undefined ? {} : { denied: { action } }) });

  async function repeated(started: ReturnType<typeof kept>, over: Partial<ReturnType<typeof call>> & { readonly policy?: typeof noPolicy } = {}) {
    const refused: Refused[] = [];
    const { policy, ...changed } = over;
    const held = { ...deps(started), ...(policy === undefined ? {} : { policy }) };
    const answer = await runOnce(held, { ...call(undefined, (told) => void refused.push(told)), ...changed }, never, () => undefined).then(
      (made) => ({ statusCode: made.statusCode, body: made.body }),
      (error: unknown) => ({ error: (error as AppError).code }),
    );
    return { answer, refused };
  }
  const told = (action: string | undefined, sourceConfigured = true) => [{ event: action === undefined ? undefined : { action }, sourceConfigured }];

  it('answers a stored refusal of access as it was and records it under its own action again', async () => {
    expect(await repeated(kept(404, 'entity.load'))).toEqual({ answer: { statusCode: 404, body: { kept: 404 } }, refused: told('entity.load') });
  });

  it('makes the not-found of a call refused the source from the start anew, never the kept body, and records it as the first call did', async () => {
    expect(await repeated(kept(404, 'entity.load', 'refused'), { policy: noPolicy })).toEqual({ answer: { error: 'NOT_FOUND' }, refused: told('entity.load') });
    // one kept with no event writes none
    expect(await repeated(kept(404, undefined, 'refused'), { policy: noPolicy })).toEqual({ answer: { error: 'NOT_FOUND' }, refused: [] });
  });

  it('sends the kept answer of another refusal of a call refused the source from the start while it is still refused', async () => {
    expect(await repeated(kept(403, 'export.create', 'refused'), { policy: noPolicy })).toEqual({ answer: { statusCode: 403, body: { kept: 403 } }, refused: told('export.create') });
  });

  it('answers a stored success as a source that is not there once the source is not readable, with a denied replay', async () => {
    expect(await repeated(kept(200), { policy: noPolicy })).toEqual({ answer: { error: 'NOT_FOUND' }, refused: told(undefined) });
    expect(await repeated(kept(200), { sourceConfigured: async () => false })).toEqual({ answer: { error: 'NOT_FOUND' }, refused: told(undefined, false) });
  });

  it('answers ACCESS_DENIED for another loss, returned or thrown by the check, with a denied replay', async () => {
    expect(await repeated(kept(200), { stillReadable: async () => false })).toEqual({ answer: { error: 'ACCESS_DENIED' }, refused: told(undefined) });
    expect(await repeated(kept(200), { stillReadable: () => Promise.reject(new AppError('ACCESS_DENIED')) })).toEqual({ answer: { error: 'ACCESS_DENIED' }, refused: told(undefined) });
  });

  it('records nothing when the check of the other loss fails for another reason', async () => {
    expect(await repeated(kept(200), { stillReadable: () => Promise.reject(new AppError('INTERNAL_ERROR')) })).toEqual({ answer: { error: 'INTERNAL_ERROR' }, refused: [] });
  });

  it('sends a stored refusal that was not for access again with no event, whatever the check of another loss says', async () => {
    expect(await repeated(kept(400))).toEqual({ answer: { statusCode: 400, body: { kept: 400 } }, refused: [] });
    expect(await repeated(kept(400), { stillReadable: async () => false })).toEqual({ answer: { statusCode: 400, body: { kept: 400 } }, refused: [] });
  });

  it.each([400, 404])('answers a stored %i alike whether or not it was one of access, once the source is lost or gone, so a repeat tells nothing the first answer did not', async (status) => {
    for (const lost of [{ policy: noPolicy }, { sourceConfigured: async () => false }]) {
      const [marked, unmarked] = [await repeated(kept(status, 'pattern.run'), lost), await repeated(kept(status), lost)];
      expect(marked.answer).toEqual({ error: 'NOT_FOUND' });
      expect(unmarked.answer).toEqual(marked.answer);
    }
  });

  it.each([400, 404])('answers a stored %i alike whether or not it was one of access, once the policy changed', async (status) => {
    const [marked, unmarked] = [await repeated(kept(status, 'pattern.run', 'g1')), await repeated(kept(status, undefined, 'g1'))];
    expect(marked.answer).toEqual({ error: 'CONFLICT' });
    expect(unmarked.answer).toEqual(marked.answer);
  });

  it('records a lost source under the refusal it repeats only where the answer is the same not-found, and as a refused replay where a stored answer is not sent', async () => {
    const gone = { sourceConfigured: async () => false };
    expect((await repeated(kept(404, 'entity.load'), gone)).refused).toEqual(told('entity.load', false));
    expect((await repeated(kept(200, 'pattern.run'), gone)).refused).toEqual(told(undefined, false));
    expect((await repeated(kept(403, 'entity.load'), gone)).refused).toEqual(told(undefined, false));
  });

  it('leaves the event to a check that records its own refusal, and records nothing for a loss that is not of access', async () => {
    const sink = notingRefusals({ record: () => Promise.resolve() });
    const own = async () => {
      await sink.record({ actorId: 'u-1', actorRole: 'viewer', action: 'evidence.pack.create', result: 'denied', traceId: 't' });
      return false;
    };
    expect(await repeated(kept(200), { stillReadable: own })).toEqual({ answer: { error: 'ACCESS_DENIED' }, refused: [] });
    expect(await repeated(kept(200), { stillReadable: async () => 'unavailable' as const })).toEqual({ answer: { error: 'ACCESS_DENIED' }, refused: [] });
  });

  it('records a stored success that held a denied event again', async () => {
    expect(await repeated(kept(200, 'pattern.run'))).toEqual({ answer: { statusCode: 200, body: { kept: 200 } }, refused: told('pattern.run') });
  });

  it('keeps with the answer what the denied event of the work named, and none where it recorded none', async () => {
    const sink = notingRefusals({ record: () => Promise.resolve() });
    const finished = async (result: 'denied' | 'refused', fails: boolean) => {
      const store = { startIdempotent: vi.fn(async () => ({ outcome: 'new' as const, claim: 'c1' })), finishIdempotent: vi.fn(async () => undefined), forgetIdempotent: vi.fn(async () => undefined) };
      const work = async () => {
        await sink.record({ actorId: 'u-1', actorRole: 'investigator', action: 'entity.load', result, sourceId: 'demo', resourceType: 'investigation', resourceRef: 'i-1', traceId: 't' });
        if (fails) throw new AppError('NOT_FOUND');
        return { statusCode: 200, body: {}, replayed: false };
      };
      await runOnce({ ...deps(kept(200)), store }, call(), work, () => ({ statusCode: 404, body: {} })).catch(() => undefined);
      return store.finishIdempotent.mock.calls[0]?.slice(3, 6);
    };
    const named = { action: 'entity.load', resourceType: 'investigation', resourceRef: 'i-1' };
    expect(await finished('denied', true)).toEqual([404, {}, named]);
    expect(await finished('denied', false)).toEqual([200, {}, named]);
    expect(await finished('refused', true)).toEqual([404, {}, undefined]);
    expect(await finished('refused', false)).toEqual([200, {}, undefined]);
  });

  it('keeps no event that work the answer only started wrote under a trace of its own', async () => {
    const sink = notingRefusals({ record: () => Promise.resolve() });
    const storedUnder = async (traceId: string) => {
      const store = { startIdempotent: vi.fn(async () => ({ outcome: 'new' as const, claim: 'c1' })), finishIdempotent: vi.fn(async () => undefined), forgetIdempotent: vi.fn(async () => undefined) };
      const work = async () => {
        await sink.record({ actorId: 'u-1', actorRole: 'investigator', action: 'entity.load', result: 'denied', traceId });
        return { statusCode: 200, body: {}, replayed: false };
      };
      await runOnce({ ...deps(kept(200)), store }, call(), work, () => undefined);
      return store.finishIdempotent.mock.calls[0]?.slice(3, 6);
    };
    expect(await storedUnder('run-7')).toEqual([200, {}, undefined]);
    expect(await storedUnder('t')).toEqual([200, {}, { action: 'entity.load' }]);
  });
});

describe('the answer kept under a key', () => {
  it('is not kept for a person who changed while its write waited, and the key is forgotten', async () => {
    let changed = false;
    const kept: unknown[] = [];
    const store = {
      startIdempotent: vi.fn(async () => ({ outcome: 'new' as const, claim: 'c1' })),
      // the write waits for its connection and its row, and asks its look once it has them
      finishIdempotent: async (_user: string, _key: string, _claim: string, statusCode: number, _response: unknown, _denied?: unknown, beforeWrite?: () => Promise<void>) => {
        changed = true;
        await beforeWrite?.();
        kept.push(statusCode);
      },
      forgetIdempotent: vi.fn(async () => undefined),
    };
    const refusal = new AppError('CONFLICT', { reason: 'read-access-changed' });
    const looked = { ...call(), beforeKeeping: () => (changed ? Promise.reject(refusal) : Promise.resolve()), lookRefused: () => changed };
    await expect(runOnce({ ...deps({ outcome: 'replay', statusCode: 200, response: {}, policyVersion: 'none' }), store }, looked, async () => ({ statusCode: 200, body: {}, replayed: false }), () => ({ statusCode: 409, body: {} }))).rejects.toBe(refusal);
    expect(kept).toEqual([]);
    expect(store.forgetIdempotent).toHaveBeenCalledWith('u-1', 'k'.repeat(16), 'c1');
  });
});

describe('the event of a refused replay', () => {
  const input = { route: 'template.run', traceId: 't', principal: { id: 'u-1', role: 'investigator' as const }, sourceId: 'demo' };

  it('is that of the refusal it repeats, or says a replay was refused and on which route, with the source only where it is configured', () => {
    const events: unknown[] = [];
    const told = replayRefusal({ ...input, sink: { record: (event) => Promise.resolve(void events.push(event)) }, logger: { warn: () => undefined } });
    told({ event: { action: 'entity.load', resourceType: 'investigation', resourceRef: 'i-1', detail: { evidencePackAccess: { cause: 'role' } } }, sourceConfigured: true });
    told({ event: undefined, sourceConfigured: false });
    expect(events).toEqual([
      { actorId: 'u-1', actorRole: 'investigator', action: 'entity.load', resourceType: 'investigation', resourceRef: 'i-1', detail: { evidencePackAccess: { cause: 'role' } }, result: 'denied', sourceId: 'demo', traceId: 't' },
      { actorId: 'u-1', actorRole: 'investigator', action: 'request.replay', result: 'denied', resourceType: 'template.run', traceId: 't' },
    ]);
  });

  it('is not waited for, and its loss is logged by its action and trace only', async () => {
    const warned: object[] = [];
    let reject: (error: Error) => void = () => undefined;
    const record = () => new Promise<void>((_resolve, fail) => (reject = fail));
    replayRefusal({ ...input, sink: { record }, logger: { warn: (fields) => void warned.push(fields) } })({ event: { action: 'entity.load' }, sourceConfigured: true });
    expect(warned).toEqual([]);
    reject(new Error('down'));
    await vi.waitFor(() => expect(warned).toEqual([{ event: 'delivery.audit_failed', action: 'entity.load', traceId: 't' }]));
  });
});

describe('a call that ends after its key was claimed again', () => {
  const answerOf = (of: string) => ({ statusCode: 201, body: { of }, replayed: false });

  /** A first call still running sixteen minutes on, the same key claimed by another request, and then the end of the first. */
  async function overtaken(endOfFirst: () => ReturnType<typeof answerOf>) {
    const store = memoryExports({ investigations: [], isDeleted: () => false });
    const held = { ...deps({ outcome: 'replay', statusCode: 200, response: {}, policyVersion: 'none' }), store };
    let release = (): void => undefined;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = runOnce(held, call(), async () => waiting.then(endOfFirst), () => undefined).catch(() => undefined);
    await vi.waitFor(() => expect(store.keys).toHaveLength(1));
    store.clock.now += 16 * 60_000;
    const other = { ...call(), fingerprint: 'other' };
    await runOnce(held, other, async () => answerOf('second'), () => undefined);
    release();
    await first;
    return runOnce(held, other, never, () => undefined);
  }

  it('does not put its answer on the key of the call that replaced it', async () => {
    expect(await overtaken(() => answerOf('first'))).toEqual({ statusCode: 201, body: { of: 'second' }, replayed: true });
  });

  it('does not forget the key of the call that replaced it when it failed', async () => {
    expect(
      await overtaken(() => {
        throw new Error('the first call failed late');
      }),
    ).toEqual({ statusCode: 201, body: { of: 'second' }, replayed: true });
  });
});

describe('a repeated request of a person the source’s decision hides a type from', () => {
  const hiding = { authorizeSource: async () => ({ allowed: true as const }), decideSource: async () => ({ ...communityDecision(), restrictedEntityTypes: ['vault'] }) };
  const declaredTypesOf = () => ({ entityTypes: new Set(['vault']), relationshipTypes: new Set<string>() });
  const stored = (statusCode: number) => ({ outcome: 'replay' as const, statusCode, response: { kept: statusCode }, policyVersion: 'none' });

  async function repeated(statusCode: number, shown: ((response: unknown, under: ReplayedUnder) => Promise<boolean>) | undefined, onReplay = vi.fn(async () => undefined)) {
    const refused: Refused[] = [];
    const held = { ...deps(stored(statusCode)), policy: hiding, declaredTypesOf };
    const answer = await runOnce(held, { ...call(onReplay, (told) => void refused.push(told)), ...(shown === undefined ? {} : { shownUnderRestriction: shown }) }, never, () => undefined).then(
      (made) => ({ statusCode: made.statusCode }),
      (error: unknown) => ({ error: (error as AppError).code }),
    );
    return { answer, refused, onReplay, store: held.store };
  }

  it.each([['has no check of what it holds', undefined], ['holds something that cannot be shown', async () => false]] as const)('does not send a stored success that %s: CONFLICT, recorded, and no event of a delivery', async (_name, shown) => {
    const { answer, refused, onReplay } = await repeated(200, shown);
    expect(answer).toEqual({ error: 'CONFLICT' });
    expect(refused).toEqual([{ event: undefined, sourceConfigured: true }]);
    expect(onReplay).not.toHaveBeenCalled();
  });

  it('sends one whose check passes, told the restriction and the version, after the event of the delivery', async () => {
    const shown = vi.fn(async () => true);
    const { answer, onReplay } = await repeated(200, shown);
    expect(answer).toEqual({ statusCode: 200 });
    expect(shown).toHaveBeenCalledWith({ kept: 200 }, { restriction: { entityTypes: ['vault'], relationshipTypes: [] }, policyVersion: 'none' });
    expect(onReplay).toHaveBeenCalledOnce();
  });

  it.each(['SOURCE_UNAVAILABLE', 'QUERY_TIMEOUT', 'AUDIT_UNAVAILABLE'] as const)('passes the %s of a check on, keeps the key and records nothing', async (code) => {
    const { answer, refused, onReplay, store } = await repeated(200, () => Promise.reject(new AppError(code)));
    expect(answer).toEqual({ error: code });
    expect(refused).toEqual([]);
    expect(onReplay).not.toHaveBeenCalled();
    expect(store.forgetIdempotent).not.toHaveBeenCalled();
  });

  it('sends a stored refusal as before, which holds nothing to check', async () => {
    const shown = vi.fn(async () => false);
    expect((await repeated(400, shown)).answer).toEqual({ statusCode: 400 });
    expect(shown).not.toHaveBeenCalled();
  });

  it('says of a stored success that could be kept when it was made that it cannot be kept now', async () => {
    const kept = { outcome: 'replay' as const, statusCode: 200, response: { reusable: true, kept: 200 }, policyVersion: 'none' };
    const held = { ...deps(kept), policy: hiding, declaredTypesOf };
    await expect(runOnce(held, { ...call(), shownUnderRestriction: async () => true }, never, () => undefined)).resolves.toMatchObject({ body: { reusable: false, kept: 200 } });
    await expect(runOnce(deps(kept), call(), never, () => undefined)).resolves.toMatchObject({ body: { reusable: true } });
  });

  it('asks nothing of a person nothing is hidden from', async () => {
    const shown = vi.fn(async () => false);
    await expect(runOnce(deps(stored(200)), { ...call(), shownUnderRestriction: shown }, never, () => undefined)).resolves.toMatchObject({ replayed: true });
    expect(shown).not.toHaveBeenCalled();
  });
});

describe('a key repeated with another fingerprint', () => {
  const noPolicy = { authorizeSource: async () => ({ allowed: false as const, reason: 'no' }) };
  async function repeated(over: { readonly policy?: typeof noPolicy; readonly configured?: boolean } = {}) {
    const refused: Refused[] = [];
    const store = { startIdempotent: vi.fn(async () => ({ outcome: 'conflict' as const })), finishIdempotent: vi.fn(async () => undefined), forgetIdempotent: vi.fn(async () => undefined) };
    const held = { store, policy: over.policy ?? deps(undefined as never).policy };
    const answer = await runOnce(held, { ...call(undefined, (told) => void refused.push(told)), sourceConfigured: async () => over.configured ?? true }, never, () => undefined).then(() => 'answered', (error: unknown) => (error as AppError).code);
    return { answer, refused };
  }

  it('is CONFLICT while the source is there and the person may read it', async () => {
    expect(await repeated()).toEqual({ answer: 'CONFLICT', refused: [] });
  });

  it('is NOT_FOUND, recorded, for a source that was removed or that they may no longer read, whatever else differs', async () => {
    expect(await repeated({ configured: false })).toEqual({ answer: 'NOT_FOUND', refused: [{ event: undefined, sourceConfigured: false }] });
    expect(await repeated({ policy: noPolicy })).toEqual({ answer: 'NOT_FOUND', refused: [{ event: undefined, sourceConfigured: true }] });
    expect(await repeated({ policy: noPolicy, configured: false })).toEqual({ answer: 'NOT_FOUND', refused: [{ event: undefined, sourceConfigured: false }] });
  });
});

describe('the fingerprint of a request', () => {
  const request = { method: 'POST', path: '/v1/patterns/run', query: '', body: { sourceId: 'demo' } };
  const sources = [{ id: 'demo', uri: 'bolt://one.example:7687', database: 'neo4j' }];

  it('differs for a source that was re-pointed, and for one removed', () => {
    const at = (list: typeof sources) => fingerprintOf({ ...request, source: replayedSourceOf(list, 'demo') });
    expect(at(sources)).toBe(at([...sources]));
    expect(at([{ id: 'demo', uri: 'bolt://two.example:7687', database: 'neo4j' }])).not.toBe(at(sources));
    expect(at([{ id: 'demo', uri: 'bolt://one.example:7687', database: 'other' }])).not.toBe(at(sources));
    expect(replayedSourceOf([], 'demo')).toBe('');
  });

  it('is not the one kept before the source was part of it', () => {
    const earlier = createHash('sha256').update(`POST\n/v1/patterns/run\n\n{"sourceId":"demo"}`).digest('hex');
    expect(fingerprintOf({ ...request, source: replayedSourceOf(sources, 'demo') })).not.toBe(earlier);
    expect(fingerprintOf({ ...request, source: '' })).not.toBe(earlier);
  });
});
