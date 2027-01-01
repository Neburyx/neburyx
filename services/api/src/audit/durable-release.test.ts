import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { AGENT_RUN_ENDED_STATES, agentRunStartResponseSchema, agentRunStatusResponseSchema, edgeRefSegmentOf, entityViewKey, openInvestigationResponseSchema, savedPatternSchema, searchResultSchema, type AuditSink } from '@neburyx/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registeredRoutesOf } from '../app.js';
import { communitySeams } from '../seams/community-seams.js';
import { DELIVERY_ACTIONS, MODEL_CALL_ACTIONS, selectiveWriter, startDeliveryRig, type DeliveryRig, type SelectiveWriter } from '../testing/ai-delivery-rig.js';
import { PATHS, type Harness, type Response } from '../testing/ai-delivery-paths.js';
import { removeAskFolders } from '../testing/ask-folder.js';
import { exportWebRoot } from '../testing/export-rig.js';
import { FUZZ_SOURCE, respond, startFuzzRig, type FuzzRig } from '../testing/fuzz-rig.js';
import { ROUTE_RULES } from './route-rules.js';

afterAll(() => {
  rmSync(exportWebRoot, { recursive: true, force: true });
  removeAskFolders();
});

/** The routes whose answer is given only after an event of the durable writer is stored, a `HEAD` among them where the application registers one. */
function durableReleases(headRoutes: readonly string[]): string[] {
  const rows = Object.entries(ROUTE_RULES).flatMap(([route, rule]) => (rule.releases === 'source' && 'events' in rule && rule.events.some((event) => event.path === 'durable') ? [route] : []));
  return [...rows, ...headRoutes.filter((head) => rows.includes(head.replace(/^HEAD /, 'GET ')))];
}

const withoutCase = (routes: readonly string[], cases: readonly string[]): string[] => routes.filter((route) => !cases.includes(route));

const refusedWhole = (answer: { readonly statusCode: number; readonly body: string }): void => {
  expect(answer.statusCode, answer.body.slice(0, 300)).toBe(503);
  if (answer.body === '') return;
  const body = JSON.parse(answer.body) as { readonly error: { readonly code: string } };
  expect(Object.keys(body)).toEqual(['error']);
  expect(body.error.code).toBe('AUDIT_UNAVAILABLE');
};

const AGENT_RUNS = '/v1/agent/investigations/:id/runs';
const ENDED: readonly string[] = AGENT_RUN_ENDED_STATES;

/* The reads of the graph and the saved patterns, over the real application and gate with a scripted source. */

const entity = { sourceId: FUZZ_SOURCE, entityType: 'widget', stableId: 'W-1' };
const stored = { sourceId: FUZZ_SOURCE, type: 'MADE_FROM', from: 'widget', to: 'gadget', stableId: 'L-1' };
const ref = { entityType: 'widget', stableId: 'W-1' };
const oneHop = { anchorType: 'widget', steps: [{ relationshipTypes: ['MADE_FROM'], direction: 'out', arrivesAt: 'gadget' }] };

let down = false;
const toggled: AuditSink = { record: () => (down ? Promise.reject(new Error('the audit store is down')) : Promise.resolve()) };
let fuzz: FuzzRig;
let moreCursor = '';
let edge = '';
let savedPattern = '';
let opened = '';

beforeAll(async () => {
  fuzz = await startFuzzRig({ respond, seams: { policy: communitySeams().policy, readAudit: toggled } });
  edge = edgeRefSegmentOf(stored);
  const found = searchResultSchema.parse((await fuzz.post('/v1/search/entities', { sourceId: FUZZ_SOURCE, text: 'needle' })).json());
  moreCursor = found.exactNextCursor ?? '';
  savedPattern = savedPatternSchema.parse((await fuzz.post('/v1/patterns', { sourceId: FUZZ_SOURCE, kind: 'definition', name: 'Ring', definition: oneHop })).json()).id;
  opened = openInvestigationResponseSchema.parse((await fuzz.post('/v1/investigations', { sourceId: FUZZ_SOURCE, entity })).json()).investigation.id;
}, 60_000);

afterAll(async () => {
  await fuzz.app.close();
});

const get = (url: string) => () => fuzz.app.inject({ method: 'GET', url });
const post = (url: string, payload: () => unknown) => () => fuzz.post(url, payload());

const GRAPH: Readonly<Record<string, () => Promise<{ readonly statusCode: number; readonly body: string }>>> = {
  'GET /v1/entities/:sourceId/:entityType/:stableId': get(`/v1/entities/${FUZZ_SOURCE}/widget/W-1`),
  'POST /v1/entities/lookup': post('/v1/entities/lookup', () => ({ sourceId: FUZZ_SOURCE, ref })),
  'GET /v1/edges/:ref': () => get(`/v1/edges/${edge}`)(),
  'POST /v1/search/entities': post('/v1/search/entities', () => ({ sourceId: FUZZ_SOURCE, text: 'needle' })),
  'POST /v1/search/entities/more': post('/v1/search/entities/more', () => ({ sourceId: FUZZ_SOURCE, text: 'needle', group: 'exact', cursor: moreCursor })),
  'POST /v1/graph/expand': post('/v1/graph/expand', () => ({ sourceId: FUZZ_SOURCE, ref, neighborTypes: ['gadget'], direction: 'out' })),
  'POST /v1/graph/preview-expansion': post('/v1/graph/preview-expansion', () => ({ sourceId: FUZZ_SOURCE, ref })),
  'POST /v1/graph/derived-neighbors': post('/v1/graph/derived-neighbors', () => ({ sourceId: FUZZ_SOURCE, ref })),
  'POST /v1/graph/coverage': post('/v1/graph/coverage', () => ({ sourceId: FUZZ_SOURCE, entities: [{ ref: entity, loadedRelationships: 0, loadedQuality: 'exact' }] })),
  'POST /v1/graph/paths': post('/v1/graph/paths', () => ({ sourceId: FUZZ_SOURCE, from: ref, to: { entityType: 'gadget', stableId: 'GD-P' }, relTypes: ['MADE_FROM'], maxHops: 2, limit: 5 })),
  'POST /v1/graph/read-refs': post('/v1/graph/read-refs', () => ({ sourceId: FUZZ_SOURCE, entities: [entity], edges: [stored] })),
  'POST /v1/templates/:id/run': post('/v1/templates/linked-widgets/run', () => ({ sourceId: FUZZ_SOURCE, params: { ref, maxHops: 2, direction: 'both' } })),
  'POST /v1/patterns/run': post('/v1/patterns/run', () => ({ sourceId: FUZZ_SOURCE, definition: oneHop, anchor: ref })),
  'POST /v1/patterns/:id/run': () => fuzz.post(`/v1/patterns/${savedPattern}/run`, { anchor: ref }),
  'POST /v1/investigations': post('/v1/investigations', () => ({ sourceId: FUZZ_SOURCE, entity })),
  'GET /v1/investigations/:id': () => get(`/v1/investigations/${opened}`)(),
  'GET /v1/patterns': get(`/v1/patterns?sourceId=${FUZZ_SOURCE}`),
  'HEAD /v1/patterns': () => fuzz.app.inject({ method: 'HEAD', url: `/v1/patterns?sourceId=${FUZZ_SOURCE}` }),
};

/* The answers of the AI features, over the real extension mounted on the real application. */

/** The route of each delivery path of the AI features, by the name of the path. */
const PATH_ROUTES: Readonly<Record<string, string>> = {
  'GET /v1/assistant/investigations/:id/thread': '1 thread history',
  'GET /v1/assistant/threads': '2 thread list',
  'POST /v1/assistant/turns': '5 assistant turn, JSON',
  'POST /v1/ask': '8 ask',
  'POST /v1/ask/continue': '8 ask continue',
  'GET /v1/investigations/:id/draft/ai-notes': '9 AI notes read',
  'POST /v1/investigations/:id/draft/ai-notes': '10 AI notes copy',
};

async function delivered(run: (rig: DeliveryRig, writer: SelectiveWriter) => Promise<Response>, options: Parameters<typeof startDeliveryRig>[1] = {}): Promise<void> {
  const writer = selectiveWriter();
  const rig = await startDeliveryRig(writer, options);
  try {
    const answer = await run(rig, writer);
    refusedWhole(answer);
    expect(writer.refused.length).toBeGreaterThan(0);
  } finally {
    await rig.stop();
  }
}

async function onPath(route: string): Promise<void> {
  const path = PATHS.find((candidate) => candidate.name === PATH_ROUTES[route]);
  if (path === undefined) throw new Error(`no delivery path for ${route}`);
  await delivered(async (rig, writer) => {
    const call = await path.prepare({ rig, writer } satisfies Harness);
    writer.rejectOnly(DELIVERY_ACTIONS);
    return call();
  });
}

/** An agent run that ended with a saved checked list, made while the writer is healthy. */
async function endedRun(rig: DeliveryRig): Promise<string> {
  const runs = `/v1/agent/investigations/${rig.investigationId}/runs`;
  const started = await rig.post(runs, { sourceId: 'demo', selection: [entityViewKey({ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' })] }, { 'idempotency-key': randomUUID() });
  const { runId } = agentRunStartResponseSchema.parse(started.json());
  await expect.poll(async () => ENDED.includes(agentRunStatusResponseSchema.parse((await rig.get(`${runs}/${runId}`)).json()).state), { timeout: 5_000 }).toBe(true);
  expect((await rig.post(`/v1/investigations/${rig.investigationId}/checked-lists`, { runId })).statusCode).toBe(201);
  return runId;
}

const agentRead = (action: string, url: (rig: DeliveryRig, runId: string) => string) => () =>
  delivered(
    async (rig, writer) => {
      const runId = await endedRun(rig);
      writer.rejectOnly([action]);
      return rig.get(url(rig, runId));
    },
    { agent: true },
  );

const AI: Readonly<Record<string, () => Promise<void>>> = {
  ...Object.fromEntries(Object.keys(PATH_ROUTES).map((route) => [route, () => onPath(route)])),
  'POST /v1/summary': () =>
    delivered(async (rig, writer) => {
      rig.stub.script('{"sentences":[{"text":"Two widgets are listed.","cites":["n1","n2"]}]}');
      writer.rejectOnly(MODEL_CALL_ACTIONS);
      return rig.summary();
    }),
  [`POST ${AGENT_RUNS}`]: () =>
    delivered(
      async (rig, writer) => {
        writer.rejectOnly(['agent.run.started']);
        return rig.post(`/v1/agent/investigations/${rig.investigationId}/runs`, { sourceId: 'demo', selection: [entityViewKey({ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' })] }, { 'idempotency-key': randomUUID() });
      },
      { agent: true },
    ),
  [`GET ${AGENT_RUNS}/:runId/result`]: agentRead('agent.run.result.read', (rig, runId) => `/v1/agent/investigations/${rig.investigationId}/runs/${runId}/result`),
  [`GET ${AGENT_RUNS}/:runId/checked-list`]: agentRead('checked-list.read', (rig, runId) => `/v1/agent/investigations/${rig.investigationId}/runs/${runId}/checked-list`),
  'GET /v1/investigations/:id/checked-list': agentRead('checked-list.read', (rig) => `/v1/investigations/${rig.investigationId}/checked-list`),
};

/* The routes that need a rig of their own, each proved where that rig is: the test that refuses its answer when the writer does. */

const ELSEWHERE: Readonly<Record<string, { readonly file: string; readonly title: string }>> = {
  'GET /v1/admin/sources': { file: '../registry/admin-sources.test.ts', title: 'withholds every source and detail with %s' },
  'GET /v1/admin/overview': { file: '../overview/admin-overview.test.ts', title: 'releases no number when the event cannot be written' },
  'GET /v1/admin/teams': { file: '../directory/teams.test.ts', title: 'releases no team when the event cannot be written' },
  'GET /v1/admin/teams/:id/members': { file: '../directory/teams.test.ts', title: 'releases no member when the event cannot be written' },
  'GET /v1/admin/users': { file: '../directory/user-directory.test.ts', title: 'releases no account when the event cannot be written' },
  'GET /v1/admin/invites': { file: '../directory/invites.test.ts', title: 'releases no invite when the event cannot be written' },
  'GET /v1/admin/policies/limits': { file: '../registry/admin-limits.test.ts', title: 'holds no limit when its event cannot be stored' },
  'PUT /v1/admin/policies/limits': { file: '../registry/admin-limits.test.ts', title: 'keeps nothing when the event cannot be stored' },
  'GET /v1/admin/users/:id/grants': { file: '../directory/person-grants.test.ts', title: 'releases no grant when the event cannot be written' },
  'POST /v1/sources/:id/test': { file: '../source-test/route.test.ts', title: 'answers AUDIT_UNAVAILABLE, with no report and no stored check, when the event of a read of the test cannot be stored' },
  'POST /v1/investigations/:id/restore': { file: '../investigations/hidden-types-reopen.test.ts', title: 'restores no deleted investigation when the event of its read cannot be stored' },
  'POST /v1/investigations/:id/views/:viewId/restore': { file: '../investigations/hidden-types-reopen.test.ts', title: 'sends nothing and writes nothing when a read cannot be recorded' },
  'GET /v1/investigations': { file: '../investigations/oversight-list.test.ts', title: 'answers no row and no count when the event cannot be stored' },
  'HEAD /v1/investigations': { file: '../investigations/oversight-list.test.ts', title: 'asks for the event of a HEAD too, and says nothing of it when the event cannot be stored' },
  'GET /v1/investigations/:id/oversight': { file: '../investigations/oversight-open.test.ts', title: 'answers nothing of the investigation when the open cannot be recorded' },
  'GET /v1/source-links/:ref': { file: '../source-links/source-link-route.test.ts', title: 'refuses with AUDIT_UNAVAILABLE, and sends no Location header, when the success event cannot be stored' },
  'GET /v1/exports/:id/download': { file: '../exports/export-download.test.ts', title: 'hands nothing out and keeps the file when the %s event cannot be stored' },
  'POST /v1/investigations/:id/exports': { file: '../exports/export-durable.test.ts', title: 'is refused whole with AUDIT_UNAVAILABLE when the store refuses the event of the %s export read: no row, no file, and no event of the export' },
  'POST /v1/investigations/:id/evidence-packs': { file: '../evidence/capture-route.test.ts', title: 'answers AUDIT_UNAVAILABLE and keeps no pack when the audit event cannot be written, or when there is no writer' },
  'GET /v1/evidence-packs/:id': { file: '../evidence/pack-read-route.test.ts', title: 'answers AUDIT_UNAVAILABLE and sends no summary when the event cannot be stored, or there is no writer' },
  'GET /v1/evidence-packs/:id/download': { file: '../evidence/pack-read-route.test.ts', title: 'answers AUDIT_UNAVAILABLE and sends no summary when the event cannot be stored, or there is no writer' },
  'GET /v1/investigations/:id/screenings/:screeningId': { file: '../../../../ee/ask/src/assistant/screening-route.test.ts', title: 'refuses a screening with no element to read again, returning nothing, when the event cannot be stored' },
  'POST /v1/lookup/prepare': { file: '../lookup/prepare.test.ts', title: 'refuses with AUDIT_UNAVAILABLE, with no payload and no approval, when the event of the subject’s read cannot be stored' },
  'POST /v1/lookup/send': { file: '../lookup/send.test.ts', title: 'sends nothing, and says so, when the first record cannot be stored' },
};

/** A line that opens a test which runs, by name; a comment, a group name and a skipped test open none. */
const OPENS_A_RUNNING_TEST = /^\s*(it|test)(\.each\(.*\))?\(/;
/** The last line of a table written over several lines, which the title follows: whether it runs is said by the line that opened the table, at the same indentation. */
const CLOSES_A_TABLE = /^(\s*)\]( as const)?\)\(/;
const MAY_NOT_RUN = /^\s*(describe\.(skip|skipIf|runIf|todo)\b|(describe|it|test)\.only\b)/m;

function opensRunning(lines: readonly string[], index: number): boolean {
  const line = lines[index] ?? '';
  const closed = CLOSES_A_TABLE.exec(line);
  if (closed === null) return OPENS_A_RUNNING_TEST.test(line);
  const indentation = closed[1] ?? '';
  const opener = lines.slice(0, index).findLast((above) => above.startsWith(indentation) && /^\S/.test(above.slice(indentation.length)));
  return opener !== undefined && /^(it|test)\.each\(/.test(opener.slice(indentation.length));
}

const declaresRunning = (source: string, title: string): boolean => !MAY_NOT_RUN.test(source) && source.split('\n').some((line, index, lines) => line.includes(`'${title}'`) && opensRunning(lines, index));

describe('a durable writer that rejects', () => {
  it.each(Object.entries(GRAPH))('refuses %s with AUDIT_UNAVAILABLE and nothing of the source', async (_route, call) => {
    down = true;
    try {
      refusedWhole(await call());
    } finally {
      down = false;
    }
  });

  it.each(Object.entries(AI))('refuses %s with AUDIT_UNAVAILABLE and nothing of the source', async (_route, run) => {
    await run();
  });

  it.each(Object.entries(ELSEWHERE))('%s is proved by a test that is declared where this says', (_route, { file, title }) => {
    expect(declaresRunning(readFileSync(new URL(file, import.meta.url), 'utf8'), title)).toBe(true);
  });

  it('takes a title for proof only on the line that opens a test which runs', () => {
    const table = (opener: string): string => `  ${opener}([\n    ['json', 1],\n  ] as const)('a', () => {`;
    expect(["it('a', () => {", "  test.each(rows)('a', () => {", table('it.each'), table('test.each')].map((source) => declaresRunning(source, 'a'))).toEqual([true, true, true, true]);
    expect([table('it.skip.each'), table('it.todo.each'), table('describe.each'), "] as const)('a', () => {"].map((source) => declaresRunning(source, 'a'))).toEqual([false, false, false, false]);
    expect(["// it('a')", "describe('a', () => {", "it.skip('a', () => {", "it.todo('a');", "const title = 'a';", "describe.skip('g', () => {\n  it('a', () => {"].map((line) => declaresRunning(line, 'a'))).toEqual([false, false, false, false, false, false]);
  });

  it('has a case for every route whose answer waits for a durable event, a HEAD included, and fails for one without', () => {
    const heads = registeredRoutesOf(fuzz.app)
      .filter((route) => route.method === 'HEAD')
      .map((route) => `${route.method} ${route.url}`);
    const cases = [...Object.keys(GRAPH), ...Object.keys(AI), ...Object.keys(ELSEWHERE)];
    expect(durableReleases(heads)).toContain('HEAD /v1/patterns');
    expect(withoutCase(durableReleases(heads), cases)).toEqual([]);
    expect(withoutCase([...durableReleases(heads), 'GET /v1/new-read'], cases)).toEqual(['GET /v1/new-read']);
  });
});
