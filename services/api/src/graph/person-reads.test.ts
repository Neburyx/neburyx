import { rmSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { communitySeams } from '../seams/community-seams.js';
import type { Seams } from '../seams/seams.js';
import { memoryAppStore } from '../testing/app-store.js';
import { entityRows } from '../testing/entity-fixtures.js';
import { LOCAL_PRINCIPAL, TestExecutor } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { plainNode, plainRelationship } from '../testing/normalize-fixtures.js';
import { postSearch, startSearchApp } from '../testing/search-app.js';
import { onlineIndexesOf, schemaAnswer, withSchema } from '../testing/search-fixtures.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

/** A person who can be read again, unchanged, with each such read counted. */
function counted() {
  const count = { reads: 0 };
  const principals: Seams['principals'] = { resolve: () => Promise.resolve(LOCAL_PRINCIPAL), current: () => Promise.resolve(LOCAL_PRINCIPAL), again: () => ((count.reads += 1), Promise.resolve(LOCAL_PRINCIPAL)) };
  return { count, principals };
}

const mapping = parseMapping(
  fileOf(baseSource({ id: 'demo', entities: [{ type: 'hub', label: 'Hub', stable_id: 'hubId' }, { type: 'leaf', label: 'Leaf', stable_id: 'leafId' }], relationships: [{ type: 'LINKED', from: 'hub', to: 'leaf', stable_id: 'relId' }] })),
  'neburyx.yaml',
);
const hub = plainNode(['Hub'], { hubId: 'H-1' }, 'e-hub');
const linked = { a: hub, m: plainNode(['Leaf'], { leafId: 'l-1' }, 'e-l1'), rel: plainRelationship('LINKED', hub, plainNode(['Leaf'], { leafId: 'l-1' }, 'e-l1'), { relId: 'r-1' }, 'rel-1'), phase: 2, ts: null, id: 'r-1', rtype: 'LINKED', dir: 'out', ntype: null, flag: null, members: null, first: null };

async function expanding(principals: Seams['principals']) {
  const [source] = mapping.sources;
  if (source === undefined) throw new Error('the mapping has no source');
  const respond = (call: ExecuteCall): Promise<ExecuteOutcome> => Promise.resolve(call.templateId === 'entity-load' ? entityRows(plainNode(['Hub'], { hubId: 'H-1' })) : { status: 'rows', rows: [linked] });
  const executor = new TestExecutor(withSchema(() => schemaAnswer(onlineIndexesOf(source)), respond));
  const seams: Seams = { ...communitySeams(), ...(principals === undefined ? {} : { principals }) };
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping, gate: testSourceGate(mapping, { executor, seams }).gate, seams });
  return { app, executor };
}

describe('how often the person of a request is read again', () => {
  it('reads them once for a search, however many reads of the source it makes', async () => {
    const { count, principals } = counted();
    const rig = await startSearchApp({ appOptions: { seams: { ...communitySeams(), principals } } });
    const answer = await postSearch(rig.app, { sourceId: 'demo', text: 'widget' });
    expect(answer.statusCode, answer.body).toBe(200);
    expect(rig.executor.calls.length).toBeGreaterThan(1);
    expect(count.reads).toBe(1);
    await rig.app.close();
  });

  it('reads them once for an expansion, however many reads of the source it makes', async () => {
    const { count, principals } = counted();
    const { app, executor } = await expanding(principals);
    const answer = await app.inject({ method: 'POST', url: '/v1/graph/expand', payload: { sourceId: 'demo', ref: { entityType: 'hub', stableId: 'H-1' }, neighborTypes: ['leaf'] } });
    expect(answer.statusCode, answer.body).toBe(200);
    expect(executor.calls.length).toBeGreaterThan(1);
    expect(count.reads).toBe(1);
    await app.close();
  });
});
