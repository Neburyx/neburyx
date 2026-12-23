import type { ExtensionRequest, ProfileExtension } from '@neburyx/contracts';
import { rmSync } from 'node:fs';
import { z } from 'zod';
import { afterAll, describe, expect, it } from 'vitest';
import { loadLookupConfig } from '../lookup/load.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { DECLARED, hiddenMapping, restrictingPolicy } from '../testing/hidden-types-fixtures.js';
import { destinationOf, lookupFileText, makeLookupFile, removeLookupFolders } from '../testing/lookup.js';
import { startSearchApp } from '../testing/search-app.js';
import { fakeSourceTester } from '../testing/source-tester.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => {
  rmSync(webRoot, { recursive: true, force: true });
  removeLookupFolders();
});

const mapping = hiddenMapping();
const ME = LOCAL_IDENTITY.principal.id;
/** Every name of the hidden type and of what only it has. */
const HIDDEN_NAMES = /vault|KEPT_IN|OPENS/iu;

const lookup = loadLookupConfig(
  makeLookupFile(lookupFileText(destinationOf({ id: 'people', fields: [{ entityType: 'person', property: 'id', parameter: 'person_id' }] }), destinationOf({ id: 'vaults', fields: [{ entityType: 'vault', property: 'id', parameter: 'vault_id' }] }))),
  mapping,
);

/** What a route of an extension is handed for the source, written out as the answer of a probe route. */
const probe: ProfileExtension = {
  name: 'probe',
  routeGroups: [{ routes: [{ method: 'GET', url: '/v1/probe', permission: 'principal', responseSchema: z.unknown(), handler: async (request: ExtensionRequest) => [await request.askPatterns?.('demo'), request.typeDescriptions?.('demo'), request.relationshipEnds?.('demo'), request.analysisRoles?.('demo'), request.packPatterns?.('demo'), [...(request.screeningRoles?.('demo') ?? [])]] }] }],
};

const definition = { anchorType: 'person', steps: [{ relationshipTypes: ['OWNS'], direction: 'out', arrivesAt: 'item' }] };

interface Call {
  readonly method: 'GET' | 'POST';
  readonly url: string;
  readonly payload?: object;
  readonly status?: number;
  /** Something of a visible type, which the answer must hold: an empty answer passes nothing. */
  readonly holds: string;
}

const CALLS: readonly Call[] = [
  { method: 'GET', url: '/v1/sources', holds: '"demo"' },
  { method: 'GET', url: '/v1/sources/demo/profile', holds: '"person"' },
  { method: 'POST', url: '/v1/sources/demo/test', holds: '"mappingSummary"' },
  { method: 'GET', url: '/v1/templates?sourceId=demo', holds: 'own-item' },
  { method: 'POST', url: '/v1/graph/coverage', payload: { sourceId: 'demo', entities: [{ ref: { sourceId: 'demo', entityType: 'person', stableId: 'p1' }, loadedRelationships: 0, loadedQuality: 'exact' }] }, holds: '"uncounted"' },
  { method: 'POST', url: '/v1/patterns/validate', payload: { sourceId: 'demo', definition }, holds: '"status":"ok"' },
  { method: 'POST', url: '/v1/patterns/preview', payload: { sourceId: 'demo', definition }, holds: 'item' },
  { method: 'POST', url: '/v1/patterns', payload: { sourceId: 'demo', kind: 'definition', name: 'Owned items', definition }, status: 201, holds: 'Owned items' },
  { method: 'GET', url: '/v1/patterns?sourceId=demo', holds: 'Owned items' },
  { method: 'GET', url: '/v1/lookup/destinations?sourceId=demo', holds: 'person_id' },
  { method: 'GET', url: '/v1/me', holds: '"role"' },
  // the catalogs of an extension, the saved patterns Ask may offer among them
  { method: 'GET', url: '/v1/probe', holds: '"person"' },
];

/** Every narrowed route and the catalogs, in turn, as one person with this much hidden. */
async function sweep(hidden: readonly string[]): Promise<readonly string[]> {
  const parts = fakeSourceTester(mapping);
  const started = await startSearchApp({ mapping, declaredTypesOf: DECLARED, policy: restrictingPolicy({ [ME]: { entityTypes: hidden } }), appOptions: { extension: probe, lookup, sourceTester: parts.tester } });
  await started.store.syncSources(mapping.sources);
  const answers: string[] = [];
  for (const call of CALLS) {
    const response = await started.app.inject({ method: call.method, url: call.url, ...(call.payload === undefined ? {} : { payload: call.payload }) });
    expect(response.statusCode, `${call.url} ${response.body}`).toBe(call.status ?? 200);
    expect(response.body, call.url).toContain(call.holds);
    answers.push(response.body);
  }
  await started.app.close();
  return answers;
}

describe('every answer made from a person’s view', () => {
  it('holds what they may see and no name of a hidden type', async () => {
    const answers = await sweep(['vault']);
    for (const [index, answer] of answers.entries()) expect(answer, CALLS[index]?.url).not.toMatch(HIDDEN_NAMES);
  });

  it('would hold the hidden names for a person with nothing hidden, so the sweep can find them', async () => {
    const answers = await sweep([]);
    for (const url of ['/v1/sources/demo/profile', '/v1/templates?sourceId=demo', '/v1/lookup/destinations?sourceId=demo', '/v1/probe']) expect(answers[CALLS.findIndex((call) => call.url === url)], url).toMatch(HIDDEN_NAMES);
  });
});
