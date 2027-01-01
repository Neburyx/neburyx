import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentRunContinuationResponseSchema, ERROR_TABLE, agentRunStartResponseSchema, agentRunStatusResponseSchema, askAnswerSchema, assistantTurnAnswerSchema, copyToNotesResponseSchema, entityViewKey, HEAVY_STEP_PERCENT_VARIABLE, summaryResponseSchema } from '@neburyx/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ROUTE_RULES } from '../../../services/api/src/audit/route-rules.js';
import { rows } from '../../../services/api/src/testing/database.js';
import type { ExecuteCall, ExecuteOutcome } from '../../../services/api/src/gate/executor.js';
import { CLASSIFY_ONE, DONE, ROUTE_TO_W1 } from '../../../services/api/src/testing/ai-delivery-paths.js';
import { startModelStub } from '../../../services/api/src/testing/ai-delivery-rig.js';
import { makeAskFolder, removeAskFolders } from '../../../services/api/src/testing/ask-folder.js';
import { entityRows } from '../../../services/api/src/testing/entity-fixtures.js';
import { MARKER, marked } from '../../../services/api/src/testing/audit-markers.js';
import type { Sent } from '../../../services/api/src/testing/installation.js';
import { plainNode, plainRelationship } from '../../../services/api/src/testing/normalize-fixtures.js';
import { fixtureList, makeWatchlistsFolder, NAMES_OF_THE_FIXTURE, removeWatchlistsFolders } from '../../../services/api/src/testing/watchlists.js';
import { useMarkedInstallations } from './marked-installations.js';
import { callsOf, DENIED, durable, privileged, proveCall, waitedOn, queued, settled, unsigned, type Call, type Calls, type Request, proveWaits, type Answer } from './route-calls.js';
import { documentProblems, eventProblems, HIDDEN_ONLY, PROVED_BY_A_UNIT_TEST, type Expected } from './route-events.js';
import { ROUTE_GROUPS } from './route-groups.js';
import { waitedOnWhereHidden, whereHidden, WHERE_A_TYPE_IS_HIDDEN } from './hidden-types.js';
import { ANCHOR, newKey, ok, openInvestigation, post, type World } from './work.js';

const GUIDE = readFileSync(new URL('../../../docs/audit-events.md', import.meta.url), 'utf8');

const install = useMarkedInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

type Setup = NonNullable<Parameters<typeof install>[1]>;
type Need = 'ask off' | 'summary off' | 'assistant off' | 'agent off' | 'model down' | 'heavy read' | 'heavy step' | 'screened source' | 'shown link';

const INTENTS = {
  widgetById: { parameters: ['id'], template: 'entity', settings: { ref: { entityType: 'widget', stableId: '$id' } } },
  sharedGizmo: { parameters: ['id'], template: 'shared-attribute', settings: { ref: { entityType: 'widget', stableId: '$id' }, attributeType: 'gizmo', via: 'LINKS' } },
  // the text of a query of the operator's file holds the marker, so an event that keeps the text is seen
  widgetsByQuery: { parameters: ['id'], query: `MATCH (w:Widget {widgetId: $id}) WHERE w.widgetId <> '${marked('file query')}' RETURN w LIMIT 5` },
};
const CLASSIFY_QUERY = '{"intent":"widgetsByQuery","entities":{"id":"W-1"}}';
const ROUTE_HEAVY = '{"route":"ask","intent":"sharedGizmo","entities":{"id":"W-1"}}';
const CLASSIFY_HEAVY = '{"intent":"sharedGizmo","entities":{"id":"W-1"}}';
const SUMMARY = JSON.stringify({ sentences: [{ text: 'One widget is listed.', cites: ['n1'] }] });
// a sentence with a word of its own cannot be copied into the notes, so the calls that copy use the one above
const MARKED_SUMMARY = JSON.stringify({ sentences: [{ text: `One widget is listed ${MARKER}.`, cites: ['n1'] }] });
const ANSWER_OF_THE_READ = JSON.stringify({ sentences: [{ text: `Widget W-1 is listed ${MARKER}.`, cites: ['r1'] }] });
const QUESTION = `Show widget W-1 ${MARKER}`;
const HEAVY_QUESTION = `Which widgets share a gizmo with W-1 ${MARKER}?`;
const MESSAGE = `Which widgets are shown ${MARKER}?`;
const SCREEN = '{"tool":"screen_list","values":{"elements":["r1"]}}';
const NO_ID = '00000000-0000-4000-8000-000000000000';

const folder = mkdtempSync(join(tmpdir(), 'audit-ai-'));
let stub: Awaited<ReturnType<typeof startModelStub>>;
let down: { readonly server: Server; readonly url: string };
let env: Readonly<Record<string, string>>;
let watchlists: string;

/** A model service that answers every request with its own fault. */
async function startFailingModel(): Promise<{ readonly server: Server; readonly url: string }> {
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      response.writeHead(500, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'unavailable' } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address: AddressInfo | string | null = server.address();
  if (address === null || typeof address === 'string') throw new Error('the failing model has no port');
  return { server, url: `http://127.0.0.1:${address.port}` };
}

beforeAll(async () => {
  stub = await startModelStub();
  down = await startFailingModel();
  const tokenKey = join(folder, 'token.key');
  writeFileSync(tokenKey, `${'7'.repeat(64)}\n`);
  chmodSync(tokenKey, 0o600);
  env = {
    NEBURYX_ASK_MAPPING_FOLDER: makeAskFolder(['demo'], INTENTS),
    NEBURYX_ASK_MAX_RETRIES: '0',
    NEBURYX_SUMMARY_TOKEN_KEY_FILE: tokenKey,
    // long enough for a queued event to wait out a held writer without being given up
    NEBURYX_AUDIT_WRITE_TIMEOUT_MS: '60000',
  };
  watchlists = makeWatchlistsFolder({ 'list.json': JSON.stringify(fixtureList()) }, ['list.json']);
});

afterAll(async () => {
  await stub.close();
  down.server.closeAllConnections();
  await new Promise<void>((resolve) => down.server.close(() => resolve()));
  rmSync(folder, { recursive: true, force: true });
  removeAskFolders();
  removeWatchlistsFolders();
});

const widget = (id: string, more: Readonly<Record<string, string>> = {}) => plainNode(['Widget'], { widgetId: id, ...more }, `4:s:${id}`);

/** A source that counts far above the threshold what the widget shares with others, so the question stops and can be continued. */
function heavyRead(call: ExecuteCall): ExecuteOutcome | undefined {
  if (call.templateId === 'shared-attribute-count') return { status: 'rows', rows: [{ matches: 1_000_000, anchorBounded: false, skipped: false }] };
  if (call.templateId !== 'shared-attribute') return undefined;
  const gizmo = plainNode(['Gizmo'], { gizmoId: 'gizmo-1' }, '4:s:gizmo-1');
  const link = (from: string) => plainRelationship('LINKS', widget(from), gizmo, {}, `5:s:${from}`);
  return { status: 'rows', rows: [{ a: widget('W-1'), b: widget('W-2'), xs: [gizmo], ras: [link('W-1')], rbs: [link('W-2')], skipped: false, bounded: false, shared: 1, evidenceCut: false }] };
}

/** The row the query of the operator's own folder returns. */
const queryRead = (call: ExecuteCall): ExecuteOutcome | undefined => (call.templateId === 'file-query' ? { status: 'rows', rows: [{ w: widget('W-1') }] } : undefined);

/** The one stored relationship, read again for the view that shows it. */
function linkedRead(call: ExecuteCall): ExecuteOutcome | undefined {
  if (call.templateId !== 'edge-load-many') return queryRead(call);
  const gizmo = plainNode(['Gizmo'], { gizmoId: 'gizmo-1' }, '4:s:gizmo-1');
  return { status: 'rows', rows: [{ i: 0, dup: false, r: plainRelationship('LINKS', widget('W-1'), gizmo, { linkId: 'L-1' }, '5:s:L-1'), a: widget('W-1'), b: gizmo }] };
}

const SCREENED_ENTITIES = [
  { type: 'widget', label: 'Widget', stable_id: 'widgetId', title: 'name', search: ['name'], screening: { names: ['name'] } },
  { type: 'gizmo', label: 'Gizmo', stable_id: 'gizmoId' },
];

/** The widget with a name that is on the operator's list. */
function namedRead(call: ExecuteCall): ExecuteOutcome | undefined {
  const named = widget('W-1', { name: NAMES_OF_THE_FIXTURE[0] ?? '' });
  if (call.templateId === 'entity-load') return entityRows(named);
  if (call.templateId !== 'entity-load-many') return undefined;
  const refs = Array.isArray(call.parameters['refs']) ? call.parameters['refs'] : [];
  return { status: 'rows', rows: refs.map((_ref, i) => ({ i, dup: false, n: named })) };
}

const SHARED_PATTERN = { id: 'shared-gizmo', name: 'Widgets that share a gizmo', template: 'shared-attribute', bind: { anchor: 'widget', attribute: 'gizmo', via: 'LINKS' } };

function setupOf(need: Need | undefined): Setup {
  const usual = { env, modelUrl: stub.url, answers: queryRead };
  const withEnv = (more: Readonly<Record<string, string>>): Setup => ({ ...usual, env: { ...env, ...more } });
  switch (need) {
    case undefined:
      return usual;
    case 'ask off':
      return withEnv({ NEBURYX_ASK_ENABLED: 'off' });
    case 'summary off':
      return withEnv({ NEBURYX_SUMMARY_ENABLED: 'off' });
    case 'assistant off':
      return withEnv({ NEBURYX_ASSISTANT_ENABLED: 'off' });
    case 'agent off':
      return withEnv({ NEBURYX_AGENT_ENABLED: 'off' });
    case 'model down':
      return { ...usual, modelUrl: down.url };
    case 'heavy read':
      return { ...usual, answers: heavyRead };
    case 'shown link':
      return { ...usual, declares: { relationships: [{ type: 'LINKS', from: 'widget', to: 'gizmo', stable_id: 'linkId' }] }, answers: linkedRead };
    // under a share of one percent every pattern of the plan waits for the investigator
    case 'heavy step':
      return { ...withEnv({ [HEAVY_STEP_PERCENT_VARIABLE]: '1' }), declares: { patterns: [SHARED_PATTERN] } };
    case 'screened source':
      return { ...withEnv({ NEBURYX_WATCHLISTS_FOLDER: watchlists }), declares: { entities: SCREENED_ENTITIES }, answers: namedRead };
  }
}

const NEEDS = new WeakMap<Call, Need>();
const needing = (need: Need, call: Call): Call => {
  NEEDS.set(call, need);
  return call;
};

type Arrange = (world: World) => Promise<Request>;

/** A call by the signed-in person whose work it is. */
const signed = (what: string, status: number, events: readonly Expected[], arrange: Arrange, answered?: Call['answered']): Call => ({
  what,
  arrange: async (app) => arrange({ app, session: await app.signIn(app.people.first) }),
  status,
  events,
  ...(answered === undefined ? {} : { answered }),
});

/** A call whose work goes on after the answer: the rows the answer comes with, those added later, and what sees the work to its end. */
const running = (what: string, status: number, events: readonly Expected[], later: readonly Expected[], arrange: (world: World) => Promise<{ readonly request: Request; readonly ran: NonNullable<Call['ran']> }>): Call => {
  let follow: NonNullable<Call['ran']> = async () => {
    throw new Error(`${what}: not arranged`);
  };
  return {
    what,
    status,
    events,
    later,
    arrange: async (app) => {
      const made = await arrange({ app, session: await app.signIn(app.people.first) });
      follow = made.ran;
      return made.request;
    },
    ran: (answer) => follow(answer),
  };
};

const sending =
  (arrange: (world: World) => Promise<Sent>): Arrange =>
  async (world) => {
    const sent = await arrange(world);
    return () => world.app.call(world.session, sent);
  };

/** The answer that is still given when its event cannot be stored: exactly this. */
const released = (status: number, body: object) => (answer: Answer): void => {
  expect(answer.statusCode, answer.body).toBe(status);
  expect(JSON.parse(answer.body)).toStrictEqual(body);
};

const TRACE_ID: unknown = expect.stringMatching(/./u);
/** What the source allowed the person, which an answer says by tag. */
const TAG: unknown = expect.stringMatching(/./u);

/** A continue that is refused before any source is read. */
const CONTINUE_REFUSED = { error: { code: 'INVALID_REQUEST', message: 'This continue is no longer valid. Ask the question again.', retryable: false, traceId: TRACE_ID, details: { reason: 'continue-invalid' } } };

/** A stream that had begun says it in its last line, after a step line that carries nothing but its number and phase. */
const cutStream = (answer: Answer): void => {
  expect(answer.statusCode, answer.body).toBe(200);
  expect(answer.body.trimEnd().split('\n').map((line): unknown => JSON.parse(line))).toStrictEqual([
    { event: 'step', n: 1, phase: 'routing' },
    { event: 'error', code: 'AUDIT_UNAVAILABLE', message: ERROR_TABLE.AUDIT_UNAVAILABLE.message, retryable: true, traceId: TRACE_ID },
  ]);
};

/** A continue token of the right shape that this application signed for no question. */
const UNISSUED_TOKEN = `9999999999999.${'0'.repeat(64)}.${'0'.repeat(64)}`;

const get = (url: string): Sent => ({ method: 'GET', url });

/** A turn of a new investigation whose model replies as scripted. */
const turnScripted = (over: Readonly<Record<string, unknown>>, ...replies: readonly string[]): Arrange =>
  sending(async (world) => {
    const id = await openInvestigation(world);
    stub.script(...replies);
    return turnOf(id, over);
  });

const scriptTurn = (): void => stub.script(ROUTE_TO_W1, DONE, ANSWER_OF_THE_READ);

const REFUSED_OFF = queued('ai.route_refused', 'refused');
const off = (need: 'ask off' | 'summary off' | 'assistant off', arrange: (world: World) => Promise<Sent>): Call => needing(need, signed('with the feature off', 403, [REFUSED_OFF], sending(arrange)));
const agentOff = (arrange: (world: World) => Promise<Sent>): Call => needing('agent off', signed('with the agent off', 404, [], sending(arrange)));

const ask: Sent = post('/v1/ask', { sourceId: 'demo', question: QUESTION });

/** A request by the person whose work it is, made after their grant on the source was taken away. */
const lost = (status: number, events: readonly Expected[], arrange: (world: World) => Promise<Sent>, what = 'after the grant on the source was lost'): Call =>
  signed(
    what,
    status,
    events,
    sending(async (world) => {
      const sent = await arrange(world);
      await world.app.sql('DELETE FROM source_grants WHERE user_id = $1', [world.session.userId]);
      return sent;
    }),
  );

/** The call, and what has to hold once it was made: the marked text it sends on reached the model or the source. */
const reaching =
  (arrange: Arrange, check: (world: World, askedBefore: number) => void): Arrange =>
  async (world) => {
    const request = await arrange(world);
    return async () => {
      const askedBefore = stub.bodies.length;
      const answer = await request();
      check(world, askedBefore);
      return answer;
    };
  };

const modelGiven =
  (text: string) =>
  (_world: World, askedBefore: number): void =>
    expect(stub.bodies.slice(askedBefore).join('\n')).toContain(text);

const sourceGivenTheQuery = (world: World): void => expect(world.app.executor.calls.find((call) => call.templateId === 'file-query')?.cypher).toContain(marked('file query'));

const askQuestion = sending(async () => {
  stub.script(CLASSIFY_ONE);
  return ask;
});

async function continueToken(world: World): Promise<string> {
  stub.script(CLASSIFY_HEAVY);
  const answer = askAnswerSchema.parse((await ok(world, post('/v1/ask', { sourceId: 'demo', question: HEAVY_QUESTION }))).json());
  if (!('answered' in answer) || answer.answered.continueToken === undefined) throw new Error('the question did not stop with a token');
  return answer.answered.continueToken;
}

const continued = (token: string): Sent => post('/v1/ask/continue', { sourceId: 'demo', intent: 'sharedGizmo', entities: { id: 'W-1' }, continueToken: token });

const summaryOf = (investigationId: string): Sent => post('/v1/summary', { investigationId, sourceId: 'demo', entities: [ANCHOR] }, newKey());

async function drafted(world: World, investigationId: string): Promise<string> {
  stub.script(SUMMARY);
  const answer = summaryResponseSchema.parse((await ok(world, summaryOf(investigationId))).json());
  if (answer.status !== 'ok') throw new Error(`the summary was not drafted: ${answer.status}`);
  return answer.summaryToken;
}

const notesUrl = (id: string): string => `/v1/investigations/${id}/draft/ai-notes`;
const copyOf = (id: string, summaryToken: string): Sent => post(notesUrl(id), { summaryToken, version: 1 });

const turnOf = (investigationId: string, over: Readonly<Record<string, unknown>> = {}, headers: Readonly<Record<string, string>> = {}): Sent =>
  post('/v1/assistant/turns', { sourceId: 'demo', investigationId, message: MESSAGE, viewElementKeys: [], ...over }, headers);

const shown = { viewElementKeys: [entityViewKey(ANCHOR)] };
const shownWithLink = { viewElementKeys: [entityViewKey(ANCHOR), JSON.stringify(['edge', 'demo', 'stored', 'LINKS', 'widget', 'gizmo', 'L-1'])] };
const cited = (cite: string): string => JSON.stringify({ sentences: [{ text: `Widget W-1 is listed ${MARKER}.`, cites: [cite] }] });

/** An investigation whose thread holds one answered turn. */
async function threaded(world: World): Promise<string> {
  const id = await openInvestigation(world);
  scriptTurn();
  await ok(world, turnOf(id));
  await settled(world.app);
  expect(await world.app.sql('SELECT id FROM assistant_turns')).toHaveLength(1);
  return id;
}

const threadUrl = (id: string): string => `/v1/assistant/investigations/${id}/thread`;

const screeningUrl = (id: string, screeningId: string): string => `/v1/investigations/${id}/screenings/${screeningId}`;

async function screened(world: World): Promise<string> {
  const id = await openInvestigation(world);
  stub.script(ROUTE_TO_W1, SCREEN, DONE, ANSWER_OF_THE_READ);
  const answer = assistantTurnAnswerSchema.parse((await ok(world, turnOf(id))).json());
  const screeningId = 'screenings' in answer ? answer.screenings?.[0]?.screeningId : undefined;
  if (screeningId === undefined) throw new Error(`the turn screened nothing: ${JSON.stringify(answer)}`);
  return screeningUrl(id, screeningId);
}

const runsUrl = (id: string): string => `/v1/agent/investigations/${id}/runs`;
const startOf = (id: string, sourceId = 'demo'): Sent => post(runsUrl(id), { sourceId, selection: [entityViewKey(ANCHOR)] }, newKey());
const startedRun = async (world: World, id: string): Promise<string> => agentRunStartResponseSchema.parse((await ok(world, startOf(id))).json()).runId;

const reaches = (world: World, id: string, runId: string, state: RegExp) =>
  vi.waitFor(async () => expect(agentRunStatusResponseSchema.parse((await ok(world, get(`${runsUrl(id)}/${runId}`))).json()).state).toMatch(state), { timeout: 20_000, interval: 50 });

const ENDED = /^(finished|found-nothing)$/u;

interface Run {
  readonly id: string;
  readonly url: string;
}

async function finished(world: World): Promise<Run> {
  const id = await openInvestigation(world);
  const runId = await startedRun(world, id);
  await reaches(world, id, runId, ENDED);
  return { id, url: `${runsUrl(id)}/${runId}` };
}

async function waiting(world: World): Promise<Run & { readonly runId: string }> {
  const id = await openInvestigation(world);
  const runId = await startedRun(world, id);
  await reaches(world, id, runId, /^waiting$/u);
  return { id, runId, url: `${runsUrl(id)}/${runId}` };
}

const listUrl = (id: string): string => `/v1/investigations/${id}/checked-list`;
const saveOf = async (world: World): Promise<Sent> => {
  const run = await finished(world);
  return post(`${listUrl(run.id)}s`, { runId: run.url.slice(run.url.lastIndexOf('/') + 1) });
};

/** A cancel of a run that waits, and what it answers when the end of the run, or the expiry of its record, cannot be stored. */
function cancelOfAWaitingRun(): Call {
  let left: { readonly world: World; readonly runId: string } | undefined;
  const run = (): { readonly world: World; readonly runId: string } => {
    if (left === undefined) throw new Error('no run was made to wait');
    return left;
  };
  return {
    ...running('of a run that waits', 200, [durable('agent.run.closed', 'partial'), durable('agent.run.expired')], [], async (world) => {
      const made = await waiting(world);
      left = { world, runId: made.runId };
      return {
        request: () => world.app.call(world.session, post(`${made.url}/cancel`, {})),
        ran: () => reaches(world, made.id, made.runId, /^cancelled$/u),
      };
    }),
    unrecorded: {
      // the run ends failed, and gives no result
      'agent.run.closed partial': (answer) => released(200, { runId: run().runId, outcome: 'already-ended', state: 'failed' })(answer),
      // the record stays, unmarked, for the next start, end or read of a run to try again
      'agent.run.expired success': async (answer) => {
        const { world, runId } = run();
        released(200, { runId, outcome: 'cancelled', state: 'cancelled' })(answer);
        const stored = await rows(world.app.database.ownerUrl, "SELECT expiry_logged, steps <> '[]'::jsonb AS kept FROM agent_runs WHERE id = $1", [runId]);
        expect(stored).toStrictEqual([{ expiry_logged: false, kept: true }]);
      },
    },
  };
}


/** A route of one run, called on a finished one, and the calls it refuses. */
const ofRun = (part: string, events: readonly Expected[], refused: string): { readonly success: readonly Call[]; readonly refusal: readonly Call[] } => ({
  success: [signed('of a finished run', 200, events, sending(async (world) => get(`${(await finished(world)).url}${part}`)))],
  refusal: [
    lost(404, [queued(refused, 'denied')], async (world) => get(`${(await finished(world)).url}${part}`)),
    signed('of a run that is not there', 404, [], sending(async (world) => get(`${runsUrl(await openInvestigation(world))}/${NO_ID}${part}`))),
    unsigned('GET', `${runsUrl(NO_ID)}/${NO_ID}${part}`),
    agentOff(async (world) => get(`${runsUrl(await openInvestigation(world))}/${NO_ID}${part}`)),
  ],
});

const AGENT_RUN = '/v1/agent/investigations/:id/runs/:runId';

/** What one element read by its reference writes: again within the same request or run, and with the index read on the first. */
const READ_AGAIN = [durable('entity.load'), durable('graph.read_refs'), durable('entity.degree_preview')];
const FIRST_READ = [durable('source.schema_indexes'), ...READ_AGAIN];

const SWITCH_URL = '/v1/admin/settings/features.ask';
const SWITCH_OFF = { value: false, expectedVersion: 1 };
const CONNECTION_TEST_URL = '/v1/admin/ai-data/connection-test';

const THREAD_RULE_URL = '/v1/admin/settings/retention.assistant_threads';

/** Chats are saved as kept and one is held for a closed investigation, so saving the rule that clears removes it. */
const clearingKeptChats: Arrange = async (world) => {
  const id = await threaded(world);
  const { app, session } = world;
  await app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [session.userId]);
  await app.sql("UPDATE investigations SET status = 'closed' WHERE id = $1", [id]);
  // a close made this way clears the chat, so what a close under the keeping rule would have left is put back
  await app.sql('INSERT INTO assistant_threads (id, investigation_id, user_id, created_at, last_turn_at) VALUES (gen_random_uuid(), $1, $2, now(), now())', [id, session.userId]);
  await app.sql('INSERT INTO assistant_kept_investigations (investigation_id) VALUES ($1)', [id]);
  await app.sql(`INSERT INTO settings (key, version, value, updated_by, updated_at) VALUES ('retention.assistant_threads', 2, '"keep"'::jsonb, $1, now())`, [session.userId]);
  return () => app.call(session, { method: 'PUT', url: THREAD_RULE_URL, payload: { value: 'clear', expectedVersion: 2 } });
};

const changingASwitch =
  (administrator: boolean): Arrange =>
  async ({ app, session }) => {
    if (administrator) await app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [session.userId]);
    return () => app.call(session, { method: 'PUT', url: SWITCH_URL, payload: SWITCH_OFF });
  };

const LIMITS_URL = '/v1/admin/policies/limits';
const FEWER_HOPS = { sourceId: 'demo', limits: { maxHops: 2 }, expectedVersion: 0 };

const savingALimit =
  (administrator: boolean): Arrange =>
  async ({ app, session }) => {
    if (administrator) await app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [session.userId]);
    return () => app.call(session, { method: 'PUT', url: LIMITS_URL, payload: FEWER_HOPS });
  };

const testingTheModels =
  (administrator: boolean): Arrange =>
  async ({ app, session }) => {
    if (administrator) await app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [session.userId]);
    return () => (stub.script('OK', 'OK'), app.call(session, { method: 'POST', url: CONNECTION_TEST_URL }));
  };

const CALLS: Calls = {
  'POST /v1/ask': {
    success: [signed('a question that is answered', 200, [durable('ask.classify'), ...FIRST_READ, durable('entity.load'), durable('ask.question')], reaching(askQuestion, modelGiven(QUESTION)), (answer) => expect(answer.json()).toMatchObject({ answered: { intent: 'widgetById', outcome: 'complete' } })),
      signed('a question that names a query of the folder', 200, [durable('ask.classify'), durable('ask.file_query'), durable('ask.question')], reaching(sending(async () => (stub.script(CLASSIFY_QUERY), post('/v1/ask', { sourceId: 'demo', question: QUESTION }))), sourceGivenTheQuery)),
    ],
    refusal: [
      lost(404, [queued('ask.question', 'denied')], async () => ask),
      unsigned('POST', '/v1/ask', { sourceId: 'demo', question: QUESTION }),
      off('ask off', async () => ask),
      signed('by a Viewer', 403, [queued('ai.route_refused', 'denied')], sending(async (world) => {
        await world.app.sql(`UPDATE users SET role = 'viewer' WHERE id = $1`, [world.session.userId]);
        return ask;
      })),
      needing('model down', { ...signed('with the model failing', 200, [durable('ask.classify', 'failed'), durable('ask.question', 'refused')], sending(async () => ask), (answer) => expect(answer.json()).toMatchObject({ refused: { cause: 'model-failed' } })), unrecorded: { 'ask.question refused': released(200, { refused: { cause: 'model-failed', sentence: 'The model could not process this question. Nothing was run.' }, reusable: true, sourceTag: TAG, allowanceTag: TAG }) } }),
    ],
  },
  'POST /v1/ask/continue': {
    success: [needing('heavy read', signed('a question that stopped', 200, [durable('source.schema_indexes'), durable('entity.shared_attribute_run'), durable('ask.continue')], sending(async (world) => continued(await continueToken(world))), (answer) => expect(answer.json()).toMatchObject({ answered: { intent: 'sharedGizmo' } })))],
    refusal: [
      { ...signed('with a token that was not issued', 400, [durable('ask.continue', 'refused')], sending(async () => continued(UNISSUED_TOKEN))), unrecorded: { 'ask.continue refused': released(400, CONTINUE_REFUSED) } },
      unsigned('POST', '/v1/ask/continue', { sourceId: 'demo', intent: 'sharedGizmo', entities: { id: 'W-1' }, continueToken: 'not-a-token' }),
      off('ask off', async () => continued('not-a-token')),
    ],
  },
  'POST /v1/summary': {
    success: [
      signed(
        'of one element',
        200,
        [...FIRST_READ, durable('ai.case-summary'), queued('ai.case-summary.closed')],
        sending(async (world) => {
          const id = await openInvestigation(world);
          stub.script(MARKED_SUMMARY);
          return summaryOf(id);
        }),
        (answer) => {
          expect(summaryResponseSchema.parse(answer.json()).status).toBe('ok');
          expect(answer.body).toContain(`listed ${MARKER}`);
        },
      ),
      signed(
        'repeated under its key',
        200,
        [durable('request.replay')],
        sending(async (world) => {
          const request = summaryOf(await openInvestigation(world));
          stub.script(SUMMARY);
          await ok(world, request);
          return request;
        }),
      ),
    ],
    refusal: [
      lost(404, [queued('ai.case-summary.read', 'denied'), queued('ai.case-summary.closed', 'failed')], async (world) => summaryOf(await openInvestigation(world))),
      unsigned('POST', '/v1/summary', { investigationId: NO_ID, sourceId: 'demo', entities: [ANCHOR] }),
      off('summary off', async (world) => summaryOf(await openInvestigation(world))),
      needing(
        'model down',
        signed('with the model failing', 200, [...FIRST_READ, durable('ai.case-summary', 'failed'), queued('ai.case-summary.closed', 'failed')], sending(async (world) => summaryOf(await openInvestigation(world))), (answer) => expect(summaryResponseSchema.parse(answer.json()).status).toBe('failed')),
      ),
    ],
  },
  'POST /v1/assistant/turns': {
    success: [
      signed(
        'a whole turn with each of its rows and no other',
        200,
        [durable('assistant.route'), durable('assistant.agent'), ...FIRST_READ, durable('entity.load'), durable('assistant.ask'), durable('assistant.turn.step'), durable('assistant.agent'), durable('assistant.turn.closed')],
        reaching(
          sending(async (world) => {
            const id = await openInvestigation(world);
            scriptTurn();
            return turnOf(id);
          }),
          modelGiven(MESSAGE),
        ),
        (answer) => {
          expect(answer.json()).toMatchObject({ status: 'answered', route: 'ask' });
          expect(answer.body).toContain(`listed ${MARKER}`);
        },
      ),
      {
        ...signed(
        'a streamed turn that follows another',
        200,
        [durable('assistant.route'), durable('assistant.thread.context'), durable('assistant.agent'), durable('assistant.turn.part'), ...FIRST_READ, ...READ_AGAIN, durable('entity.load'), durable('assistant.ask'), durable('assistant.turn.step'), durable('assistant.turn.part'), durable('assistant.agent'), durable('assistant.turn.closed')],
        sending(async (world) => {
          const id = await threaded(world);
          scriptTurn();
          return turnOf(id, {}, { accept: 'application/x-ndjson' });
        }),
      ),
        unrecorded: { 'assistant.thread.context success': cutStream, 'assistant.turn.part success': cutStream },
      },
      signed(
        'a turn about the view with a summary attached',
        200,
        [durable('assistant.route'), ...FIRST_READ, durable('assistant.view'), durable('assistant.turn.closed')],
        sending(async (world) => {
          const id = await openInvestigation(world);
          const summaryToken = await drafted(world, id);
          stub.script('{"route":"view"}', cited('n1'));
          return turnOf(id, { ...shown, summaryToken });
        }),
      ),
      needing('shown link', signed('a turn whose verdict is refused', 200, [durable('assistant.route'), ...FIRST_READ, durable('edge.load'), durable('assistant.overview'), durable('assistant.turn.closed', 'refused')], turnScripted(shownWithLink, '{"route":"refuse","cause":"verdict"}', cited('e1')))),
      signed('a turn that summarizes the view', 200, [durable('assistant.route'), durable('assistant.agent'), ...FIRST_READ, durable('entity.load'), durable('assistant.ask'), durable('assistant.turn.step'), durable('assistant.agent'), ...READ_AGAIN, durable('ai.case-summary'), queued('ai.case-summary.closed'), durable('assistant.turn.step'), durable('assistant.agent'), durable('assistant.turn.closed')], turnScripted(shown, ROUTE_TO_W1, '{"tool":"ai-summary","values":{}}', MARKED_SUMMARY, DONE, ANSWER_OF_THE_READ)),
      signed('a turn that runs a query of the folder', 200, [durable('assistant.route'), durable('assistant.agent'), durable('ask.file_query'), durable('assistant.ask'), durable('assistant.turn.step'), durable('assistant.agent'), durable('assistant.turn.closed')], turnScripted({}, '{"route":"ask","intent":"widgetsByQuery","entities":{"id":"W-1"}}', DONE, ANSWER_OF_THE_READ)),
      needing('heavy read', signed('a turn that stops at a heavy read', 200, [durable('assistant.route'), durable('assistant.agent'), ...FIRST_READ, durable('entity.shared_attribute_count'), durable('assistant.ask', 'partial'), durable('assistant.turn.step', 'partial'), queued('assistant.confirmation'), durable('assistant.turn.closed')], turnScripted({ message: HEAVY_QUESTION }, ROUTE_HEAVY, DONE, ANSWER_OF_THE_READ))),
      needing(
        'heavy read',
        signed(
          'a confirmed step',
          200,
          [queued('assistant.confirmation'), durable('source.schema_indexes'), durable('entity.shared_attribute_run'), durable('assistant.ask'), durable('assistant.turn.step'), durable('assistant.agent'), durable('assistant.turn.closed')],
          sending(async (world) => {
            const id = await openInvestigation(world);
            stub.script(ROUTE_HEAVY, DONE, ANSWER_OF_THE_READ);
            const waits = assistantTurnAnswerSchema.parse((await ok(world, turnOf(id, { message: HEAVY_QUESTION }))).json());
            if (waits.status !== 'confirmation') throw new Error(`the turn did not wait: ${JSON.stringify(waits)}`);
            stub.script(DONE, ANSWER_OF_THE_READ);
            return turnOf(id, { message: HEAVY_QUESTION, confirmation: { pendingId: waits.pendingId, plan: waits.plan, decision: 'confirm' } });
          }),
        ),
      ),
    ],
    refusal: [
      lost(404, [queued('assistant.turn.closed', 'denied')], async (world) => turnOf(await openInvestigation(world))),
      unsigned('POST', '/v1/assistant/turns', { sourceId: 'demo', investigationId: NO_ID, message: MESSAGE, viewElementKeys: [] }),
      off('assistant off', async (world) => turnOf(await openInvestigation(world))),
      needing('model down', signed('with the model failing', 200, [durable('assistant.route', 'failed'), durable('assistant.turn.closed', 'failed')], sending(async (world) => turnOf(await openInvestigation(world))))),
    ],
  },
  'GET /v1/assistant/investigations/:id/thread': {
    success: [signed('of a thread with one turn', 200, [durable('assistant.thread.read')], sending(async (world) => get(threadUrl(await threaded(world)))))],
    refusal: [
      lost(404, [queued('assistant.thread.read', 'denied')], async (world) => get(threadUrl(await threaded(world)))),
      unsigned('GET', threadUrl(NO_ID)), off('assistant off', async (world) => get(threadUrl(await openInvestigation(world))))],
  },
  'GET /v1/assistant/threads': {
    success: [signed('with one chat', 200, [durable('assistant.thread.listed')], sending(async (world) => (await threaded(world), get('/v1/assistant/threads'))))],
    refusal: [unsigned('GET', '/v1/assistant/threads'), off('assistant off', async () => get('/v1/assistant/threads'))],
  },
  'POST /v1/assistant/threads/lookup': {
    success: [
      signed(
        'of an investigation with a chat',
        200,
        [],
        sending(async (world) => post('/v1/assistant/threads/lookup', { investigationIds: [await threaded(world)] })),
        (answer) => expect(answer.json()).toMatchObject({ withChat: [expect.any(String)] }),
      ),
    ],
    refusal: [unsigned('POST', '/v1/assistant/threads/lookup', { investigationIds: [NO_ID] }), off('assistant off', async () => post('/v1/assistant/threads/lookup', { investigationIds: [NO_ID] }))],
  },
  'POST /v1/assistant/investigations/:id/thread/clear': {
    success: [signed('of a thread with one turn', 200, [queued('assistant.thread.cleared')], sending(async (world) => post(`${threadUrl(await threaded(world))}/clear`, {})), (answer) => expect(answer.json()).toEqual({ cleared: true }))],
    refusal: [
      lost(404, [queued('assistant.thread.cleared', 'denied')], async (world) => post(`${threadUrl(await threaded(world))}/clear`, {})),
      unsigned('POST', `${threadUrl(NO_ID)}/clear`, {}), off('assistant off', async (world) => post(`${threadUrl(await openInvestigation(world))}/clear`, {}))],
  },
  'GET /v1/investigations/:id/screenings/:screeningId': {
    success: [needing('screened source', signed('of a screening a turn ran', 200, [...FIRST_READ, durable('screening.read')], sending(async (world) => get(await screened(world)))))],
    refusal: [
      needing('screened source', lost(404, [queued('screening.read', 'denied')], async (world) => get(await screened(world)))),
      signed('of a screening that is not there', 404, [], sending(async (world) => get(screeningUrl(await openInvestigation(world), NO_ID)))),
      unsigned('GET', screeningUrl(NO_ID, NO_ID)),
      off('assistant off', async (world) => get(screeningUrl(await openInvestigation(world), NO_ID))),
    ],
  },
  'GET /v1/investigations/:id/draft/ai-notes': {
    success: [
      signed('of a draft with no note', 200, [durable('ai.notes.read')], sending(async (world) => get(notesUrl(await openInvestigation(world))))),
      signed(
        'of a draft with a note',
        200,
        [...FIRST_READ, durable('ai.notes.read')],
        sending(async (world) => {
          const id = await openInvestigation(world);
          const answer = await ok(world, copyOf(id, await drafted(world, id)));
          expect(copyToNotesResponseSchema.parse(answer.json()).copied).toBe(1);
          return get(notesUrl(id));
        }),
        (answer) => expect(answer.json()).toMatchObject({ entries: [expect.anything()] }),
      ),
    ],
    refusal: [
      lost(404, [queued('investigation.open', 'denied')], async (world) => get(notesUrl(await openInvestigation(world)))),
      unsigned('GET', notesUrl(NO_ID)), off('summary off', async (world) => get(notesUrl(await openInvestigation(world))))],
  },
  'POST /v1/investigations/:id/draft/ai-notes': {
    success: [
      signed(
        'of a drafted summary',
        200,
        [durable('ai.case-summary.copy_attempted'), queued('ai.case-summary.copied')],
        sending(async (world) => {
          const id = await openInvestigation(world);
          return copyOf(id, await drafted(world, id));
        }),
        (answer) => expect(copyToNotesResponseSchema.parse(answer.json()).copied).toBe(1),
      ),
    ],
    refusal: [
      lost(403, [queued('ai.case-summary.copied', 'denied')], async (world) => {
        const id = await openInvestigation(world);
        return copyOf(id, await drafted(world, id));
      }),
      signed('with a token that was not issued', 403, [queued('ai.case-summary.copied', 'denied')], sending(async (world) => copyOf(await openInvestigation(world), 'not-a-token'))),
      unsigned('POST', notesUrl(NO_ID), { summaryToken: 'not-a-token', version: 1 }),
      off('summary off', async (world) => copyOf(await openInvestigation(world), 'not-a-token')),
    ],
  },
  'POST /v1/admin/ai-data/connection-test': {
    // the classification model of Ask, and the one the summary and the assistant share
    success: [signed('by an Administrator', 200, [durable('ai.connection.test_attempted'), durable('ai.connection.test_attempted'), durable('ai.connection.test'), durable('ai.connection.test')], testingTheModels(true))],
    refusal: [unsigned('POST', CONNECTION_TEST_URL), signed('without the Administrator role', 403, [DENIED], testingTheModels(false))],
  },
  'PUT /v1/admin/settings/:key': {
    success: [
      signed('by an Administrator', 200, [privileged('admin.settings.update')], changingASwitch(true)),
      signed('that clears the chats which were kept', 200, [privileged('admin.settings.update'), privileged('assistant.thread.removed')], clearingKeptChats),
    ],
    refusal: [unsigned('PUT', SWITCH_URL, SWITCH_OFF), signed('without the Administrator role', 403, [DENIED], changingASwitch(false))],
  },
  'PUT /v1/admin/policies/limits': {
    success: [signed('by an Administrator', 200, [privileged('admin.limits.update')], savingALimit(true))],
    refusal: [unsigned('PUT', LIMITS_URL, FEWER_HOPS), signed('without the Administrator role', 403, [DENIED], savingALimit(false))],
  },
  'GET /v1/agent/plan': {
    success: [signed('of a signed-in person', 200, [], sending(async () => get('/v1/agent/plan')))],
    refusal: [unsigned('GET', '/v1/agent/plan'), agentOff(async () => get('/v1/agent/plan'))],
  },
  'POST /v1/agent/investigations/:id/runs': {
    success: [
      running(
        'a whole run with each of its rows and no other',
        200,
        [durable('agent.run.started')],
        [...FIRST_READ, durable('assistant.turn.step'), durable('graph.expand'), durable('entity.load'), durable('assistant.turn.step'), ...READ_AGAIN, durable('assistant.turn.step'), ...READ_AGAIN, durable('assistant.turn.step'), durable('agent.run.closed')],
        async (world) => {
          const id = await openInvestigation(world);
          const start = startOf(id);
          return {
            request: () => world.app.call(world.session, start),
            ran: (answer) => reaches(world, id, agentRunStartResponseSchema.parse(answer.json()).runId, ENDED),
          };
        },
      ),
      signed('repeated under its key', 200, [durable('request.replay')], async (world) => {
        const id = await openInvestigation(world);
        const start = startOf(id);
        const first = await ok(world, start);
        await reaches(world, id, agentRunStartResponseSchema.parse(first.json()).runId, ENDED);
        return () => world.app.call(world.session, start);
      }),
      // a run that ends with no result has its record removed there and then
      needing(
        'heavy step',
        running(
          'a run stopped while it waits',
          200,
          [durable('agent.run.started')],
          [...FIRST_READ, durable('assistant.turn.step'), durable('graph.expand'), durable('entity.load'), durable('assistant.turn.step'), durable('agent.run.closed', 'partial'), durable('agent.run.expired')],
          async (world) => {
            const id = await openInvestigation(world);
            const start = startOf(id);
            return {
              request: () => world.app.call(world.session, start),
              ran: async (answer) => {
                const { runId } = agentRunStartResponseSchema.parse(answer.json());
                await reaches(world, id, runId, /^waiting$/u);
                await ok(world, post(`${runsUrl(id)}/${runId}/cancel`, {}));
                await reaches(world, id, runId, /^cancelled$/u);
              },
            };
          },
        ),
      ),
    ],
    refusal: [
      lost(503, [queued('agent.run.refused', 'denied')], async (world) => startOf(await openInvestigation(world))),
      unsigned('POST', runsUrl(NO_ID), { sourceId: 'demo', selection: [entityViewKey(ANCHOR)] }),
      signed(
        'in a closed investigation',
        409,
        [queued('agent.run.refused', 'refused')],
        sending(async (world) => {
          const id = await openInvestigation(world);
          await ok(world, post(`/v1/investigations/${id}/status`, { status: 'closed', expectedVersion: 1 }));
          return startOf(id);
        }),
      ),
      agentOff(async (world) => startOf(await openInvestigation(world))),
    ],
  },
  [`GET ${AGENT_RUN}`]: ofRun('', [], 'agent.run.status.read'),
  [`GET ${AGENT_RUN}/result`]: ofRun('/result', [...FIRST_READ, durable('agent.run.result.read')], 'agent.run.result.read'),
  [`GET ${AGENT_RUN}/checked-list`]: ofRun('/checked-list', [...FIRST_READ, durable('checked-list.read')], 'checked-list.read'),
  [`POST ${AGENT_RUN}/cancel`]: {
    success: [
      signed('of a finished run', 200, [], sending(async (world) => post(`${(await finished(world)).url}/cancel`, {})), (answer) => expect(answer.json()).toMatchObject({ outcome: 'already-ended' })),
      needing('heavy step', cancelOfAWaitingRun()),
    ],
    refusal: [
      lost(404, [queued('agent.run.cancel', 'denied')], async (world) => post(`${(await finished(world)).url}/cancel`, {})),
      signed('of a run that is not there', 404, [], sending(async (world) => post(`${runsUrl(await openInvestigation(world))}/${NO_ID}/cancel`, {}))),
      unsigned('POST', `${runsUrl(NO_ID)}/${NO_ID}/cancel`, {}),
      agentOff(async (world) => post(`${runsUrl(await openInvestigation(world))}/${NO_ID}/cancel`, {})),
    ],
  },
  [`GET ${AGENT_RUN}/continuation`]: {
    success: [needing('heavy step', signed('of a run that waits', 200, [], sending(async (world) => get(`${(await waiting(world)).url}/continuation`))))],
    refusal: [
      needing('heavy step', lost(404, [queued('agent.run.continuation.read', 'denied')], async (world) => get(`${(await waiting(world)).url}/continuation`))),
      signed('of a run that is not there', 404, [], sending(async (world) => get(`${runsUrl(await openInvestigation(world))}/${NO_ID}/continuation`))),
      unsigned('GET', `${runsUrl(NO_ID)}/${NO_ID}/continuation`),
      agentOff(async (world) => get(`${runsUrl(await openInvestigation(world))}/${NO_ID}/continuation`)),
    ],
  },
  [`POST ${AGENT_RUN}/continuation`]: {
    success: [
      needing(
        'heavy step',
        running('a decline', 202, [durable('agent.run.decision')], [...READ_AGAIN, durable('assistant.turn.step'), ...READ_AGAIN, durable('assistant.turn.step'), durable('agent.run.closed')], async (world) => {
          const run = await waiting(world);
          const { waitId } = agentRunContinuationResponseSchema.parse((await ok(world, get(`${run.url}/continuation`))).json());
          return {
            request: () => world.app.call(world.session, post(`${run.url}/continuation`, { waitId, decision: 'decline' })),
            ran: () => reaches(world, run.id, run.runId, ENDED),
          };
        }),
      ),
    ],
    refusal: [
      needing(
        'heavy step',
        {
          ...lost(404, [durable('agent.run.decision-refused', 'denied')], async (world) => post(`${(await waiting(world)).url}/continuation`, { waitId: NO_ID, decision: 'decline' })),
          // the run that waited ends with the access, and its record goes
          later: [durable('agent.run.closed', 'partial'), durable('agent.run.expired')],
        },
      ),
      needing(
        'heavy step',
        signed('of another wait', 409, [durable('agent.run.decision-refused', 'refused')], sending(async (world) => post(`${(await waiting(world)).url}/continuation`, { waitId: NO_ID, decision: 'decline' }))),
      ),
      unsigned('POST', `${runsUrl(NO_ID)}/${NO_ID}/continuation`, { waitId: NO_ID, decision: 'decline' }),
      agentOff(async (world) => post(`${runsUrl(await openInvestigation(world))}/${NO_ID}/continuation`, { waitId: NO_ID, decision: 'decline' })),
    ],
  },
  'POST /v1/investigations/:id/checked-lists': {
    success: [signed('of a finished run', 201, [...FIRST_READ, privileged('checked-list.save')], sending(saveOf))],
    refusal: [
      lost(404, [queued('checked-list.save.refused', 'denied')], saveOf),
      signed(
        'of a list that is already saved',
        409,
        [...FIRST_READ, queued('checked-list.save.refused', 'refused')],
        sending(async (world) => {
          const save = await saveOf(world);
          await ok(world, save);
          return save;
        }),
      ),
      unsigned('POST', `${listUrl(NO_ID)}s`, { runId: NO_ID }),
      agentOff(async (world) => post(`${listUrl(await openInvestigation(world))}s`, { runId: NO_ID })),
    ],
  },
  'GET /v1/investigations/:id/checked-list': {
    success: [
      signed(
        'of a saved list',
        200,
        [...FIRST_READ, durable('checked-list.read')],
        sending(async (world) => {
          const save = await saveOf(world);
          await ok(world, save);
          return get(save.url.slice(0, -1));
        }),
      ),
    ],
    refusal: [
      lost(404, [queued('checked-list.read', 'denied')], async (world) => {
        const save = await saveOf(world);
        await ok(world, save);
        return get(save.url.slice(0, -1));
      }),
      signed('of an investigation with no list', 404, [], sending(async (world) => get(listUrl(await openInvestigation(world))))),
      unsigned('GET', listUrl(NO_ID)),
      agentOff(async (world) => get(listUrl(await openInvestigation(world)))),
    ],
  },
};

describe('the AI routes', () => {
  it('have a call for each row, which expects what the table says', () => {
    const unreached = { ...HIDDEN_ONLY, 'POST /v1/assistant/turns': PROVED_BY_A_UNIT_TEST['POST /v1/assistant/turns'].events };
    expect(eventProblems(ROUTE_GROUPS.ai.rows, CALLS, ROUTE_RULES, unreached)).toEqual([]);
  });

  it('expect, refusals included, only what the events table says, and are refused at each row', () => {
    expect(documentProblems(ROUTE_GROUPS.ai.rows, CALLS, GUIDE, ROUTE_RULES)).toEqual([]);
  });

  it.each(callsOf(ROUTE_GROUPS.ai.rows, CALLS))('$row adds the rows expected: $what', async ({ row: route, call }) => {
    const app = await install('user_based', setupOf(NEEDS.get(call)));
    await proveCall(app, call);
  });

  it.each(waitedOn(ROUTE_GROUPS.ai.rows, CALLS))('$row ($what) does not answer before $written is stored', async ({ call, written }) => {
    await proveWaits(await install('user_based', setupOf(NEEDS.get(call))), call, written);
  });
});

const HIDDEN = whereHidden(ROUTE_GROUPS.ai.rows, CALLS);

/** The installation of the rows that write more where a type is hidden: their successful calls need nothing of their own. */
const hiddenInstall = () => {
  const usual = setupOf(undefined);
  return install('user_based', { ...usual, declares: { ...usual.declares, ...WHERE_A_TYPE_IS_HIDDEN } });
};

describe('the AI routes where a type is hidden', () => {
  it.each(callsOf(ROUTE_GROUPS.ai.rows, HIDDEN))('$row also writes what is read again for the person: $what', async ({ call }) => {
    await proveCall(await hiddenInstall(), call);
  });

  it.each(waitedOnWhereHidden(ROUTE_GROUPS.ai.rows, HIDDEN))('$row ($what) does not answer before $written is stored', async ({ call, written }) => {
    await proveWaits(await hiddenInstall(), call, written);
  });
});
