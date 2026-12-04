import { rmSync } from 'node:fs';
import type { ExtensionRequest, ProfileExtension } from '@neburyx/contracts';
import { z } from 'zod';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { createLogger } from '../logger.js';
import { memoryAppStore } from '../testing/app-store.js';
import { TEST_REFERENCE_KEYS, TestExecutor } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';
import { parseScreeningList } from '@neburyx-kit/screening';
import { createWatchlistRegistry, type WatchlistRegistry } from '../watchlists/registry.js';
import { parseMapping } from './load.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const entities = [
  { type: 'node_a', label: 'NodeA', stable_id: 'id', search: ['nm'], filterable: ['ph'], screening: { names: ['nm'], identifiers: [{ property: 'ph', kind: 'tel' }] } },
  { type: 'node_b', label: 'NodeB', stable_id: 'key' },
];
const mapping = parseMapping(fileOf(baseSource({ id: 'one', entities, relationships: [] }), baseSource({ id: 'two', uri: 'neo4j+s://two.example.test:7687', entities: [{ type: 'node_c', label: 'NodeC', stable_id: 'k' }], relationships: [] })), 'neburyx.yaml');

async function memberAnswer(sourceId: string): Promise<{ readonly present: boolean; readonly roles?: unknown; readonly reads: number }> {
  const handler = async (request: ExtensionRequest): Promise<unknown> =>
    request.screeningRoles === undefined ? { present: false } : { present: true, roles: [...request.screeningRoles(sourceId).entries()] };
  const extension: ProfileExtension = { name: 'probe', routeGroups: [{ routes: [{ method: 'GET', url: '/v1/probe', permission: 'principal', responseSchema: z.unknown(), handler }] }] };
  const executor = new TestExecutor();
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping, gate: testSourceGate(mapping, { executor, referenceKeys: TEST_REFERENCE_KEYS }).gate, referenceKeys: TEST_REFERENCE_KEYS, extension });
  const answer = await app.inject({ url: '/v1/probe' });
  await app.close();
  return { ...(answer.json() as { present: boolean; roles?: unknown }), reads: executor.calls.length };
}

describe('the screening roles member of the extension request', () => {
  it('gives the names and identifier kinds the mapping declares for a source, keys only, and reads no source', async () => {
    const answer = await memberAnswer('one');
    expect(answer).toEqual({ present: true, roles: [['node_a', { names: ['nm'], identifiers: [{ property: 'ph', kind: 'tel' }] }]], reads: 0 });
  });

  it('gives nothing for a source with no block and for a source that is not configured', async () => {
    expect((await memberAnswer('two')).roles).toEqual([]);
    expect((await memberAnswer('missing')).roles).toEqual([]);
  });
});

describe('the watchlists member of the extension request', () => {
  const listOf = parseScreeningList({ listId: 'one-list', version: 'v1', provenance: { source: 'An invented list' }, entries: [{ entryId: 'e1', names: ['Kelvarin Doswick'], identifiers: [] }] });
  const registry = createWatchlistRegistry(listOf.ok ? [{ list: listOf.value, sha256: 'b'.repeat(64) }] : [], new Date(0));

  async function throughRoute(watchlists: WatchlistRegistry | undefined): Promise<unknown> {
    const handler = async (request: ExtensionRequest): Promise<unknown> =>
      request.watchlists === undefined ? { present: false } : { present: true, ids: request.watchlists.lists().map((list) => list.listId), outcome: request.watchlists.screen({ names: ['Kelvarin Doswick'] }) };
    const extension: ProfileExtension = { name: 'probe', routeGroups: [{ routes: [{ method: 'GET', url: '/v1/probe', permission: 'principal', responseSchema: z.unknown(), handler }] }] };
    const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping, gate: testSourceGate(mapping, { executor: new TestExecutor(), referenceKeys: TEST_REFERENCE_KEYS }).gate, referenceKeys: TEST_REFERENCE_KEYS, extension, watchlists });
    const answer = await app.inject({ url: '/v1/probe' });
    await app.close();
    return answer.json();
  }

  it('lists and screens the approved lists of the application, and gives an application with none an empty list', async () => {
    expect(await throughRoute(registry)).toMatchObject({ present: true, ids: ['one-list'], outcome: { ok: true, value: { matches: [{ listId: 'one-list', entryId: 'e1' }] } } });
    expect(await throughRoute(undefined)).toMatchObject({ present: true, ids: [], outcome: { ok: true, value: { matches: [] } } });
  });
});
