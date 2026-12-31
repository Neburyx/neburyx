import { rmSync } from 'node:fs';
import { createRolePolicy } from '@neburyx/ee-policy';
import { investigationListResponseSchema, oversightListResponseSchema } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { InvestigationRow } from '../db/investigations-repository.js';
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

const VALUE = '+1-212-555-0100';
const entities = [{ type: 'phone', label: 'Handle', stable_id: 'phoneNumber', pii: [{ property: 'phoneNumber', class: 'phone' }] }];
const mapping = parseMapping(fileOf(baseSource({ id: 'demo', uri: 'neo4j+s://demo.example.test:7687', entities, relationships: [] })), 'neburyx.yaml');

const ME = LOCAL_IDENTITY.principal.id;
const OTHER = '0192f000-0000-7000-8000-000000000002';
const administrator: Principal = { ...LOCAL_IDENTITY.principal, role: 'administrator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] };

let counter = 0;
/** A row stored before its type's ID was personal data: the raw value is its reference and is in its generated title. */
function row(over: Partial<InvestigationRow> = {}): InvestigationRow {
  counter += 1;
  const at = new Date(Date.UTC(2026, 10, 5, 12, counter)).toISOString();
  const source = mapping.sources[0];
  return {
    id: `0192f000-0000-7000-8000-${String(counter).padStart(12, '0')}`,
    sourceId: 'demo',
    sourceIdentityHash: source === undefined ? 'retired' : identityHashOf(source),
    ownerId: ME,
    title: `Handle ${VALUE}`,
    titleSource: 'generated',
    caseRef: null,
    startingEntityType: 'phone',
    startingStableId: VALUE,
    status: 'open',
    createdAt: at,
    lastEditedAt: at,
    closedAt: null,
    archivedAt: null,
    version: 1,
    ...over,
  };
}

async function started(rows: readonly InvestigationRow[]) {
  const store = memoryStoreWith({ userNames: { [OTHER]: 'Maya Chen' } });
  store.investigations.push(...rows);
  const seams: Seams = { ...communitySeams(), policy: createRolePolicy(), principals: { resolve: () => Promise.resolve(administrator) } };
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store, mapping, seams, referenceKeys: TEST_REFERENCE_KEYS, gate: testSourceGate(mapping, { executor: new TestExecutor(), seams, referenceKeys: TEST_REFERENCE_KEYS }).gate });
  const list = async (query: string) => {
    const response = await app.inject({ method: 'GET', url: `/v1/investigations?${query}` });
    expect(response.statusCode, response.body).toBe(200);
    return (query.includes('oversight=true') ? oversightListResponseSchema : investigationListResponseSchema).parse(response.json());
  };
  return { app, store, list };
}

/** Every list that takes a search, with rows of its own to find. */
const LISTS = [
  { name: 'the own list', query: '', ownerId: ME, deleted: false },
  { name: 'the own list of deleted investigations', query: 'deleted=true&', ownerId: ME, deleted: true },
  { name: 'the oversight list', query: 'oversight=true&', ownerId: OTHER, deleted: false },
];

describe.each(LISTS)('a search of $name', ({ query, ownerId, deleted }) => {
  async function withRows() {
    const rows = [row({ ownerId }), row({ ownerId })];
    // one whose title is withheld, since its source points elsewhere now: it shows the plain title
    const moved = row({ ownerId, sourceIdentityHash: 'another database' });
    const running = await started([...rows, moved]);
    if (deleted) for (const each of [...rows, moved]) await running.store.deleteInvestigation({ investigationId: each.id, ownerId, expectedVersion: 1, retentionDays: async () => 30, beforeCommit: async () => undefined });
    return { ...running, rows, moved };
  }

  it('finds no row by a value its title does not show, in the rows, the total or a page', async () => {
    const { list } = await withRows();
    for (const fragment of [VALUE, '555-0100', '555']) {
      const answer = await list(`${query}q=${encodeURIComponent(fragment)}&limit=1`);
      expect([answer.items, answer.matching.value, answer.nextCursor], fragment).toEqual([[], 0, null]);
    }
  });

  it('finds each row by the title it shows, pages through them, and keeps the value out of the cursor', async () => {
    const { list, rows, moved } = await withRows();
    const first = await list(`${query}q=handle&limit=1`);
    expect(first.matching.value).toBe(2);
    const cursor = first.nextCursor ?? '';
    expect(Buffer.from(cursor.split('.')[1] ?? '', 'base64url').toString('utf8')).not.toContain('555');
    const second = await list(`${query}q=handle&limit=1&cursor=${encodeURIComponent(cursor)}`);
    expect([...first.items, ...second.items].map((item) => [item.id, item.title]).sort()).toEqual(rows.map((each) => [each.id, 'Handle']).sort());
    expect(second.nextCursor).toBeNull();
    expect((await list(`${query}q=investigation`)).items.map((item) => [item.id, item.title])).toEqual([[moved.id, 'Investigation']]);
  });
});
