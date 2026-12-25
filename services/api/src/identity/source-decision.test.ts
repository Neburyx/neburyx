import { rmSync } from 'node:fs';
import { communityDecision, type PolicyDecision, type ProfileExtension } from '@neburyx/contracts';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { runOnce } from '../exports/idempotency.js';
import { createSourceAccess } from '../investigations/source-access.js';
import type { PolicyProvider, Principal } from '../seams/seams.js';
import { communitySeams } from '../seams/community-seams.js';
import { el, exportWebRoot, startExportRig } from '../testing/export-rig.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { mappingOf } from '../testing/gate-fixtures.js';
import { baseSource } from '../testing/mapping.js';
import { testSourceGate } from '../testing/source-gate.js';
import { decisionMadeFor, declaredTypesIn, keepingDecisions, listDecisionOf, sourceDecisionOf, type DeclaredTypesOf } from './source-decision.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

type Allowed = Extract<PolicyDecision, { allowed: true }>;

const signedIn: Principal = { ...LOCAL_PRINCIPAL, role: 'investigator', grantsVersion: 3, grants: [{ sourceId: 'demo', viewSensitive: false }] };
const person = (over: Partial<Allowed> = {}): Allowed => ({ ...communityDecision(), sensitiveGrant: false, maskSensitive: true, policyVersion: 'investigator.g3', ...over });
const onSource = (over: Partial<Allowed> = {}): Allowed => ({ ...person(), policyVersion: 'investigator.g3.s0.m1', ...over });

function roles(source: () => unknown = () => onSource(), of: () => unknown = () => person()): PolicyProvider {
  return {
    authorizeSource: () => Promise.resolve({ allowed: true }),
    decidePerson: () => Promise.resolve(of() as PolicyDecision),
    decideSource: () => Promise.resolve(source() as PolicyDecision),
  };
}

const decide = (policy: PolicyProvider, principal: Principal = signedIn, declared?: DeclaredTypesOf) => sourceDecisionOf(policy, { principal, sourceId: 'demo' }, declared);
const UNREADABLE = { allowed: false, reason: 'policy-unavailable' };

describe('the decision of a person on a source', () => {
  it('is the decision of the policy when its version names what it answers', async () => {
    expect(await decide(roles())).toEqual(onSource());
  });

  it.each([
    ['an answer of the wrong shape', () => ({ allowed: true })],
    ['a member the shape does not have', () => ({ ...onSource(), also: 1 })],
    ['a version that is not a version', () => onSource({ policyVersion: 'v7' })],
    ['the version none for a signed-in person', () => onSource({ policyVersion: 'none' })],
    ['the version of the person alone', () => onSource({ policyVersion: 'investigator.g3' })],
    ['another counter', () => onSource({ policyVersion: 'investigator.g4.s0.m1' })],
    ['another role', () => onSource({ policyVersion: 'viewer.g3.s0.m1' })],
    ['an s that is not the grant it answers', () => onSource({ sensitiveGrant: true })],
    ['an m that is not the masking', () => onSource({ policyVersion: 'investigator.g3.s0.m0' })],
    ['a restricted entity type', () => onSource({ restrictedEntityTypes: ['item'] })],
    ['a restricted relationship type', () => onSource({ restrictedRelationshipTypes: ['HELD'] })],
  ])('is refused for %s', async (_name, source) => {
    expect(await decide(roles(source))).toEqual(UNREADABLE);
  });

  it('is refused when the person decision is one the application cannot honor', async () => {
    expect(await decide(roles(undefined, () => person({ policyVersion: 'none' })))).toEqual(UNREADABLE);
    expect(await decide(roles(undefined, () => person({ policyVersion: 'investigator.g3.s0.m1' })))).toEqual(UNREADABLE);
    expect(await decide(roles(undefined, () => ({ allowed: true })))).toEqual(UNREADABLE);
    expect(await decide(roles(undefined, () => person({ restrictedEntityTypes: ['item'] })))).toEqual(UNREADABLE);
  });

  it('takes a role and a counter only as the person holds them, whatever the two answers agree on', async () => {
    for (const other of ['investigator.g4', 'viewer.g3', 'administrator.g3']) {
      expect(await decide(roles(() => onSource({ policyVersion: `${other}.s0.m1` }), () => person({ policyVersion: other })))).toEqual(UNREADABLE);
    }
    expect(await decide(roles(), { ...signedIn, role: null })).toEqual(UNREADABLE);
  });

  it('takes from a policy that only authorizes nothing but true', async () => {
    const community = (allowed: unknown): PolicyProvider => ({ authorizeSource: () => Promise.resolve({ allowed } as Awaited<ReturnType<PolicyProvider['authorizeSource']>>) });
    expect(await decide(community(true), LOCAL_PRINCIPAL)).toMatchObject({ allowed: true, policyVersion: 'none' });
    for (const truthy of ['yes', 1, {}]) expect(await decide(community(truthy), LOCAL_PRINCIPAL)).toMatchObject({ allowed: false });
  });

  it('rejects when the policy cannot answer', async () => {
    const down = () => {
      throw new Error('the policy store is down');
    };
    await expect(decide(roles(down))).rejects.toThrow('the policy store is down');
    await expect(decide(roles(undefined, down))).rejects.toThrow('the policy store is down');
  });

  it('is the refusal of the person or of the source', async () => {
    const source = vi.fn(() => onSource());
    expect(await decide(roles(source, () => ({ allowed: false, reason: 'no-role' })))).toEqual({ allowed: false, reason: 'no-role' });
    expect(source).not.toHaveBeenCalled();
    expect(await decide(roles(() => ({ allowed: false, reason: 'no-grant' })))).toEqual({ allowed: false, reason: 'no-grant' });
  });

  it('is masked when the decision of the person or of the source says so, and the version must say the same', async () => {
    const fromPerson = await decide(roles(() => onSource({ maskSensitive: false })));
    expect(fromPerson).toMatchObject({ maskSensitive: true, policyVersion: 'investigator.g3.s0.m1' });
    const fromSource = await decide(roles(() => onSource({ maskSensitive: true }), () => person({ maskSensitive: false })));
    expect(fromSource).toMatchObject({ maskSensitive: true, policyVersion: 'investigator.g3.s0.m1' });
    const neither = await decide(roles(() => onSource({ maskSensitive: false, policyVersion: 'investigator.g3.s0.m0' }), () => person({ maskSensitive: false })));
    expect(neither).toMatchObject({ maskSensitive: false, policyVersion: 'investigator.g3.s0.m0' });
  });

  it('may restrict a type the mapping declares, only when a test gives the declared types', async () => {
    const declared: DeclaredTypesOf = () => ({ entityTypes: new Set(['item']), relationshipTypes: new Set(['HELD']) });
    const restricted = () => onSource({ restrictedEntityTypes: ['item'], restrictedRelationshipTypes: ['HELD'] });
    expect(await decide(roles(restricted), signedIn, declared)).toEqual(restricted());
    expect(await decide(roles(() => onSource({ restrictedEntityTypes: ['other'] })), signedIn, declared)).toEqual(UNREADABLE);
  });
});

describe('the declared types of a mapping', () => {
  it('are those of the source asked about, and none for a source the mapping does not hold', () => {
    const declared = declaredTypesIn(mappingOf(baseSource()));
    expect(declared('demo')).toEqual({ entityTypes: new Set(['node_a', 'node_b']), relationshipTypes: new Set(['LINKS']) });
    expect(declared('other')).toEqual({ entityTypes: new Set(), relationshipTypes: new Set() });
  });
});

describe('the version of a list over several sources', () => {
  /** A policy that reads the sources in `refused` and masks, or not, each of the others. */
  const listed = (masked: readonly string[] = [], refused: readonly string[] = []): PolicyProvider => ({
    authorizeSource: () => Promise.resolve({ allowed: true }),
    decidePerson: () => Promise.resolve(person({ maskSensitive: false })),
    decideSource: ({ sourceId }) => Promise.resolve(refused.includes(sourceId) ? { allowed: false, reason: 'no-grant' } : onSource({ maskSensitive: masked.includes(sourceId), policyVersion: `investigator.g3.s0.m${masked.includes(sourceId) ? 1 : 0}` })),
  });
  const version = async (policy: PolicyProvider, configured: readonly string[] = ['a', 'b'], principal: Principal = signedIn) => (await listDecisionOf(policy, { principal, configured, listed: [] })).version;

  it('is the same for the same decisions, whatever the order of the sources', async () => {
    expect(await version(listed(), ['b', 'a'])).toBe(await version(listed(), ['a', 'b']));
  });

  it.each([
    ['the grant of one source', listed(['b'])],
    ['a source the person may no longer read', listed([], ['b'])],
  ])('differs for %s', async (_name, after) => {
    expect(await version(after)).not.toBe(await version(listed()));
  });

  it('differs when a source is no longer in the list', async () => {
    expect(await version(listed(), ['a'])).not.toBe(await version(listed(), ['a', 'b']));
  });

  it('is not `none` for a signed-in person who may read no source', async () => {
    expect(await version(listed([], ['a', 'b']))).not.toBe('none');
    expect(await version({ authorizeSource: () => Promise.resolve({ allowed: true }) })).not.toBe('none');
  });

  it('is `none` for the Community policy and a person no sign-in resolved', async () => {
    expect(await version(communitySeams().policy, ['a', 'b'], LOCAL_PRINCIPAL)).toBe('none');
  });
});

describe('a policy with no decision on a source', () => {
  const asked: PolicyProvider = { authorizeSource: ({ sourceId }) => Promise.resolve(sourceId === 'demo' ? { allowed: true } : { allowed: false, reason: 'no' }) };

  it('reads as before, with the version none, for a person no sign-in resolved', async () => {
    expect(await decide(communitySeams().policy, LOCAL_PRINCIPAL)).toEqual(communityDecision());
    expect(await decide(asked, LOCAL_PRINCIPAL)).toEqual({ ...communityDecision(), maskSensitive: true });
    expect(await sourceDecisionOf(asked, { principal: LOCAL_PRINCIPAL, sourceId: 'other' })).toEqual({ allowed: false, reason: 'no-grant' });
  });

  it('is refused for a signed-in person, whatever the person decision', async () => {
    expect(await decide(communitySeams().policy)).toEqual(UNREADABLE);
    expect(await decide(asked)).toEqual(UNREADABLE);
    expect(await decide({ ...asked, decidePerson: () => Promise.resolve(person()) })).toEqual(UNREADABLE);
  });
});

describe('every entry point asks the one resolver', () => {
  const broken = roles(() => onSource({ policyVersion: 'none' }));
  const mapping = mappingOf(baseSource({ id: 'demo', entities: [{ type: 'item', label: 'Item', stable_id: 'itemId' }], relationships: [] }));

  it('the check of a route and of a list', async () => {
    const access = createSourceAccess({ durableAudit: { record: () => Promise.resolve() }, mapping, seams: { policy: broken, audit: { record: () => Promise.resolve() } }, logger: { warn: () => undefined } });
    await expect(access.require({ traceId: 't', principal: signedIn, sourceId: 'demo' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await access.readable({ principal: signedIn, sourceIds: ['demo'] })).toEqual([]);
  });

  it('the index reader of the gate', async () => {
    const parts = testSourceGate(mapping, { seams: { ...communitySeams(), policy: broken } });
    expect(await parts.indexes.read({ traceId: 't', principal: signedIn, sourceId: 'demo' })).toBeUndefined();
    expect(parts.executor.calls).toEqual([]);
  });

  it('the replay of an idempotent call', async () => {
    const store = { startIdempotent: () => Promise.resolve({ outcome: 'replay' as const, statusCode: 200, response: {}, policyVersion: 'v' }), finishIdempotent: () => Promise.resolve(), forgetIdempotent: () => Promise.resolve() };
    const replay = runOnce({ store, policy: broken }, { traceId: 't', principal: signedIn, sourceId: 'demo', key: 'k'.repeat(16), fingerprint: 'f', sourceConfigured: () => Promise.resolve(true), onRefused: () => undefined }, () => Promise.reject(new Error('the work must not run')), () => undefined);
    await expect(replay).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('the source members of an extension, which answer a policy that throws as a fault whatever it throws', async () => {
    const denial = Object.assign(new Error('the policy threw'), { code: 'ACCESS_DENIED' });
    const policy = roles(() => {
      throw denial;
    }, () => person({ maskSensitive: false }));
    const codeOf = (answer: Promise<unknown> | undefined): Promise<unknown> => (answer ?? Promise.resolve('absent')).then(() => 'answered', (error: unknown) => (error as { code?: unknown }).code ?? 'none');
    const extension: ProfileExtension = {
      name: 'members',
      routeGroups: [{
        routes: [{
          method: 'GET',
          url: '/v1/test/members',
          permission: 'principal',
          responseSchema: z.strictObject({ codes: z.array(z.string()) }),
          handler: async (request) => ({ codes: (await Promise.all([codeOf(request.sourceReadable?.('demo')), codeOf(request.policyVersion?.('demo')), codeOf(request.sourceGranted?.('demo')), codeOf(request.mayReveal?.('demo'))])).map(String) }),
        }],
      }],
    };
    const rig = await startExportRig({ policy, extension });
    expect((await rig.app.inject({ url: '/v1/test/members' })).json()).toEqual({ codes: ['INTERNAL_ERROR', 'INTERNAL_ERROR', 'INTERNAL_ERROR', 'INTERNAL_ERROR'] });
    await rig.stop();
  });

  it('the export download and the source check of an extension', async () => {
    let unreadable = false;
    const policy = roles(() => (unreadable ? onSource({ policyVersion: 'none' }) : onSource({ policyVersion: 'investigator.g3.s0.m0', maskSensitive: false })), () => person({ maskSensitive: false }));
    const extension: ProfileExtension = {
      name: 'readable',
      routeGroups: [{ routes: [{ method: 'GET', url: '/v1/test/readable', permission: 'principal', responseSchema: z.strictObject({ readable: z.boolean() }), handler: async (request) => ({ readable: (await request.sourceReadable?.('demo')) === true }) }] }],
    };
    const rig = await startExportRig({ policy, extension });
    const investigation = await rig.open();
    const made = await rig.create(investigation.id, { kind: 'view', format: 'json', entities: [el('widget', 'W-1')] });
    expect(made.statusCode).toBe(201);
    const id = (made.json() as { id: string }).id;
    expect((await rig.download(id)).statusCode).toBe(200);
    expect((await rig.app.inject({ url: '/v1/test/readable' })).json()).toEqual({ readable: true });
    unreadable = true;
    const refused = await rig.download(id);
    // an answer the application cannot honor is no loss of access, so the file stays
    expect([refused.statusCode, refused.json()]).toMatchObject([500, { error: { code: 'INTERNAL_ERROR' } }]);
    // an answer that cannot be honored has refused nothing that a route may act on, so the extension is given a fault
    const unanswered = await rig.app.inject({ url: '/v1/test/readable' });
    expect([unanswered.statusCode, unanswered.json()]).toMatchObject([500, { error: { code: 'INTERNAL_ERROR' } }]);
    unreadable = false;
    expect((await rig.download(id)).statusCode).toBe(200);
    await rig.stop();
  });
});

describe('the decision the texts of an answer are taken from', () => {
  const asked = { principal: signedIn, sourceId: 'demo' };

  it('is the one the request was answered under, for that person and source alone', async () => {
    await keepingDecisions(async () => {
      expect(decisionMadeFor(signedIn.id, 'demo')).toBeUndefined();
      await sourceDecisionOf(roles(), asked);
      await sourceDecisionOf(roles(), asked);
      expect(decisionMadeFor(signedIn.id, 'demo')).toMatchObject({ policyVersion: 'investigator.g3.s0.m1' });
      expect(decisionMadeFor('another-person', 'demo')).toBeUndefined();
      expect(decisionMadeFor(signedIn.id, 'other')).toBeUndefined();
    });
  });

  it.each([
    ['allows something else', onSource({ policyVersion: 'investigator.g3.s0.m0', maskSensitive: false })],
    ['refuses the source', { allowed: false as const, reason: 'no-grant' as const }],
  ])('is none where a later decision of the request %s, as nothing says which made the answer', async (_case, later) => {
    let decision: PolicyDecision = onSource();
    const policy = roles(() => decision);
    await keepingDecisions(async () => {
      await sourceDecisionOf(policy, asked);
      decision = later;
      await sourceDecisionOf(policy, asked);
      expect(decisionMadeFor(signedIn.id, 'demo')).toBeUndefined();
    });
  });

  it('is none where the source was refused or the policy answer could not be honored, and none outside a request', async () => {
    await keepingDecisions(async () => {
      await sourceDecisionOf(roles(() => ({ allowed: false, reason: 'no-grant' })), asked);
      await sourceDecisionOf(roles(() => onSource({ policyVersion: 'none' })), asked);
      expect(decisionMadeFor(signedIn.id, 'demo')).toBeUndefined();
    });
    await sourceDecisionOf(roles(), asked);
    expect(decisionMadeFor(signedIn.id, 'demo')).toBeUndefined();
  });
});
