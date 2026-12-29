import { createHmac } from 'node:crypto';
import { rmSync } from 'node:fs';
import { communityDecision, sourcePolicyVersionSchema, type PolicyDecision, type ProfileExtension } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { stringify } from 'yaml';
import { z } from 'zod';
import { runOnce } from '../exports/idempotency.js';
import { createSourceAccess } from '../investigations/source-access.js';
import { parseMapping } from '../mapping/load.js';
import { MARK_REVISION, markDigestOf, personalMarksOf } from '../mapping/sensitivity.js';
import { RULE_REVISION, ruleDigestOf, typeRestrictionsIn } from '../mapping/type-rules.js';
import type { PolicyProvider, Principal } from '../seams/seams.js';
import { communitySeams } from '../seams/community-seams.js';
import { el, exportWebRoot, startExportRig } from '../testing/export-rig.js';
import { LOCAL_PRINCIPAL, TEST_REFERENCE_KEYS } from '../testing/gate.js';
import { hiddenSource, markedEntities } from '../testing/hidden-types-fixtures.js';
import { mappingOf } from '../testing/gate-fixtures.js';
import { baseSource, type Json } from '../testing/mapping.js';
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

  it('may restrict a type the mapping declares, only when the declared types are given', async () => {
    const declared: DeclaredTypesOf = () => ({ entityTypes: new Set(['item']), relationshipTypes: new Set(['HELD']), ruleDigestOf: () => '0123456789abcdef' });
    const restricted = () => onSource({ restrictedEntityTypes: ['item'], restrictedRelationshipTypes: ['HELD'] });
    expect(await decide(roles(restricted), signedIn, declared)).toEqual({ ...restricted(), policyVersion: 'investigator.g3.s0.m1.r0123456789abcdef' });
    expect(await decide(roles(restricted))).toEqual(UNREADABLE);
    expect(await decide(roles(() => onSource({ restrictedEntityTypes: ['other'] })), signedIn, declared)).toEqual(UNREADABLE);
    expect(await decide(roles(() => onSource({ restrictedRelationshipTypes: ['OTHER'] })), signedIn, declared)).toEqual(UNREADABLE);
  });

  it('is refused for a signed-in person when the rule that restricts it cannot be named, so that no version leaves a rule out', async () => {
    const unnamed: DeclaredTypesOf = () => ({ entityTypes: new Set(['item']), relationshipTypes: new Set() });
    expect(await decide(roles(() => onSource({ restrictedEntityTypes: ['item'] })), signedIn, unnamed)).toEqual(UNREADABLE);
    expect(await decide(roles(), signedIn, unnamed)).toEqual(onSource());
  });
});

describe('the declared types of a mapping', () => {
  it('are those of the source asked about, and none for a source the mapping does not hold', () => {
    const declared = declaredTypesIn(mappingOf(baseSource()), TEST_REFERENCE_KEYS.ruleVersion);
    expect(declared('demo')).toMatchObject({ entityTypes: new Set(['node_a', 'node_b']), relationshipTypes: new Set(['LINKS']) });
    expect(declared('other')).toMatchObject({ entityTypes: new Set(), relationshipTypes: new Set() });
  });
});

describe('the version of a list over several sources', () => {
  /** A policy that reads the sources in `refused` and masks, or not, each of the others. */
  const listed = (masked: readonly string[] = [], refused: readonly string[] = []): PolicyProvider => ({
    authorizeSource: () => Promise.resolve({ allowed: true }),
    decidePerson: () => Promise.resolve(person({ maskSensitive: false })),
    decideSource: ({ sourceId }) => Promise.resolve(refused.includes(sourceId) ? { allowed: false, reason: 'no-grant' } : onSource({ maskSensitive: masked.includes(sourceId), policyVersion: `investigator.g3.s0.m${masked.includes(sourceId) ? 1 : 0}` })),
  });
  const version = async (policy: PolicyProvider, configured: readonly string[] = ['a', 'b'], principal: Principal = signedIn) => (await listDecisionOf(policy, { principal, configured, listed: [] }, undefined)).version;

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
    expect(await sourceDecisionOf(asked, { principal: LOCAL_PRINCIPAL, sourceId: 'other' }, undefined)).toEqual({ allowed: false, reason: 'no-grant' });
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
      await sourceDecisionOf(roles(), asked, undefined);
      await sourceDecisionOf(roles(), asked, undefined);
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
      await sourceDecisionOf(policy, asked, undefined);
      decision = later;
      await sourceDecisionOf(policy, asked, undefined);
      expect(decisionMadeFor(signedIn.id, 'demo')).toBeUndefined();
    });
  });

  it('is none where the source was refused or the policy answer could not be honored, and none outside a request', async () => {
    await keepingDecisions(async () => {
      await sourceDecisionOf(roles(() => ({ allowed: false, reason: 'no-grant' })), asked, undefined);
      await sourceDecisionOf(roles(() => onSource({ policyVersion: 'none' })), asked, undefined);
      expect(decisionMadeFor(signedIn.id, 'demo')).toBeUndefined();
    });
    await sourceDecisionOf(roles(), asked, undefined);
    expect(decisionMadeFor(signedIn.id, 'demo')).toBeUndefined();
  });
});

describe('the part of a version that names a rule', () => {
  const KEY = TEST_REFERENCE_KEYS.ruleVersion;
  const viewer: Principal = { ...LOCAL_PRINCIPAL, role: 'viewer', grantsVersion: 0, grants: [{ sourceId: 'demo', viewSensitive: false }] };
  const NAMED = /^viewer\.g0\.s0\.m1\.r[0-9a-f]{16}$/;

  interface Asked {
    readonly principal?: Principal;
    readonly source?: Json;
    readonly key?: Buffer;
  }

  /** The version of the person on `demo`, under the role policy and a file with this rule, both read afresh as a process reads them at its start. */
  async function versionOf(rules: Json | undefined, { principal = viewer, source = {}, key = KEY }: Asked = {}): Promise<string> {
    const file = { auth: { mode: 'user_based' }, sources: [hiddenSource({ ...source, ...(rules === undefined ? {} : { hidden_types: rules }) })] };
    const mapping = parseMapping(stringify(file, { aliasDuplicateObjects: false }), 'neburyx.yaml');
    const policy = createRolePolicy({ typeRestrictionsOf: typeRestrictionsIn(mapping) });
    const decision = await sourceDecisionOf(policy, { principal, sourceId: 'demo' }, declaredTypesIn(mapping, key));
    if (!decision.allowed) throw new Error(`refused: ${decision.reason}`);
    return decision.policyVersion;
  }
  const partOf = async (version: Promise<string>): Promise<string | undefined> => /\.r[0-9a-f]{16}$/.exec(await version)?.[0];
  const entitiesWith = (type: string, label: string): Json => ({ entities: (hiddenSource()['entities'] as Json[]).map((entity) => (entity['type'] === type ? { ...entity, label } : entity)) });
  const vault = { viewer: { entities: ['vault'] } };

  it.each([
    ['no rule', undefined],
    ['a rule for another role only', { investigator: { entities: ['vault'] } }],
    ['a rule of empty lists', { viewer: { entities: [], relationships: [] } }],
  ])('is absent with %s, and the version is as before', async (_name, rules) => {
    expect(await versionOf(rules)).toBe('viewer.g0.s0.m1');
  });

  it('is 16 hex digits after the four parts, a form the contracts take, and the same from every process that reads the file', async () => {
    const version = await versionOf(vault);
    expect(version).toMatch(NAMED);
    expect(sourcePolicyVersionSchema.safeParse(version).success).toBe(true);
    expect(await versionOf(vault)).toBe(version);
  });

  it('is a keyed hash of the revision and of everything the rule hides, so that no one without the key can tell which names are hidden', async () => {
    const version = await versionOf({ viewer: { entities: ['person'], relationships: ['OWNS', 'KNOWS'] } });
    const facts = JSON.stringify([RULE_REVISION, ['member', 'person'], ['Person'], ['KNOWS', 'OWNS']]);
    expect(version.endsWith(`.r${createHmac('sha256', KEY).update(facts).digest('hex').slice(0, 16)}`)).toBe(true);
    expect(await partOf(versionOf(vault, { key: Buffer.alloc(32, 9) }))).not.toBe(await partOf(versionOf(vault)));
  });

  it('differs after a release raises the revision', () => {
    const hidden = { entities: ['vault'], labels: ['Vault'], relationships: [] };
    expect(ruleDigestOf(KEY, RULE_REVISION + 1, hidden)).not.toBe(ruleDigestOf(KEY, RULE_REVISION, hidden));
  });

  it('differs when a name is added or removed, and reads as before when the facts are as before', async () => {
    const before = await versionOf(vault);
    const added = await versionOf({ viewer: { entities: ['vault', 'item'] } });
    const relationship = await versionOf({ viewer: { entities: ['vault'], relationships: ['KNOWS'] } });
    const otherName = await versionOf({ viewer: { entities: ['item'] } });
    expect(new Set([before, added, relationship, otherName, await versionOf(undefined)]).size).toBe(5);
    expect(await versionOf(vault)).toBe(before);
  });

  it('does not change with the order of the names in the file', async () => {
    const written = await versionOf({ viewer: { entities: ['vault', 'item'], relationships: ['OWNS', 'KNOWS'] } });
    expect(await versionOf({ viewer: { entities: ['item', 'vault'], relationships: ['KNOWS', 'OWNS'] } })).toBe(written);
  });

  it('differs when a shared label changes what is hidden', async () => {
    const rule = { viewer: { entities: ['person'] } };
    expect(await versionOf(rule, { source: entitiesWith('member', 'Member') })).not.toBe(await versionOf(rule));
    // hiding one of two types that share a label hides both, so naming the second changes nothing
    expect(await versionOf({ viewer: { entities: ['member', 'person'] } })).toBe(await versionOf(rule));
  });

  it('differs when only the label of a hidden type changes, and not when the label of a visible one does', async () => {
    const before = await versionOf(vault);
    expect(await versionOf(vault, { source: entitiesWith('vault', 'Safe') })).not.toBe(before);
    expect(await versionOf(vault, { source: entitiesWith('item', 'Thing') })).toBe(before);
  });

  it('stays while the grants counter moves, as it does for a grant on another source', async () => {
    const granted: Principal = { ...viewer, grantsVersion: 1, grants: [...(viewer.grants ?? []), { sourceId: 'second', viewSensitive: false }] };
    const [before, after] = [await versionOf(vault), await versionOf(vault, { principal: granted })];
    expect(after).toBe(before.replace('.g0.', '.g1.'));
  });

  it('leaves the version of every other role on the source as it was', async () => {
    for (const role of ['investigator', 'administrator'] as const) {
      const principal: Principal = { ...viewer, role };
      expect(await versionOf(vault, { principal })).toBe(await versionOf(undefined, { principal }));
    }
  });

  it('is not added to the version of a person with no sign-in, which has no parts', async () => {
    const restricted = { ...communityDecision(), restrictedEntityTypes: ['node_a'] };
    const community: PolicyProvider = { authorizeSource: () => Promise.resolve({ allowed: true }), decidePerson: () => Promise.resolve(communityDecision()), decideSource: () => Promise.resolve(restricted) };
    expect(await decide(community, LOCAL_PRINCIPAL, declaredTypesIn(mappingOf(baseSource()), KEY))).toEqual(restricted);
  });
});

describe("the part of a version that names a source's personal marks", () => {
  const KEY = TEST_REFERENCE_KEYS.ruleVersion;
  const viewer: Principal = { ...LOCAL_PRINCIPAL, role: 'viewer', grantsVersion: 0, grants: [{ sourceId: 'demo', viewSensitive: false }] };
  const MARKED = /^viewer\.g0\.s0\.m1\.p[0-9a-f]{16}$/;
  const name = { property: 'alias', class: 'name' };
  const marks = { person: [name, 'born'], item: [{ property: 'serial', class: 'text' }] };

  interface Asked {
    readonly principal?: Principal;
    readonly source?: Json;
    readonly rules?: Json;
    readonly key?: Buffer;
  }

  /** The version of the person on `demo`, under the role policy and a file, both read afresh as a process reads them at its start. */
  async function versionOf({ principal = viewer, source = markedEntities(marks), rules, key = KEY }: Asked = {}): Promise<string> {
    const file = { auth: { mode: 'user_based' }, sources: [hiddenSource({ ...source, ...(rules === undefined ? {} : { hidden_types: rules }) })] };
    const mapping = parseMapping(stringify(file, { aliasDuplicateObjects: false }), 'neburyx.yaml');
    const policy = createRolePolicy({ typeRestrictionsOf: typeRestrictionsIn(mapping) });
    const decision = await sourceDecisionOf(policy, { principal, sourceId: 'demo' }, declaredTypesIn(mapping, key));
    if (!decision.allowed) throw new Error(`refused: ${decision.reason}`);
    return decision.policyVersion;
  }
  const partOf = async (asked: Asked = {}): Promise<string | undefined> => /\.p[0-9a-f]{16}$/.exec(await versionOf(asked))?.[0];

  it('refuses a signed-in person when a source with marks cannot be named, so that no version leaves the marks out', async () => {
    const unnamed: DeclaredTypesOf = () => ({ entityTypes: new Set(), relationshipTypes: new Set(), personalMarks: {} });
    expect(await decide(roles(), signedIn, unnamed)).toEqual(UNREADABLE);
    expect(await decide(communitySeams().policy, LOCAL_PRINCIPAL, unnamed)).toEqual(communityDecision());
  });

  it('is absent where no property of the source is marked, and the version is as before', async () => {
    expect(await versionOf({ source: {} })).toBe('viewer.g0.s0.m1');
    expect(await versionOf({ source: markedEntities({ person: [] }) })).toBe('viewer.g0.s0.m1');
  });

  it('is absent with no sign-in, whatever is marked', async () => {
    const mapping = mappingOf(hiddenSource(markedEntities(marks)));
    expect(await decide(communitySeams().policy, LOCAL_PRINCIPAL, declaredTypesIn(mapping, KEY))).toEqual(communityDecision());
  });

  it('is 16 hex digits after the four parts, a form the contracts take, and after the part of a rule where there is one', async () => {
    const version = await versionOf();
    expect(version).toMatch(MARKED);
    expect(sourcePolicyVersionSchema.safeParse(version).success).toBe(true);
    const ruled = await versionOf({ rules: { viewer: { entities: ['vault'] } } });
    expect(ruled).toMatch(/^viewer\.g0\.s0\.m1\.r[0-9a-f]{16}\.p[0-9a-f]{16}$/);
    expect(sourcePolicyVersionSchema.safeParse(ruled).success).toBe(true);
    expect(ruled.endsWith(version.slice(version.indexOf('.p')))).toBe(true);
  });

  it('is a keyed hash of the revision and of each marked type, its label, the property and the class of its mask', async () => {
    const version = await versionOf();
    const facts = JSON.stringify([MARK_REVISION, [['item', 'Item', 'serial', 'text'], ['person', 'Person', 'alias', 'name'], ['person', 'Person', 'born', null]]]);
    expect(version.endsWith(`.p${createHmac('sha256', KEY).update(facts).digest('hex').slice(0, 16)}`)).toBe(true);
    expect(await partOf({ key: Buffer.alloc(32, 9) })).not.toBe(await partOf());
    const held = personalMarksOf(mappingOf(hiddenSource(markedEntities(marks))).sources[0]?.entities ?? []);
    expect(markDigestOf(KEY, MARK_REVISION + 1, held)).not.toBe(markDigestOf(KEY, MARK_REVISION, held));
  });

  it.each([
    ['a property is newly marked', markedEntities({ ...marks, vault: ['code'] })],
    ['a mark is removed', markedEntities({ person: [name], item: marks.item })],
    ['every mark is removed', {}],
    ["a mark's class changes", markedEntities({ ...marks, person: [{ property: 'alias', class: 'text' }, 'born'] })],
    ['a mark is given a class', markedEntities({ ...marks, person: [name, { property: 'born', class: 'date' }] })],
    ["a marked type's label changes", markedEntities(marks, { item: 'Thing' })],
  ])('differs when %s, and reads as before when the marks are as before', async (_name, source) => {
    const before = await versionOf();
    expect(await versionOf({ source })).not.toBe(before);
    expect(await versionOf()).toBe(before);
  });

  it('does not change with the label of a type that has no mark', async () => {
    expect(await versionOf({ source: markedEntities(marks, { vault: 'Safe' }) })).toBe(await versionOf());
  });

  it('does not change with the order of the types or of the marks in the file', async () => {
    const reordered = markedEntities({ person: ['born', name], item: marks.item });
    expect(await versionOf({ source: { entities: [...(reordered['entities'] as Json[])].reverse() } })).toBe(await versionOf());
  });

  it('is added for every role, whether or not a rule hides the marked types from it', async () => {
    const part = await partOf();
    for (const role of ['investigator', 'administrator'] as const) expect(await partOf({ principal: { ...viewer, role } })).toBe(part);
    expect(await partOf({ rules: { viewer: { entities: ['person', 'item'] } } })).toBe(part);
  });

  it('stays while the grants counter moves, as it does for a grant on another source', async () => {
    const granted: Principal = { ...viewer, grantsVersion: 1, grants: [...(viewer.grants ?? []), { sourceId: 'second', viewSensitive: false }] };
    expect(await versionOf({ principal: granted })).toBe((await versionOf()).replace('.g0.', '.g1.'));
  });

  it('is added where nothing is masked for the person, and changes the version a list over sources is bound to', async () => {
    const unmasked = roles(() => onSource({ maskSensitive: false, policyVersion: 'investigator.g3.s0.m0' }), () => person({ maskSensitive: false }));
    const declaredOf = (source: Json) => declaredTypesIn(mappingOf(hiddenSource(source)), KEY);
    expect(await decide(unmasked, signedIn, declaredOf(markedEntities(marks)))).toMatchObject({ policyVersion: expect.stringMatching(/^investigator\.g3\.s0\.m0\.p[0-9a-f]{16}$/) });
    const listOf = async (source: Json) => (await listDecisionOf(unmasked, { principal: signedIn, configured: ['demo'], listed: [] }, declaredOf(source))).version;
    expect(await listOf(markedEntities(marks))).not.toBe(await listOf({}));
  });
});
