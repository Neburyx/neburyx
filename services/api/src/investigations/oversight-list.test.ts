import { rmSync } from 'node:fs';
import { createRolePolicy } from '@neburyx/ee-policy';
import { oversightListResponseSchema } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { InvestigationRow } from '../db/investigations-repository.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { identityHashOf } from '../registry/identity-hash.js';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditEvent, PolicyProvider, Principal, Seams } from '../seams/seams.js';
import { LOCAL_IDENTITY, memoryStoreWith } from '../testing/app-store.js';
import { TestExecutor } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const entities = [{ type: 'widget', label: 'Widget', stable_id: 'widgetId' }, { type: 'gadget', label: 'Gadget', stable_id: 'gadgetId' }];
const relationships = [{ type: 'LINKS', from: 'widget', to: 'gadget' }];
const sources = ['open', 'second', 'secret'].map((id) => baseSource({ id, uri: `neo4j+s://${id}.example.test:7687`, entities, relationships }));
const mapping = parseMapping(fileOf(...sources), 'neburyx.yaml');

const ADMIN = LOCAL_IDENTITY.principal.id;
const OTHER = '0192f000-0000-7000-8000-000000000002';
const GRANTS = ['open', 'second', 'retired'].map((sourceId) => ({ sourceId, viewSensitive: true }));
const administrator: Principal = { ...LOCAL_IDENTITY.principal, role: 'administrator', grantsVersion: 1, grants: GRANTS };

let counter = 0;
function row(sourceId: string, minutes: number, overrides: Partial<InvestigationRow> = {}): InvestigationRow {
  counter += 1;
  const at = new Date(Date.UTC(2026, 10, 5, 12, minutes)).toISOString();
  const source = mapping.sources.find((candidate) => candidate.id === sourceId);
  return {
    id: `0192f000-0000-7000-8000-${String(counter).padStart(12, '0')}`,
    sourceId,
    sourceIdentityHash: source === undefined ? 'retired' : identityHashOf(source),
    ownerId: OTHER,
    title: `Widget W-${counter}`,
    caseRef: null,
    startingEntityType: 'widget',
    startingStableId: `W-${counter}`,
    status: 'open',
    createdAt: at,
    lastEditedAt: at, closedAt: null, archivedAt: null,
    version: 1,
    ...overrides,
  };
}

interface Options {
  readonly person?: Principal | undefined;
  readonly signedIn?: boolean;
  readonly policy?: PolicyProvider;
  readonly failAudit?: boolean;
  /** That the deployment declares its types, so a policy may restrict one. */
  readonly declares?: boolean;
}

async function started(rows: readonly InvestigationRow[] = [], options: Options = {}) {
  const store = memoryStoreWith({ userNames: { [ADMIN]: 'Avery Quinn', [OTHER]: 'Maya Chen' } });
  store.investigations.push(...rows);
  let reads = 0;
  const counted = { ...store, readLibrary: ((read) => ((reads += 1), store.readLibrary(read))) as typeof store.readLibrary };
  const events: AuditEvent[] = [];
  const refusals: AuditEvent[] = [];
  /** Every event the answer asked the writer to store, stored or not. */
  const asked: AuditEvent[] = [];
  let person = options.person ?? administrator;
  const seams: Seams = {
    ...communitySeams(),
    ...(options.signedIn === false ? {} : { policy: options.policy ?? createRolePolicy(), principals: { resolve: () => Promise.resolve(person) } }),
    audit: { record: async (event) => void refusals.push(event) },
    readAudit: { record: async (event) => (asked.push(event), options.failAudit === true ? Promise.reject(new Error('the store is down')) : void events.push(event)) },
  };
  const executor = new TestExecutor();
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: counted, mapping, seams, gate: testSourceGate(mapping, { executor, seams }).gate, ...(options.declares === true ? { declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'gadget']), relationshipTypes: new Set(['LINKS']), ruleDigestOf: () => '0123456789abcdef' }) } : {}) });
  const get = async (query = '') => {
    const response = await app.inject({ method: 'GET', url: `/v1/investigations?oversight=true${query}` });
    return { status: response.statusCode, text: response.body, body: response.json() as { error?: { code: string }; nextCursor?: string | null } };
  };
  const list = async (query = '') => {
    const answer = await get(query);
    expect(answer.status, answer.text).toBe(200);
    return oversightListResponseSchema.parse(answer.body);
  };
  const own = async (query: string) => (await app.inject({ method: 'GET', url: `/v1/investigations${query}` })).json() as { nextCursor: string };
  return { app, store, served: counted, events, refusals, asked, executor, get, list, own, reads: () => reads, signIn: (next: Principal) => void (person = next) };
}

const refused = async (answer: Promise<{ status: number; body: { error?: { code: string } } }>) => {
  const { status, body } = await answer;
  return [status, body.error?.code, Object.keys(body)];
};

/** The roles' policy with a type hidden from the reader on every source. */
function restricting(): PolicyProvider {
  const roles = createRolePolicy();
  return { ...roles, decideSource: async (request) => { const decision = await roles.decideSource?.(request); if (decision === undefined) throw new Error('the role policy decides sources'); return decision.allowed ? { ...decision, restrictedEntityTypes: ['widget'] } : decision; } };
}

describe('who may ask for the oversight list', () => {
  it.each(['investigator', 'viewer'] as const)('refuses a person of the role %s, with a denied event and nothing read', async (role) => {
    const { get, refusals, events, reads } = await started([row('open', 1)], { person: { ...administrator, role } });
    expect(await refused(get())).toEqual([403, 'ACCESS_DENIED', ['error']]);
    expect(refusals).toEqual([expect.objectContaining({ action: 'investigation.list.oversight', result: 'denied', actorId: ADMIN, actorRole: role })]);
    expect(refusals[0]).not.toHaveProperty('sourceId');
    expect(events).toEqual([]);
    expect(reads()).toBe(0);
  });

  it('is not a request where no one signs in', async () => {
    const { get, reads } = await started([row('open', 1, { ownerId: ADMIN })], { signedIn: false });
    expect(await refused(get())).toEqual([400, 'INVALID_REQUEST', ['error']]);
    expect(reads()).toBe(0);
  });

  it.each([['&deleted=true', 400, 'INVALID_REQUEST'], ['&limit=0', 400, 'INVALID_REQUEST'], ['&limit=101', 422, 'QUERY_BUDGET_EXCEEDED']])('refuses %s', async (query, status, code) => {
    const { get, reads } = await started([row('open', 1)]);
    expect(await refused(get(query))).toEqual([status, code, ['error']]);
    expect(reads()).toBe(0);
  });

  it.each(['decidePerson', 'decideSource'] as const)('answers nothing when %s of the policy fails', async (question) => {
    const policy = { ...createRolePolicy(), [question]: () => Promise.reject(new Error('the policy could not answer')) };
    const { get, events } = await started([row('open', 1)], { policy });
    expect(await refused(get())).toEqual([500, 'INTERNAL_ERROR', ['error']]);
    expect(events).toEqual([]);
  });
});

describe('the rows of the oversight list', () => {
  it("lists everyone's on the granted sources with the owner and the access, and no count of what a row holds", async () => {
    const mine = row('open', 3, { ownerId: ADMIN });
    const theirs = row('second', 2);
    const { list, executor } = await started([mine, theirs, row('secret', 9)]);
    const answer = await list();
    expect(answer.items.map((item) => [item.id, item.owner.name, item.access])).toEqual([[mine.id, 'Avery Quinn', 'owner'], [theirs.id, 'Maya Chen', 'oversight']]);
    const [ownRow, otherRow] = answer.items;
    expect(ownRow).toMatchObject({ version: 1, save: { state: 'unsaved' } });
    expect(Object.keys(otherRow ?? {})).not.toContain('save');
    expect(Object.keys(otherRow ?? {})).not.toContain('version');
    for (const item of answer.items) expect([Object.keys(item).includes('nodeCount'), Object.keys(item).includes('edgeCount')]).toEqual([false, false]);
    expect(executor.calls).toEqual([]);
  });

  it("counts what it may show whatever the filters, keeps the caller's own counts and leaves an ungranted source out of every number", async () => {
    const rows = [row('open', 1), row('open', 2, { status: 'closed' }), row('second', 3), row('secret', 4), row('open', 5, { ownerId: ADMIN, status: 'archived' })];
    const { list } = await started(rows);
    const answer = await list('&status=closed');
    expect([answer.matching.value, answer.counts.investigations.value, answer.counts.sources.value, answer.counts.all?.value]).toEqual([1, 2, 2, 1]);
    expect((await list('&source=secret')).matching.value).toBe(0);
    expect((await list('&q=W-')).items.map((item) => item.sourceId)).toEqual(['second', 'open']);
  });

  it('withholds a row of a removed or re-pointed source, keeping a typed title and leaving a generated one out', async () => {
    const gone = row('retired', 3, { title: 'Widget of a source taken out', titleSource: 'generated' });
    const typed = row('retired', 2, { title: 'A name the owner typed', titleSource: 'typed' });
    const moved = row('open', 1, { sourceIdentityHash: 'another database', titleSource: 'generated' });
    const { list } = await started([gone, typed, moved]);
    expect((await list()).items.map((item) => [item.sourceState, item.title, item.startingEntity])).toEqual([['removed', 'Investigation', null], ['removed', 'A name the owner typed', null], ['repointed', 'Investigation', null]]);
  });

  it('withholds a row of a source on which a type is restricted for the reader', async () => {
    const { list } = await started([row('open', 1, { titleSource: 'generated' })], { policy: restricting(), declares: true });
    expect((await list()).items).toEqual([expect.objectContaining({ title: 'Investigation', startingEntity: null })]);
  });

  it('says the restore window of a deletion, and no number while the saved value cannot be read', async () => {
    const { list, served } = await started([row('open', 1)]);
    expect(await list()).toHaveProperty('retention.deletedInvestigationsDays', 30);
    served.readSavedDays = () => Promise.reject(new Error('the value is not a number of days'));
    expect(await list()).not.toHaveProperty('retention');
  });

  it('matches a search of the oversight list against what each row shows, and counts the rows that match', async () => {
    const hidden = row('open', 2, { title: 'Widget Alder', titleSource: 'generated' });
    const typed = row('open', 1, { title: 'Cedar plan', titleSource: 'typed' });
    const { list } = await started([hidden, typed], { policy: restricting(), declares: true });
    const found = async (text: string) => {
      const answer = await list(`&q=${text}`);
      return [answer.items.map((item) => item.id), answer.matching.value];
    };
    expect(await found('alder')).toEqual([[], 0]);
    expect(await found('investigation')).toEqual([[hidden.id], 1]);
    expect(await found('cedar')).toEqual([[typed.id], 1]);
  });

  it('holds 25 rows a page and goes on from the cursor', async () => {
    const { list } = await started(Array.from({ length: 27 }, (_, index) => row('open', index)));
    const first = await list();
    expect(first.items).toHaveLength(25);
    const next = await list(`&cursor=${encodeURIComponent(first.nextCursor ?? '')}`);
    expect(next.items).toHaveLength(2);
    expect(next.nextCursor).toBeNull();
  });

  it('refuses a cursor of the own list and one made before a grant changed', async () => {
    const rows = [row('open', 1, { ownerId: ADMIN }), row('open', 2, { ownerId: ADMIN }), row('open', 3)];
    const { get, list, own, signIn } = await started(rows);
    const ownCursor = (await own('?limit=1')).nextCursor;
    expect(await refused(get(`&limit=1&cursor=${encodeURIComponent(ownCursor)}`))).toEqual([409, 'CURSOR_INVALIDATED', ['error']]);
    const cursor = (await list('&limit=1')).nextCursor ?? '';
    signIn({ ...administrator, grantsVersion: 2 });
    expect(await refused(get(`&limit=1&cursor=${encodeURIComponent(cursor)}`))).toEqual([409, 'CURSOR_INVALIDATED', ['error']]);
  });
});

describe('the record of a page of the oversight list', () => {
  it('says who, which status, which source and how many rows, and no title, name or search text', async () => {
    const { list, events } = await started([row('open', 1, { title: 'A title nobody should record' })]);
    await list('&source=open&q=nobody%20should');
    expect(events).toEqual([{ actorId: ADMIN, actorRole: 'administrator', action: 'investigation.list.oversight', result: 'success', sourceId: 'open', traceId: expect.any(String), detail: { oversightList: { status: 'open', rows: 1 } } }]);
    expect(JSON.stringify(events)).not.toMatch(/nobody|Maya|W-\d/);
  });

  it.each(['secret', 'no-such-source'])('does not name the source %s, which this list may not show', async (sourceId) => {
    const { list, events } = await started([row('secret', 1)]);
    await list(`&source=${sourceId}&status=closed`);
    expect(events).toEqual([expect.objectContaining({ detail: { oversightList: { status: 'closed', rows: 0 } } })]);
    expect(events[0]).not.toHaveProperty('sourceId');
  });

  it('answers no row and no count when the event cannot be stored', async () => {
    const { get } = await started([row('open', 1, { title: 'Held back' })], { failAudit: true });
    const answer = await get();
    expect([answer.status, answer.body.error?.code, Object.keys(answer.body)]).toEqual([503, 'AUDIT_UNAVAILABLE', ['error']]);
    expect(answer.text).not.toContain('Held back');
  });

  it('asks for the event of a HEAD too, and says nothing of it when the event cannot be stored', async () => {
    const { app, asked } = await started([row('open', 1)], { failAudit: true });
    const answer = await app.inject({ method: 'HEAD', url: '/v1/investigations?oversight=true' });
    expect([answer.statusCode, answer.body]).toEqual([503, '']);
    expect(asked.map((event) => event.action)).toEqual(['investigation.list.oversight']);
  });
});
