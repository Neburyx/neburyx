import { rmSync } from 'node:fs';
import { createRolePolicy } from '@neburyx/ee-policy';
import { oversightListResponseSchema, oversightOpenResponseSchema } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { identityHashOf } from '../registry/identity-hash.js';
import { communitySeams } from '../seams/community-seams.js';
import type { Principal, Seams } from '../seams/seams.js';
import { LOCAL_IDENTITY, memoryStoreWith } from '../testing/app-store.js';
import { TEST_REFERENCE_KEYS, TestExecutor } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

/** A type whose stable ID is personal data: work stored before the mapping said so holds the raw value, in its references and in its generated title. */
const VALUE = '+1-212-555-0100';
const entities = [{ type: 'phone', label: 'Handle', stable_id: 'phoneNumber', pii: [{ property: 'phoneNumber', class: 'phone' }] }];
const mapping = parseMapping(fileOf(baseSource({ id: 'demo', uri: 'neo4j+s://demo.example.test:7687', entities, relationships: [] })), 'neburyx.yaml');

const OTHER = '0192f000-0000-7000-8000-000000000002';
const ID = '0192f000-0000-7000-8000-000000000a01';
const administrator: Principal = { ...LOCAL_IDENTITY.principal, role: 'administrator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] };

async function started() {
  const source = mapping.sources[0] ?? (() => { throw new Error('the mapping has no source'); })();
  const store = memoryStoreWith({ userNames: { [OTHER]: 'Maya Chen' } });
  await store.createInvestigation({
    id: ID,
    sourceId: 'demo',
    sourceIdentityHash: identityHashOf(source),
    ownerId: OTHER,
    title: `Handle ${VALUE}`,
    caseRef: 'REF-1',
    startingEntityType: 'phone',
    startingStableId: VALUE,
    draft: {
      id: '0192f000-0000-7000-8000-000000000d01',
      layout: { schemaVersion: 1, layout: 'force', nodes: [{ t: 'phone', id: VALUE, pinned: false, hidden: false, groupId: null }], edges: [], groups: [] },
      queryContext: { schemaVersion: 1, loaded: { nodes: [{ t: 'phone', id: VALUE }], edges: [] }, expansions: [], filters: { entityTypes: [], relTypes: [], time: null, properties: [] } },
      mappingHash: source.configHash,
      contentHash: 'c1',
      nodeCount: 1,
      edgeCount: 0,
      countsPolicyVersion: 'none',
    },
  });
  const seams: Seams = { ...communitySeams(), policy: createRolePolicy(), principals: { resolve: () => Promise.resolve(administrator) } };
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store, mapping, seams, referenceKeys: TEST_REFERENCE_KEYS, gate: testSourceGate(mapping, { executor: new TestExecutor(), seams, referenceKeys: TEST_REFERENCE_KEYS }).gate });
  const answered = async (url: string) => {
    const response = await app.inject({ method: 'GET', url });
    expect(response.statusCode, response.body).toBe(200);
    return { text: response.body, body: response.json() as unknown };
  };
  const list = async (query = '') => {
    const { text, body } = await answered(`/v1/investigations?oversight=true${query}`);
    return { text, answer: oversightListResponseSchema.parse(body) };
  };
  return { answered, list };
}

describe('a keyed value in another person\'s work', () => {
  it('is a token in every place of the open, and no part of its generated title', async () => {
    const { answered } = await started();
    const { text, body } = await answered(`/v1/investigations/${ID}/oversight`);
    const open = oversightOpenResponseSchema.parse(body);
    expect(text).not.toContain('555-0100');
    expect(open.investigation.title).toBe('Handle');
    const token = open.investigation.startingEntity?.stableId ?? '';
    expect(token).not.toBe('');
    expect([...open.layout.nodes.map((node) => node.id), ...open.queryContext.loaded.nodes.map((node) => node.id)]).toEqual([token, token]);
  });

  it('is a token in the row of the list, and no part of its generated title', async () => {
    const { list } = await started();
    const { text, answer } = await list();
    expect(text).not.toContain('555-0100');
    expect(answer.items.map((item) => [item.title, item.startingEntity?.entityType])).toEqual([['Handle', 'phone']]);
  });

  it('cannot be found by searching the list for it, while the title the row shows can', async () => {
    const { list } = await started();
    for (const fragment of [VALUE, '555-0100']) {
      const { answer } = await list(`&q=${encodeURIComponent(fragment)}`);
      expect([answer.items.length, answer.matching.value], fragment).toEqual([0, 0]);
    }
    for (const fragment of ['handle', 'ref-1']) expect((await list(`&q=${fragment}`)).answer.matching.value, fragment).toBe(1);
  });
});
