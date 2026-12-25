import type { ExtensionRequest, ProfileExtension } from '@neburyx/contracts';
import { rmSync } from 'node:fs';
import { z } from 'zod';
import { afterAll, describe, expect, it } from 'vitest';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { DECLARED, hiddenMapping, restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { startSearchApp, type SearchAppOptions } from '../testing/search-app.js';
import { hiddenTypesNowOf, routeCatalogsFor, withheldNamesByRole, type RouteCatalogs } from './route-catalogs.js';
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

describe('the names withheld from a role', () => {
  const declaring = hiddenMapping({
    entities: [
      { type: 'person', label: 'Person', stable_id: 'id', search: ['id'], display: { name: 'Shown name' } },
      { type: 'member', label: 'Person', stable_id: 'memberId' },
      { type: 'item', label: 'Item', stable_id: 'id', search: ['id'] },
      { type: 'vault', label: 'Vault', stable_id: 'id', search: ['id'], display: { name: 'Strongroom' } },
    ],
  });
  const ruled = { ...declaring, typeRules: { demo: { viewer: { entities: ['member'], relationships: [] }, investigator: { entities: [], relationships: ['KNOWS'] } } } };

  it('are none for a mapping with no rule', () => {
    expect(withheldNamesByRole(declaring)).toEqual({});
  });

  it('are those of each role the rule names, the type that shares a label with a named one among them, and none of another role', () => {
    expect(withheldNamesByRole(ruled)).toEqual({ demo: { viewer: ['person', 'Person', 'Shown name', 'member', 'KNOWS', 'OWNS', 'OPENS'], investigator: ['KNOWS'] } });
  });

  it('are the names a route is handed for a person of that role', async () => {
    const seen = await handed({ mapping: declaring, ...withHidden({ entityTypes: ['member', 'person'] }) });
    expect(withheldNamesByRole(ruled)['demo']?.viewer).toEqual(seen.hiddenTypes?.('demo')?.names);
  });
});
