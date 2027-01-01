import {
  coverageResponseSchema,
  patternPreviewResponseSchema, patternRunResponseSchema, savedPatternRunResponseSchema, patternValidateResponseSchema,
  pathsResponseSchema,
  readRefsResponseSchema,
  degreePreviewSchema,
  derivedNeighborsResponseSchema,
  templateListResponseSchema,
  templateRunResponseSchema,
  edgeDetailSchema,
  edgeRefSegmentOf,
  errorResponseSchema,
  expandResponseSchema,
  nodeSchema,
  openInvestigationResponseSchema,
  searchMoreResultSchema,
  searchResultSchema,
  sourceLinkSegmentOf,
} from '@neburyx/contracts';
import type { ZodType } from 'zod';
import { registeredRoutesOf } from './app.js';
import { describe, expect, it } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from './gate/executor.js';
import { tokensOf } from './testing/fuzz-closed-set.js';
import { communitySeams } from './seams/community-seams.js';
import { FUZZ_SOURCE, respond, startFuzzRig } from './testing/fuzz-rig.js';
import { plainNode, plainRelationship } from './testing/normalize-fixtures.js';
import { elementIdsIn, sweepFindings } from './testing/response-sweep.js';
import { postMore, postSearch, RELATED_ENTITIES, searchMappingOf, startSearchApp } from './testing/search-app.js';
import { searchModelOf, type StoredNode, type StoredRelationship } from './testing/search-fixtures.js';
import { fuzzToken } from './testing/fuzz-closed-set.js';

/**
 * No response of any route of the inspector holds the element ID of the source's database: not as a field, not in a text, not in a header. Each route is asked once the way the inspector asks it, over
 * a source that answers with element IDs everywhere (nodes, relationships, paths), and every response is parsed with its strict contract schema (a field the contract does not name fails) and swept.
 */
const issued = new Set<string>();
const widgetNode = plainNode(['Widget'], { widgetId: 'W-1' }, '4:sweep:w1');
const gadgetNode = plainNode(['Gadget'], { gadgetId: 'GD-1' }, '4:sweep:g1');
const storedRow = { r: plainRelationship('MADE_FROM', widgetNode, gadgetNode, { linkId: 'L-1', recordId: 'R-1', seenAt: { $type: 'dateTime', value: '2026-03-01T10:00:00Z' } }, '5:sweep:l1'), a: widgetNode, b: gadgetNode };
/** The members of an aggregate as the source answers them: each row also holds the element ID of its relationship, which no answer may repeat. */
const withMemberIds = (outcome: ExecuteOutcome): ExecuteOutcome =>
  outcome.status === 'rows'
    ? { ...outcome, rows: outcome.rows.map((row) => (Array.isArray(row['sample']) ? { ...row, sample: row['sample'].map((member: object, index: number) => ({ ...member, elementId: `5:sweep:member${index}` })) } : row)) }
    : outcome;
const recording = async (call: ExecuteCall): Promise<ExecuteOutcome> => {
  const outcome =
    call.templateId === 'edge-load-many'
      ? ({ status: 'rows', rows: (call.parameters['refs'] as readonly unknown[]).map((_ref, i) => ({ i, dup: false, ...storedRow })) } as const)
      : call.templateId === 'edge-load'
        ? ({ status: 'rows', rows: [storedRow] } as const)
        : call.templateId === 'aggregate-sample' ? withMemberIds(await respond(call)) : await respond(call);
  if (outcome.status === 'rows') elementIdsIn(outcome.rows, issued);
  return outcome;
};

// a person with no sign-in, whose answers carry no access: the default rig policy is a signed-in person's
const rig = await startFuzzRig({ respond: recording, seams: { policy: communitySeams().policy } });
const entity = { sourceId: FUZZ_SOURCE, entityType: 'widget', stableId: 'W-1' };
const stored = { sourceId: FUZZ_SOURCE, type: 'MADE_FROM', from: 'widget', to: 'gadget', stableId: 'L-1' };
/** A handle (a keyed type) the source answers with, to name the far end of an aggregate. */
const handle = tokensOf(JSON.parse((await rig.app.inject({ method: 'POST', url: '/v1/graph/expand', payload: JSON.stringify({ sourceId: FUZZ_SOURCE, ref: { entityType: 'widget', stableId: 'W-1' }, neighborTypes: ['phone'], direction: 'out' }), headers: { 'content-type': 'application/json' } })).body))[0];
if (handle === undefined) throw new Error('the source answered no handle');
const aggregate = { sourceId: FUZZ_SOURCE, aggregate: { type: 'USES', from: entity, to: { sourceId: FUZZ_SOURCE, ...handle } } };
const derived = { sourceId: FUZZ_SOURCE, derived: { ruleId: 'shared-gadget', from: entity, to: { ...entity, stableId: 'W-2' } } };

interface Scenario {
  readonly name: string;
  /** The registered route the scenario asks. */
  readonly route: string;
  readonly method: 'GET' | 'POST';
  readonly url: string;
  readonly payload?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  readonly schema?: ZodType;
}

const SCENARIOS: readonly Scenario[] = [
  { name: 'entity read', route: 'GET /v1/entities/:sourceId/:entityType/:stableId', method: 'GET', url: `/v1/entities/${FUZZ_SOURCE}/widget/W-1`, schema: nodeSchema },
  { name: 'entity read, masked', route: 'GET /v1/entities/:sourceId/:entityType/:stableId', method: 'GET', url: `/v1/entities/${FUZZ_SOURCE}/widget/W-1?mask=true`, schema: nodeSchema },
  { name: 'entity lookup', route: 'POST /v1/entities/lookup', method: 'POST', url: '/v1/entities/lookup', payload: { sourceId: FUZZ_SOURCE, ref: { entityType: 'widget', stableId: 'W-1' } } },
  { name: 'stored relationship', route: 'GET /v1/edges/:ref', method: 'GET', url: `/v1/edges/${edgeRefSegmentOf(stored)}`, schema: edgeDetailSchema },
  { name: 'aggregate relationship', route: 'GET /v1/edges/:ref', method: 'GET', url: `/v1/edges/${edgeRefSegmentOf(aggregate)}`, schema: edgeDetailSchema },
  { name: 'aggregate relationship, masked', route: 'GET /v1/edges/:ref', method: 'GET', url: `/v1/edges/${edgeRefSegmentOf(aggregate)}?mask=true`, schema: edgeDetailSchema },
  { name: 'derived relationship', route: 'GET /v1/edges/:ref', method: 'GET', url: `/v1/edges/${edgeRefSegmentOf(derived)}`, schema: edgeDetailSchema },
  { name: 'source link of an entity', route: 'GET /v1/source-links/:ref', method: 'GET', url: `/v1/source-links/${sourceLinkSegmentOf({ form: 'entity', ref: entity })}` },
  { name: 'source link of a record', route: 'GET /v1/source-links/:ref', method: 'GET', url: `/v1/source-links/${sourceLinkSegmentOf({ form: 'stored', ref: stored })}?record=R-1` },
  { name: 'read by references', route: 'POST /v1/graph/read-refs', method: 'POST', url: '/v1/graph/read-refs', payload: { sourceId: FUZZ_SOURCE, entities: [{ sourceId: FUZZ_SOURCE, entityType: 'widget', stableId: 'W-1' }], edges: [stored] }, schema: readRefsResponseSchema },
  { name: 'shortest paths', route: 'POST /v1/graph/paths', method: 'POST', url: '/v1/graph/paths', payload: { sourceId: FUZZ_SOURCE, from: { entityType: 'widget', stableId: 'W-1' }, to: { entityType: 'gadget', stableId: 'GD-P' }, relTypes: ['MADE_FROM'], maxHops: 2, limit: 5 }, schema: pathsResponseSchema },
  { name: 'derived neighbors', route: 'POST /v1/graph/derived-neighbors', method: 'POST', url: '/v1/graph/derived-neighbors', payload: { sourceId: FUZZ_SOURCE, ref: { entityType: 'widget', stableId: 'W-1' } }, schema: derivedNeighborsResponseSchema },
  { name: 'template list', route: 'GET /v1/templates', method: 'GET', url: `/v1/templates?sourceId=${FUZZ_SOURCE}`, schema: templateListResponseSchema },
  { name: 'template run', route: 'POST /v1/templates/:id/run', method: 'POST', url: '/v1/templates/shared-gadgets/run', payload: { sourceId: FUZZ_SOURCE, params: { ref: { entityType: 'widget', stableId: 'W-1' } } }, headers: { 'idempotency-key': 'a-key-of-sixteen-characters' }, schema: templateRunResponseSchema },
  { name: 'degree preview', route: 'POST /v1/graph/preview-expansion', method: 'POST', url: '/v1/graph/preview-expansion', payload: { sourceId: FUZZ_SOURCE, ref: { entityType: 'widget', stableId: 'W-1' } }, schema: degreePreviewSchema },
  { name: 'expand', route: 'POST /v1/graph/expand', method: 'POST', url: '/v1/graph/expand', payload: { sourceId: FUZZ_SOURCE, ref: { entityType: 'widget', stableId: 'W-1' }, neighborTypes: ['gadget'], direction: 'out' }, schema: expandResponseSchema },
  { name: 'search', route: 'POST /v1/search/entities', method: 'POST', url: '/v1/search/entities', payload: { sourceId: FUZZ_SOURCE, text: 'needle' }, schema: searchResultSchema },
  { name: 'coverage', route: 'POST /v1/graph/coverage', method: 'POST', url: '/v1/graph/coverage', payload: { sourceId: FUZZ_SOURCE, entities: [{ ref: entity, loadedRelationships: 1, loadedQuality: 'exact' }] }, schema: coverageResponseSchema },
  { name: 'pattern validation', route: 'POST /v1/patterns/validate', method: 'POST', url: '/v1/patterns/validate', payload: { sourceId: FUZZ_SOURCE, definition: { anchorType: 'widget', steps: [{ relationshipTypes: ['MADE_FROM'], direction: 'out', arrivesAt: 'gadget' }] } }, schema: patternValidateResponseSchema },
  { name: 'pattern validation with problems', route: 'POST /v1/patterns/validate', method: 'POST', url: '/v1/patterns/validate', payload: { sourceId: FUZZ_SOURCE, definition: { anchorType: 'widget', steps: [{ relationshipTypes: ['W-1'], direction: 'out', arrivesAt: 'gadget' }] } }, schema: patternValidateResponseSchema },
  { name: 'pattern preview with problems', route: 'POST /v1/patterns/preview', method: 'POST', url: '/v1/patterns/preview', payload: { sourceId: FUZZ_SOURCE, definition: { anchorType: 'widget', steps: [{ relationshipTypes: ['W-1'], direction: 'out', arrivesAt: 'gadget' }] } }, schema: patternPreviewResponseSchema },
  { name: 'pattern preview', route: 'POST /v1/patterns/preview', method: 'POST', url: '/v1/patterns/preview', payload: { sourceId: FUZZ_SOURCE, definition: { anchorType: 'widget', steps: [{ relationshipTypes: ['MADE_FROM'], direction: 'out', arrivesAt: 'gadget' }] } }, schema: patternPreviewResponseSchema },
  { name: 'pattern run', route: 'POST /v1/patterns/run', method: 'POST', url: '/v1/patterns/run', payload: { sourceId: FUZZ_SOURCE, definition: { anchorType: 'widget', steps: [{ relationshipTypes: ['MADE_FROM'], direction: 'out', arrivesAt: 'gadget' }, { relationshipTypes: ['MADE_FROM'], direction: 'in', arrivesAt: 'widget' }] }, anchor: { entityType: 'widget', stableId: 'W-SUPER' } }, headers: { 'idempotency-key': 'a-run-key-of-sixteen-chars' }, schema: patternRunResponseSchema },
  { name: 'open investigation', route: 'POST /v1/investigations', method: 'POST', url: '/v1/investigations', payload: { sourceId: FUZZ_SOURCE, entity: { sourceId: FUZZ_SOURCE, entityType: 'widget', stableId: 'W-1' } }, schema: openInvestigationResponseSchema },
];

/** Routes no scenario asks, each with the reason: the next page of the search (its own describe below) and the routes that carry no element of the source. */
const NOT_SWEPT_HERE: Readonly<Record<string, string>> = {
  'POST /v1/summary': 'swept in its own describe below: the investigation it names must exist before it is asked',
  'POST /v1/investigations/:id/draft/ai-notes': 'swept in the describe of the AI notes below: the investigation it names must exist before it is asked',
  'GET /v1/investigations/:id/draft/ai-notes': 'swept in the describe of the AI notes below: the investigation it names must exist before it is asked',
  'POST /v1/search/entities/more': 'the next pages of the search are swept in the describe of the evidence group below',
  'GET /v1/auth/sign-in': 'answers the identity mode and the organization name from the mapping, not an element of the source',
  'GET /v1/admin/audit': 'answers the audit trail, not an element of the source',
  'GET /v1/me': 'answers the person, not an element of the source',
  'GET /v1/admin/overview': 'answers numbers of the application database, no element of a source',
  'GET /v1/admin/teams': 'answers the names of teams and counts of their members, not an element of a source',
  'GET /v1/admin/teams/:id/members': 'answers the people of a team of the application, not an element of a source',
  'POST /v1/admin/teams': 'answers the id and version of a team, not an element of a source',
  'PUT /v1/admin/teams/:id': 'answers the id and version of a team, not an element of a source',
  'DELETE /v1/admin/teams/:id': 'answers nothing once the team is deleted',
  'POST /v1/admin/teams/:id/members': 'answers the id and version of a team, not an element of a source',
  'DELETE /v1/admin/teams/:id/members/:userId': 'answers nothing once the person is not a member',
  'GET /v1/admin/users': 'answers the accounts of the deployment and the names of sources, not an element of the source',
  'GET /v1/admin/invites': 'answers the invites of the deployment, not an element of a source',
  'DELETE /v1/admin/invites/:id': 'answers nothing: takes back one invite',
  'GET /v1/admin/users/:id/grants': 'answers the grants of one account and the names of configured sources, not an element of a source',
  'PUT /v1/admin/users/:id/grants': 'answers the new version of the grants, not an element of a source',
  'PUT /v1/admin/users/:id/role': 'answers the new version of the account, not an element of a source',
  'POST /v1/admin/users/:id/reset-password': 'answers a link and its end, not an element of a source',
  'POST /v1/admin/users/:id/reset-mfa': 'answers a link and its end, not an element of a source',
  'POST /v1/admin/users/:id/disable': 'answers the new version of the account, not an element of a source',
  'POST /v1/admin/users/:id/enable': 'answers the new version of the account, not an element of a source',
  'POST /v1/admin/users/:id/transfer-investigations': 'answers the new version of the account, not an element of a source',
  'POST /v1/admin/users': 'answers one invite and its link, not an element of a source',
  'GET /v1/admin/sources': 'answers the configuration, stored check and limits of each source, not an element of the source',
  'GET /v1/admin/ai-data': 'answers what the AI features are configured to use, not an element of the source',
  'POST /v1/admin/ai-data/connection-test': 'answers how each configured model answered a fixed text, not an element of the source',
  'GET /v1/admin/settings': 'answers the feature switches of the console, not an element of the source',
  'PUT /v1/admin/settings/:key': 'changes a feature switch of the console, not an element of the source',
  'GET /v1/me/preferences': 'answers the person\'s display settings, not an element of the source',
  'PUT /v1/me/preferences': 'stores the person\'s display settings, not an element of the source',
  'GET /v1/ai/status': 'answers which AI features are available, not an element of the source',
  'POST /v1/investigations/:id/evidence-packs': 'answers the pack\'s id, hash, size and time and holds no element of the source; its own suite in `evidence/` reads the stored pack',
  'GET /v1/evidence-packs': 'answers the caller\'s pack records, not an element of the source',
  'GET /v1/investigations/:id/evidence-packs': 'answers the caller\'s pack records of one investigation, not an element of the source',
  'GET /v1/evidence-packs/status': 'answers whether evidence packs are available, not an element of the source',
  'GET /v1/evidence-packs/:id': 'answers a stored pack\'s record and part of its manifest, no element of the source; its own suite in `evidence/`',
  'GET /v1/evidence-packs/:id/download': 'answers the stored zip of a pack, no element of the source; its own suite in `evidence/`',
  'GET /v1/admin/policies/limits': 'answers the configured limits of a source, not an element of one',
  'PUT /v1/admin/policies/limits': 'answers the version of a source’s limits, not an element of one',
  'GET /v1/sources': 'answers the registry of sources, not an element of one',
  'GET /v1/watchlists': 'answers the lists the operator approved, never an element of the source',
  'POST /v1/lookup/prepare': 'answers the payload as it would be sent to its caller, with the label of the subject and a signed approval, never an element reference',
  'POST /v1/lookup/send': 'answers the destination and the result as outside text lines, never an element reference',
  'POST /v1/lookup/deny': 'answers that the approval was declined',
  'GET /v1/lookup/destinations': 'answers the destinations the operator authorized, never an element of the source',
  'GET /v1/sources/:id/profile': 'answers the mapping profile, not an element',
  'POST /v1/sources/:id/test': 'answers the report of the source test, not an element',
  'PUT /v1/patterns/:id': 'answers the person\'s changed pattern: a structure of mapped names and typed values, never an element ID of the source',
  'DELETE /v1/patterns/:id': 'answers the id, the version and two times of the deleted pattern',
  'GET /v1/patterns': 'answers the person\'s own saved patterns and the shared ones of other people: structures of mapped names and typed values, never an element ID of the source',
  'POST /v1/patterns/:id/run': 'a saved pattern is run in its own describe below: the pattern has to be saved first',
  'POST /v1/patterns': 'answers the person\'s saved pattern: a structure of mapped names and typed values, never an element ID of the source',
  'POST /v1/patterns/:id/copy': 'answers the person\'s copied pattern: a structure of mapped names and typed values, never an element ID of the source',
  'GET /v1/investigations': 'answers the person\'s saved investigations (references, never element IDs of the source)',
  'GET /v1/investigations/:id': 'answers a saved investigation (references, never element IDs of the source)',
  'GET /v1/investigations/:id/oversight': 'answers another person\'s saved investigation as a read does (references, never element IDs of the source)',
  'PUT /v1/investigations/:id': 'answers the investigation with its new title, no element ID',
  'DELETE /v1/investigations/:id': 'answers the id, version and the dates of the delete, no element ID',
  'POST /v1/investigations/:id/restore': 'answers the saved investigation as a read does (references, never element IDs of the source)',
  'POST /v1/investigations/:id/views/:viewId/delete': 'answers the view ID, its version, the draft version, the save state and a count, no element ID and not the note',
  'POST /v1/investigations/:id/status': 'answers the investigation with its status and the times it was closed and archived, no element ID',
  'PUT /v1/investigations/:id/draft': 'answers the new version of a draft and whether it equals a named view, no element ID',
  'GET /v1/views': 'answers summaries of named views across investigations (ID, name, who saved it, time) with the investigation ID, title, source and status, no element ID',
  'GET /v1/investigations/:id/views': 'answers summaries of named views (ID, name, note, who saved it, time) and the ID of the view the draft is based on, no element ID',
  'PUT /v1/investigations/:id/views/:viewId': 'answers the renamed view as a summary, no element ID',
  'POST /v1/investigations/:id/views/:viewId/restore': 'answers the draft as restored (version, documents, note, view ID), no property value',
  'POST /v1/investigations/:id/views': 'answers the saved view (ID, name, note, who saved it, time), the draft version and the title, no element ID',
};

/** The registered routes under /v1 that neither a scenario nor the list above names. */
const unswept = (registered: readonly { readonly method: string; readonly url: string }[], routes: readonly string[]): string[] =>
  registered.filter((route) => route.method !== 'HEAD' && route.url.startsWith('/v1')).map((route) => `${route.method} ${route.url}`).filter((key) => !routes.includes(key) && !(key in NOT_SWEPT_HERE));

const send = async (scenario: Scenario) =>
  rig.app.inject({ method: scenario.method, url: scenario.url, ...(scenario.payload === undefined ? {} : { payload: JSON.stringify(scenario.payload), headers: { 'content-type': 'application/json', ...scenario.headers } }) });

describe('no response of a route of the inspector holds an element ID of the source', () => {
  it('holds for each route, which is asked the way the inspector asks it and answers', async () => {
    for (const scenario of SCENARIOS) {
      const response = await send(scenario);
      // the source link redirects (302), the degree preview of the fuzz source finds no degree row (404, an answer like any other), and every other route is answered
      expect(response.statusCode, scenario.name).toBeLessThan(scenario.name === 'degree preview' ? 500 : 400);
      const contract = response.statusCode >= 400 ? errorResponseSchema : scenario.schema;
      if (contract !== undefined) expect(contract.safeParse(response.json()).success, `${scenario.name} is as its strict contract`).toBe(true);
      expect(sweepFindings(scenario.name, { body: response.body, headers: response.headers }, issued), scenario.name).toEqual([]);
    }
    expect(issued.size, 'the source answered with element IDs, so the sweep has something to look for').toBeGreaterThan(20);
    expect([...issued], 'the members of the aggregate carried element IDs the answer had to leave out').toContain('5:sweep:member0');
  });

  it('asks the read by references for a node and an edge, so its answer is swept with something in it', async () => {
    const scenario = SCENARIOS.find((candidate) => candidate.name === 'read by references') as Scenario;
    const body = readRefsResponseSchema.parse((await send(scenario)).json());
    expect(body.nodes).toHaveLength(1);
    expect(body.edges).toHaveLength(1);
    expect(body.missing).toEqual({ entities: [], edges: [] });
  });

  it('also holds for the refusals of those routes', async () => {
    for (const scenario of SCENARIOS) {
      const response = await send({ ...scenario, url: scenario.url.replace(/W-1|widget/, 'nobody'), ...(scenario.payload === undefined ? {} : { payload: { sourceId: 'nobody', ref: entity } }) });
      expect(sweepFindings(`${scenario.name}, refused`, { body: response.body, headers: response.headers }, issued)).toEqual([]);
    }
  });

  it('holds for the cursor of a next page: it is sealed, so the position it holds is not a field or a text of the response', async () => {
    const response = await send(SCENARIOS.find((scenario) => scenario.name === 'expand') as Scenario);
    const cursors = [...response.body.matchAll(/"[A-Za-z]*[cC]ursor":"([^"]+)"/g)].map((match) => match[1] ?? '');
    expect(cursors.length).toBeGreaterThan(0);
    for (const cursor of cursors) expect(cursor).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(sweepFindings('expand cursors', { body: response.body, headers: {} }, issued)).toEqual([]);
  });
});

describe('the run of a saved pattern holds no element ID of the source', () => {
  // a name is used once on a source, so each saved pattern is named by its place in the order
  let saved = 0;
  const save = async (body: Record<string, unknown>): Promise<string> => {
    saved += 1;
    const made = await rig.app.inject({ method: 'POST', url: '/v1/patterns', payload: JSON.stringify({ sourceId: FUZZ_SOURCE, name: `A pattern ${saved}`, ...body }), headers: { 'content-type': 'application/json' } });
    expect(made.statusCode).toBe(201);
    return (made.json() as { id: string }).id;
  };
  const run = (id: string, payload: unknown, key: string) => rig.app.inject({ method: 'POST', url: `/v1/patterns/${id}/run`, payload: JSON.stringify(payload), headers: { 'content-type': 'application/json', 'idempotency-key': key } });

  it.each([
    ['a pattern built in the app', { kind: 'definition', definition: { anchorType: 'widget', steps: [{ relationshipTypes: ['MADE_FROM'], direction: 'out', arrivesAt: 'gadget' }, { relationshipTypes: ['MADE_FROM'], direction: 'in', arrivesAt: 'widget' }] } }, 'W-SUPER'],
    ['a saved run of a preset', { kind: 'preset-run', presetId: 'linked-gadgets', params: {} }, 'W-1'],
  ])('is as its strict contract and is swept, for %s', async (name, saving, stableId) => {
    const id = await save(saving);
    const response = await run(id, { anchor: { entityType: 'widget', stableId } }, `sweep-saved-key-${name.length}-chars`);
    expect(response.statusCode).toBe(200);
    expect(savedPatternRunResponseSchema.safeParse(response.json()).success).toBe(true);
    expect(sweepFindings(`saved run of ${name}`, { body: response.body, headers: response.headers }, issued)).toEqual([]);
    expect(issued.size).toBeGreaterThan(20);
  });

  it('is swept when the pattern is unavailable, and when it is refused', async () => {
    const id = await save({ kind: 'definition', definition: { anchorType: 'widget', steps: [{ relationshipTypes: ['MADE_FROM'], direction: 'out', arrivesAt: 'gadget' }] } });
    const refused = await run(id, {}, 'sweep-saved-refused-key');
    expect(refused.statusCode).toBe(400);
    expect(sweepFindings('saved run refused', { body: refused.body, headers: refused.headers }, issued)).toEqual([]);
    const missing = await run('0192f000-0000-7000-8000-0000000000ff', { anchor: { entityType: 'widget', stableId: 'W-1' } }, 'sweep-saved-missing-key');
    expect(sweepFindings('saved run not found', { body: missing.body, headers: missing.headers }, issued)).toEqual([]);
  });
});

describe('the summary of a view', () => {
  it('answers without the element ID of the source, in its sentences, text sent, citations and token', async () => {
    const opened = await rig.app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: FUZZ_SOURCE, entity: { sourceId: FUZZ_SOURCE, entityType: 'widget', stableId: 'W-1' } } });
    const investigationId = (opened.json() as { investigation: { id: string } }).investigation.id;
    const answer = await rig.app.inject({
      method: 'POST',
      url: '/v1/summary',
      payload: { investigationId, sourceId: FUZZ_SOURCE, entities: [{ sourceId: FUZZ_SOURCE, entityType: 'widget', stableId: 'W-1' }], edges: [stored] },
      headers: { 'idempotency-key': 'sweep-summary-ok-key-1' },
    });
    expect(answer.statusCode).toBe(200);
    expect(sweepFindings('summary', { body: answer.body, headers: answer.headers }, issued)).toEqual([]);
  });
});

describe('the AI notes of a view', () => {
  it('answer without the element ID of the source, when a summary is copied, when it is copied again and when the notes are read', async () => {
    const opened = await rig.app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: FUZZ_SOURCE, entity: { sourceId: FUZZ_SOURCE, entityType: 'widget', stableId: 'W-1' } } });
    const investigationId = (opened.json() as { investigation: { id: string } }).investigation.id;
    const url = `/v1/investigations/${investigationId}/draft/ai-notes`;
    const token = fuzzToken(investigationId);
    const copied = await rig.app.inject({ method: 'POST', url, payload: { summaryToken: token, version: 1 } });
    expect(copied.statusCode).toBe(200);
    expect(sweepFindings('copy to notes', { body: copied.body, headers: copied.headers }, issued)).toEqual([]);
    const again = await rig.app.inject({ method: 'POST', url, payload: { summaryToken: token, version: 2 } });
    expect(sweepFindings('copy to notes again', { body: again.body, headers: again.headers }, issued)).toEqual([]);
    const read = await rig.app.inject({ url: `${url}?mask=false` });
    expect(read.statusCode).toBe(200);
    expect(sweepFindings('read of the notes', { body: read.body, headers: read.headers }, issued)).toEqual([]);
    const refused = await rig.app.inject({ method: 'POST', url, payload: { summaryToken: 'not-a-token', version: 1 } });
    expect(refused.statusCode).toBe(403);
    expect(sweepFindings('copy to notes refused', { body: refused.body, headers: refused.headers }, issued)).toEqual([]);
  });
});

describe('every route is swept', () => {
  it('names each registered route in a scenario or on the list with a reason, so a new route cannot return an element ID unseen', () => {
    const registered = registeredRoutesOf(rig.app);
    const asked = SCENARIOS.map((scenario) => scenario.route);
    expect(unswept(registered, asked)).toEqual([]);
    expect(unswept(registered, asked.filter((key) => key !== 'GET /v1/edges/:ref'))).toEqual(['GET /v1/edges/:ref']);
    expect(unswept([...registered, { method: 'GET', url: '/v1/new-read/:id' }], asked)).toEqual(['GET /v1/new-read/:id']);
    const keys = registered.map((route) => `${route.method} ${route.url}`);
    for (const key of [...asked, ...Object.keys(NOT_SWEPT_HERE)]) expect(keys, key).toContain(key);
  });
});

describe('the sweep fails for what it is for', () => {
  /** An element ID the source answered with, known once a route test has run (a probe asks for one itself when none has). */
  const idOf = async (): Promise<string> => {
    if (issued.size === 0) await send(SCENARIOS[0] as Scenario);
    return [...issued][0] ?? '';
  };
  const clean = { body: JSON.stringify({ ref: { stableId: 'W-1' } }), headers: {} };

  it('finds a field named for an element ID, whatever its value, at any depth', () => {
    for (const body of [{ elementId: 'x' }, { a: { b: [{ startElementId: 'x' }] } }, { member: { element_id: 1 } }, { 'Element ID': 'x' }]) {
      expect(sweepFindings('probe', { body: JSON.stringify(body), headers: {} }, new Set()), JSON.stringify(body)).not.toEqual([]);
    }
  });

  it('finds an element ID the source answered with, in a field of any name, in a text and in a header', async () => {
    const anElementId = await idOf();
    expect(anElementId).not.toBe('');
    expect(sweepFindings('probe', { body: JSON.stringify({ note: anElementId }), headers: {} }, issued)).not.toEqual([]);
    expect(sweepFindings('probe', { body: JSON.stringify({ title: `Member ${anElementId}` }), headers: {} }, issued)).not.toEqual([]);
    expect(sweepFindings('probe', { body: '{}', headers: { 'x-trace': anElementId } }, issued)).not.toEqual([]);
  });

  it('finds a plain position in a cursor, and not a sealed one', async () => {
    const anElementId = await idOf();
    expect(sweepFindings('probe', { body: JSON.stringify({ nextCursor: JSON.stringify({ after: anElementId }) }), headers: {} }, issued)).not.toEqual([]);
    expect(sweepFindings('probe', { body: JSON.stringify({ nextCursor: `v1.${Buffer.from(JSON.stringify({ after: anElementId })).toString('base64url')}.sig` }), headers: {} }, issued)).toEqual([]);
  });

  it('passes a response without either', () => {
    expect(sweepFindings('probe', clean, issued)).toEqual([]);
  });

  it('fails the route test for a response that gained a field with an element ID', async () => {
    const anElementId = await idOf();
    const response = await send(SCENARIOS[0] as Scenario);
    const widened = { ...response.json<Record<string, unknown>>(), source: { elementId: anElementId } };
    expect(nodeSchema.safeParse(widened).success, 'the strict contract refuses the new field').toBe(false);
    expect(sweepFindings('widened', { body: JSON.stringify(widened), headers: {} }, issued)).not.toEqual([]);
  });
});

describe('the evidence group of a search, where an aggregate lists its members', () => {
  const TEXT = 'REC-1';
  const widgetNode: StoredNode = { elementId: '4:s:1', label: 'Widget', properties: { widgetId: 'W-1' } };
  const gadgetNode: StoredNode = { elementId: '4:s:2', label: 'Gadget', properties: { gadgetId: 'GT-1' } };
  const seen = (index: number): StoredRelationship => ({ elementId: `5:n:${String(index).padStart(3, '0')}`, type: 'SEEN_WITH', from: widgetNode, to: gadgetNode, properties: { recordId: TEXT, seenAt: `2026-03-01T10:${String(index).padStart(2, '0')}:00Z` } });
  const mapping = searchMappingOf({ entities: RELATED_ENTITIES, relationships: [{ type: 'SEEN_WITH', from: 'widget', to: 'gadget', observed_at: 'seenAt', evidence: ['recordId'] }] });

  it('holds no element ID of a member on the first page or on the next, and no field for one', async () => {
    const relationships = Array.from({ length: 30 }, (_, index) => seen(index + 1));
    const { app } = await startSearchApp({ mapping, respond: searchModelOf([widgetNode, gadgetNode], () => undefined, relationships) });
    const ids = new Set(['5:n:001', '5:n:002', '5:n:026', '5:n:030', '4:s:1', '4:s:2']);
    const first = await postSearch(app, { sourceId: 'demo', text: TEXT });
    expect(first.statusCode).toBe(200);
    const answer = searchResultSchema.parse(first.json());
    expect(answer.evidence.hits.length).toBeGreaterThan(0);
    expect(sweepFindings('search, first page', { body: first.body, headers: first.headers }, ids)).toEqual([]);
    const next = await postMore(app, { sourceId: 'demo', text: TEXT, group: 'evidence', cursor: answer.evidence.nextCursor ?? '' });
    expect(next.statusCode).toBe(200);
    searchMoreResultSchema.parse(next.json());
    expect(sweepFindings('search, next page', { body: next.body, headers: next.headers }, ids)).toEqual([]);
    await app.close();
  });
});
