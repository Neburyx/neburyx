import { AGENT_ENABLED_VARIABLE, assistantThreadListResponseSchema, type PrincipalResolver } from '@neburyx/contracts';
import { createMemoryAssistantThreadStore, type SavedListStore } from '@neburyx/ee-ask';
import { afterAll, describe, expect, it } from 'vitest';
import { initialDraftDocuments } from '../investigations/draft.js';
import { identityHashOf } from '../registry/identity-hash.js';
import { parseMapping } from '../mapping/load.js';
import { appOf, boot, PROVIDER, removeAgentBootFolders, withSource } from '../testing/agent-boot.js';
import { memoryAppStore } from '../testing/app-store.js';
import { makeAskFolder } from '../testing/ask-folder.js';
import { baseSource, fileOf } from '../testing/mapping.js';

afterAll(removeAgentBootFolders);

const OWNED = '0192f000-0000-7000-8000-00000000bbbb';
const OF_REMOVED = '0192f000-0000-7000-8000-00000000bbbc';
const UNKNOWN = '0192f000-0000-7000-8000-00000000ffff';
const RUN = '0192f000-0000-7000-8000-00000000dddd';
const OTHER = { id: '0192f000-0000-7000-8000-0000000000c2', displayName: 'Second person', role: 'investigator' } as const;

const [demo] = parseMapping(fileOf(baseSource()), 'neburyx.yaml').sources;

async function withWorkOfTheLocalPerson() {
  if (demo === undefined) throw new Error('the fixture has a source');
  const store = memoryAppStore();
  const author = await store.localPrincipal();
  store.investigations.push({ id: OWNED, sourceId: demo.id, sourceIdentityHash: identityHashOf(demo), ownerId: author.id, title: 'Of the local person', caseRef: null, startingEntityType: null, startingStableId: null, status: 'open', createdAt: '2026-12-01T10:00:00.000Z', lastEditedAt: '2026-12-01T10:00:00.000Z', closedAt: null, archivedAt: null, version: 1 });
  const documents = initialDraftDocuments({ entityType: 'TypeA', stableId: 'a-1' });
  store.drafts.push({ id: '0192f000-0000-7000-8000-00000000cccc', version: 1, notes: null, basedOnViewId: null, investigationId: OWNED, layout: documents.layout, queryContext: documents.queryContext, mappingHash: 'h' });
  store.drafts.push({ id: '0192f000-0000-7000-8000-00000000cccd', version: 1, notes: null, basedOnViewId: null, investigationId: OF_REMOVED, layout: documents.layout, queryContext: documents.queryContext, mappingHash: 'h' });
  const threads = createMemoryAssistantThreadStore();
  await threads.append({ id: '0192f000-0000-7000-8000-00000000eeee', investigationId: OWNED, userId: author.id, at: new Date('2026-12-01T10:00:00Z'), route: 'ask', outcome: 'answered', questionHash: 'a'.repeat(64), entities: [], citationRefs: [], steps: 1 }, await threads.epoch(OWNED, author.id));
  store.investigations.push({ id: OF_REMOVED, sourceId: 'retired', sourceIdentityHash: identityHashOf(demo), ownerId: author.id, title: 'Of a source since removed', caseRef: null, startingEntityType: null, startingStableId: null, status: 'open', createdAt: '2026-12-01T10:00:00.000Z', lastEditedAt: '2026-12-01T10:00:00.000Z', closedAt: null, archivedAt: null, version: 1 });
  await threads.append({ id: '0192f000-0000-7000-8000-00000000eeef', investigationId: OF_REMOVED, userId: author.id, at: new Date('2026-12-01T10:00:00Z'), route: 'ask', outcome: 'answered', questionHash: 'a'.repeat(64), entities: [], citationRefs: [], steps: 1 }, await threads.epoch(OF_REMOVED, author.id));
  const listCalls: string[] = [];
  const lists: SavedListStore = {
    transaction: async () => {
      listCalls.push('write');
      throw new Error('nothing is saved here');
    },
    readInvestigation: async (investigationId, personId) => {
      listCalls.push(`save ${investigationId} ${personId}`);
      return undefined;
    },
    readShown: async (investigationId, personId) => {
      listCalls.push(`read ${investigationId} ${personId}`);
      return undefined;
    },
    hasShown: async () => true,
    close: async () => undefined,
  };
  const signedIn: PrincipalResolver['resolve'] = async ({ cookie }) => (cookie === 'who=other' ? OTHER : author);
  const principals: PrincipalResolver = { resolve: signedIn, again: signedIn, current: async (id) => [author, OTHER].find((person) => person.id === id) };
  const booted = await boot({ ...PROVIDER, [AGENT_ENABLED_VARIABLE]: 'on', NEBURYX_CONFIG: withSource, NEBURYX_ASK_MAPPING_FOLDER: makeAskFolder(['demo']) }, { principals, appStore: store, savedListStore: () => lists, assistantThreadStore: () => threads });
  const app = appOf(booted);
  const ask = async (who: 'author' | 'other', { method, url, payload }: Call) => {
    const response = await app.inject({ method, url, headers: { cookie: `who=${who}` }, ...(payload === undefined ? {} : { payload }) });
    const body = response.json() as { error?: { code?: string; traceId?: string }; turns?: unknown[]; cleared?: boolean };
    if (body.error !== undefined) delete body.error.traceId;
    return { status: response.statusCode, body };
  };
  return { app, ask, author, threads, listCalls };
}

interface Call {
  readonly method: 'GET' | 'POST';
  readonly url: string;
  readonly payload?: object;
}

const thread = (id: string): Call => ({ method: 'GET', url: `/v1/assistant/investigations/${id}/thread` });
const clear = (id: string): Call => ({ method: 'POST', url: `/v1/assistant/investigations/${id}/thread/clear`, payload: {} });
const notes = (id: string): Call => ({ method: 'GET', url: `/v1/investigations/${id}/draft/ai-notes?mask=false` });
const listRead = (id: string): Call => ({ method: 'GET', url: `/v1/investigations/${id}/checked-list` });
const listSave = (id: string): Call => ({ method: 'POST', url: `/v1/investigations/${id}/checked-lists`, payload: { runId: RUN } });

describe('another person\'s investigation, on the routes an extension adds', () => {
  it('is answered as an unknown ID is, and nothing of it is read or changed', async () => {
    const { app, ask, threads, listCalls } = await withWorkOfTheLocalPerson();
    const held = () => JSON.stringify([...threads.threads.entries()]);
    const before = held();
    for (const call of [thread, clear, notes, listRead, listSave]) {
      const foreign = await ask('other', call(OWNED));
      expect(foreign, call(OWNED).url).toEqual(await ask('other', call(UNKNOWN)));
      expect(foreign, call(OWNED).url).toMatchObject({ status: 404, body: { error: { code: 'NOT_FOUND' } } });
    }
    expect(held()).toBe(before);
    expect(listCalls).toEqual([]);
    await app.close();
  });

  it('lets its own person read and clear the thread of a source that has since been removed', async () => {
    const { app, ask } = await withWorkOfTheLocalPerson();
    const read = await ask('author', thread(OF_REMOVED));
    expect([read.status, read.body.turns?.length]).toEqual([200, 1]);
    expect(await ask('author', clear(OF_REMOVED))).toMatchObject({ status: 200, body: { cleared: true } });
    await app.close();
  });

  it('lets its own person read and clear the thread, read the notes and reach the saved list', async () => {
    const { app, ask, author, listCalls } = await withWorkOfTheLocalPerson();
    const listed = async (who: 'author' | 'other') => {
      const answer = await ask(who, { method: 'GET', url: '/v1/assistant/threads' });
      expect(answer.status).toBe(200);
      return assistantThreadListResponseSchema.parse(answer.body).items.map((item) => item.investigationId);
    };
    expect([...(await listed('author'))].sort()).toEqual([OWNED, OF_REMOVED]);
    expect(await listed('other')).toEqual([]);
    const read = await ask('author', thread(OWNED));
    expect([read.status, read.body.turns?.length]).toEqual([200, 1]);
    expect((await ask('author', notes(OWNED))).status).toBe(200);
    await ask('author', listRead(OWNED));
    await ask('author', listSave(OWNED));
    expect(listCalls).toEqual([`read ${OWNED} ${author.id}`, `save ${OWNED} ${author.id}`]);
    expect(await ask('author', clear(OWNED))).toMatchObject({ status: 200, body: { cleared: true } });
    await app.close();
  });
});
