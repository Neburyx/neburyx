import { rmSync } from 'node:fs';
import { investigationListResponseSchema, openInvestigationResponseSchema, investigationResponseSchema } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { InvestigationRow } from '../db/investigations-repository.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { identityHashOf } from '../registry/identity-hash.js';
import { LOCAL_IDENTITY, memoryAppStore } from '../testing/app-store.js';
import { TestExecutor, TEST_REFERENCE_KEYS } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { plainNode } from '../testing/normalize-fixtures.js';
import { withOnlineIndexes } from '../testing/search-fixtures.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';
import { contentHashOf, initialDraftDocuments } from './draft.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const ID = '0192f000-0000-7000-8000-0000000000c1';
const RAW = 'W-1';

// `widgetId` is personal data now, so a generated title that was made from it is shown as the type's name alone
const mapping = parseMapping(fileOf(baseSource({ id: 'demo', entities: [{ type: 'widget', label: 'Widget', stable_id: 'widgetId', pii: [{ property: 'widgetId', class: 'name' }] }], relationships: [] })), 'neburyx.yaml');
const [demo] = mapping.sources;
if (demo === undefined) throw new Error('the fixture has a source');

/** The application over one stored investigation whose title ends in the starting value, or over none. */
async function started(stored?: Partial<InvestigationRow>) {
  const store = memoryAppStore();
  if (stored !== undefined) {
    const documents = initialDraftDocuments({ entityType: 'widget', stableId: RAW });
    store.investigations.push({ id: ID, sourceId: 'demo', sourceIdentityHash: identityHashOf(demo ?? (() => { throw new Error('no source'); })()), ownerId: LOCAL_IDENTITY.principal.id, title: `Widget ${RAW}`, caseRef: 'CASE-1', startingEntityType: 'widget', startingStableId: RAW, status: 'open', closedAt: null, archivedAt: null, createdAt: '2026-11-05T10:00:00.000Z', lastEditedAt: '2026-11-05T10:00:00.000Z', version: 1, ...stored });
    store.drafts.push({ id: '0192f000-0000-7000-8000-0000000000d1', version: 1, notes: null, basedOnViewId: null, ...documents, mappingHash: 'm1', investigationId: ID, contentHash: contentHashOf(documents) });
  }
  const node = plainNode(['Widget'], { widgetId: RAW });
  const executor = new TestExecutor(withOnlineIndexes(demo ?? (() => { throw new Error('no source'); })(), (call) => Promise.resolve({ status: 'rows' as const, rows: call.templateId === 'entity-load-many' ? [{ i: 0, dup: false, n: node }] : [{ n: node }] })));
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store, mapping, gate: testSourceGate(mapping, { executor, referenceKeys: TEST_REFERENCE_KEYS }).gate, referenceKeys: TEST_REFERENCE_KEYS });
  const read = async (): Promise<string> => investigationResponseSchema.parse((await app.inject({ method: 'GET', url: `/v1/investigations/${ID}` })).json()).investigation.title;
  const listed = async (): Promise<string | undefined> => investigationListResponseSchema.parse((await app.inject({ method: 'GET', url: '/v1/investigations' })).json()).items[0]?.title;
  const rename = (title: string, expectedVersion = 1) => app.inject({ method: 'PUT', url: `/v1/investigations/${ID}`, payload: { title, expectedVersion } });
  const saveView = (payload: object) => app.inject({ method: 'POST', url: `/v1/investigations/${ID}/views`, headers: { 'if-match': '"1"' }, payload: { name: 'First look', notes: null, ...payload } });
  const source = (): string | null | undefined => store.investigations[0]?.titleSource;
  return { app, store, read, listed, rename, saveView, source };
}

describe('where the title of an investigation came from', () => {
  it('is recorded as generated when an investigation is opened, also when the title is cut at the limit', async () => {
    const plain = parseMapping(fileOf(baseSource({ id: 'demo', entities: [{ type: 'widget', label: 'Widget', stable_id: 'widgetId' }], relationships: [] })), 'neburyx.yaml');
    const [only] = plain.sources;
    if (only === undefined) throw new Error('the fixture has a source');
    const store = memoryAppStore();
    const long = 'W-'.padEnd(300, '9');
    const executor = new TestExecutor(withOnlineIndexes(only, () => Promise.resolve({ status: 'rows' as const, rows: [{ n: plainNode(['Widget'], { widgetId: long }) }] })));
    const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store, mapping: plain, gate: testSourceGate(plain, { executor }).gate });
    const answer = await app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', entity: { sourceId: 'demo', entityType: 'widget', stableId: long } } });
    expect(answer.statusCode, answer.body).toBe(201);
    expect(openInvestigationResponseSchema.parse(answer.json()).investigation.title.endsWith('…')).toBe(true);
    expect(store.investigations.map((row) => row.titleSource)).toEqual(['generated']);
    await app.close();
  });

  it('is recorded as typed by a rename and by a view save that sets the title', async () => {
    for (const change of ['rename', 'view'] as const) {
      const { app, source, rename, saveView } = await started({ titleSource: 'generated' });
      const answer = change === 'rename' ? await rename('Ring of three') : await saveView({ title: 'Ring of three', expectedInvestigationVersion: 1 });
      expect(answer.statusCode, answer.body).toBeLessThan(300);
      expect(source(), change).toBe('typed');
      await app.close();
    }
  });

  it('is recorded as typed by a rename to the very text the title already holds, which counts as a change until the title is typed', async () => {
    const { app, store, source, rename } = await started({ titleSource: 'generated' });
    expect((await rename(`Widget ${RAW}`)).statusCode).toBe(200);
    expect(source()).toBe('typed');
    expect(store.investigations[0]?.version).toBe(2);
    expect((await rename(`Widget ${RAW}`, 2)).statusCode).toBe(200);
    expect(store.investigations[0]?.version).toBe(2);
    await app.close();
  });

  it('stays as it was after a view save that sets no title', async () => {
    const { app, source, saveView } = await started({ titleSource: 'generated' });
    expect((await saveView({})).statusCode).toBe(201);
    expect(source()).toBe('generated');
    await app.close();
  });
});

describe('a title that holds a value which is now personal data', () => {
  it.each([['generated'], [null], [undefined]] as const)('is shown as the type’s name when it was recorded as %s', async (titleSource) => {
    const { app, read, listed } = await started(titleSource === undefined ? {} : { titleSource });
    expect(await read()).toBe('Widget');
    expect(await listed()).toBe('Widget');
    await app.close();
  });

  it('cannot be found by renaming: a right guess of it is answered as a wrong one is', async () => {
    const answers = [];
    for (const guess of [`Widget ${RAW}`, 'Widget W-2']) {
      const { app, read, rename } = await started({ titleSource: 'generated' });
      expect(await read()).toBe('Widget');
      const answer = await rename(guess);
      const { version, title } = answer.json<{ investigation: { version: number; title: string } }>().investigation;
      answers.push({ status: answer.statusCode, version, echoed: title === guess });
      await app.close();
    }
    expect(answers).toEqual([{ status: 200, version: 2, echoed: true }, { status: 200, version: 2, echoed: true }]);
  });

  it('is shown as typed when a person typed it, on every answer that names it', async () => {
    const { app, read, listed, saveView } = await started({ titleSource: 'typed' });
    expect(await read()).toBe(`Widget ${RAW}`);
    expect(await listed()).toBe(`Widget ${RAW}`);
    expect((await saveView({})).statusCode).toBe(201);
    const views = (await app.inject({ method: 'GET', url: '/v1/views' })).json<{ items: { investigation: { title: string } }[] }>();
    expect(views.items.map((item) => item.investigation.title)).toEqual([`Widget ${RAW}`]);
    await app.close();
  });

  it('is shown as typed in the answer of the view save that set it', async () => {
    const { app, saveView } = await started({ titleSource: 'generated' });
    const answer = await saveView({ title: `Watch ${RAW}`, expectedInvestigationVersion: 1 });
    expect(answer.json<{ investigation: { title: string } }>().investigation.title).toBe(`Watch ${RAW}`);
    await app.close();
  });

  it.each([['typed', 'Widget'], ['generated', /^Widget .+/]] as const)('rewrites on a later open only a title that was not typed (%s)', async (titleSource, expected) => {
    const stored = titleSource === 'typed' ? 'Widget' : `Widget ${RAW}`;
    const { app, store, source } = await started({ titleSource, title: stored });
    const answer = await app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', caseRef: 'CASE-1', entity: { sourceId: 'demo', entityType: 'widget', value: RAW } } });
    expect(answer.statusCode, answer.body).toBe(200);
    const { title } = openInvestigationResponseSchema.parse(answer.json()).investigation;
    if (typeof expected === 'string') expect(title).toBe(expected);
    else expect(title).toMatch(expected);
    expect(title).not.toContain(RAW);
    // the rewrite is of the answer: the record still says where the stored title came from, so it goes on being withheld
    expect([source(), store.investigations.map((row) => row.title)]).toEqual([titleSource, [stored]]);
    await app.close();
  });
});
