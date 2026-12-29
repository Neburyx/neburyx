import { investigationResponseSchema, type InvestigationResponse, type StoredAiNotesEntry } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import type { Hidden } from '../testing/hidden-types-fixtures.js';
import { HIDDEN_ID, saved, signedIn, started, VOCABULARIES, type Words } from '../testing/reopen-rig.js';

type Draft = InvestigationResponse['draft'];
type Work = Awaited<ReturnType<typeof saved>>;

const ME = LOCAL_IDENTITY.principal.id;

async function on(work: Work, words: Words, hidden: Hidden) {
  const app = await started(words, hidden, work.store, { policy: signedIn() });
  const path = `/v1/investigations/${work.id}`;
  const read = async () => investigationResponseSchema.parse((await app.read(work.id)).json());
  const save = ({ draft, basis }: { readonly draft: Draft; readonly basis?: string | undefined }, version = draft.version) =>
    app.app.inject({ method: 'PUT', url: `${path}/draft`, headers: { 'if-match': `"${String(version)}"` }, payload: { layout: draft.layout, queryContext: draft.queryContext, notes: draft.notes, basis } });
  return { ...app, path, read, save };
}

const refusedAsChanged = (answer: { readonly statusCode: number; readonly body: string }) => {
  expect(answer.statusCode, answer.body).toBe(409);
  expect(JSON.parse(answer.body)).toMatchObject({ error: { code: 'CONFLICT', details: { reason: 'read-access-changed' } } });
};

const NOTE: StoredAiNotesEntry = {
  tokenId: 'token-1',
  generatedBy: LOCAL_IDENTITY.principal.id,
  modelRef: 'model-1',
  promptId: 'summary',
  promptVersion: '1',
  generatedAt: '2026-01-05T10:00:00.000Z',
  wordListVersion: 1,
  label: 'AI-drafted',
  sentences: [],
  inputRefs: [],
};

describe.each(VOCABULARIES)('the basis of a save by a person who may not see $hidden', (words) => {
  const restriction: Hidden = { entityTypes: [words.hidden] };

  it.each([
    ['every restriction is lifted', restriction, {}],
    ['one of two restricted types is allowed again', { entityTypes: [words.hidden, words.item] }, restriction],
  ] satisfies readonly (readonly [string, Hidden, Hidden])[])('refuses a save of what was read before %s, and keeps what was hidden', async (_case, then, now) => {
    const work = await saved(words);
    const before = await on(work, words, then);
    const from = await before.read();
    await before.app.close();
    const stored = structuredClone(work.store.drafts);
    const after = await on(work, words, now);
    refusedAsChanged(await after.save(from));
    expect(work.store.drafts).toEqual(stored);
    await after.app.close();
  });

  it('refuses the basis of a read made before the stored draft changed in a part they are not shown', async () => {
    const work = await saved(words);
    const app = await on(work, words, restriction);
    const from = await app.read();
    const [draft] = work.store.drafts;
    if (draft === undefined) throw new Error('a draft was saved');
    const layout = draft.layout as Draft['layout'];
    Object.assign(draft, { layout: { ...layout, nodes: layout.nodes.map((node) => (node.id === HIDDEN_ID ? { ...node, pinned: true } : node)) } });
    expect((await app.read()).draft.layout).toEqual(from.draft.layout);
    const stored = structuredClone(work.store.drafts);
    refusedAsChanged(await app.save(from));
    expect(work.store.drafts).toEqual(stored);
    await app.app.close();
  });

  it('takes a save from a basis held across a status change and back', async () => {
    const work = await saved(words);
    const app = await on(work, words, restriction);
    const from = await app.read();
    const change = async (status: string, expectedVersion: number) => {
      const answer = await app.app.inject({ method: 'POST', url: `${app.path}/status`, payload: { status, expectedVersion } });
      expect(answer.statusCode, answer.body).toBe(200);
      return answer.json<{ investigation: { version: number } }>().investigation.version;
    };
    await change('open', await change('closed', from.investigation.version));
    const answer = await app.save(from, (await app.read()).draft.version);
    expect(answer.statusCode, answer.body).toBe(200);
    await app.app.close();
  });

  it('takes a save from a basis held across a write of AI notes', async () => {
    const work = await saved(words);
    const app = await on(work, words, restriction);
    const from = await app.read();
    const appended = await work.store.appendAiNotes({ investigationId: work.id, ownerId: ME, expectedVersion: from.draft.version, entry: NOTE, maxEntries: 20, contentHashOf: () => 'with-a-note' });
    expect(appended).toMatchObject({ outcome: 'appended', version: from.draft.version + 1 });
    const answer = await app.save(from, from.draft.version + 1);
    expect(answer.statusCode, answer.body).toBe(200);
    await app.app.close();
  });

  it('takes a save from a basis held across the delete of a named view', async () => {
    const work = await saved(words);
    const app = await on(work, words, restriction);
    const from = await app.read();
    const gone = await app.app.inject({ method: 'POST', url: `${app.path}/views/${work.viewId}/delete`, headers: { 'if-match': '"1"' } });
    expect(gone.statusCode, gone.body).toBeLessThan(300);
    expect((await app.app.inject({ method: 'GET', url: `${app.path}/views` })).json()).toMatchObject({ items: [] });
    const answer = await app.save(from, (await app.read()).draft.version);
    expect(answer.statusCode, answer.body).toBe(200);
    await app.app.close();
  });
});
