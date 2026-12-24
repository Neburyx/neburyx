import { oversightOpenResponseSchema } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { describe, expect, it } from 'vitest';
import type { PolicyProvider, Principal } from '../seams/seams.js';
import { expectNoSecret, graphOf, HIDDEN_ID, saved, started, VOCABULARIES, type Options, type Words } from '../testing/reopen-rig.js';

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

describe.each(VOCABULARIES)('an oversight open by a person who may not see $hidden', (words: Words) => {
  /** Another person's work holds the hidden type wherever a draft can name it; the administrator reads it, restricted. */
  async function opened(options: Options = {}) {
    const work = await saved(words);
    const { app } = await started(words, {}, work.store, { ...options, person: administrator, policy: () => hiding(words.hidden) });
    const answer = await app.inject({ method: 'GET', url: `/v1/investigations/${work.id}/oversight` });
    await app.close();
    expect(answer.statusCode, answer.body).toBe(200);
    return { body: answer.body, open: oversightOpenResponseSchema.parse(answer.json()) };
  }

  it('leaves out a derived link that passes through something hidden, and keeps the one that does not', async () => {
    const { body, open } = await opened();
    for (const edges of [open.layout.edges, open.queryContext.loaded.edges]) expect(edges.flatMap((edge) => (edge.ruleId === undefined ? [] : [edge.ruleId]))).toEqual([words.viaItem]);
    expectNoSecret(words, body);
  });

  it('leaves out a derived link whose support has since become hidden, and keeps its ends', async () => {
    const graph = graphOf(words).set('I-1', [words.Hidden]);
    const { open } = await opened({ graph });
    expect(open.layout.nodes.map((node) => node.id)).toEqual(['P-1', 'P-2']);
    expect(open.layout.edges.flatMap((edge) => (edge.ruleId === undefined ? [] : [edge.ruleId]))).toEqual([]);
    expect(open.layout.nodes.map((node) => node.id)).not.toContain(HIDDEN_ID);
  });
});
