import { oversightOpenResponseSchema } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { describe, expect, it } from 'vitest';
import type { PolicyProvider, Principal } from '../seams/seams.js';
import { expectNoSecret, graphOf, saved, started, VOCABULARIES, type Options, type Words } from '../testing/reopen-rig.js';

const administrator: Principal = { id: '00000000-0000-4000-8000-0000000000aa', displayName: 'Avery Quinn', role: 'administrator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] };

/** The roles' policy of signed-in people, with one entity type hidden on every source. */
function hiding(entityType: string): PolicyProvider {
  const roles = createRolePolicy();
  return {
    ...roles,
    decideSource: async (request) => {
      const decision = await roles.decideSource?.(request);
      if (decision === undefined) throw new Error('the role policy decides sources');
      return decision.allowed ? { ...decision, restrictedEntityTypes: [entityType] } : decision;
    },
  };
}

/** Another person's work holds the hidden type wherever a draft can name it; the administrator reads it, restricted. */
async function opened(words: Words, options: Options = {}) {
  const work = await saved(words);
  const { app } = await started(words, {}, work.store, { ...options, person: administrator, policy: () => hiding(words.hidden) });
  const answer = await app.inject({ method: 'GET', url: `/v1/investigations/${work.id}/oversight` });
  await app.close();
  expect(answer.statusCode, answer.body).toBe(200);
  return { body: answer.body, open: oversightOpenResponseSchema.parse(answer.json()) };
}

describe('an oversight open by a person a type is hidden from', () => {
  it.each(VOCABULARIES)('leaves out a derived link that passes through something hidden, and keeps the one that does not, where $hidden is hidden', async (words: Words) => {
    const { body, open } = await opened(words);
    for (const edges of [open.layout.edges, open.queryContext.loaded.edges]) expect(edges.flatMap((edge) => (edge.ruleId === undefined ? [] : [edge.ruleId]))).toEqual([words.viaItem]);
    expectNoSecret(words, body);
  });

  it.each(VOCABULARIES)('leaves out a derived link whose support has since become hidden, and keeps its ends, where $hidden is hidden', async (words: Words) => {
    const graph = graphOf(words).set('I-1', [words.Hidden]);
    const { open } = await opened(words, { graph });
    expect(open.layout.nodes.map((node) => node.id)).toEqual(['P-1', 'P-2']);
    expect(open.layout.edges.flatMap((edge) => (edge.ruleId === undefined ? [] : [edge.ruleId]))).toEqual([]);
  });

  it.each(VOCABULARIES)('numbers the groups it answers as though no other had been there, where $hidden is hidden', async (words: Words) => {
    const p1 = { t: words.plain, id: 'P-1' };
    const p2 = { t: words.plain, id: 'P-2' };
    const i1 = { t: words.item, id: 'I-1' };
    const secret = { t: words.hidden, id: 'HIDDEN-1' };
    const group = (id: string, by: string, label: string, ...members: { t: string; id: string }[]) => ({ id, by, label, members });
    const work = await saved(words);
    // the newest saved view is what the open reads
    const view = work.store.namedViews.find((held) => held.id === work.viewId);
    if (view === undefined) throw new Error('the work has a saved view');
    const node = (ref: { t: string; id: string }, groupId: string) => ({ ...ref, pinned: false, hidden: false, groupId });
    Object.assign(view, { layout: {
      schemaVersion: 1,
      layout: 'force',
      edges: [],
      nodes: [node(secret, 'component:1'), node(p1, 'component:2'), node(p2, 'component:3'), node(i1, `property:tier:2`)],
      groups: [
        group('component:1', 'component', 'component', secret),
        group('component:2', 'component', 'component', p1),
        group('component:3', 'component', 'component', p2),
        group(`property:tier:1`, `property:tier`, 'tier', secret),
        group(`property:tier:2`, `property:tier`, 'tier', i1),
      ],
    } });
    const { app } = await started(words, {}, work.store, { person: administrator, policy: () => hiding(words.hidden) });
    const answer = await app.inject({ method: 'GET', url: `/v1/investigations/${work.id}/oversight` });
    await app.close();
    const { layout } = oversightOpenResponseSchema.parse(answer.json());
    expect(layout.groups.map(({ id, members }) => [id, members])).toEqual([
      ['component:1', [p1]],
      ['component:2', [p2]],
      [`property:tier:1`, [i1]],
    ]);
    expect(layout.nodes.map(({ id, groupId }) => [id, groupId])).toEqual([['P-1', 'component:1'], ['P-2', 'component:2'], ['I-1', `property:tier:1`]]);
  });
});
