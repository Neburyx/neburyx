import { describe, expect, it } from 'vitest';
import { ROUTE_RULES } from '../../../services/api/src/audit/route-rules.js';
import { useInstallations, type Sent } from '../../../services/api/src/testing/installation.js';
import { callsOf, DENIED, durable, privileged, proveCall, unsigned, type Call, type Calls } from './route-calls.js';
import { eventProblems, type Expected } from './route-events.js';
import { ROUTE_GROUPS } from './route-groups.js';
import { ANCHOR, newKey, ok, openInvestigation, post, type World } from './work.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const INSTALL = { env: { NEBURYX_AUDIT_WRITE_TIMEOUT_MS: '60000' } };
const CAPTURE = { entities: [ANCHOR] };

interface Held {
  readonly investigation: string;
  readonly pack: string;
}

async function captured(world: World): Promise<Held> {
  const investigation = await openInvestigation(world);
  const answer = await ok(world, post(`/v1/investigations/${investigation}/evidence-packs`, CAPTURE, newKey()));
  return { investigation, pack: String(answer.json<{ id: unknown }>().id) };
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

const onPack = (status: number, events: readonly Expected[], request: (held: Held) => Sent): { readonly success: readonly Call[]; readonly refusal: readonly Call[] } => ({
  success: [call('by its owner', status, events, request)],
  refusal: [call('by another person', 404, [DENIED], request, 'another')],
});

const CALLS: Calls = {
  'GET /v1/evidence-packs': {
    success: [call('of a signed-in person', 200, [], () => ({ method: 'GET', url: '/v1/evidence-packs' }))],
    refusal: [unsigned('GET', '/v1/evidence-packs')],
  },
  'GET /v1/investigations/:id/evidence-packs': onPack(200, [], ({ investigation }) => ({ method: 'GET', url: `/v1/investigations/${investigation}/evidence-packs` })),
  'POST /v1/investigations/:id/evidence-packs': onPack(201, [durable('graph.read_refs'), privileged('evidence.pack.create')], ({ investigation }) => post(`/v1/investigations/${investigation}/evidence-packs`, CAPTURE, newKey())),
  'GET /v1/evidence-packs/:id': onPack(200, [durable('evidence.pack.read')], ({ pack }) => ({ method: 'GET', url: `/v1/evidence-packs/${pack}` })),
  'GET /v1/evidence-packs/:id/download': onPack(200, [durable('evidence.pack.download')], ({ pack }) => ({ method: 'GET', url: `/v1/evidence-packs/${pack}/download` })),
};

describe('the evidence pack routes', () => {
  it('have a call for each row, which expects what the table says', () => {
    expect(eventProblems(ROUTE_GROUPS.evidence.rows, CALLS, ROUTE_RULES)).toEqual([]);
  });

  it.each(callsOf(ROUTE_GROUPS.evidence.rows, CALLS))('$row adds the rows expected: $what', async ({ call: one }) => {
    await proveCall(await install('user_based', INSTALL), one);
  });
});
