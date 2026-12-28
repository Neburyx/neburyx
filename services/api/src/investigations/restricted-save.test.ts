import { investigationResponseSchema, MAX_DRAFT_DOCUMENT_BYTES, type InvestigationResponse } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { AGGREGATE_PRESENCE_ID, AGGREGATE_SAMPLE_ID, AGGREGATE_SUMMARY_ID } from '../gate/templates/aggregate-evidence.js';
import type { Seams } from '../seams/seams.js';
import { AdapterError } from '../sources/errors.js';
import type { Hidden } from '../testing/hidden-types-fixtures.js';
import { documentsOf, graphOf, HIDDEN_ID, mappingFor, saved, signedIn, started, VOCABULARIES, type Options } from '../testing/reopen-rig.js';

type Words = (typeof VOCABULARIES)[number];
type Draft = InvestigationResponse['draft'];

/** Signs people in: every decision has a signed-in person's policy version, whose grants `grants` may change between two requests. */
const sortedBy = <T>(list: readonly T[]): T[] => [...list].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

/** What a draft holds, in an order that does not depend on the order it was stored in. */
const holds = ({ layout, queryContext }: Pick<Draft, 'layout' | 'queryContext'>) => ({
  nodes: sortedBy(layout.nodes),
  edges: sortedBy(layout.edges),
  groups: sortedBy(layout.groups.map((group) => ({ ...group, members: sortedBy(group.members) }))),
  loadedNodes: sortedBy(queryContext.loaded.nodes),
  loadedEdges: sortedBy(queryContext.loaded.edges),
  expansions: sortedBy(queryContext.expansions),
  filters: { ...queryContext.filters, entityTypes: sortedBy(queryContext.filters.entityTypes), relTypes: sortedBy(queryContext.filters.relTypes), properties: sortedBy(queryContext.filters.properties) },
});

async function on(work: Awaited<ReturnType<typeof saved>>, words: Words, hidden: Hidden, options: Options = {}) {
  const app = await started(words, hidden, work.store, { policy: signedIn(), ...options });
  const path = `/v1/investigations/${work.id}`;
  const read = async () => investigationResponseSchema.parse((await app.read(work.id)).json());
  const put = (payload: object, version: number) => app.app.inject({ method: 'PUT', url: `${path}/draft`, headers: { 'if-match': `"${String(version)}"` }, payload });
  /** Saves what was read, with what `change` does to it, from that read. */
  const save = async (from: InvestigationResponse, change: (draft: Draft) => Partial<Draft> = () => ({})) => {
    const { layout, queryContext, notes } = { ...from.draft, ...change(from.draft) };
    return put({ layout, queryContext, notes, basis: from.basis }, from.draft.version);
  };
  const stored = () => structuredClone(work.store.drafts);
  return { ...app, path, read, put, save, stored };
}

/** The whole draft as a person with no restriction reads it now. */
async function whole(work: Awaited<ReturnType<typeof saved>>, words: Words) {
  const app = await on(work, words, {});
  const answer = await app.read();
  await app.app.close();
  return answer.draft;
}

const errorOf = (body: { readonly body: string; json: () => unknown }) => (body.json() as { error?: { code: string; details?: { reason?: string } } }).error;

describe.each(VOCABULARIES)('a save by a person who may not see $hidden', (words) => {
  const restriction: Hidden = { entityTypes: [words.hidden] };

  async function restricted(options: Options = {}) {
    const work = await saved(words);
    return { work, ...(await on(work, words, restriction, options)) };
  }

  /** The source cannot run a read that asks for the record of this ID. */
  const unreadable = (id: string): Options => ({
    readBy: (call) => ((call.parameters['refs'] as readonly { readonly stableId: string }[]).some((ref) => ref.stableId === id) ? Promise.reject(new AdapterError('READ_FAILED')) : undefined),
  });

  it('opens and saves their work where one record of it cannot be read, shows them none of it and keeps it', async () => {
    const { work, app, read, save } = await restricted(unreadable('P-2'));
    const from = await read();
    expect(from.draft.layout.nodes.map((node) => node.id).sort()).toEqual(['I-1', 'P-1']);
    expect(from.draft.queryContext.loaded.edges.filter((edge) => edge.to.id === 'P-2')).toEqual([]);
    expect((await save(from)).statusCode).toBe(200);
    expect(await whole(work, words).then(holds)).toEqual(holds(work.before.draft));
    await app.close();
  });

  it('answers where a record of the hidden type cannot be read as it answers over a source without it', async () => {
    const work = await saved(words);
    const failing = await on(work, words, restriction, unreadable(HIDDEN_ID));
    const without = await on(work, words, restriction, { graph: new Map([...graphOf(words)].filter(([id]) => id !== HIDDEN_ID)) });
    const [from, other] = [await failing.read(), await without.read()];
    expect(from).toEqual(other);
    const [answer, expected] = [await failing.save(from), await without.save(other)];
    expect([answer.statusCode, expected.statusCode]).toEqual([200, 200]);
    expect(answer.json()).toEqual(expected.json());
    await failing.app.close();
    await without.app.close();
  });

  it('keeps everything they were not shown, as it was, and lets two saves in a row through', async () => {
    const { work, app, read, save } = await restricted();
    const first = await read();
    const answer = await save(first);
    expect(answer.statusCode).toBe(200);
    expect(await whole(work, words).then(holds)).toEqual(holds(work.before.draft));
    const again = await read();
    expect(again.basis).toBe(answer.json<{ basis: string }>().basis);
    expect((await save(again)).statusCode).toBe(200);
    expect(await whole(work, words).then(holds)).toEqual(holds(work.before.draft));
    await app.close();
  });

  it('takes what they changed of what they were shown, and nothing they send changes what they were not', async () => {
    const { work, app, read, save } = await restricted();
    const from = await read();
    const answer = await save(from, ({ layout, queryContext }) => ({
      layout: {
        ...layout,
        nodes: [...layout.nodes.filter((node) => node.id !== 'P-2'), { t: words.hidden, id: 'S-900', pinned: true, hidden: true, groupId: null }],
        edges: layout.edges.filter((edge) => edge.to.id !== 'P-2'),
        groups: layout.groups.filter((group) => group.id !== `type:${words.plain}`),
      },
      queryContext: { ...queryContext, loaded: { nodes: queryContext.loaded.nodes.filter((node) => node.id !== 'P-2'), edges: queryContext.loaded.edges.filter((edge) => edge.to.id !== 'P-2') } },
    }));
    expect(answer.statusCode).toBe(200);
    const after = holds(await whole(work, words));
    const before = holds(work.before.draft);
    expect(after.nodes.map((node) => node.id).sort()).toEqual(['I-1', 'P-1', 'S-900']);
    expect(after.nodes.find((node) => node.id === 'S-900')).toEqual(before.nodes.find((node) => node.id === 'S-900'));
    expect(after.edges.filter((edge) => edge.to.id === 'S-900')).toEqual(before.edges.filter((edge) => edge.to.id === 'S-900'));
    expect(after.groups.map((group) => group.id)).not.toContain(`type:${words.plain}`);
    await app.close();
  });

  /** The check's own deadline is over before its first read. */
  const outOfTime = () => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    return vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => (ms === 30_000 ? AbortSignal.abort() : timeout(ms)));
  };
  const down: Options = { outcome: { status: 'unavailable', reason: 'unreachable' } };

  it('stores nothing from the empty canvas they were shown while the source still gives no answer', async () => {
    const { app, read, save, stored } = await restricted(down);
    const from = await read();
    expect(from.draft.layout.nodes).toEqual([]);
    const before = stored();
    expect(errorOf(await save(from))).toMatchObject({ code: 'SOURCE_UNAVAILABLE' });
    expect(stored()).toEqual(before);
    await app.close();
  });

  it('is refused with AUDIT_UNAVAILABLE, and stores nothing, where the event of its read cannot be stored', async () => {
    const { work, app, read, stored } = await restricted();
    const from = await read();
    const failing = await on(work, words, restriction, { auditFails: true });
    const before = stored();
    const answer = await failing.save(from);
    expect(answer.statusCode).toBe(503);
    expect(errorOf(answer)).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(stored()).toEqual(before);
    await failing.app.close();
    await app.close();
  });

  it('refuses as too much, and stores nothing, where the check runs out of its own time', async () => {
    const { app, read, save, stored } = await restricted();
    const from = await read();
    const before = stored();
    const spy = outOfTime();
    try {
      expect(errorOf(await save(from))).toMatchObject({ code: 'INVALID_REQUEST', details: { reason: 'draft-over-read-limit' } });
    } finally {
      spy.mockRestore();
    }
    expect(stored()).toEqual(before);
    await app.close();
  });

  it('refuses what was made from an empty canvas as a conflicted draft once the source answers, and stores nothing', async () => {
    const { work, app, save, stored } = await restricted();
    const blind = await on(work, words, restriction, down);
    const from = await blind.read();
    const before = stored();
    const answer = await save(from, ({ layout }) => ({ layout: { ...layout, viewport: { x: 1, y: 2, zoom: 3 } } }));
    expect(errorOf(answer)).toMatchObject({ code: 'CONFLICTED_VIEW_VERSION', details: { reason: 'read-showed-nothing' } });
    expect(stored()).toEqual(before);
    await blind.app.close();
    await app.close();
  });

  it('takes save after save of a canvas they cleared themselves', async () => {
    const { app, read, put } = await restricted();
    const from = await read();
    const cleared = { layout: { ...from.draft.layout, nodes: [], edges: [], groups: [] }, queryContext: { ...from.draft.queryContext, loaded: { nodes: [], edges: [] }, expansions: [], filters: { entityTypes: [], relTypes: [], time: null, properties: [] } }, notes: null };
    let basis = from.basis;
    let version = from.draft.version;
    for (const sent of [cleared, { ...cleared, notes: 'one' }, { ...cleared, notes: 'two' }]) {
      const answer = await put({ ...sent, basis }, version);
      expect(answer.statusCode).toBe(200);
      ({ basis, version } = answer.json<{ basis: string; version: number }>());
    }
    await app.close();
  });

  it('is refused, and changes nothing, where a node they were shown has gained the label since', async () => {
    const graph = graphOf(words);
    const { app, read, save, stored } = await restricted({ graph });
    const from = await read();
    graph.set('P-2', [words.Plain, words.Hidden]);
    const before = stored();
    const answer = await save(from);
    expect(errorOf(answer)).toMatchObject({ code: 'CONFLICT', details: { reason: 'read-access-changed' } });
    expect(stored()).toEqual(before);
    await app.close();
  });

  it('is refused with the basis of an earlier draft, of a read with other access, or of another investigation', async () => {
    const { work, app, read, save, put, stored, open } = await restricted();
    const from = await read();
    expect((await save(from, () => ({ notes: 'typed' }))).statusCode).toBe(200);
    const now = await read();
    const unrestricted = await on(work, words, {});
    const whole = await unrestricted.read();
    await unrestricted.app.close();
    const other = await open(words.plain, 'P-2', 'CASE-9');
    const before = stored();
    const { layout, queryContext, notes } = now.draft;
    for (const basis of [from.basis, whole.basis, other.json<{ basis: string }>().basis]) {
      // the first draft's basis is the draft it was made from, which the save without a change to the documents keeps valid
      if (basis === now.basis) continue;
      expect(errorOf(await put({ layout, queryContext, notes, basis }, now.draft.version))).toMatchObject({ code: 'CONFLICT', details: { reason: 'read-access-changed' } });
    }
    expect(stored().find((draft) => draft.investigationId === work.id)).toEqual(before.find((draft) => draft.investigationId === work.id));
    await app.close();
  });

  it('is refused with no basis or a malformed one, and reads nothing for a stale version', async () => {
    const { app, executor, read, put } = await restricted();
    const { draft, basis } = await read();
    const { layout, queryContext, notes, version } = draft;
    for (const payload of [{ layout, queryContext, notes }, { layout, queryContext, notes, basis: 'x' }]) {
      expect(errorOf(await put(payload, version))).toMatchObject({ code: 'INVALID_REQUEST' });
    }
    const calls = executor.calls.length;
    expect(errorOf(await put({ layout, queryContext, notes, basis }, version - 1))).toMatchObject({ code: 'CONFLICTED_VIEW_VERSION' });
    expect(executor.calls).toHaveLength(calls);
    await app.close();
  });

  it('is accepted after a change of the grants on other sources only', async () => {
    let grants = 1;
    const { app, read, save } = await restricted({ policy: signedIn(() => grants) });
    const from = await read();
    grants = 2;
    expect((await save(from)).statusCode).toBe(200);
    await app.close();
  });

  /** A person something is hidden from, over a named view and the draft based on it, both of the stored draft with `change` made to it by a person with nothing hidden. */
  async function viewing(change: (draft: Draft) => Partial<Draft>) {
    const work = await saved(words);
    const all = await on(work, words, {});
    expect((await all.save(await all.read(), change)).statusCode).toBe(200);
    const view = await all.app.inject({ method: 'POST', url: `${all.path}/views`, headers: { 'if-match': `"${String((await all.read()).draft.version)}"` }, payload: { name: 'Mine', notes: null } });
    expect(view.statusCode).toBe(201);
    await all.app.close();
    return on(work, words, restriction);
  }

  /** Makes `change` to what they are shown, saves, undoes it, saves again, and says what the draft is answered as. */
  async function undone({ read, save }: Awaited<ReturnType<typeof viewing>>, change: (draft: Draft) => Partial<Draft>) {
    const { layout, queryContext } = (await read()).draft;
    expect((await save(await read(), change)).statusCode).toBe(200);
    const back = await save(await read(), () => ({ layout, queryContext }));
    expect(back.statusCode).toBe(200);
    return [back.json<{ save: { state: string } }>().save.state, (await read()).save.state];
  }

  it('says saved after they group and ungroup under the id of a group they are shown none of', async () => {
    const running = await viewing(({ layout }) => ({
      layout: {
        ...layout,
        nodes: layout.nodes.map((node) => (node.id === 'P-1' ? { ...node, groupId: null } : node)),
        groups: layout.groups.map((group) => (group.id === 'component:1' ? { ...group, collapsed: true, members: group.members.filter((member) => member.t === words.hidden) } : group)),
      },
    }));
    const theirs = { t: words.plain, id: 'P-1' };
    const answered = await undone(running, ({ layout }) => ({
      layout: {
        ...layout,
        nodes: layout.nodes.map((node) => (node.id === theirs.id ? { ...node, groupId: 'component:1' } : node)),
        groups: [...layout.groups, { id: 'component:1', label: 'component', by: 'component', collapsed: false, members: [theirs] }],
      },
    }));
    expect(answered).toEqual(['saved', 'saved']);
    await running.app.close();
  });

  it('says saved after they set and take back a time filter where the stored one is of a kind they are not shown', async () => {
    const running = await viewing(({ queryContext }) => ({ queryContext: { ...queryContext, filters: { ...queryContext.filters, time: { since: 'an earlier form' } } } }));
    expect((await running.read()).draft.queryContext.filters.time).toBeNull();
    const answered = await undone(running, ({ queryContext }) => ({ queryContext: { ...queryContext, filters: { ...queryContext.filters, time: { days: 30 } } } }));
    expect(answered).toEqual(['saved', 'saved']);
    await running.app.close();
  });

  it('is accepted with a basis held across a rename and a named view, and the view holds the kept items', async () => {
    const { work, app, path, read, save } = await restricted();
    const from = await read();
    expect((await app.inject({ method: 'PUT', url: path, payload: { title: 'Renamed', expectedVersion: from.investigation.version } })).statusCode).toBe(200);
    const view = await app.inject({ method: 'POST', url: `${path}/views`, headers: { 'if-match': `"${String(from.draft.version)}"` }, payload: { name: 'Mine', notes: null } });
    expect(view.statusCode).toBe(201);
    const now = await read();
    expect(now.basis).toBe(from.basis);
    expect((await save({ ...from, draft: { ...from.draft, version: now.draft.version } })).statusCode).toBe(200);
    const restored = await on(work, words, {});
    const answer = await restored.app.inject({ method: 'POST', url: `${path}/views/${view.json<{ view: { id: string } }>().view.id}/restore`, headers: { 'if-match': `"${String((await restored.read()).draft.version)}"` } });
    expect(holds(answer.json<{ draft: Draft }>().draft)).toEqual(holds(work.before.draft));
    await restored.app.close();
    await app.close();
  });

  it('keeps what a restored view holds and they were not shown, saved from the basis the restore answered', async () => {
    const { work, app, path, read } = await restricted();
    const from = await read();
    const restored = await app.inject({ method: 'POST', url: `${path}/views/${work.viewId}/restore`, headers: { 'if-match': `"${String(from.draft.version)}"` } });
    const { draft, basis } = restored.json<{ draft: Draft; basis: string }>();
    const { layout, queryContext, notes, version } = draft;
    const answer = await app.inject({ method: 'PUT', url: `${path}/draft`, headers: { 'if-match': `"${String(version)}"` }, payload: { layout, queryContext, notes, basis } });
    expect(answer.statusCode).toBe(200);
    expect(await whole(work, words).then(holds)).toEqual(holds(work.before.draft));
    await app.close();
  });

  it('takes the first save of a restored view that holds as many as are read again beside the starting entity', async () => {
    const { work, app, path } = await restricted();
    const nodes = manyOf(300);
    const [view] = work.store.namedViews;
    if (view === undefined) throw new Error('a view was saved');
    const context = view.queryContext as Draft['queryContext'];
    Object.assign(view, { queryContext: { ...context, loaded: { ...context.loaded, nodes } } });
    const restored = await app.inject({ method: 'POST', url: `${path}/views/${work.viewId}/restore`, headers: { 'if-match': `"${String(work.draftVersion)}"` } });
    const { draft, basis } = restored.json<{ draft: Draft; basis: string }>();
    const { layout, queryContext, notes, version } = draft;
    const answer = await app.inject({ method: 'PUT', url: `${path}/draft`, headers: { 'if-match': `"${String(version)}"` }, payload: { layout, queryContext, notes, basis } });
    expect(answer.statusCode).toBe(200);
    await app.close();
  });

  it('stores no kept filter on a property that is personal data now', async () => {
    const personal = mappingFor(words, ['tier'], [words.hiddenKey]);
    const work = await saved(words);
    const app = await on(work, words, restriction, { mapping: personal });
    expect((await app.save(await app.read())).statusCode).toBe(200);
    const [draft] = app.stored();
    expect(JSON.stringify((draft?.queryContext as Draft['queryContext']).filters.properties)).not.toContain(`"key":"${words.hiddenKey}","kind"`);
    await app.app.close();
  });

  const filled = (from: { t: string; id: string }, size: number) => ({ from, relTypes: [], neighborTypes: [], window: null, sort: 'x'.repeat(size), pages: 1 });
  const withExpansions = (...expansions: ReturnType<typeof filled>[]) => ({ queryContext }: Draft) => ({ queryContext: { ...queryContext, expansions } });

  it('judges the size of what they send alone, and answers the same whether or not something large is kept beside it', async () => {
    const answers: number[] = [];
    for (const kept of [[filled({ t: words.hidden, id: 'S-900' }, 600_000)], []]) {
      const work = await saved(words);
      const unrestricted = await on(work, words, {});
      expect((await unrestricted.save(await unrestricted.read(), withExpansions(...kept))).statusCode).toBe(200);
      await unrestricted.app.close();
      const app = await on(work, words, restriction);
      answers.push((await app.save(await app.read(), withExpansions(filled({ t: words.plain, id: 'P-1' }, 600_000)))).statusCode);
      expect((await whole(work, words)).queryContext.expansions).toHaveLength(kept.length + 1);
      await app.app.close();
    }
    expect(answers).toEqual([200, 200]);
  });

  it('refuses what they send where it is over the limit by itself', async () => {
    const { app, read, save, stored } = await restricted();
    const from = await read();
    const before = stored();
    const answer = await save(from, withExpansions(filled({ t: words.plain, id: 'P-1' }, 1_100_000)));
    expect(errorOf(answer)).toMatchObject({ code: 'INVALID_REQUEST' });
    expect(stored()).toEqual(before);
    await app.close();
  });

  it('stores nothing of the hidden type that they send, so what is kept beside their work cannot be added to', async () => {
    const { work, app, read, save } = await restricted();
    const answer = await save(await read(), ({ layout, queryContext }) => ({
      layout: { ...layout, nodes: [...layout.nodes, { t: words.hidden, id: 'S-777', pinned: false, hidden: false, groupId: null }] },
      queryContext: { ...queryContext, loaded: { ...queryContext.loaded, nodes: [...queryContext.loaded.nodes, { t: words.hidden, id: 'S-777' }] }, expansions: [...queryContext.expansions, filled({ t: words.hidden, id: 'S-777' }, 10)] },
    }));
    expect(answer.statusCode).toBe(200);
    expect(holds(await whole(work, words))).toEqual(holds(work.before.draft));
    await app.close();
  });

  it('answers what they save the same whether it names a hidden type or one the source does not declare', async () => {
    const answers: object[] = [];
    for (const name of [words.hidden, 'Nowhere']) {
      const { app, read, save } = await restricted();
      const answer = await save(await read(), ({ layout, queryContext }) => ({
        layout: { ...layout, groups: [{ id: 'g1', label: name, by: 'component', collapsed: false, members: [{ t: words.plain, id: 'P-1' }] }] },
        queryContext: { ...queryContext, expansions: [{ ...filled({ t: words.plain, id: 'P-1' }, 1), window: { on: name } }], filters: { ...queryContext.filters, time: { on: name } } },
      }));
      expect(answer.statusCode).toBe(200);
      const { draft } = await read();
      answers.push({ groups: draft.layout.groups, expansions: draft.queryContext.expansions, time: draft.queryContext.filters.time });
      await app.close();
    }
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0]).toMatchObject({ groups: [{ label: 'component' }], expansions: [], time: null });
  });

  it('names no filter of the older shape as dropped for them, so none says whether a hidden type declares its key', async () => {
    const { work, app, read, save } = await restricted();
    const answer = await save(await read(), ({ queryContext }) => ({
      queryContext: { ...queryContext, filters: { ...queryContext.filters, properties: ['tier', 'id'].map((key) => ({ key, op: 'eq', values: ['a'] })) } },
    }));
    expect(answer.statusCode).toBe(200);
    await app.close();
    const after = await on(work, words, restriction, { mapping: mappingFor(words, ['tier'], ['id']) });
    expect((await after.read()).mappingChange?.droppedFilters ?? []).toEqual([]);
    await after.app.close();
  });

  /** Adds a node, its place in the draft and an expansion from it. */
  const withNode = (t: string, id: string, note = 'n') => ({ layout, queryContext }: Draft) => ({
    layout: { ...layout, nodes: [...layout.nodes, { t, id, pinned: false, hidden: false, groupId: null }] },
    queryContext: { ...queryContext, loaded: { ...queryContext.loaded, nodes: [...queryContext.loaded.nodes, { t, id }] }, expansions: [...queryContext.expansions, { ...filled({ t, id }, 0), sort: note }] },
  });

  it('stores nothing they send that is not shown to them, so repeated saves do not add to what is kept beside their work', async () => {
    const { work, app, read, save, stored } = await restricted();
    for (const note of ['first', 'second', 'third']) expect((await save(await read(), withNode(words.plain, 'P-999', note))).statusCode).toBe(200);
    expect(JSON.stringify(stored())).not.toContain('P-999');
    expect(holds(await whole(work, words))).toEqual(holds(work.before.draft));
    await app.close();
  });

  it('answers a save the same whether or not a record they are not shown was in the draft already', async () => {
    const advanced: number[] = [];
    for (const held of [true, false]) {
      const work = await saved(words);
      const unrestricted = await on(work, words, {});
      if (held) expect((await unrestricted.save(await unrestricted.read(), withNode(words.plain, 'P-999'))).statusCode).toBe(200);
      await unrestricted.app.close();
      const app = await on(work, words, restriction);
      const from = await app.read();
      const answer = await app.save(from, withNode(words.plain, 'P-999'));
      expect(answer.statusCode).toBe(200);
      advanced.push(answer.json<{ version: number }>().version - from.draft.version);
      await app.app.close();
    }
    expect(advanced).toEqual([0, 0]);
  });

  it('keeps the version and what is stored where they save what they were shown, whatever is kept beside it', async () => {
    const { work, app, read, save, stored } = await restricted();
    const documents = () => stored().map(({ layout, queryContext, version }) => ({ layout, queryContext, version }));
    const before = documents();
    const answer = await save(await read());
    expect(answer.json<{ version: number }>().version).toBe(work.before.draft.version);
    expect(documents()).toEqual(before);
    await app.close();
  });

  it('leaves the draft as its named view holds it after a change they make and undo', async () => {
    const { app, path, read, save, stored } = await restricted();
    const view = await app.inject({ method: 'POST', url: `${path}/views`, headers: { 'if-match': `"${String((await read()).draft.version)}"` }, payload: { name: 'Mine', notes: null } });
    expect(view.statusCode).toBe(201);
    const documents = () => stored().map(({ layout, queryContext }) => ({ layout, queryContext }));
    const before = documents();
    const { layout, queryContext } = (await read()).draft;
    const changes: Pick<Draft, 'layout' | 'queryContext'>[] = [
      ...layout.nodes.map((changed) => ({ layout: { ...layout, nodes: layout.nodes.map((node) => (node === changed ? { ...node, pinned: !node.pinned } : node)) }, queryContext })),
      ...layout.nodes.map((taken) => ({ layout: { ...layout, nodes: layout.nodes.filter((node) => node !== taken) }, queryContext })),
      // into a group of their own, and out of it again by the second save
      ...layout.nodes
        .filter((node) => node.groupId === null)
        .map((moved) => ({
          layout: {
            ...layout,
            nodes: layout.nodes.map((node) => (node === moved ? { ...node, groupId: `type:${node.t}` } : node)),
            groups: [...layout.groups, { id: `type:${moved.t}`, label: moved.t, by: 'entityType', members: [{ t: moved.t, id: moved.id }] }],
          },
          queryContext,
        })),
      ...queryContext.loaded.nodes.map((taken) => ({ layout, queryContext: { ...queryContext, loaded: { ...queryContext.loaded, nodes: queryContext.loaded.nodes.filter((node) => node !== taken) } } })),
    ];
    for (const change of changes) {
      expect((await save(await read(), () => change)).statusCode).toBe(200);
      expect((await save(await read(), () => ({ layout, queryContext }))).statusCode).toBe(200);
      expect(documents()).toEqual(before);
    }
    await app.close();
  });

  it('keeps the stored items in their order where they save what they were shown under a mapping that has changed', async () => {
    const work = await saved(words);
    const mapping = mappingFor(words);
    const app = await on(work, words, restriction, { mapping: { ...mapping, sources: mapping.sources.map((source) => ({ ...source, configHash: 'changed' })) } });
    const documents = () => app.stored().map(({ layout, queryContext }) => ({ layout, queryContext }));
    const before = documents();
    expect((await app.save(await app.read())).statusCode).toBe(200);
    expect(documents()).toEqual(before);
    expect(app.stored().map((draft) => draft.mappingHash)).toEqual(['changed']);
    await app.app.close();
  });

  it('keeps a stored draft within the size of two documents, however often what they are shown changes', async () => {
    const work = await saved(words);
    const ids = manyOf(5).map(({ id }) => id);
    const all = [...graphOf(words), ...ids.map((id) => [id, [words.Plain]] as const)];
    for (const [step, id] of ids.entries()) {
      const app = await on(work, words, restriction, { graph: new Map(all.filter(([each]) => !ids.slice(0, step).includes(each))) });
      expect((await app.save(await app.read(), withExpansions(filled({ t: words.plain, id }, 600_000)))).statusCode).toBe(200);
      await app.app.close();
    }
    const after = await whole(work, words);
    expect(Buffer.byteLength(JSON.stringify(after.queryContext))).toBeLessThan(2 * MAX_DRAFT_DOCUMENT_BYTES);
    expect(after.queryContext.loaded.nodes).toContainEqual({ t: words.hidden, id: 'S-900' });
    expect(after.queryContext.expansions.map((expansion) => expansion.from.id)).toContain(ids[0]);
  });

  it('lets a person nothing is hidden from save back a draft that what was kept left past the limit', async () => {
    const work = await saved(words);
    const large = (t: string, id: string) => filled({ t, id }, 600_000);
    const before = await on(work, words, {});
    expect((await before.save(await before.read(), withExpansions(large(words.hidden, 'S-900')))).statusCode).toBe(200);
    await before.app.close();
    const under = await on(work, words, restriction);
    expect((await under.save(await under.read(), withExpansions(large(words.plain, 'P-1')))).statusCode).toBe(200);
    // the room of what was kept is not theirs: what they send is held to the limit
    expect(errorOf(await under.save(await under.read(), withExpansions(large(words.plain, 'P-1'), large(words.plain, 'P-2'))))).toMatchObject({ code: 'INVALID_REQUEST' });
    await under.app.close();
    const after = await on(work, words, {});
    const from = await after.read();
    expect(Buffer.byteLength(JSON.stringify(from.draft.queryContext))).toBeGreaterThan(MAX_DRAFT_DOCUMENT_BYTES);
    expect((await after.save(from)).statusCode).toBe(200);
    const again = await after.read();
    expect(again.draft.queryContext).toEqual(from.draft.queryContext);
    const unchanged = after.stored();
    expect(errorOf(await after.save(again, withExpansions(large(words.plain, 'P-1'), large(words.plain, 'P-2'), large(words.plain, 'I-1'), large(words.hidden, 'S-900'))))).toMatchObject({ code: 'INVALID_REQUEST' });
    expect(after.stored()).toEqual(unchanged);
    await after.app.close();
  });

  it('takes a time window they set over a stored one they were not shown', async () => {
    const work = await saved(words);
    const unrestricted = await on(work, words, {});
    expect((await unrestricted.save(await unrestricted.read(), ({ queryContext }) => ({ queryContext: { ...queryContext, filters: { ...queryContext.filters, time: { note: 'older' } } } }))).statusCode).toBe(200);
    await unrestricted.app.close();
    const app = await on(work, words, restriction);
    const from = await app.read();
    expect(from.draft.queryContext.filters.time).toBeNull();
    expect((await app.save(from, ({ queryContext }) => ({ queryContext: { ...queryContext, filters: { ...queryContext.filters, time: { days: 30 } } } }))).statusCode).toBe(200);
    const again = await app.read();
    expect(again.draft.queryContext.filters.time).toEqual({ days: 30 });
    expect((await app.save(again)).statusCode).toBe(200);
    await app.app.close();
  });

  it('answers a hidden type that is keyed as it answers a type the source does not declare', async () => {
    const answers: unknown[] = [];
    for (const type of [words.hidden, 'Nowhere']) {
      const work = await saved(words);
      const app = await on(work, words, restriction, { mapping: mappingFor(words, ['tier'], ['id']) });
      const answer = await app.save(await app.read(), withNode(type, 'PLAIN-1'));
      answers.push([answer.statusCode, errorOf(answer)?.code]);
      await app.app.close();
    }
    expect(answers).toEqual([[200, undefined], [200, undefined]]);
  });

  const manyOf = (count: number) => Array.from({ length: count }, (_, at) => ({ t: words.plain, id: `P-${String(at + 100)}` }));
  const withLoaded = (count: number) => ({ queryContext }: Draft) => ({ queryContext: { ...queryContext, loaded: { ...queryContext.loaded, nodes: [...queryContext.loaded.nodes, ...manyOf(count)] } } });
  /** Aggregated relationships, one statement each in a check: 376 of them are past what a save may make a check cost. */
  const withAggregates = (count: number) => ({ queryContext }: Draft) => ({
    queryContext: { ...queryContext, loaded: { ...queryContext.loaded, edges: [...queryContext.loaded.edges, ...manyOf(count).map((to) => ({ t: words.knows, from: { t: words.plain, id: 'P-1' }, to }))] } },
  });

  it('opens and saves a draft of hundreds of entities in full, with nothing of the hidden type', async () => {
    const work = await saved(words);
    const unrestricted = await on(work, words, {});
    expect((await unrestricted.save(await unrestricted.read(), withLoaded(700))).statusCode).toBe(200);
    await unrestricted.app.close();
    const graph = new Map([...graphOf(words), ...manyOf(700).map(({ id }) => [id, [words.Plain]] as const)]);
    const app = await on(work, words, restriction, { graph });
    const from = await app.read();
    expect(from.draft.queryContext.loaded.nodes.length).toBeGreaterThan(700);
    expect((await app.save(from)).statusCode).toBe(200);
    await app.app.close();
  });

  it('refuses a save that would take the check past its budget, and takes one that stays within it', async () => {
    const { app, read, save, stored, executor } = await restricted();
    const from = await read();
    const before = stored();
    expect(errorOf(await save(from, withAggregates(600)))).toMatchObject({ code: 'INVALID_REQUEST', details: { reason: 'draft-over-read-limit' } });
    expect(stored()).toEqual(before);
    expect((await save(from, withAggregates(500))).statusCode).toBe(200);
    // a check asks only whether an aggregate is there: its members are never counted
    const run = new Set(executor.calls.map((call) => call.templateId));
    expect([AGGREGATE_PRESENCE_ID, AGGREGATE_SAMPLE_ID, AGGREGATE_SUMMARY_ID].map((id) => run.has(id))).toEqual([true, false, false]);
    await app.close();
  });

  it('never refuses removing or moving in a draft that is past the budget already, and refuses adding to it', async () => {
    const work = await saved(words);
    const unrestricted = await on(work, words, {});
    expect((await unrestricted.save(await unrestricted.read(), withAggregates(650))).statusCode).toBe(200);
    await unrestricted.app.close();
    // the aggregates are not found by the source here, so the person is shown none of them and they are kept
    const app = await on(work, words, restriction);
    const from = await app.read();
    expect(errorOf(await app.save(from, withAggregates(700)))).toMatchObject({ code: 'INVALID_REQUEST', details: { reason: 'draft-over-read-limit' } });
    const removed = await app.save(from, ({ queryContext }) => ({ queryContext: { ...queryContext, expansions: [] } }));
    expect(removed.statusCode).toBe(200);
    await app.app.close();
  });

  it('judges what a save adds against what they are shown, where they are shown the whole of a draft past the budget', async () => {
    const work = await saved(words);
    const unrestricted = await on(work, words, {});
    expect((await unrestricted.save(await unrestricted.read(), withAggregates(650))).statusCode).toBe(200);
    await unrestricted.app.close();
    const graph = new Map([...graphOf(words), ...manyOf(700).map(({ id }) => [id, [words.Plain]] as const)]);
    const app = await on(work, words, restriction, { graph, aggregates: true });
    const from = await app.read();
    expect(from.draft.queryContext.loaded.edges.filter((edge) => edge.id === undefined).length).toBeGreaterThanOrEqual(650);
    const added = ({ queryContext }: Draft) => ({ queryContext: { ...queryContext, loaded: { ...queryContext.loaded, edges: [...queryContext.loaded.edges, ...manyOf(50).map((to) => ({ t: words.knows, from: { t: words.plain, id: 'P-2' }, to }))] } } });
    expect(errorOf(await app.save(from, added))).toMatchObject({ code: 'INVALID_REQUEST', details: { reason: 'draft-over-read-limit' } });
    const removed = await app.save(from, ({ queryContext }) => ({ queryContext: { ...queryContext, loaded: { ...queryContext.loaded, edges: queryContext.loaded.edges.slice(0, -10) } } }));
    expect(removed.statusCode).toBe(200);
    await app.app.close();
  });

  it('says the source gave no answer, and not that access changed, where it cannot be asked at a save', async () => {
    const { work, app, read, stored } = await restricted();
    const from = await read();
    const down = await on(work, words, restriction, { outcome: { status: 'unavailable', reason: 'unreachable' } });
    const before = stored();
    const answer = await down.save(from);
    expect(errorOf(answer)).toMatchObject({ code: 'SOURCE_UNAVAILABLE' });
    expect(stored()).toEqual(before);
    await down.app.close();
    await app.close();
  });

  it('holds the same length of basis whether or not anything was left out, and none for a person who is not signed in', async () => {
    const work = await saved(words);
    const app = await on(work, words, restriction);
    const unrestricted = await on(work, words, {});
    const lengths = [(await app.read()).basis, (await unrestricted.read()).basis].map((basis) => basis?.length);
    expect(lengths).toEqual([43, 43]);
    const community = await started(words, {}, work.store);
    const answer = investigationResponseSchema.parse((await community.read(work.id)).json());
    expect(answer.basis).toBeUndefined();
    const { layout, queryContext, notes, version } = answer.draft;
    expect((await community.app.inject({ method: 'PUT', url: `/v1/investigations/${work.id}/draft`, headers: { 'if-match': `"${String(version)}"` }, payload: { layout, queryContext, notes } })).statusCode).toBe(200);
    for (const each of [app.app, unrestricted.app, community.app]) await each.close();
  });

  it('has a basis on the answer that makes an investigation, which its first save sends back', async () => {
    const work = await saved(words);
    const app = await on(work, words, restriction);
    const created = await app.open(words.plain, 'P-1', 'CASE-7');
    const { investigation, basis, draft } = created.json<{ investigation: { id: string }; basis: string; draft: { version: number } }>();
    const { layout, queryContext } = documentsOf(words);
    const first = { layout: { ...layout, nodes: layout.nodes.slice(0, 1), edges: [], groups: [] }, queryContext: { ...queryContext, loaded: { nodes: queryContext.loaded.nodes.slice(0, 1), edges: [] }, expansions: [], filters: { entityTypes: [], relTypes: [], time: null, properties: [] } }, notes: null, basis };
    const answer = await app.app.inject({ method: 'PUT', url: `/v1/investigations/${investigation.id}/draft`, headers: { 'if-match': `"${String(draft.version)}"` }, payload: first });
    expect(answer.statusCode).toBe(200);
    await app.app.close();
  });

  /** A source whose reads wait, while `hold()` stands, until `release()`; what each read was given is kept. */
  function held() {
    const reads: ExecuteCall[] = [];
    let waiting: (() => void)[] = [];
    let holding = false;
    return {
      reads,
      hold: () => {
        holding = true;
      },
      release: () => {
        holding = false;
        for (const answer of waiting) answer();
        waiting = [];
      },
      readBy: (call: ExecuteCall, answer: () => Promise<ExecuteOutcome>): Promise<ExecuteOutcome> | undefined => {
        if (!holding) return undefined;
        reads.push(call);
        return new Promise((resolve) => waiting.push(() => resolve(answer())));
      },
    };
  }

  /** Sends a request over the network and closes it once the source has been asked. */
  async function leftBehind(source: ReturnType<typeof held>, url: string, init: RequestInit): Promise<void> {
    const client = new AbortController();
    const sent = fetch(url, { ...init, signal: client.signal }).catch(() => undefined);
    await vi.waitFor(() => expect(source.reads.length).toBeGreaterThan(0));
    client.abort();
    await sent;
  }

  it.each([
    ['opening it', (id: string) => ({ path: `/v1/investigations/${id}`, method: 'GET' })],
    ['restoring a view', (id: string, viewId: string) => ({ path: `/v1/investigations/${id}/views/${viewId}/restore`, method: 'POST' })],
  ])('cancels the read and starts no other where the request goes away while %s', async (_name, requestOf) => {
    const source = held();
    const { work, app, stored } = await restricted({ readBy: source.readBy });
    const base = await app.listen({ port: 0, host: '127.0.0.1' });
    const { path, method } = requestOf(work.id, work.viewId);
    const before = stored();
    source.hold();
    await leftBehind(source, `${base}${path}`, { method, headers: { 'if-match': `"${String(work.draftVersion)}"` } });
    await vi.waitFor(() => expect(source.reads[0]?.signal?.aborted).toBe(true));
    source.release();
    await app.close();
    expect(source.reads).toHaveLength(1);
    expect(stored()).toEqual(before);
  });

  it('stores the save of a page that has gone, since the page sends one as it closes', async () => {
    const source = held();
    const { app, read, stored, path } = await restricted({ readBy: source.readBy });
    const base = await app.listen({ port: 0, host: '127.0.0.1' });
    const { draft, basis } = await read();
    const before = stored();
    source.hold();
    await leftBehind(source, `${base}${path}/draft`, { method: 'PUT', headers: { 'content-type': 'application/json', 'if-match': `"${String(draft.version)}"` }, body: JSON.stringify({ layout: draft.layout, queryContext: draft.queryContext, notes: 'typed as it closed', basis }) });
    expect(source.reads[0]?.signal?.aborted).toBe(false);
    source.release();
    await vi.waitFor(() => expect(stored()).not.toEqual(before));
    await app.close();
  });
});
