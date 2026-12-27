import { roleSchema, type ExtensionRequest, type ProfileExtension } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { rmSync } from 'node:fs';
import type pg from 'pg';
import { z } from 'zod';
import { afterAll, describe, expect, it } from 'vitest';
import { readRecordOfSourcesIfMade } from '../db/type-rules-repository.js';
import { UnreadTypeRules } from '../errors.js';
import { declaredTypesIn } from '../identity/source-decision.js';
import { parseMapping } from '../mapping/load.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { TEST_REFERENCE_KEYS } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { DECLARED, hiddenMapping, restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { startSearchApp, type SearchAppOptions } from '../testing/search-app.js';
import { hiddenTypesByAiRole, hiddenTypesNowOf, routeCatalogsFor, type RouteCatalogs } from './route-catalogs.js';
import type { PolicyProvider } from '../seams/seams.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const mapping = hiddenMapping();
const ME = LOCAL_IDENTITY.principal.id;

/** What a route of an extension is handed for the source, as a handler behind the real mount sees it. */
async function handed(options: SearchAppOptions): Promise<ExtensionRequest> {
  let seen: ExtensionRequest | undefined;
  const extension: ProfileExtension = { name: 'probe', routeGroups: [{ routes: [{ method: 'GET', url: '/v1/probe', permission: 'principal', responseSchema: z.unknown(), handler: (request) => Promise.resolve(((seen = request), 'ok')) }] }] };
  const started = await startSearchApp({ mapping, declaredTypesOf: DECLARED, ...options, appOptions: { extension } });
  const response = await started.app.inject({ method: 'GET', url: '/v1/probe' });
  await started.app.close();
  expect(response.statusCode).toBe(200);
  if (seen === undefined) throw new Error('not handed');
  return seen;
}
const namesOf = (catalogs: Partial<RouteCatalogs>) => ({
  entityTypes: catalogs.typeDescriptions?.('demo').entityTypes.map((entity) => entity.type),
  relationshipTypes: catalogs.typeDescriptions?.('demo').relationshipTypes.map((relationship) => relationship.type),
  ends: catalogs.relationshipEnds?.('demo').map((end) => end.type),
});
const withHidden = (hidden: Hidden) => ({ policy: restrictingPolicy({ [ME]: hidden }) });
const NOTHING = { entityTypes: [], relationshipTypes: [], ends: [] };

describe('the catalogs a route of an extension is handed', () => {
  it('are those of the whole mapping for a person with nothing hidden', async () => {
    const unrestricted = namesOf(await handed(withHidden({})));
    expect(unrestricted).toEqual({ entityTypes: ['person', 'member', 'item', 'vault'], relationshipTypes: ['KNOWS', 'OWNS', 'OWNS', 'KEPT_IN', 'OPENS'], ends: ['KNOWS', 'OWNS', 'OWNS', 'KEPT_IN', 'OPENS'] });
  });

  it('offer screening for the types the person may see and for no other', async () => {
    const screened = (type: string, label: string) => ({ type, label, stable_id: 'id', search: ['id'], screening: { names: ['id'] } });
    const declaring = hiddenMapping({ entities: [screened('person', 'Person'), { type: 'member', label: 'Person', stable_id: 'memberId' }, { type: 'item', label: 'Item', stable_id: 'id', search: ['id'] }, screened('vault', 'Vault')] });
    const offered = async (options: SearchAppOptions) => [...((await handed({ mapping: declaring, ...options })).screeningRoles?.('demo') ?? [])].map(([type]) => type);
    expect(await offered({})).toEqual(['person', 'vault']);
    expect(await offered(withHidden({ entityTypes: ['vault'] }))).toEqual(['person']);
  });

  it('name no hidden type and no relationship that joins one', async () => {
    const seen = await handed(withHidden({ entityTypes: ['vault'] }));
    expect(namesOf(seen)).toEqual({ entityTypes: ['person', 'member', 'item'], relationshipTypes: ['KNOWS', 'OWNS'], ends: ['KNOWS', 'OWNS'] });
    expect(JSON.stringify([seen.typeDescriptions?.('demo'), seen.relationshipEnds?.('demo'), seen.analysisRoles?.('demo'), seen.packPatterns?.('demo'), [...(seen.screeningRoles?.('demo') ?? [])]])).not.toMatch(/vault|Vault|KEPT_IN|OPENS/);
  });

  it('hold the display names, property labels and units of what the person may see, and no name, description, label or unit of what is hidden', async () => {
    const named = (word: string, property = 'id') => ({ description: `${word} description`, property_display: { [property]: { label: `${word} label`, unit: `${word} unit` } } });
    const joined = (word: string) => ({ filterable: ['since'], ...named(word, 'since') });
    const described = hiddenMapping({
      entities: [
        { type: 'person', label: 'Person', stable_id: 'id', search: ['id'], display: { name: 'Shown name' }, ...named('Shown') },
        { type: 'member', label: 'Person', stable_id: 'memberId' },
        { type: 'item', label: 'Item', stable_id: 'id', search: ['id'] },
        { type: 'vault', label: 'Vault', stable_id: 'id', search: ['id'], display: { name: 'Strongroom' }, ...named('Unseen') },
      ],
      relationships: [
        { type: 'KNOWS', from: 'person', to: 'person', ...joined('Met') },
        { type: 'OWNS', from: 'person', to: 'item', stable_id: 'ownId' },
        { type: 'OWNS', from: 'person', to: 'vault', ...joined('Joined') },
        { type: 'KEPT_IN', from: 'item', to: 'vault', ...joined('Stored') },
        { type: 'OPENS', from: 'person', to: 'vault' },
      ],
    });
    const catalog = (await handed({ mapping: described, ...withHidden({ entityTypes: ['vault'] }) })).typeDescriptions?.('demo');
    expect(catalog?.entityTypes[0]).toMatchObject({ displayName: 'Shown name', propertyDisplay: { id: { label: 'Shown label', unit: 'Shown unit' } } });
    expect(catalog?.relationshipTypes[0]).toMatchObject({ type: 'KNOWS', propertyDisplay: { since: { label: 'Met label', unit: 'Met unit' } } });
    expect(JSON.stringify(catalog)).not.toMatch(/vault|Strongroom|Unseen|Joined|Stored|KEPT_IN|OPENS/i);
  });

  it('leave out a hidden relationship type', async () => {
    expect(namesOf(await handed(withHidden({ relationshipTypes: ['KNOWS'] }))).relationshipTypes).toEqual(['OWNS', 'OWNS', 'KEPT_IN', 'OPENS']);
  });

  it('are empty for a person who has nothing left, which is not a failure', async () => {
    expect(namesOf(await handed(withHidden({ entityTypes: ['person', 'member', 'item', 'vault'] })))).toEqual(NOTHING);
  });

  it('are empty for a source the person may not read, a policy that fails and a policy that says it cannot answer', async () => {
    const base = restrictingPolicy({});
    const answers: NonNullable<typeof base.decideSource>[] = [() => Promise.resolve({ allowed: false, reason: 'no-grant' }), () => Promise.reject(new Error('down')), () => Promise.resolve({ allowed: false, reason: 'policy-unavailable' })];
    for (const decideSource of answers) {
      expect(namesOf(await handed({ policy: { ...base, decideSource } }))).toEqual(NOTHING);
    }
  });

  it('are made apart for two people who ask at once', async () => {
    const policy = restrictingPolicy({ first: { entityTypes: ['vault'] }, second: { entityTypes: ['item'] } });
    const person = (id: string) => routeCatalogsFor(policy, mapping, { ...LOCAL_IDENTITY.principal, id }, DECLARED);
    const [first, second] = await Promise.all([person('first'), person('second')]);
    expect(namesOf(first).entityTypes).toEqual(['person', 'member', 'item']);
    expect(namesOf(second).entityTypes).toEqual(['person', 'member', 'vault']);
  });
});

describe('what is hidden of a source, read anew', () => {
  const now = (policy: PolicyProvider) => hiddenTypesNowOf(policy, mapping, LOCAL_IDENTITY.principal, 'demo', DECLARED);
  const answering = (decideSource: NonNullable<ReturnType<typeof restrictingPolicy>['decideSource']>) => ({ ...restrictingPolicy({}), decideSource });

  it('is the types the policy hides, nothing where it hides none, and every type of a source it refuses', async () => {
    expect((await now(restrictingPolicy({ [ME]: { entityTypes: ['vault'] } })))?.entityTypes).toEqual(['vault']);
    expect(await now(restrictingPolicy({}))).toBeUndefined();
    expect((await now(answering(() => Promise.resolve({ allowed: false, reason: 'no-grant' }))))?.entityTypes).toEqual(['person', 'member', 'item', 'vault']);
  });

  it.each([
    ['fails', () => Promise.reject(new Error('down'))],
    ['says it cannot answer', () => Promise.resolve({ allowed: false as const, reason: 'policy-unavailable' as const })],
  ])('is a failure, and not a hidden type, where the policy %s', async (_how, decideSource) => {
    await expect(now(answering(decideSource))).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });
});

describe('what is hidden from the roles that may use the AI features', () => {
  const declaring = hiddenMapping({
    entities: [
      { type: 'person', label: 'Person', stable_id: 'id', search: ['id'], display: { name: 'Shown name' } },
      { type: 'member', label: 'Person', stable_id: 'memberId' },
      { type: 'item', label: 'Item', stable_id: 'id', search: ['id'] },
      { type: 'vault', label: 'Vault', stable_id: 'id', search: ['id'], display: { name: 'Strongroom' } },
    ],
  });
  const rule = { entities: ['member'], relationships: [] };
  const ruledFor = (roles: readonly string[]) => ({ ...declaring, typeRules: { demo: Object.fromEntries(roles.map((role) => [role, rule])) } });
  const namesByRole = (hidden: ReturnType<typeof hiddenTypesByAiRole>) => Object.fromEntries(Object.entries(hidden['demo'] ?? {}).map(([role, each]) => [role, each.names]));

  it('is nothing for a mapping with no rule, and nothing for a rule of a viewer alone', () => {
    expect(hiddenTypesByAiRole(declaring)).toEqual({});
    expect(hiddenTypesByAiRole(ruledFor(['viewer']))).toEqual({});
  });

  it('is given for exactly the roles the role policy lets use the AI features', async () => {
    const policy = createRolePolicy();
    const able = await Promise.all(
      roleSchema.options.map(async (role) => {
        const decision = await policy.decidePerson?.({ principal: { ...LOCAL_IDENTITY.principal, role, grantsVersion: 1 } });
        return decision?.allowed === true && decision.capabilities.includes('ai') ? [role] : [];
      }),
    );
    expect(able.flat()).toEqual(['administrator', 'investigator']);
    expect(Object.keys(hiddenTypesByAiRole(ruledFor(roleSchema.options))['demo'] ?? {})).toEqual(able.flat());
  });

  it('names what the rule of each role hides, the type that shares a label with a named one among them', () => {
    const ruled = { ...declaring, typeRules: { demo: { investigator: rule, administrator: { entities: [], relationships: ['KNOWS'] } } } };
    expect(namesByRole(hiddenTypesByAiRole(ruled))).toEqual({ investigator: ['person', 'Person', 'Shown name', 'member', 'KNOWS', 'OWNS', 'OPENS', 'memberId', 'ownId'], administrator: ['KNOWS'] });
  });

  it('names the properties only what is hidden has, with their labels, and none that a shown type has too', () => {
    const propertied = hiddenMapping({
      entities: [
        { type: 'person', label: 'Person', stable_id: 'id', search: ['id'] },
        { type: 'member', label: 'Person', stable_id: 'memberId' },
        { type: 'item', label: 'Item', stable_id: 'id', search: ['id', 'weight'] },
        { type: 'vault', label: 'Vault', stable_id: 'vaultRef', search: ['vaultRef', 'weight', 'lockCode'], property_display: { lockCode: { label: 'Code of the lock' }, weight: { label: 'Load' } } },
      ],
      style_rules: [],
    });
    const ruled = { ...propertied, typeRules: { demo: { investigator: { entities: ['vault'], relationships: [] } } } };
    const names = namesByRole(hiddenTypesByAiRole(ruled)).investigator;
    expect(names).toEqual(expect.arrayContaining(['vault', 'Vault', 'vaultRef', 'lockCode', 'Code of the lock', 'Load']));
    expect(names).not.toContain('weight');
    expect(names).not.toContain('id');
  });

  it('is what a route is handed for a person of that role, the view included', async () => {
    const seen = await handed({ mapping: declaring, ...withHidden({ entityTypes: ['member', 'person'] }) });
    expect(hiddenTypesByAiRole(ruledFor(['investigator']))['demo']?.investigator).toEqual(seen.hiddenTypes?.('demo'));
  });
});

describe('the record of the type rules as the catalogs of one request ask it', () => {
  const ids = Array.from({ length: 150 }, (_, index) => `source_${index}`);
  const many = parseMapping(fileOf(...ids.map((id) => baseSource({ id }))), 'neburyx.yaml');
  const DAMAGED = 'source_7';
  const person = { id: ME, displayName: 'A person', role: 'investigator' as const, grantsVersion: 1, grants: ids.map((sourceId) => ({ sourceId, viewSensitive: false })) };

  /** A record with one row of another shape; it keeps the values of each read made of it. */
  function damagedRecord() {
    const reads: (readonly string[])[] = [];
    const db = {
      query: (_text: string, [asked]: [readonly string[]]) => {
        reads.push(asked);
        return Promise.resolve({ rows: asked.includes(DAMAGED) ? [{ source_id: DAMAGED, rules: { viewer: 1 } }] : [] });
      },
    } as unknown as pg.Pool;
    return { db, reads };
  }

  it('is read a fixed number of sources at a time, and a row that cannot be read refuses its own source only', async () => {
    const { db, reads } = damagedRecord();
    const declared = declaredTypesIn(many, TEST_REFERENCE_KEYS.ruleVersion, (sources) => readRecordOfSourcesIfMade(db, sources));
    const catalogs = await routeCatalogsFor(createRolePolicy({ typeRestrictionsOf: () => undefined }), many, person, declared);

    expect(() => catalogs.typeDescriptions(DAMAGED)).toThrow(UnreadTypeRules);
    const others = ids.filter((id) => id !== DAMAGED).map((id) => catalogs.typeDescriptions(id).entityTypes.length);
    expect(others).toEqual(others.map(() => 2));
    expect(reads.map((asked) => asked.length)).toEqual([100, 50]);
  });
});
