import { communityDecision, lookupDestinationsResponseSchema } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import type { DeclaredTypesOf } from '../identity/source-decision.js';
import { parseMapping } from '../mapping/load.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { restrictingPolicy, hiddenSource, DECLARED, type Hidden } from '../testing/hidden-types-fixtures.js';
import { destinationOf, lookupFileText, makeLookupFile, removeLookupFolders } from '../testing/lookup.js';
import { fileOf } from '../testing/mapping.js';
import { startSearchApp, type SearchAppOptions } from '../testing/search-app.js';
import { versionedPolicy } from '../testing/versioned-policy.js';
import { loadLookupConfig } from './load.js';

afterAll(removeLookupFolders);

// two sources that declare one type with different properties
const mapping = parseMapping(
  fileOf(
    hiddenSource(),
    hiddenSource({ id: 'second', entities: [{ type: 'person', label: 'Person', stable_id: 'id', search: ['id', 'code'], sortable: ['sortedOnly'] }, { type: 'member', label: 'Person', stable_id: 'memberId' }, { type: 'item', label: 'Item', stable_id: 'id', search: ['id'] }, { type: 'vault', label: 'Vault', stable_id: 'id', search: ['id'] }] }),
  ),
  'neburyx.yaml',
);
const PERSON_ID = { entityType: 'person', property: 'id', parameter: 'person_id' };
const PERSON_CODE = { entityType: 'person', property: 'code', parameter: 'person_code' };
const VAULT_ID = { entityType: 'vault', property: 'id', parameter: 'vault_id' };
const registry = loadLookupConfig(
  makeLookupFile(lookupFileText(destinationOf({ id: 'people', fields: [{ ...PERSON_ID }, { ...PERSON_CODE }] }), destinationOf({ id: 'vaults', fields: [{ ...VAULT_ID }] }), destinationOf({ id: 'mixed', fields: [{ ...PERSON_ID }, { ...VAULT_ID }] }))),
  mapping,
);
const ME = LOCAL_IDENTITY.principal.id;
const VAULT: Hidden = { entityTypes: ['vault'] };

async function ask(url: string, options: SearchAppOptions = {}) {
  const started = await startSearchApp({ mapping, declaredTypesOf: DECLARED, appOptions: { lookup: registry }, ...options });
  const response = await started.app.inject({ method: 'GET', url });
  await started.app.close();
  return response;
}
const listed = async (sourceId: string, hidden?: Hidden) => {
  const response = await ask(`/v1/lookup/destinations?sourceId=${sourceId}`, { policy: restrictingPolicy(hidden === undefined ? {} : { [ME]: hidden }) });
  expect(response.statusCode).toBe(200);
  return lookupDestinationsResponseSchema.parse(response.json()).destinations.map((destination) => [destination.id, destination.entityTypes, destination.parameterNames, destination.fieldsByType.map((entry) => [entry.entityType, entry.parameterNames])]);
};

describe('GET /v1/lookup/destinations', () => {
  it('lists, for a person with nothing hidden, the fields each source declares', async () => {
    expect(await listed('demo')).toEqual([
      ['people', ['person'], ['person_id'], [['person', ['person_id']]]],
      ['vaults', ['vault'], ['vault_id'], [['vault', ['vault_id']]]],
      ['mixed', ['person', 'vault'], ['person_id', 'vault_id'], [['person', ['person_id']], ['vault', ['vault_id']]]],
    ]);
    expect((await listed('second'))[0]).toEqual(['people', ['person'], ['person_id', 'person_code'], [['person', ['person_id', 'person_code']]]]);
  });

  it('leaves out every field of a hidden type, and a destination with none left', async () => {
    const found = await listed('demo', VAULT);
    expect(found).toEqual([
      ['people', ['person'], ['person_id'], [['person', ['person_id']]]],
      ['mixed', ['person'], ['person_id'], [['person', ['person_id']]]],
    ]);
    expect(JSON.stringify(found)).not.toContain('vault');
  });

  it('lists a field the source declares in any place, one it only sorts by too', async () => {
    const sorted = loadLookupConfig(makeLookupFile(lookupFileText(destinationOf({ id: 'dated', fields: [{ entityType: 'person', property: 'sortedOnly', parameter: 'opened' }] }))), mapping);
    const response = await ask('/v1/lookup/destinations?sourceId=second', { appOptions: { lookup: sorted } });
    expect(lookupDestinationsResponseSchema.parse(response.json()).destinations.map((destination) => destination.id)).toEqual(['dated']);
  });

  it('says to a signed-in person which allowance and which source the list was made under, and that it may be kept', async () => {
    const response = await ask('/v1/lookup/destinations?sourceId=demo', { policy: versionedPolicy(() => 1) });
    const tag = expect.stringMatching(/^[A-Za-z0-9_-]{43}$/);
    expect(response.json()).toMatchObject({ allowanceTag: tag, sourceTag: tag, reusable: true });
  });

  it('says not to keep a list something is hidden from', async () => {
    const signedIn = versionedPolicy(() => 1);
    const hiding = { ...signedIn, decideSource: () => Promise.resolve({ ...communityDecision(), sensitiveGrant: false, policyVersion: 'investigator.g1.s0.m0', restrictedEntityTypes: ['vault'] }) };
    // a decision that restricts a type is honoured only where the restriction can be named in its version
    const named: DeclaredTypesOf = (sourceId) => ({ ...DECLARED(sourceId), ruleDigestOf: () => '0123456789abcdef' });
    const response = await ask('/v1/lookup/destinations?sourceId=demo', { policy: hiding, declaredTypesOf: named });
    expect(response.json()).toMatchObject({ reusable: false });
    expect(JSON.stringify(response.json())).not.toContain('vault');
  });

  it.each(['', '?sourceId=', '?sourceId=demo&sourceId=second', '?sourceId=demo&other=1'])('refuses the query %j', async (query) => {
    const response = await ask(`/v1/lookup/destinations${query}`);
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: { code: 'INVALID_REQUEST' } });
  });

  it('answers NOT_FOUND for a source that is not configured and for one the person may not read', async () => {
    const denied = { ...restrictingPolicy({}), decideSource: undefined, authorizeSource: () => Promise.resolve({ allowed: false as const, reason: 'no' }) };
    for (const response of [await ask('/v1/lookup/destinations?sourceId=third'), await ask('/v1/lookup/destinations?sourceId=demo', { policy: denied })]) {
      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
    }
  });

  it('gives no list when the policy fails', async () => {
    const failing = { ...restrictingPolicy({}), decideSource: () => Promise.reject(new Error('down')) };
    const response = await ask('/v1/lookup/destinations?sourceId=demo', { policy: failing });
    expect(response.statusCode).toBeGreaterThanOrEqual(500);
    expect(response.body).not.toContain('destinations');
  });

  it('says nothing is configured for a source that is read', async () => {
    const response = await ask('/v1/lookup/destinations?sourceId=demo', { appOptions: {} });
    expect(response.json()).toEqual({ configured: false, destinations: [] });
  });
});
