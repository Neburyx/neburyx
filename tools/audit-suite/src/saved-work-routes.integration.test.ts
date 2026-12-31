import { readFileSync } from 'node:fs';
import { deleteInvestigationResponseSchema, exportSchema, investigationResponseSchema, namedViewSchema, savedPatternSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { ROUTE_RULES } from '../../../services/api/src/audit/route-rules.js';
import { marked } from '../../../services/api/src/testing/audit-markers.js';
import type { Sent } from '../../../services/api/src/testing/installation.js';
import { MARKED_PROPERTY, useMarkedInstallations } from './marked-installations.js';
import { callsOf, durable, privileged, proveCall, proveWaits, waitedOn, queued, unsigned, type Call, type Calls } from './route-calls.js';
import { waitedOnWhereHidden, whereHidden, WHERE_A_TYPE_IS_HIDDEN } from './hidden-types.js';
import { documentProblems, eventProblems, HIDDEN_ONLY, PROVED_BY_A_UNIT_TEST, type Expected } from './route-events.js';
import { ROUTE_GROUPS } from './route-groups.js';
import { ANCHOR, ifMatch, newKey, ok, openInvestigation, post, saveView, versionsOf, type World } from './work.js';

const GUIDE = readFileSync(new URL('../../../docs/audit-events.md', import.meta.url), 'utf8');

const install = useMarkedInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

// long enough for a queued event to wait out a held writer without being given up
const INSTALL = { env: { NEBURYX_AUDIT_WRITE_TIMEOUT_MS: '60000' } };
const PATTERN = { sourceId: 'demo', kind: 'definition', name: marked('widgets and their gizmos'), definition: { anchorType: 'widget', steps: [{ relationshipTypes: ['LINKS'], direction: 'out', arrivesAt: 'gizmo' }] } };

/** What a case makes before its call: the request the call sends. */
type Arrange = (world: World, other: World) => Promise<Sent>;

/** A call by the person whose work it is. */
const own = (what: string, status: number, events: readonly Expected[], arrange: Arrange, answered?: Call['answered']): Call => ({
  what,
  arrange: async (app) => {
    const world: World = { app, session: await app.signIn(app.people.first) };
    const sent = await arrange(world, world);
    return () => app.call(world.session, sent);
  },
  status,
  events,
  ...(answered === undefined ? {} : { answered }),
});

/** A marked value the case stored or read is in the answer, so it reached the application. */
const holds =
  (text: string): NonNullable<Call['answered']> =>
  (answer) =>
    expect(answer.body).toContain(text);

/** The same call made by another person, to whom the work of the first is not there: it is answered as not found, and nothing is recorded. */
const another = (arrange: Arrange): Call => ({
  what: 'by another person',
  arrange: async (app) => {
    const world: World = { app, session: await app.signIn(app.people.first) };
    const sent = await arrange(world, world);
    const session = await app.signIn(app.people.second);
    return () => app.call(session, sent);
  },
  status: 404,
  events: [],
});

/** The same call by the person whose work it is, after their grant on the source was taken away. */
const lost = (arrange: Arrange, events: readonly Expected[] = [queued('investigation.open', 'denied')], status = 404, what = 'after the grant on the source was lost'): Call => ({
  what,
  arrange: async (app) => {
    const world: World = { app, session: await app.signIn(app.people.first) };
    const sent = await arrange(world, world);
    await app.sql('DELETE FROM source_grants WHERE user_id = $1', [world.session.userId]);
    return () => app.call(world.session, sent);
  },
  status,
  events,
});

/** A second person with the Administrator's role, who did none of the work. */
async function administrator(world: World): Promise<World> {
  const session = await world.app.signIn(world.app.people.second);
  await world.app.sql(`UPDATE users SET role = 'administrator' WHERE id = $1`, [session.userId]);
  return { app: world.app, session };
}

/** A call by an Administrator over work another person made. */
const overseeing = (what: string, status: number, events: readonly Expected[], arrange: Arrange): Call => ({
  what,
  arrange: async (app) => {
    const world: World = { app, session: await app.signIn(app.people.first) };
    const sent = await arrange(world, world);
    const { session } = await administrator(world);
    return () => app.call(session, sent);
  },
  status,
  events,
});

/** A call on one person's own work, the same call by another, and by its owner without the grant on the source. */
const mine = (status: number, events: readonly Expected[], arrange: Arrange, answered?: Call['answered'], refusedAs?: readonly Expected[]): { readonly success: readonly Call[]; readonly refusal: readonly Call[] } => ({
  success: [own('by its owner', status, events, arrange, answered)],
  refusal: [another(arrange), lost(arrange, refusedAs)],
});

const savedPattern = async (world: World) => savedPatternSchema.parse((await ok(world, post('/v1/patterns', PATTERN))).json());

/** A call by the person whose work it is, after their role became Viewer. */
const asViewer = (action: string, arrange: Arrange): Call => ({
  what: 'by a Viewer',
  arrange: async (app) => {
    const world: World = { app, session: await app.signIn(app.people.first) };
    const sent = await arrange(world, world);
    await app.sql(`UPDATE users SET role = 'viewer' WHERE id = $1`, [world.session.userId]);
    return () => app.call(world.session, sent);
  },
  status: 403,
  events: [queued(action, 'denied')],
});

const refusingViewer = (action: string, arrange: Arrange, calls: { readonly success: readonly Call[]; readonly refusal: readonly Call[] }) => ({ success: calls.success, refusal: [...calls.refusal, asViewer(action, arrange)] });

const newPattern: Arrange = async () => post('/v1/patterns', PATTERN);
const patternDeletion: Arrange = async (world) => {
  const pattern = await savedPattern(world);
  return { method: 'DELETE', url: `/v1/patterns/${pattern.id}`, headers: ifMatch(pattern.version) };
};
const patternCopy: Arrange = async (world) => ({ method: 'POST', url: `/v1/patterns/${(await savedPattern(world)).id}/copy` });

/** An open of the case of an investigation whose source now points elsewhere: it is answered as stored, and nothing is read. */
const reopening: Arrange = async (world) => {
  const request = post('/v1/investigations', { sourceId: 'demo', caseRef: marked('case'), entity: ANCHOR });
  await ok(world, request);
  await world.app.sql(`UPDATE investigations SET source_identity_hash = repeat('0', 64)`);
  return request;
};

const investigationRead: Arrange = async (world) => ({ method: 'GET', url: `/v1/investigations/${await openInvestigation(world)}` });

const statusOf = (status: 'closed' | 'archived' | 'open', before: readonly ('closed' | 'archived')[]): Arrange => async (world) => {
  const id = await openInvestigation(world);
  for (const step of before) await ok(world, post(`/v1/investigations/${id}/status`, { status: step, expectedVersion: (await versionsOf(world, id)).investigation }));
  return post(`/v1/investigations/${id}/status`, { status, expectedVersion: (await versionsOf(world, id)).investigation });
};

const viewCall = (request: (investigation: string, view: { readonly id: string; readonly version: number }, draft: number) => Sent): Arrange => async (world) => {
  const id = await openInvestigation(world);
  const view = await saveView(world, id);
  return request(id, view, (await versionsOf(world, id)).draft);
};

const patternChange = (change: object, shared = false): Arrange => async (world) => {
  let pattern = await savedPattern(world);
  if (shared) pattern = savedPatternSchema.parse((await ok(world, { method: 'PUT', url: `/v1/patterns/${pattern.id}`, payload: { expectedVersion: pattern.version, visibility: 'shared' } })).json());
  return { method: 'PUT', url: `/v1/patterns/${pattern.id}`, payload: { expectedVersion: pattern.version, ...change } };
};

const exportOf = async (world: World, id: string) => exportSchema.parse((await ok(world, post(`/v1/investigations/${id}/exports`, { kind: 'view', format: 'json', entities: [ANCHOR] }, newKey()))).json());

const exportDownload: Arrange = async (world) => ({ method: 'GET', url: `/v1/exports/${(await exportOf(world, await openInvestigation(world))).id}/download` });

const exportRequest = (format: 'json' | 'png'): Arrange => async (world) => post(`/v1/investigations/${await openInvestigation(world)}/exports`, { kind: 'view', format, entities: [ANCHOR] }, newKey());

/** An export reads what it takes by reference and records it: its own reads stand beside the two the table names. */
const EXPORTED = [durable('graph.read_refs'), durable('entity.load'), durable('source.schema_indexes'), durable('entity.degree_preview'), privileged('export.create')];

const listed = (url: string, events: readonly Expected[] = []): { readonly success: readonly Call[]; readonly refusal: readonly Call[] } => ({
  success: [own('of a signed-in person', 200, events, async (world) => (await openInvestigation(world), { method: 'GET', url }))],
  refusal: [unsigned('GET', url)],
});

const CALLS: Calls = {
  'POST /v1/investigations': {
    success: [own('of an entity', 201, [durable('entity.load'), durable('source.schema_indexes')], async () => post('/v1/investigations', { sourceId: 'demo', entity: ANCHOR })), own('of a case whose source points elsewhere', 200, [durable('investigation.open')], reopening)],
    refusal: [unsigned('POST', '/v1/investigations', { sourceId: 'demo', entity: ANCHOR }), lost(async () => post('/v1/investigations', { sourceId: 'demo', entity: ANCHOR }), [queued('entity.load', 'denied')])],
  },
  'GET /v1/investigations': {
    success: [
      ...listed('/v1/investigations').success,
      overseeing('of everyone’s, by an Administrator', 200, [durable('investigation.list.oversight')], async (world) => (await openInvestigation(world), { method: 'GET', url: `/v1/investigations?oversight=true&q=${marked('searched')}` })),
    ],
    refusal: [unsigned('GET', '/v1/investigations'), own('of everyone’s, by a person who is not an Administrator', 403, [queued('investigation.list.oversight', 'denied')], async () => ({ method: 'GET', url: `/v1/investigations?oversight=true&q=${marked('searched')}` }))],
  },
  'GET /v1/investigations/:id': mine(200, [durable('investigation.open')], investigationRead),
  'GET /v1/investigations/:id/oversight': {
    success: [overseeing('of another person’s, by an Administrator', 200, [durable('investigation.open.oversight')], async (world) => ({ method: 'GET', url: `/v1/investigations/${await openInvestigation(world)}/oversight` }))],
    refusal: [
      own('by a person who is not an Administrator', 403, [queued('investigation.open.oversight', 'denied')], async (world) => ({ method: 'GET', url: `/v1/investigations/${await openInvestigation(world)}/oversight` })),
      {
        what: 'by an Administrator who holds no grant on its source',
        arrange: async (app) => {
          const world: World = { app, session: await app.signIn(app.people.first) };
          const id = await openInvestigation(world);
          const { session } = await administrator(world);
          await app.sql('DELETE FROM source_grants WHERE user_id = $1', [session.userId]);
          return () => app.call(session, { method: 'GET', url: `/v1/investigations/${id}/oversight` });
        },
        status: 404,
        events: [durable('investigation.open.oversight', 'denied')],
      },
      overseeing('of an investigation that is not there', 404, [durable('investigation.open.oversight', 'refused')], async () => ({ method: 'GET', url: '/v1/investigations/00000000-0000-7000-8000-000000000000/oversight' })),
    ],
  },
  'PUT /v1/investigations/:id': mine(200, [], async (world) => {
    const id = await openInvestigation(world);
    return { method: 'PUT', url: `/v1/investigations/${id}`, payload: { title: marked('a new title'), expectedVersion: (await versionsOf(world, id)).investigation } };
  }),
  'DELETE /v1/investigations/:id': mine(200, [privileged('investigation.delete')], async (world) => {
    const id = await openInvestigation(world);
    return { method: 'DELETE', url: `/v1/investigations/${id}`, headers: ifMatch((await versionsOf(world, id)).investigation) };
  }),
  'POST /v1/investigations/:id/status': {
    success: [
      own('closing', 200, [privileged('investigation.close')], statusOf('closed', [])),
      own('archiving', 200, [privileged('investigation.archive')], statusOf('archived', ['closed'])),
      own('reopening', 200, [privileged('investigation.reopen')], statusOf('open', ['closed'])),
    ],
    refusal: [another(statusOf('closed', [])), lost(statusOf('closed', []))],
  },
  'POST /v1/investigations/:id/restore': mine(200, [privileged('investigation.restore')], async (world) => {
    const id = await openInvestigation(world);
    const deleted = await ok(world, { method: 'DELETE', url: `/v1/investigations/${id}`, headers: ifMatch((await versionsOf(world, id)).investigation) });
    return post(`/v1/investigations/${id}/restore`, { expectedVersion: deleteInvestigationResponseSchema.parse(deleted.json()).version });
  }),
  'PUT /v1/investigations/:id/draft': mine(200, [], async (world) => {
    const id = await openInvestigation(world);
    const found = investigationResponseSchema.parse((await ok(world, { method: 'GET', url: `/v1/investigations/${id}` })).json());
    return { method: 'PUT', url: `/v1/investigations/${id}/draft`, headers: ifMatch(found.draft.version), payload: { layout: found.draft.layout, queryContext: found.draft.queryContext, notes: marked('draft notes'), basis: found.basis } };
  }),

  'GET /v1/views': listed('/v1/views'),
  'GET /v1/investigations/:id/views': mine(200, [], viewCall((id) => ({ method: 'GET', url: `/v1/investigations/${id}/views` })), holds(marked('first view'))),
  'POST /v1/investigations/:id/views': mine(201, [queued('investigation.view.save')], async (world) => {
    const id = await openInvestigation(world);
    return post(`/v1/investigations/${id}/views`, { name: marked('first view'), notes: marked('view notes') }, ifMatch((await versionsOf(world, id)).draft));
  }),
  'PUT /v1/investigations/:id/views/:viewId': mine(200, [queued('investigation.view.rename')], viewCall((id, view) => ({ method: 'PUT', url: `/v1/investigations/${id}/views/${view.id}`, headers: ifMatch(view.version), payload: { name: marked('second name') } }))),
  'POST /v1/investigations/:id/views/:viewId/delete': mine(200, [queued('investigation.view.delete')], viewCall((id, view) => post(`/v1/investigations/${id}/views/${view.id}/delete`, {}, ifMatch(view.version)))),
  'POST /v1/investigations/:id/views/:viewId/restore': mine(200, [privileged('investigation.view.restore')], viewCall((id, view, draft) => ({ method: 'POST', url: `/v1/investigations/${id}/views/${view.id}/restore`, headers: ifMatch(draft) }))),

  'GET /v1/patterns': {
    success: [own('of the source', 200, [durable('pattern.list')], async (world) => (await savedPattern(world), { method: 'GET', url: '/v1/patterns?sourceId=demo' }), holds(marked('widgets and their gizmos')))],
    refusal: [unsigned('GET', '/v1/patterns?sourceId=demo'), lost(async () => ({ method: 'GET', url: '/v1/patterns?sourceId=demo' }), [queued('pattern.list', 'denied')])],
  },
  'POST /v1/patterns': {
    success: [own('of a definition', 201, [queued('pattern.save')], newPattern)],
    refusal: [unsigned('POST', '/v1/patterns', PATTERN), asViewer('pattern.save', newPattern), lost(newPattern, [queued('pattern.save', 'denied')])],
  },
  'PUT /v1/patterns/:id': {
    success: [
      own('of the name', 200, [queued('pattern.change')], patternChange({ name: marked('another name') })),
      own('to shared', 200, [queued('pattern.share')], patternChange({ visibility: 'shared' })),
      own('to private', 200, [queued('pattern.unshare')], patternChange({ visibility: 'private' }, true)),
    ],
    refusal: [
      another(patternChange({ name: marked('another name') })),
      asViewer('pattern.change', patternChange({ name: marked('another name') })),
      lost(patternChange({ name: marked('another name') }), [queued('pattern.change', 'denied')]),
    ],
  },
  'DELETE /v1/patterns/:id': refusingViewer('pattern.delete', patternDeletion, mine(200, [queued('pattern.delete')], patternDeletion, undefined, [queued('pattern.delete', 'denied')])),
  // one event for the copy and one for the pattern copied
  'POST /v1/patterns/:id/copy': refusingViewer('pattern.copy', patternCopy, mine(201, [queued('pattern.copy'), queued('pattern.copy')], patternCopy, undefined, [queued('pattern.copy', 'denied')])),

  'POST /v1/investigations/:id/exports': {
    success: [
      own('of a file', 201, EXPORTED, exportRequest('json')),
      own('of a picture', 201, EXPORTED, exportRequest('png')),
      own('repeated under its key', 201, [durable('request.replay')], async (world) => {
        const request = await exportRequest('json')(world, world);
        await ok(world, request);
        return request;
      }),
    ],
    refusal: [
      another(exportRequest('json')),
      asViewer('export.create', exportRequest('json')),
      lost(exportRequest('json'), [queued('export.create', 'denied')]),
      lost(
        async (world) => {
          const request = await exportRequest('json')(world, world);
          await ok(world, request);
          return request;
        },
        [queued('request.replay', 'denied')],
        404,
        'repeated under its key after the grant was lost',
      ),
    ],
  },
  'GET /v1/exports/:id': {
    success: [own('by its owner', 200, [], async (world) => ({ method: 'GET', url: `/v1/exports/${(await exportOf(world, await openInvestigation(world))).id}` }))],
    refusal: [
      another(async (world) => ({ method: 'GET', url: `/v1/exports/${(await exportOf(world, await openInvestigation(world))).id}` })),
      // the name and size of a file are told only where it would be handed out, so this refusal is the download's
      lost(async (world) => ({ method: 'GET', url: `/v1/exports/${(await exportOf(world, await openInvestigation(world))).id}` }), [queued('export.download', 'denied')], 403),
    ],
  },
  'GET /v1/exports/:id/download': {
    success: [
      own('by its owner', 200, [privileged('export.download')], exportDownload, holds(MARKED_PROPERTY)),
      {
        what: 'of the audit log, by the Administrator who made it',
        // a stored file, judged by the rules it was made under: where those changed it is refused, never read again
        readsNoGraph: true,
        arrange: async (app) => {
          const world: World = { app, session: await app.signIn(app.people.first) };
          await app.sql(`UPDATE users SET role = 'administrator' WHERE id = $1`, [world.session.userId]);
          const today = new Date().toISOString().slice(0, 10);
          const made = await ok(world, { method: 'POST', url: '/v1/admin/audit/exports', headers: { 'idempotency-key': 'audit-export-download' }, payload: { from: today, to: today } });
          return () => app.call(world.session, { method: 'GET', url: `/v1/exports/${(made.json() as { readonly id: string }).id}/download` });
        },
        status: 200,
        events: [privileged('audit.export.download')],
      },
    ],
    refusal: [
      another(exportDownload),
      lost(exportDownload, [queued('export.download', 'denied')], 403),
      {
        what: 'by a person who became a Viewer',
        arrange: async (app) => {
          const world: World = { app, session: await app.signIn(app.people.first) };
          const sent = await exportDownload(world, world);
          await app.sql(`UPDATE users SET role = 'viewer' WHERE id = $1`, [world.session.userId]);
          return () => app.call(world.session, sent);
        },
        status: 403,
        events: [queued('export.download', 'denied')],
      },
    ],
  },
};

describe('the saved work, pattern and export routes', () => {
  it('have a call for each row, which expects what the table says', () => {
    expect(eventProblems(ROUTE_GROUPS['saved work'].rows, CALLS, ROUTE_RULES, HIDDEN_ONLY)).toEqual([]);
  });

  it('expect, refusals included, only what the events table says, and are refused at each row', () => {
    expect(documentProblems(ROUTE_GROUPS['saved work'].rows, CALLS, GUIDE, ROUTE_RULES)).toEqual([]);
  });

  it.each(callsOf(ROUTE_GROUPS['saved work'].rows, CALLS))('$row adds the rows expected: $what', async ({ call }) => {
    await proveCall(await install('user_based', INSTALL), call);
  });

  it.each(waitedOn(ROUTE_GROUPS['saved work'].rows, CALLS))('$row ($what) does not answer before $written is stored', async ({ call, written }) => {
    await proveWaits(await install('user_based', INSTALL), call, written);
  });
});

const HIDDEN = whereHidden(ROUTE_GROUPS['saved work'].rows, CALLS);

describe('the saved work and export routes where a type is hidden', () => {
  it.each(callsOf(ROUTE_GROUPS['saved work'].rows, HIDDEN))('$row also writes what is read again for the person: $what', async ({ call }) => {
    await proveCall(await install('user_based', { ...INSTALL, declares: WHERE_A_TYPE_IS_HIDDEN }), call);
  });

  it.each(waitedOnWhereHidden(ROUTE_GROUPS['saved work'].rows, HIDDEN))('$row ($what) does not answer before $written is stored', async ({ call, written }) => {
    await proveWaits(await install('user_based', { ...INSTALL, declares: WHERE_A_TYPE_IS_HIDDEN }), call, written);
  });
});
