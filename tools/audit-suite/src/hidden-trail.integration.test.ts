import { investigationResponseSchema, readRefsResponseSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { rows } from '../../../services/api/src/testing/database.js';
import { plainNode } from '../../../services/api/src/testing/entity-fixtures.js';
import type { ExecuteCall, ExecuteOutcome } from '../../../services/api/src/gate/executor.js';
import { useMarkedInstallations } from './marked-installations.js';
import { settled } from './route-calls.js';
import { ifMatch, ok, openInvestigation, post, type World } from './work.js';

const install = useMarkedInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const GIZMO = { sourceId: 'demo', entityType: 'gizmo', stableId: 'gizmo-one' };
/** The type is hidden from an Administrator only, so that another person can save work that holds a record of it. */
const DECLARES = { hidden_types: { administrator: { entities: [GIZMO.entityType] } } };

const asksFor = (call: ExecuteCall, stableId: string): boolean => JSON.stringify(call.parameters).includes(JSON.stringify(stableId));

/** A source that holds the gizmo, or one that has no such record; every other read is answered as usual. */
const sourceWith =
  (holdsGizmo: boolean) =>
  (call: ExecuteCall): ExecuteOutcome | undefined => {
    if (call.templateId !== 'entity-load-many' || !asksFor(call, GIZMO.stableId)) return undefined;
    return { status: 'rows', rows: holdsGizmo ? [{ i: 0, dup: false, n: plainNode(['Gizmo'], { gizmoId: GIZMO.stableId }, '4:fixture:2') }] : [] };
  };

const WIDGET_END = { t: 'widget', id: 'W-1' };
const GIZMO_END = { t: GIZMO.entityType, id: GIZMO.stableId };
const placed = (node: { readonly t: string; readonly id: string }) => ({ ...node, pinned: false, hidden: false, groupId: null });

/** A draft that holds the widget, the gizmo and the relationship between them. */
async function saveWorkWithTheGizmo(world: World): Promise<string> {
  const id = await openInvestigation(world);
  const found = investigationResponseSchema.parse((await ok(world, { method: 'GET', url: `/v1/investigations/${id}` })).json());
  const layout = { ...found.draft.layout, nodes: [placed(WIDGET_END), placed(GIZMO_END)], edges: [{ t: 'LINKS', from: WIDGET_END, to: GIZMO_END, hidden: false }] };
  await ok(world, { method: 'PUT', url: `/v1/investigations/${id}/draft`, headers: ifMatch(found.draft.version), payload: { layout, queryContext: found.draft.queryContext, notes: null, basis: found.basis } });
  return id;
}

/** What an Administrator's open of that work adds to the trail: everything of each event but its ids and times, with the owner of the work named as such; and whether the source was asked for the gizmo. */
async function openedOver(holdsGizmo: boolean) {
  const app = await install('user_based', { declares: DECLARES, answers: sourceWith(holdsGizmo) });
  const owner: World = { app, session: await app.signIn(app.people.first) };
  // the two sources differ: the person who may see the type is answered with the gizmo by one and not by the other
  const there = readRefsResponseSchema.parse((await ok(owner, post('/v1/graph/read-refs', { sourceId: 'demo', entities: [GIZMO], edges: [], aggregates: [], derived: [] }))).json());
  expect(there.nodes.length).toBe(holdsGizmo ? 1 : 0);
  const investigation = await saveWorkWithTheGizmo(owner);
  const session = await app.signIn(app.people.second);
  await app.sql(`UPDATE users SET role = 'administrator' WHERE id = $1`, [session.userId]);
  await settled(app);
  const before = (await rows(app.database.ownerUrl, 'SELECT id FROM audit_events')).map((row) => row['id']);
  const asked = app.executor.calls.length;
  const answer = await ok({ app, session }, { method: 'GET', url: `/v1/investigations/${investigation}/oversight` });
  await settled(app);
  const added = await rows(
    app.database.ownerUrl,
    `SELECT action, result, actor_role, source_id, resource_type, replace(resource_ref, $2, 'the owner') AS resource_ref, detail
     FROM audit_events WHERE NOT (id = ANY ($1::uuid[])) ORDER BY action, result`,
    [before, owner.session.userId],
  );
  return { added, answer: answer.body, askedForTheGizmo: app.executor.calls.slice(asked).some((call) => asksFor(call, GIZMO.stableId)) };
}

describe('the trail of a person a type is hidden from', () => {
  it('is the same over a source that holds a hidden record as over one that does not', async () => {
    const holding = await openedOver(true);
    const without = await openedOver(false);

    expect(holding.added).toEqual(without.added);
    expect(holding.added.map((event) => `${String(event['action'])} ${String(event['result'])}`)).toEqual(['entity.load success', 'graph.read_refs success', 'investigation.open.oversight success', 'source.schema_indexes success']);
    // the gizmo and the relationship to it are left out of the saved work before anything is read, so no count holds them, not even as missing
    expect(holding.added.find((event) => event['action'] === 'graph.read_refs')?.['detail']).toEqual({ counts: { nodes: 1, edges: 0, missing: 0 } });
    for (const opened of [holding, without]) {
      expect(opened.askedForTheGizmo).toBe(false);
      expect(opened.answer).not.toContain(GIZMO.stableId);
    }
  });
});
