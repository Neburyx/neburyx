import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { auditDetailSchema, type AskFolder, type AskIntent, type AskRun, type ExtensionRequest, type GraphProperty, type ProfileExtension } from '@neburyx/contracts';
import { z } from 'zod';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { fileQueryDepsOf } from '../gate/file-query.js';
import type { ExecuteOutcome } from '../gate/executor.js';
import { createLogger } from '../logger.js';
import { communitySeams } from '../seams/community-seams.js';
import { memoryAppStore } from '../testing/app-store.js';
import { auditing, mappingOf, sourceWith } from '../testing/gate-fixtures.js';
import { LOCAL_PRINCIPAL, TestExecutor } from '../testing/gate.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';
import { createAskRunnerFactory, type AskRunnerServices } from './ask-runner.js';
import { createFileQueryRunner } from './file-query-run.js';

const BOUND = 64;
const TEXT = 'MATCH (p:Person {id: $id})-[k:KNOWS]->(q:Person) RETURN p, k, q';
const intent: AskIntent = { name: 'who-knows', parameters: ['id'], kind: 'query', query: { text: TEXT, sha256: createHash('sha256').update(TEXT, 'utf8').digest('hex') } };
const folder: AskFolder = { sourceIds: ['alpha'], source: () => ({ classification: { text: '', sha256: '' }, intents: [intent] }), intent: (_source, name) => (name === intent.name ? intent : undefined) };
const mapping = mappingOf(
  sourceWith('alpha', {
    entities: [{ type: 'person', label: 'Person', stable_id: 'id', title: '{name}', display: { key_properties: ['note'] } }],
    relationships: [{ type: 'KNOWS', from: 'person', to: 'person', stable_id: 'rid', filterable: ['memo'], kinds: { memo: 'text' } }],
    budgets: { max_value_bytes: BOUND },
  }),
);
const LONG = `${'ü'.repeat(BOUND)}tail`;
const person = (elementId: string, id: string) => ({ $type: 'node', elementId, labels: ['Person'], properties: { id, name: `${id} ${LONG}`, note: LONG } });
const ROW = { p: person('n1', 'p-1'), k: { $type: 'relationship', elementId: 'r1', type: 'KNOWS', startElementId: 'n1', endElementId: 'n2', properties: { rid: 'k-1', memo: LONG } }, q: person('n2', 'p-2') };
const answer = (): Promise<ExecuteOutcome> => Promise.resolve({ status: 'rows', rows: [ROW] });
const signal = new AbortController().signal;
const cut: GraphProperty = { key: 'note', value: 'ü'.repeat(BOUND / 2), dataClass: 'text', masked: false, truncated: { limit: BOUND } };

function gateParts(seams?: ReturnType<typeof auditing>['seams']) {
  return testSourceGate(mapping, { executor: new TestExecutor(answer), fileQueries: fileQueryDepsOf(() => folder), ...(seams === undefined ? {} : { seams }) });
}

/** What a file query answered with, read the way a host tool reads it: every node's and edge's properties and every title. */
function shownOf(run: AskRun) {
  if (run.status !== 'ok' || !('templateId' in run.result) || run.result.templateId !== 'file-query') throw new Error(`the run was not a file query answer: ${JSON.stringify(run)}`);
  const { nodes, edges } = run.result.result;
  return { nodes, edges, text: JSON.stringify(run) };
}

function expectBounded(run: AskRun): void {
  const { nodes, edges, text } = shownOf(run);
  expect(nodes).toHaveLength(2);
  for (const node of nodes) {
    expect(node.properties.find((property) => property.key === 'note')).toEqual(cut);
    expect(node.display.truncated).toEqual({ limit: BOUND });
    expect(Buffer.byteLength(node.display.title, 'utf8')).toBeLessThanOrEqual(BOUND);
  }
  expect(edges[0]?.properties.find((property) => property.key === 'memo')).toEqual({ ...cut, key: 'memo' });
  expect(text).not.toContain(LONG);
}

describe('a file query read through the runner of Ask', () => {
  it('cuts a node and a relationship over the bound and labels them as every other read does, with no code of the extension', async () => {
    const parts = gateParts();
    const services = { fileQueries: createFileQueryRunner({ gate: parts.gate }), mapping } as unknown as AskRunnerServices;
    const runner = createAskRunnerFactory(services)({ principal: LOCAL_PRINCIPAL, traceId: 'tr-bound', signal })({ sourceId: 'alpha', mask: false });
    expectBounded(await runner.run({ fileQuery: { intent: 'who-knows', values: { id: 'p-1' } } }));
  });
});

describe('the audit event of a file query that cut values', () => {
  // each of the two people: its name, its note and its title; the relationship: its memo
  it('carries the count and the limit inside the detail of the file query: one detail, counts only', async () => {
    const record = auditing();
    const parts = gateParts(record.seams);
    await parts.gate.fileQuery({ traceId: 'tr-bound', principal: LOCAL_PRINCIPAL, sourceId: 'alpha', intent: 'who-knows', values: { id: 'p-1' } });
    expect(record.events.map((event) => event.detail)).toEqual([{ fileQuery: { intent: 'who-knows', queryHash: intent.query.sha256, cut: { values: 7, limit: BOUND } } }]);
    expect(auditDetailSchema.safeParse(record.events[0]?.detail).success).toBe(true);
    expect(JSON.stringify(record.events)).not.toContain('ü');
  });
});

describe('a file query read through the runner the application mounts for an extension', () => {
  const webRoot = makeWebRoot();
  afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

  it('carries the same cut and label to the extension handler', async () => {
    const parts = gateParts();
    const runs: AskRun[] = [];
    const handler = async (request: ExtensionRequest): Promise<unknown> => {
      const runner = request.askRunner?.({ sourceId: 'alpha', mask: false });
      if (runner === undefined) throw new Error('the mount gave no runner');
      const run = await runner.run({ fileQuery: { intent: 'who-knows', values: { id: 'p-1' } } });
      runs.push(run);
      return run;
    };
    const extension: ProfileExtension = { name: 'probe', routeGroups: [{ routes: [{ method: 'GET', url: '/v1/probe', permission: 'principal', responseSchema: z.unknown(), handler }] }] };
    const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping, seams: communitySeams(), extension, previewOn: true, gate: parts.gate, indexes: parts.indexes });
    const response = await app.inject({ url: '/v1/probe' });
    await app.close();
    expect(response.statusCode).toBe(200);
    const [run] = runs;
    if (run === undefined) throw new Error('the handler ran no query');
    expectBounded(run);
    expect(response.body).not.toContain(LONG);
    expect(response.body).toContain(`"truncated":{"limit":${BOUND}}`);
  });
});
