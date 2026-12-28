import { readFileSync } from 'node:fs';
import { evidencePackCreatedSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { ROUTE_RULES } from '../../../services/api/src/audit/route-rules.js';
import type { Sent } from '../../../services/api/src/testing/installation.js';
import { useMarkedInstallations } from './marked-installations.js';
import { callsOf, durable, privileged, proveCall, proveWaits, waitedOn, queued, unsigned, type Call, type Calls } from './route-calls.js';
import { waitedOnWhereHidden, whereHidden, WHERE_A_TYPE_IS_HIDDEN } from './hidden-types.js';
import { documentProblems, eventProblems, HIDDEN_ONLY, type Expected } from './route-events.js';
import { ROUTE_GROUPS } from './route-groups.js';
import { ANCHOR, newKey, ok, openInvestigation, post, type World } from './work.js';

const GUIDE = readFileSync(new URL('../../../docs/audit-events.md', import.meta.url), 'utf8');

const install = useMarkedInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const INSTALL = { env: { NEBURYX_AUDIT_WRITE_TIMEOUT_MS: '60000' } };
const CAPTURE = { entities: [ANCHOR] };

interface Held {
  readonly investigation: string;
  readonly pack: string;
}

async function captured(world: World): Promise<Held> {
  const investigation = await openInvestigation(world);
  const answer = await ok(world, post(`/v1/investigations/${investigation}/evidence-packs`, CAPTURE, newKey()));
  return { investigation, pack: evidencePackCreatedSchema.parse(answer.json()).packId };
}

/** A call by the person whose work the pack is of, or by another once that person has made it. */
const call = (what: string, status: number, events: readonly Expected[], request: (held: Held) => Sent, by: 'owner' | 'another' = 'owner'): Call => ({
  what,
  arrange: async (app) => {
    const session = await app.signIn(app.people.first);
    const sent = request(await captured({ app, session }));
    const caller = by === 'owner' ? session : await app.signIn(app.people.second);
    return () => app.call(caller, sent);
  },
  status,
  events,
});

/** The same request by the person whose pack it is, after their grant on the source was taken away. */
const lostGrant = (request: (held: Held) => Sent, events: readonly Expected[], status: number): Call => ({
  what: 'after the grant on the source was lost',
  arrange: async (app) => {
    const sent = await call('arranged', 404, events, request).arrange(app);
    await app.sql('DELETE FROM source_grants');
    return sent;
  },
  status,
  events,
});

const onPack = (status: number, events: readonly Expected[], request: (held: Held) => Sent, refused: readonly Expected[] = [], withoutGrant: readonly Expected[] = [queued('investigation.open', 'denied')], lostStatus = 404): { readonly success: readonly Call[]; readonly refusal: readonly Call[] } => ({
  success: [call('by its owner', status, events, request)],
  refusal: [call('by another person', 404, refused, request, 'another'), lostGrant(request, withoutGrant, lostStatus)],
});

/** A capture reads what it takes by reference and records it: its own reads stand beside the one the table names. */
const CAPTURED = [durable('graph.read_refs'), durable('entity.load'), durable('source.schema_indexes'), durable('entity.degree_preview'), privileged('evidence.pack.create')];

const byViewer = (): Call => ({
  what: 'by a Viewer',
  arrange: async (app) => {
    const world: World = { app, session: await app.signIn(app.people.first) };
    const investigation = await openInvestigation(world);
    await app.sql(`UPDATE users SET role = 'viewer' WHERE id = $1`, [world.session.userId]);
    return () => app.call(world.session, post(`/v1/investigations/${investigation}/evidence-packs`, CAPTURE, newKey()));
  },
  status: 403,
  events: [queued('evidence.pack.create', 'denied')],
});

const repeated = (): Call => ({
  what: 'repeated under its key',
  arrange: async (app) => {
    const world: World = { app, session: await app.signIn(app.people.first) };
    const request = post(`/v1/investigations/${await openInvestigation(world)}/evidence-packs`, CAPTURE, newKey());
    await ok(world, request);
    return () => app.call(world.session, request);
  },
  status: 201,
  events: [durable('request.replay')],
});

const CALLS: Calls = {
  'GET /v1/evidence-packs': {
    success: [call('of a signed-in person', 200, [], () => ({ method: 'GET', url: '/v1/evidence-packs' }))],
    refusal: [unsigned('GET', '/v1/evidence-packs')],
  },
  'GET /v1/investigations/:id/evidence-packs': onPack(200, [], ({ investigation }) => ({ method: 'GET', url: `/v1/investigations/${investigation}/evidence-packs` }), [], []),
  'POST /v1/investigations/:id/evidence-packs': {
    success: [...onPack(201, CAPTURED, ({ investigation }) => post(`/v1/investigations/${investigation}/evidence-packs`, CAPTURE, newKey())).success, repeated()],
    refusal: [...onPack(201, CAPTURED, ({ investigation }) => post(`/v1/investigations/${investigation}/evidence-packs`, CAPTURE, newKey()), [], [queued('graph.read_refs', 'denied')]).refusal, byViewer()],
  },
  'GET /v1/evidence-packs/:id': onPack(200, [durable('evidence.pack.read')], ({ pack }) => ({ method: 'GET', url: `/v1/evidence-packs/${pack}` }), [queued('evidence.pack.read', 'refused')], [queued('evidence.pack.read', 'denied')], 403),
  'GET /v1/evidence-packs/:id/download': onPack(200, [durable('evidence.pack.download')], ({ pack }) => ({ method: 'GET', url: `/v1/evidence-packs/${pack}/download` }), [queued('evidence.pack.download', 'refused')], [queued('evidence.pack.download', 'denied')], 403),
};

describe('the evidence pack routes', () => {
  it('have a call for each row, which expects what the table says', () => {
    expect(eventProblems(ROUTE_GROUPS.evidence.rows, CALLS, ROUTE_RULES, HIDDEN_ONLY)).toEqual([]);
  });

  it('expect, refusals included, only what the events table says, and are refused at each row', () => {
    expect(documentProblems(ROUTE_GROUPS.evidence.rows, CALLS, GUIDE, ROUTE_RULES)).toEqual([]);
  });

  it.each(callsOf(ROUTE_GROUPS.evidence.rows, CALLS))('$row adds the rows expected: $what', async ({ call: one }) => {
    await proveCall(await install('user_based', INSTALL), one);
  });

  it.each(waitedOn(ROUTE_GROUPS.evidence.rows, CALLS))('$row ($what) does not answer before $written is stored', async ({ call, written }) => {
    await proveWaits(await install('user_based', INSTALL), call, written);
  });
});

const HIDDEN = whereHidden(ROUTE_GROUPS.evidence.rows, CALLS);

describe('the evidence pack routes where a type is hidden', () => {
  it.each(callsOf(ROUTE_GROUPS.evidence.rows, HIDDEN))('$row also writes what is read again for the person: $what', async ({ call }) => {
    await proveCall(await install('user_based', { ...INSTALL, declares: WHERE_A_TYPE_IS_HIDDEN }), call);
  });

  it.each(waitedOnWhereHidden(ROUTE_GROUPS.evidence.rows, HIDDEN))('$row ($what) does not answer before $written is stored', async ({ call, written }) => {
    await proveWaits(await install('user_based', { ...INSTALL, declares: WHERE_A_TYPE_IS_HIDDEN }), call, written);
  });
});
