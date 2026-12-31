import { communityDecision, type AskRunner, type RequestGate } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { AppError } from '../errors.js';
import { createSavedLimitsReader, keepingLimits } from '../mapping/limits-in-force.js';
import type { AuditEvent, PolicyProvider, Principal } from '../seams/seams.js';
import { asWorkFor, personOfRead, unchangedPerson } from '../seams/work-person.js';
import { gateRequest, harness, LOCAL_PRINCIPAL } from '../testing/gate.js';
import { currentGate } from './current-gate.js';

const viewerRefused: PolicyProvider = { authorizeSource: ({ principal }) => Promise.resolve(principal.role === 'viewer' ? { allowed: false, reason: 'viewers read nothing here' } : { allowed: true }) };
const starter: Principal = { ...LOCAL_PRINCIPAL, role: 'investigator' };

const read = () => {
  const events: AuditEvent[] = [];
  const audit = { record: (event: AuditEvent) => Promise.resolve(void events.push(event)) };
  return { ...harness({ seams: { policy: viewerRefused, audit, readAudit: audit } }), events };
};

describe('a gate read of work that outlives its request', () => {
  const request = gateRequest({ principal: starter });

  it('is made for the person as they are at that read, whatever person the request still holds', async () => {
    const { gate, executor, events } = read();
    let now: Principal = starter;

    await asWorkFor(
      () => Promise.resolve(now),
      async () => {
        await gate.run(request);
        now = { ...starter, role: 'viewer' };
        await expect(gate.run(request)).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
      },
    );

    expect(executor.calls).toHaveLength(1);
    expect(events.map((event) => event.result)).toEqual(['success', 'denied']);
  });

  it.each([
    ['the person cannot be read', () => Promise.reject(new Error('the store is down'))],
    ['the person may not act any more', () => Promise.reject(new AppError('ACCESS_DENIED'))],
    ['another person is answered', () => Promise.resolve({ ...starter, id: 'someone-else' })],
  ])('reads nothing and records the refused read when %s', async (_, person) => {
    const { gate, executor, events } = read();

    await expect(asWorkFor(person, () => gate.run(request))).rejects.toBeInstanceOf(AppError);
    expect(executor.calls).toEqual([]);
    expect(events).toHaveLength(1);
  });

  const investigator: Principal = { ...starter, grantsVersion: 2, grants: [{ sourceId: request.sourceId, viewSensitive: false }] };
  /** A policy of a sign-in mode that grants every source: only the person having changed can refuse a read. */
  const decided = (version: string) => Promise.resolve({ ...communityDecision(), sensitiveGrant: false, maskSensitive: false, policyVersion: version });
  const granting: PolicyProvider = {
    authorizeSource: () => Promise.resolve({ allowed: true }),
    decidePerson: ({ principal }) => decided(`${principal.role}.g${principal.grantsVersion}`),
    decideSource: ({ principal }) => decided(`${principal.role}.g${principal.grantsVersion}.s0.m0`),
  };
  const signedIn = () => harness({ seams: { policy: granting } });

  it.each([
    ['their role changed, the source still granted', { ...investigator, role: 'administrator' as const }],
    ['their grants counter moved', { ...investigator, grantsVersion: 3 }],
    ['a grant of theirs changed', { ...investigator, grants: [{ sourceId: request.sourceId, viewSensitive: true }] }],
    ['their grants are gone', { ...investigator, grants: [] }],
    ['they can no longer act', undefined],
  ])('reads nothing once the person is not as the work was started: %s', async (_, after) => {
    const { gate, executor } = signedIn();
    let now: Principal | undefined = investigator;
    const person = unchangedPerson(investigator, () => Promise.resolve(now));

    await asWorkFor(person, async () => {
      await gate.run(gateRequest({ principal: investigator }));
      now = after;
      await expect(gate.run(gateRequest({ principal: investigator }))).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    });

    expect(executor.calls).toHaveLength(1);
  });

  it.each([
    ['their role was changed and put back', () => Promise.resolve({ ...investigator, role: 'viewer' as const })],
    ['they could not be read', () => Promise.reject(new Error('the store is down'))],
  ])('keeps refusing once it has refused: %s', async (_, once) => {
    let read: () => Promise<Principal> = once;
    const person = unchangedPerson(investigator, () => read());

    await expect(person()).rejects.toBeInstanceOf(Error);
    read = () => Promise.resolve(investigator);
    await expect(person()).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
  });

  it('reads on while the person is as the work was started, whatever the order of their grants', async () => {
    const two = { ...investigator, grants: [{ sourceId: 'b', viewSensitive: true }, { sourceId: 'a', viewSensitive: false }] };

    await expect(unchangedPerson(two, () => Promise.resolve({ ...two, grants: [...two.grants].reverse() }))()).resolves.toMatchObject({ grantsVersion: 2 });
  });

  it('asks again before each statement of a request that reads several pages, so that a change between two stops the second', async () => {
    const { gate, executor } = signedIn();
    let now: Principal = investigator;
    const person = unchangedPerson(investigator, () => Promise.resolve(now));
    const run = executor.execute.bind(executor);
    executor.execute = async (given) => {
      const outcome = await run(given);
      now = { ...investigator, grantsVersion: 3 };
      return outcome;
    };

    await expect(asWorkFor(person, () => gate.runMany([gateRequest({ principal: investigator }), gateRequest({ principal: investigator, params: { key: 'k2' } })]))).rejects.toMatchObject({ code: 'ACCESS_DENIED' });

    expect(executor.calls).toHaveLength(1);
  });

  it('is made for the person of the request outside such work', async () => {
    await expect(personOfRead(starter)).resolves.toBe(starter);
  });
});

describe('the gate of work that outlives its request', () => {
  /** Every member of a gate, each telling which person's gate was called and which person a gate read started there would be made for. */
  const gateOf = (calls: string[]) => (person: Principal): RequestGate => {
    const told = async (member: string): Promise<void> => void calls.push(`${member} ${person.role} ${(await personOfRead(starter)).role}`);
    const answering = (member: string) => async (): Promise<never> => {
      await told(member);
      return undefined as never;
    };
    const runner: AskRunner = { run: answering('run'), resume: answering('resume'), searchableProperties: answering('searchableProperties'), searchNarrowed: answering('searchNarrowed'), pageInForce: answering('pageInForce') };
    return {
      askRunner: () => runner,
      readElements: answering('readElements'),
      checkStored: answering('checkStored'),
      readSourceElements: answering('readSourceElements'),
      askSourceReadable: answering('askSourceReadable'),
      investigationReadable: answering('investigationReadable'),
      investigationIdentity: answering('investigationIdentity'),
      investigationAnchor: answering('investigationAnchor'),
      askPatterns: answering('askPatterns'),
      askPatternFind: answering('askPatternFind'),
      policyVersion: answering('policyVersion'),
      sourceReadable: answering('sourceReadable'),
      mayReveal: answering('mayReveal'),
      sourceGranted: answering('sourceGranted'),
      policyMasks: answering('policyMasks'),
    };
  };
  const everyMember = async (gate: RequestGate): Promise<PromiseSettledResult<unknown>[]> => {
    const runner = gate.askRunner?.({ sourceId: 's', mask: false });
    const scope = undefined as never;
    return Promise.allSettled([
      runner?.run(scope),
      runner?.resume?.(scope),
      runner?.searchableProperties?.(),
      runner?.searchNarrowed?.(scope),
      runner?.pageInForce?.(),
      gate.readElements?.(scope, scope),
      gate.checkStored?.(scope, []),
      gate.readSourceElements?.(scope, scope),
      gate.askSourceReadable?.('s'),
      gate.investigationReadable?.('i', 's'),
      gate.investigationIdentity?.('i', 's'),
      gate.investigationAnchor?.('i', 's'),
      gate.askPatterns?.('s'),
      gate.askPatternFind?.('s', 'p'),
      gate.policyVersion?.('s'),
      gate.sourceReadable?.('s'),
      gate.mayReveal?.('s'),
      gate.sourceGranted?.('s'),
      gate.policyMasks?.(),
    ]);
  };

  it('calls every member on the gate of the person as they are then, reads it starts included', async () => {
    const calls: string[] = [];
    let now: Principal = starter;
    const built = gateOf([])(starter);
    const gate = currentGate(built, { person: () => Promise.resolve(now), gateOf: gateOf(calls) });
    now = { ...starter, role: 'administrator' };

    await everyMember(gate);

    expect(Object.keys(gate).sort()).toEqual(Object.keys(built).sort());
    expect(calls).toHaveLength(19);
    expect(calls.filter((call) => !call.endsWith(' administrator administrator'))).toEqual([]);
  });

  it('calls no member when the person cannot be read', async () => {
    const calls: string[] = [];
    const gate = currentGate(gateOf([])(starter), { person: () => Promise.reject(new AppError('ACCESS_DENIED')), gateOf: gateOf(calls) });

    const answers = await everyMember(gate);

    expect(answers.map((answer) => answer.status)).toEqual(new Array(19).fill('rejected'));
    expect(calls).toEqual([]);
  });

  it('holds each call to the saved limits as they are then, not as they were when the request that started the work asked', async () => {
    let saved = 20;
    const reader = createSavedLimitsReader(
      () => ({ current: () => Promise.resolve(new Map([['s', { version: 1, values: { maxPage: saved } as never }]])), versions: () => Promise.resolve([]), save: () => Promise.resolve({ outcome: 'stale' }) }),
      () => undefined,
    );
    const pageNow = async (): Promise<number | undefined> => {
      const read = await reader.of('s', 't');
      return read === 'unavailable' ? undefined : read.get('s')?.values.maxPage;
    };
    const built: RequestGate = { askRunner: () => ({ run: () => Promise.reject(new Error('not used')), pageInForce: pageNow as () => Promise<number> }) };

    await keepingLimits(async () => {
      expect(await pageNow()).toBe(20);
      const gate = currentGate(built, { person: () => Promise.resolve(starter), gateOf: () => built });
      saved = 5;
      expect(await gate.askRunner?.({ sourceId: 's', mask: false }).pageInForce?.()).toBe(5);
      expect(await pageNow()).toBe(20);
    });
  });

  it('has no member the request had none of', () => {
    const none = currentGate({}, { person: () => Promise.resolve(starter), gateOf: gateOf([]) });

    expect(none).toEqual({});
  });
});
