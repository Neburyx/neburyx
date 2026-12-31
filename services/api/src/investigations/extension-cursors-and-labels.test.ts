import { rmSync } from 'node:fs';
import { INVESTIGATION_LABEL_IDS_MAX, type ExtensionCursorBinding, type ExtensionRequest, type InvestigationLabel, type ProfileExtension } from '@neburyx/contracts';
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
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const entities = [{ type: 'widget', label: 'Widget', stable_id: 'widgetId' }];
const sources = [baseSource({ id: 'demo', uri: 'neo4j+s://demo.example.test:7687', entities, relationships: [] }), baseSource({ id: 'secret', uri: 'neo4j+s://secret.example.test:7687', entities, relationships: [] })];
const mapping = parseMapping(fileOf(...sources), 'neburyx.yaml');
const identityOf = (sourceId: string): string => {
  const found = mapping.sources.find((source) => source.id === sourceId);
  return found === undefined ? 'retired' : identityHashOf(found);
};
const ME = LOCAL_IDENTITY.principal.id;
const OTHER = '0192f000-0000-7000-8000-0000000000aa';
const BINDING: ExtensionCursorBinding = { source: null, sort: 'newest', filterHash: 'f1', target: 'GET /v1/probe', version: 'none' };

let counter = 0;
function row(over: Partial<InvestigationRow> = {}): InvestigationRow {
  counter += 1;
  const at = new Date(Date.UTC(2026, 10, 5, 12, counter)).toISOString();
  return { id: `0192f000-0000-7000-8000-${String(counter).padStart(12, '0')}`, sourceId: 'demo', sourceIdentityHash: identityOf('demo'), ownerId: ME, title: `Widget W-${counter}`, caseRef: `REF-${counter}`, startingEntityType: 'widget', startingStableId: `W-${counter}`, status: 'open', createdAt: at, lastEditedAt: at, closedAt: null, archivedAt: null, version: 1, ...over };
}

async function appWith(store: MemoryAppStore, handler: (request: ExtensionRequest) => Promise<unknown>) {
  const extension: ProfileExtension = { name: 'probe', routeGroups: [{ routes: [{ method: 'GET', url: '/v1/probe', permission: 'principal', responseSchema: z.unknown(), handler }] }] };
  const seams = { policy: { authorizeSource: async ({ sourceId }: { sourceId: string }) => (sourceId === 'secret' ? { allowed: false as const, reason: 'not permitted' } : { allowed: true as const }) } };
  return buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store, mapping, gate: testSourceGate(mapping, { executor: new TestExecutor(), referenceKeys: TEST_REFERENCE_KEYS }).gate, referenceKeys: TEST_REFERENCE_KEYS, extension, seams: { ...(await import('../seams/community-seams.js')).communitySeams(), ...seams } });
}

async function labelled(store: MemoryAppStore, ids: (all: readonly InvestigationRow[]) => readonly string[]): Promise<{ status: number; labels: InvestigationLabel[]; error?: string }> {
  const app = await appWith(store, async (request) => (request.investigationLabels === undefined ? { missing: true } : request.investigationLabels(ids(store.investigations))));
  const answer = await app.inject({ url: '/v1/probe' });
  await app.close();
  const body = answer.json() as unknown;
  return { status: answer.statusCode, labels: answer.statusCode === 200 ? (body as InvestigationLabel[]) : [], ...(answer.statusCode === 200 ? {} : { error: (body as { error?: { code?: string } }).error?.code ?? '' }) };
}

const idsOf = (rows: readonly InvestigationRow[]): string[] => rows.map((each) => each.id);

describe('the labels of the investigations a list of records names', () => {
  it('gives the title, REF and source of the caller’s own investigations of any status, and nothing for any other id', async () => {
    const store = memoryAppStore();
    const open = row();
    const closed = row({ status: 'closed' });
    const archived = row({ status: 'archived' });
    store.investigations.push(open, closed, archived, row({ ownerId: OTHER }), row({ sourceId: 'secret', sourceIdentityHash: identityOf('secret') }), row({ sourceIdentityHash: 'another-identity' }), row({ sourceId: 'gone', sourceIdentityHash: 'retired' }));
    const deleted = row();
    store.investigations.push(deleted);
    await store.deleteInvestigation({ investigationId: deleted.id, ownerId: ME, expectedVersion: 1, retentionDays: async () => 30, beforeCommit: async () => undefined });
    const run = await labelled(store, (all) => [...idsOf(all), '0192f000-0000-7000-8000-0000000fffff', 'not-an-id']);
    expect(run.status).toBe(200);
    expect(run.labels.map((label) => label.id).sort()).toEqual([open.id, closed.id, archived.id].sort());
    expect(run.labels.find((label) => label.id === open.id)).toEqual({ id: open.id, title: open.title, caseRef: open.caseRef, sourceId: 'demo' });
  });

  it('accepts the maximum number of ids and refuses one more before any read', async () => {
    const store = memoryAppStore();
    store.investigations.push(row());
    const ids = (count: number) => (all: readonly InvestigationRow[]) => [...idsOf(all), ...Array.from({ length: count - all.length }, (_, index) => `0192f000-0000-7000-8000-${String(900000 + index).padStart(12, '0')}`)];
    expect((await labelled(store, ids(INVESTIGATION_LABEL_IDS_MAX))).status).toBe(200);
    const over = await labelled(store, ids(INVESTIGATION_LABEL_IDS_MAX + 1));
    expect([over.status, over.error]).toEqual([400, 'INVALID_REQUEST']);
  });
});

describe('the signed cursor of an extension route', () => {
  async function through(run: (cursors: NonNullable<ExtensionRequest['cursors']>) => unknown): Promise<unknown> {
    const app = await appWith(memoryAppStore(), async (request) => (request.cursors === undefined ? { missing: true } : { value: run(request.cursors) }));
    const answer = await app.inject({ url: '/v1/probe' });
    await app.close();
    return answer.statusCode === 200 ? answer.json() : { status: answer.statusCode, code: (answer.json() as { error?: { code?: string } }).error?.code };
  }

  it('mints a cursor that the same binding reads back and no other binding can use', async () => {
    const position = { createdAt: '2026-12-10T10:00:00Z', id: 'p1' };
    expect(await through((cursors) => cursors.verify(cursors.mint(BINDING, position), BINDING))).toEqual({ value: position });
    for (const other of [{ ...BINDING, sort: 'oldest' }, { ...BINDING, filterHash: 'f2' }, { ...BINDING, target: 'GET /v1/other' }, { ...BINDING, source: 'demo' }, { ...BINDING, version: 'investigator.g2' }]) {
      expect(await through((cursors) => cursors.verify(cursors.mint(BINDING, position), other))).toEqual({ status: 409, code: 'CURSOR_INVALIDATED' });
    }
  });

  it('refuses an edited cursor and a value that is not a cursor', async () => {
    expect(await through((cursors) => cursors.verify(`${cursors.mint(BINDING, { id: 'p1' })}x`, BINDING))).toEqual({ status: 409, code: 'CURSOR_INVALIDATED' });
    expect(await through((cursors) => cursors.verify('nonsense', BINDING))).toEqual({ status: 409, code: 'CURSOR_INVALIDATED' });
  });
});
