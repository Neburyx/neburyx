import { rmSync } from 'node:fs';
import type { ExtensionRequest, ProfileExtension } from '@neburyx/contracts';
import { z } from 'zod';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { InvestigationRow } from '../db/investigations-repository.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { identityHashOf } from '../registry/identity-hash.js';
import { LOCAL_IDENTITY, memoryAppStore, type MemoryAppStore } from '../testing/app-store.js';
import { TEST_REFERENCE_KEYS, TestExecutor } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { testSourceGate } from '../testing/source-gate.js';
import { initialDraftDocuments } from './draft.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const VALUE = '+1-212-555-0100';
const entities = [
  { type: 'widget', label: 'Widget', stable_id: 'widgetId' },
  { type: 'phone', label: 'Handle', stable_id: 'phoneNumber', pii: [{ property: 'phoneNumber', class: 'phone' }] },
];
const sources = [baseSource({ id: 'demo', uri: 'neo4j+s://demo.example.test:7687', entities, relationships: [] }), baseSource({ id: 'other', uri: 'neo4j+s://other.example.test:7687', entities, relationships: [] })];
const mapping = parseMapping(fileOf(...sources), 'neburyx.yaml');
const hashOf = (sourceId: string): string => {
  const found = mapping.sources.find((source) => source.id === sourceId);
  return found === undefined ? 'retired' : identityHashOf(found);
};
const ME = LOCAL_IDENTITY.principal.id;
const OTHER = '0192f000-0000-7000-8000-0000000000aa';
const ID = (n: number): string => `0192f000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const row = (n: number, over: Partial<InvestigationRow> = {}): InvestigationRow => ({
  id: ID(n),
  sourceId: 'demo',
  sourceIdentityHash: hashOf('demo'),
  ownerId: ME,
  title: `Widget W-${n}`,
  caseRef: null,
  startingEntityType: 'widget',
  startingStableId: `W-${n}`,
  status: 'open',
  createdAt: '2026-11-05T12:00:00.000Z',
  lastEditedAt: '2026-11-05T12:00:00.000Z',
  closedAt: null,
  archivedAt: null,
  version: 1,
  ...over,
});

const withDraft = (store: MemoryAppStore, ...rows: InvestigationRow[]): void => {
  for (const each of rows) {
    const documents = initialDraftDocuments({ entityType: each.startingEntityType ?? 'widget', stableId: each.startingStableId ?? 'W-0' });
    store.investigations.push(each);
    store.drafts.push({ id: `0192f000-0000-7000-8000-${each.id.slice(-8).padStart(12, 'd')}`, version: 1, notes: null, basedOnViewId: null, investigationId: each.id, layout: documents.layout, queryContext: documents.queryContext, mappingHash: mapping.sources[0]?.configHash ?? '' });
  }
};

interface Answer {
  readonly status: number;
  readonly anchor?: unknown;
  readonly error?: string;
  readonly present?: boolean;
  /** The starting entity as the investigation's own read shows it to the client. */
  readonly shown?: unknown;
  readonly executor: TestExecutor;
}

/** Calls the member from inside a route of an extension, as the real routes do. */
async function through(store: MemoryAppStore, investigationId: string, sourceId: string): Promise<Answer> {
  const handler = async (request: ExtensionRequest): Promise<unknown> => {
    if (request.investigationAnchor === undefined) return { present: false };
    return { present: true, anchor: (await request.investigationAnchor(investigationId, sourceId)) ?? null };
  };
  const extension: ProfileExtension = { name: 'probe', routeGroups: [{ routes: [{ method: 'GET', url: '/v1/probe', permission: 'principal', responseSchema: z.unknown(), handler }] }] };
  const executor = new TestExecutor();
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store, mapping, gate: testSourceGate(mapping, { executor, referenceKeys: TEST_REFERENCE_KEYS }).gate, referenceKeys: TEST_REFERENCE_KEYS, extension });
  const answer = await app.inject({ url: '/v1/probe' });
  const read = await app.inject({ url: `/v1/investigations/${investigationId}` });
  await app.close();
  const body = answer.json() as { present?: boolean; anchor?: unknown; error?: { code?: string } | string };
  const shown = read.statusCode === 200 ? (read.json() as { investigation?: { startingEntity?: unknown } }).investigation?.startingEntity : undefined;
  return { status: answer.statusCode, executor, shown, ...(body.present === undefined ? {} : { present: body.present }), ...('anchor' in body ? { anchor: body.anchor } : {}), ...(answer.statusCode === 200 ? {} : { error: typeof body.error === 'string' ? body.error : body.error?.code ?? JSON.stringify(body) }) };
}

describe('the entity an investigation was opened on, for the assistant\'s view', () => {
  it('rejects as the investigation reads do for an investigation that is not the caller\'s or does not exist, and says nothing of which it was', async () => {
    const store = memoryAppStore();
    withDraft(store, row(1, { ownerId: OTHER }));
    const notMine = await through(store, ID(1), 'demo');
    const missing = await through(store, ID(2), 'demo');
    expect([notMine.status, notMine.error]).toEqual([missing.status, missing.error]);
    expect(notMine.status).not.toBe(200);
  });

  it('gives nothing for a source other than the investigation\'s, and for an investigation with no starting entity', async () => {
    const store = memoryAppStore();
    withDraft(store, row(1), row(2, { startingEntityType: null, startingStableId: null }));
    expect((await through(store, ID(1), 'other')).anchor).toBeNull();
    expect((await through(store, ID(2), 'demo')).anchor).toBeNull();
  });

  it('gives the starting entity of the caller\'s investigation with its source, as the investigation shows it, and reads no source', async () => {
    const store = memoryAppStore();
    withDraft(store, row(1));
    const answer = await through(store, ID(1), 'demo');
    expect(answer.status).toBe(200);
    expect(answer.anchor).toEqual({ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' });
    expect(answer.executor.calls).toEqual([]);
  });

  it('gives the identifier of a keyed type in the form the investigation shows the client, never the value, and the identifier of an unkeyed type as it is', async () => {
    const store = memoryAppStore();
    withDraft(store, row(1, { startingEntityType: 'phone', startingStableId: VALUE }), row(2));
    const keyed = await through(store, ID(1), 'demo');
    expect(keyed.anchor).toEqual({ sourceId: 'demo', ...(keyed.shown as object) });
    expect(JSON.stringify(keyed.anchor)).not.toContain(VALUE);
    const plain = await through(store, ID(2), 'demo');
    expect(plain.anchor).toEqual({ sourceId: 'demo', ...(plain.shown as object) });
    expect(plain.anchor).toMatchObject({ entityType: 'widget', stableId: 'W-2' });
  });

  it('is on the request of an application that wires it', async () => {
    const store = memoryAppStore();
    withDraft(store, row(9));
    expect((await through(store, ID(9), 'demo')).present).toBe(true);
  });
});
