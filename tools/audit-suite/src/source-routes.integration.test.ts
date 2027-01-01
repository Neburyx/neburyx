import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { edgeRefSegmentOf, openInvestigationResponseSchema, savedPatternSchema, searchResultSchema, sourceLinkSegmentOf, lookupPrepareResponseSchema, type EdgeRef, type SourceLinkRef } from '@neburyx/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ROUTE_RULES } from '../../../services/api/src/audit/route-rules.js';
import type { ExecuteCall, ExecuteOutcome } from '../../../services/api/src/gate/executor.js';
import { CAPABILITIES_ID } from '../../../services/api/src/gate/templates/capabilities.js';
import { DEGREE_PROBE_ID } from '../../../services/api/src/gate/templates/degree-probe.js';
import { PRIVILEGES_ID } from '../../../services/api/src/gate/templates/privileges.js';
import { RELATED_CONTEXT_ID } from '../../../services/api/src/gate/templates/related-context.js';
import { SCHEMA_INDEXES_ID } from '../../../services/api/src/gate/templates/schema-indexes.js';
import { SCHEMA_TOKENS_ID } from '../../../services/api/src/gate/templates/schema-tokens.js';
import { SEARCH_EVIDENCE_ID } from '../../../services/api/src/gate/templates/search-evidence.js';
import { SEARCH_EXACT_ID } from '../../../services/api/src/gate/templates/search-exact.js';
import { SEARCH_FACETS_ID } from '../../../services/api/src/gate/templates/search-facets.js';
import { SEARCH_RELATED_ID } from '../../../services/api/src/gate/templates/search-related.js';
import { STABLE_ID_DUPLICATES_ID } from '../../../services/api/src/gate/templates/stable-id-duplicates.js';
import { marked } from '../../../services/api/src/testing/audit-markers.js';
import { entityRows } from '../../../services/api/src/testing/entity-fixtures.js';
import { CHEAP_PLAN, fittingIndexes, fittingTokens, NO_DUPLICATES } from '../../../services/api/src/testing/fitting-schema.js';
import type { Sent } from '../../../services/api/src/testing/installation.js';
import { startStandin, type Standin } from '../../../services/api/src/testing/lookup-standin.js';
import { destinationOf, LOOKUP_HOST, lookupFileText, makeLookupFile, removeLookupFolders } from '../../../services/api/src/testing/lookup.js';
import { plainNode, plainRelationship } from '../../../services/api/src/testing/normalize-fixtures.js';
import { facetRowOf } from '../../../services/api/src/testing/search-fixtures.js';
import { SERVER_ROW } from '../../../services/api/src/testing/source-tester.js';
import { expectNothingMarked } from './marked-events.js';
import { RECORDS_HOST, useMarkedInstallations } from './marked-installations.js';
import { callsOf, DENIED, durable, expectUnrecorded, proveCall, waitedOn, proveWaits, queued, settled, unsigned, type Call, type Calls, privileged } from './route-calls.js';
import { documentProblems, eventProblems, type Expected } from './route-events.js';
import { ROUTE_GROUPS } from './route-groups.js';
import { ANCHOR, newKey, ok, openInvestigation, post, type World } from './work.js';

const GUIDE = readFileSync(new URL('../../../docs/audit-events.md', import.meta.url), 'utf8');

/** What the mock below is told by a test: the certificate of the stand-in of the lookup destination. */
const switches = vi.hoisted(() => ({ ca: '' }));

// the stand-in is on the loopback address, which the real transport refuses to send to
vi.mock(import('../../../services/api/src/lookup/transport.js'), async (original) => {
  const actual = await original();
  return { ...actual, createLookupTransport: () => actual.createLookupTransport({ resolve: () => Promise.resolve(['127.0.0.1']), ca: switches.ca, permitAddress: (address) => address === '127.0.0.1' }) };
});

const install = useMarkedInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

type Setup = NonNullable<Parameters<typeof install>[1]>;
type Need = 'tested source';

const OWNER = marked('Synthetic Owner');
/** The text a person searches for, which the widgets hold under a property that is not masked. */
const NEEDLE = marked('needle');
/** The value of the evidence property of a relationship, which the link to its record carries in its address. */
const RECORD = marked('R-1');
const WIDGET_TYPE = { type: 'widget', label: 'Widget', stable_id: 'widgetId', search: ['widgetId', 'nickname'], reference: ['batchRef'], pii: [{ property: 'ownerName', class: 'name' }], link: `https://${RECORDS_HOST}/w/{widgetId}` };
const DECLARES = {
  entities: [
    WIDGET_TYPE,
    { type: 'gizmo', label: 'Gizmo', stable_id: 'gizmoId', search: ['gizmoId'] },
    { type: 'handle', label: 'Handle', stable_id: 'handleId' },
    // no relationship: its preview reads the entity in place of a count
    { type: 'island', label: 'Island', stable_id: 'islandId' },
  ],
  relationships: [
    { type: 'LINKS', from: 'widget', to: 'gizmo', stable_id: 'linkId', evidence: ['recordId'], evidence_link: `https://${RECORDS_HOST}/r/{recordId}`, observed_at: 'seenAt' },
    // no stable ID: its edge is an aggregate
    { type: 'USES', from: 'widget', to: 'handle', observed_at: 'seenAt' },
  ],
  derived: [{ id: 'shared-gizmo', from: 'widget', to: 'widget', via: ['LINKS', 'gizmo', 'LINKS'], rule_version: 1 }],
  patterns: [
    { id: 'shared-gizmos', name: 'Shared gizmos', template: 'shared-attribute', bind: { anchor: 'widget', attribute: 'gizmo', via: 'LINKS' } },
    { id: 'linked-gizmos', name: 'Linked gizmos', template: 'linked-entities', bind: { anchor: 'widget', target: 'gizmo', via: 'LINKS' } },
  ],
};

/** A stable ID nothing is stored under, and one of a widget with no neighbor. */
const ABSENT = 'W-absent';
const LONE = 'W-lone';
const NO_ID = '00000000-0000-4000-8000-000000000000';

const widgetOf = (stableId: string) => plainNode(['Widget'], { widgetId: stableId, nickname: NEEDLE, batchRef: NEEDLE, ownerName: OWNER }, `e-${stableId}`);
const W1 = widgetOf('W-1');
const W2 = widgetOf('W-2');
const GIZMO = plainNode(['Gizmo'], { gizmoId: 'GZ-1' }, 'e-gizmo');
const HANDLE = plainNode(['Handle'], { handleId: 'H-1' }, 'e-handle');
const WHEN = { $type: 'dateTime', value: '2026-03-01T10:00:00Z' };

const linkOf = (from: typeof W1, id: string) => plainRelationship('LINKS', from, GIZMO, { linkId: id, recordId: RECORD, seenAt: WHEN }, `e-${id}`);
const LINK = linkOf(W1, 'L-1');
const PATH_TO_W2 = { p: { $type: 'path', start: W1, segments: [{ relationship: LINK, end: GIZMO }, { relationship: linkOf(W2, 'L-2'), end: W2 }] } };

const found = (...answer: readonly Readonly<Record<string, unknown>>[]): ExecuteOutcome => ({ status: 'rows', rows: answer });
const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

/** The reads of the graph; a search answers more than one page holds, so that each of its groups has a next one. */
function graph(call: ExecuteCall): ExecuteOutcome | undefined {
  const { templateId, rowLimit, parameters, cypher } = call;
  const asked = JSON.stringify(parameters);
  const many = <Row>(row: (index: number) => Row): Row[] => Array.from({ length: rowLimit }, (_, index) => row(index));
  if (templateId.startsWith('degree-preview')) return found({ c0: 1, c1: 1 });
  if (templateId.startsWith('expand')) return asked.includes(LONE) ? found() : found({ a: W1, m: GIZMO, rel: LINK, phase: 2, ts: WHEN, id: 'L-1', rtype: 'LINKS', dir: 'out', ntype: null, flag: null, members: null, first: null });
  if (templateId === 'entity-load') {
    if (asked.includes(ABSENT)) return found();
    return entityRows(cypher.includes('`Island`') ? plainNode(['Island'], { islandId: 'I-1' }, 'e-island') : W1);
  }
  if (templateId === 'entity-load-many') return found(...listOf(parameters['refs']).map((_ref, i) => ({ i, dup: false, n: W1 })));
  if (templateId === 'edge-load') return asked.includes('L-absent') ? found() : found({ r: LINK, a: W1, b: GIZMO });
  if (templateId === 'edge-load-many') return found(...listOf(parameters['refs']).map((_ref, i) => ({ i, dup: false, r: LINK, a: W1, b: GIZMO })));
  if (templateId === 'aggregate-summary') return found({ members: 1, first: WHEN, last: WHEN });
  if (templateId === 'aggregate-sample') return found({ a: W1, b: HANDLE, sample: [{ t: WHEN }] });
  if (templateId === 'derived-edge-support') return found(PATH_TO_W2);
  if (templateId === 'derived-rule-run') return asked.includes(LONE) ? found() : found(PATH_TO_W2);
  if (templateId === 'shared-attribute-count') return found({ matches: 1, anchorBounded: false, skipped: false });
  if (templateId === 'shared-attribute') return found({ a: W1, skipped: false, bounded: false, b: W2, xs: [GIZMO], ras: [LINK], rbs: [linkOf(W2, 'L-2')], shared: 1, evidenceCut: false });
  if (templateId === 'linked-entities-count') return found({ matches: 1, frontierBounded: false, supernodeSkipped: false });
  if (templateId === 'linked-entities') return found({ a: W1, bounded: false, heavy: [], stopListed: false, x: GIZMO, mid: null, r1: LINK, r2: null, hops: 1 });
  if (templateId === 'shortest-paths-count') return found({ toFound: true, fromDegree: 1, toDegree: 1 });
  if (templateId === 'shortest-paths') return found({ a: W1, b: GIZMO, p: { $type: 'path', start: W1, segments: [{ relationship: LINK, end: GIZMO }] } });
  if (templateId === RELATED_CONTEXT_ID) return found();
  if (templateId === SEARCH_EXACT_ID || templateId === SEARCH_RELATED_ID) return found(...many((index) => ({ n: widgetOf(`W-${String(index).padStart(3, '0')}`), entityTypes: ['widget'] })));
  if (templateId === SEARCH_EVIDENCE_ID) return found(...many((index) => ({ r: linkOf(W1, `L-${String(index).padStart(3, '0')}`), a: W1, b: GIZMO })));
  if (templateId === SEARCH_FACETS_ID) return facetRowOf(call, 1);
  return undefined;
}

/** A source the test of a source finds nothing wrong with. No constraint holds a stable ID unique, so the duplicates are looked for too; the privileges are refused, as a Community server does. */
function testedSource(call: ExecuteCall): ExecuteOutcome | undefined {
  const { templateId, parameters } = call;
  if (templateId === CAPABILITIES_ID) return found(SERVER_ROW);
  if (templateId === PRIVILEGES_ID) return { status: 'unavailable', reason: 'refused' };
  if (templateId === SCHEMA_TOKENS_ID) return found(fittingTokens(parameters));
  if (templateId === SCHEMA_INDEXES_ID) {
    const { indexes, truncated } = fittingIndexes(parameters);
    return found({ indexes: indexes.map((index) => ({ ...index, constrained: false })), truncated });
  }
  if (templateId === STABLE_ID_DUPLICATES_ID) return found(NO_DUPLICATES);
  if (templateId === DEGREE_PROBE_ID) return { status: 'rows', rows: [{ outgoing: 0, incoming: 0 }], plan: CHEAP_PLAN };
  return undefined;
}

let standin: Standin;
let env: Readonly<Record<string, string>>;

beforeAll(async () => {
  standin = await startStandin();
  switches.ca = standin.ca;
  const destination = destinationOf({
    id: 'outside',
    url: `https://${LOOKUP_HOST}:${standin.port}/v1/${marked('check')}`,
    fields: [
      { entityType: 'widget', property: 'widgetId', parameter: 'subject_id' },
      { entityType: 'widget', property: 'nickname', parameter: 'subject_name' },
    ],
  });
  env = {
    NEBURYX_LOOKUP_CONFIG: makeLookupFile(lookupFileText(destination)),
    // long enough for a queued event to wait out a held writer without being given up
    NEBURYX_AUDIT_WRITE_TIMEOUT_MS: '60000',
  };
});

afterAll(async () => {
  await standin.close();
  removeLookupFolders();
});

function setupOf(need: Need | undefined): Setup {
  return { env, declares: DECLARES, answers: need === 'tested source' ? (call) => testedSource(call) ?? graph(call) : graph };
}

const NEEDS = new WeakMap<Call, Need>();
const needing = (need: Need, call: Call): Call => {
  NEEDS.set(call, need);
  return call;
};

/** The request of a call, made after what it needs; `mask` is what a request that asks for values sends, so that what is made for it asks the same way. */
type Ask = (world: World, mask: false | undefined) => Promise<Sent>;

interface Person {
  /** Holds the sensitive-properties grant on the source. */
  readonly granted?: boolean;
  readonly asksForValues?: boolean;
}

const get = (url: string, headers: Readonly<Record<string, string>> = {}): Sent => ({ method: 'GET', url, headers });

const unmasked = (sent: Sent): Sent =>
  sent.method === 'GET' ? { ...sent, url: `${sent.url}${sent.url.includes('?') ? '&' : '?'}mask=false` } : { ...sent, payload: { ...(typeof sent.payload === 'object' ? sent.payload : {}), mask: false } };

/** The request made as before, after the person became a Viewer. */
const asViewer =
  (ask: Ask): Ask =>
  async (world, mask) => {
    const sent = await ask(world, mask);
    await world.app.sql(`UPDATE users SET role = 'viewer' WHERE id = $1`, [world.session.userId]);
    return sent;
  };

/** The request made as before, after the person lost their grant on the source. */
const withoutGrant =
  (ask: Ask): Ask =>
  async (world, mask) => {
    const sent = await ask(world, mask);
    await world.app.sql('DELETE FROM source_grants WHERE user_id = $1', [world.session.userId]);
    return sent;
  };

const holdsOwner: Call['answered'] = (answer) => expect(answer.body).toContain(OWNER);
const hidesOwner: Call['answered'] = (answer) => expect(answer.body).not.toContain(OWNER);
/** The widget is answered with its marked property, and without its masked one. */
const showsWidget: Call['answered'] = (answer) => {
  expect(answer.body).toContain(NEEDLE);
  expect(answer.body).not.toContain(OWNER);
};
/** The marked part of the destination's address and the marked property of the widget left the application. */
const sentMarked: Call['answered'] = () => {
  const sent = standin.requests.at(-1);
  expect(sent?.url).toContain(marked('check'));
  expect(sent?.body).toContain(NEEDLE);
};

/** A call by the signed-in person. */
const signed = (what: string, status: number, events: readonly Expected[], ask: Ask, answered?: Call['answered'], person: Person = {}): Call => ({
  what,
  arrange: async (app) => {
    const session = await app.signIn(app.people.first);
    if (person.granted === true) await app.sql('UPDATE source_grants SET view_sensitive = true WHERE user_id = $1', [session.userId]);
    const mask = person.asksForValues === true ? false : undefined;
    const sent = await ask({ app, session }, mask);
    return () => app.call(session, mask === false ? unmasked(sent) : sent);
  },
  status,
  events,
  ...(answered === undefined ? {} : { answered }),
});

const revealing = (status: number, events: readonly Expected[], ask: Ask, answered?: Call['answered']): Call =>
  signed('for values, by a person who may reveal them', status, [durable('sensitive.access'), ...events], ask, answered, { granted: true, asksForValues: true });
const notRevealing = (status: number, events: readonly Expected[], ask: Ask, answered?: Call['answered']): Call =>
  signed('for values, by a person who may not reveal them', status, [queued('sensitive.access', 'denied'), ...events], ask, answered, { asksForValues: true });

/** A route that takes `mask`: its call that succeeds and its others, and the same request asking for values by a person who may reveal them and by one who may not. */
const masked = (what: string, status: number, events: readonly Expected[], ask: Ask, others: { readonly success?: readonly Call[]; readonly refusal: readonly Call[]; readonly holdsValues?: true }) => ({
  success: [signed(what, status, events, ask, others.holdsValues && hidesOwner), ...(others.success ?? []), revealing(status, events, ask, others.holdsValues && holdsOwner)],
  refusal: [...others.refusal, notRevealing(status, events, ask, others.holdsValues && hidesOwner)],
});

/** The group whose first call, for these rows, answers as the route documents. */
const firstAnswers = (group: { readonly success: readonly Call[]; readonly refusal: readonly Call[] }, unrecorded: Call['unrecorded']) => ({
  ...group,
  success: group.success.map((call, at) => (at === 0 && unrecorded !== undefined ? { ...call, unrecorded } : call)),
});

/** The same request sent a second time, under the key of the first. */
const repeated = (ask: Ask): Call =>
  signed('repeated under its key', 200, [durable('request.replay')], async (world, mask) => {
    const sent = await ask(world, mask);
    await ok(world, sent);
    return sent;
  });

/** A source that is not there is answered as one the person may not read, and recorded under the action of the read that was asked. */
const unknownSource = (action: string, ask: Ask): Call => signed('of a source that is not there', 404, [queued(action, 'denied')], ask);

const REF = { entityType: 'widget', stableId: 'W-1' };
const OTHER = marked('other');
const STORED: EdgeRef = { sourceId: 'demo', type: 'LINKS', from: 'widget', to: 'gizmo', stableId: 'L-1' };
const edgeUrl = (ref: EdgeRef): string => `/v1/edges/${encodeURIComponent(edgeRefSegmentOf(ref))}`;
const linkUrl = (link: SourceLinkRef): string => `/v1/source-links/${encodeURIComponent(sourceLinkSegmentOf(link))}`;
const entityLink: SourceLinkRef = { form: 'entity', ref: ANCHOR };
const JSON_ONLY = { accept: 'application/json' };

const entityUrl = '/v1/entities/demo/widget/W-1';
const readsEntity: Ask = async () => get(entityUrl);
const looksUp: Ask = async () => post('/v1/entities/lookup', { sourceId: 'demo', ref: REF });

const SEARCH = { sourceId: 'demo', text: NEEDLE };
const searches: Ask = async () => post('/v1/search/entities', SEARCH);
const SEARCH_EVENTS = [durable('entity.search'), durable('entity.search_facets'), durable('entity.search_context'), durable('entity.search_evidence'), durable('entity.search_related')];

/** The next page of one group of a search made the same way. */
const moreOf =
  (group: 'exact' | 'related' | 'evidence'): Ask =>
  async (world, mask) => {
    const first = searchResultSchema.parse((await ok(world, post('/v1/search/entities', { ...SEARCH, ...(mask === undefined ? {} : { mask }) }))).json());
    const cursor = group === 'exact' ? first.exactNextCursor : first[group].nextCursor;
    if (cursor === undefined) throw new Error(`the search has no further ${group} page`);
    return post('/v1/search/entities/more', { ...SEARCH, group, cursor, ...(group === 'related' ? { exactRefs: [ANCHOR] } : {}) });
  };

const expandOf = (stableId: string): Ask => async () => post('/v1/graph/expand', { sourceId: 'demo', ref: { entityType: 'widget', stableId }, neighborTypes: ['gizmo'], direction: 'out' });
const previewOf = (ref: typeof REF): Ask => async () => post('/v1/graph/preview-expansion', { sourceId: 'demo', ref });
const derivedOf = (stableId: string): Ask => async () => post('/v1/graph/derived-neighbors', { sourceId: 'demo', ref: { entityType: 'widget', stableId } });
const coverageOf = (sourceId: string): Ask => async () => post('/v1/graph/coverage', { sourceId, entities: [{ ref: { ...ANCHOR, sourceId }, loadedRelationships: 0, loadedQuality: 'exact' }] });
const pathsIn = (sourceId: string): Ask => async () => post('/v1/graph/paths', { sourceId, from: REF, to: { entityType: 'gizmo', stableId: 'GZ-1' }, relTypes: ['LINKS'], maxHops: 2, limit: 5 });
const readRefsIn = (sourceId: string): Ask => async () => post('/v1/graph/read-refs', { sourceId, entities: [{ ...ANCHOR, sourceId }], edges: [{ ...STORED, sourceId }] });

const templateRun =
  (id: string, sourceId = 'demo'): Ask =>
  async () =>
    post(`/v1/templates/${id}/run`, { sourceId, params: id === 'linked-gizmos' ? { ref: REF, maxHops: 1, direction: 'both' } : { ref: REF } }, newKey());

const DEFINITION = { anchorType: 'widget', steps: [{ relationshipTypes: ['LINKS'], direction: 'out', arrivesAt: 'gizmo' }] };
const definitionSent =
  (url: string, sourceId = 'demo'): Ask =>
  async () =>
    post(url, { sourceId, definition: DEFINITION });
const patternRun =
  (sourceId = 'demo'): Ask =>
  async () =>
    post('/v1/patterns/run', { sourceId, definition: DEFINITION, anchor: REF }, newKey());
const savedRun: Ask = async (world) => {
  const saved = savedPatternSchema.parse((await ok(world, post('/v1/patterns', { sourceId: 'demo', kind: 'definition', name: marked('one hop'), definition: DEFINITION, anchor: REF }))).json());
  return post(`/v1/patterns/${saved.id}/run`, { anchor: REF }, newKey());
};
const PATTERN_EVENTS = [durable('pattern.count'), durable('pattern.run')];

const askedOf = (investigationId: string) => ({ investigationId, destinationId: 'outside', ref: REF });
const prepares: Ask = async (world) => post('/v1/lookup/prepare', askedOf(await openInvestigation(world)));
const approval = async (world: World, mask: false | undefined): Promise<string> => {
  const asked = { ...askedOf(await openInvestigation(world)), ...(mask === undefined ? {} : { mask }) };
  return lookupPrepareResponseSchema.parse((await ok(world, post('/v1/lookup/prepare', asked))).json()).approvalToken;
};
const sends: Ask = async (world, mask) => post('/v1/lookup/send', { approvalToken: await approval(world, mask) });
const SEND_EVENTS = [durable('entity.load'), durable('lookup.send'), durable('lookup.outcome')];
/** A lookup that was not recorded says whether it left, and is not offered again. */
const SEND_UNRECORDED: Call['unrecorded'] = {
  'lookup.send success': (answer) => expectUnrecorded(answer, 'lookup.send success', { sent: false }),
  'lookup.outcome success': (answer) => expectUnrecorded(answer, 'lookup.outcome success', { sent: true, dispatched: 'yes' }),
};

const today = (): string => new Date().toISOString().slice(0, 10);

const INDEXES = durable('source.schema_indexes');
const times = (count: number, event: Expected): readonly Expected[] => Array.from({ length: count }, () => event);

const CALLS: Calls = {
  'GET /v1/admin/audit': {
    success: [
      signed('with the Administrator role', 200, [durable('audit.list')], async (world) => {
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        return get('/v1/admin/audit');
      }),
    ],
    refusal: [unsigned('GET', '/v1/admin/audit'), signed('without the Administrator role', 403, [queued('access.denied', 'denied')], async () => get('/v1/admin/audit'))],
  },
  'POST /v1/admin/audit/exports': {
    success: [
      signed('with the Administrator role', 201, [privileged('audit.export.create')], async (world) => {
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        return post('/v1/admin/audit/exports', { from: today(), to: today() }, newKey());
      }),
    ],
    refusal: [unsigned('POST', '/v1/admin/audit/exports', {}), signed('without the Administrator role', 403, [queued('access.denied', 'denied')], async () => post('/v1/admin/audit/exports', { from: today(), to: today() }, newKey()))],
  },
  'GET /v1/admin/sources': {
    success: [
      signed('with the Administrator role', 200, [durable('source.list')], async (world) => {
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        return get('/v1/admin/sources');
      }),
    ],
    refusal: [unsigned('GET', '/v1/admin/sources'), signed('without the Administrator role', 403, [queued('access.denied', 'denied')], async () => get('/v1/admin/sources'))],
  },
  'GET /v1/admin/overview': {
    success: [
      signed('with the Administrator role', 200, [durable('admin.overview.read')], async (world) => {
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        return get('/v1/admin/overview');
      }),
    ],
    refusal: [unsigned('GET', '/v1/admin/overview'), signed('without the Administrator role', 403, [queued('access.denied', 'denied')], async () => get('/v1/admin/overview'))],
  },
  'GET /v1/admin/teams': {
    success: [
      signed('with the Administrator role', 200, [durable('team.list')], async (world) => {
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        return get('/v1/admin/teams');
      }),
    ],
    refusal: [unsigned('GET', '/v1/admin/teams'), signed('without the Administrator role', 403, [queued('access.denied', 'denied')], async () => get('/v1/admin/teams'))],
  },
  'GET /v1/admin/teams/:id/members': {
    success: [
      signed('with the Administrator role', 200, [durable('team.members.read')], async (world) => {
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        const id = randomUUID();
        await world.app.sql("INSERT INTO teams (id, origin, name) VALUES ($1, 'local', $2)", [id, `Claims ${id}`]);
        return get(`/v1/admin/teams/${id}/members`);
      }),
    ],
    refusal: [unsigned('GET', `/v1/admin/teams/${NO_ID}/members`), signed('without the Administrator role', 403, [queued('access.denied', 'denied')], async () => get(`/v1/admin/teams/${NO_ID}/members`))],
  },
  'POST /v1/admin/teams': {
    success: [
      signed('with the Administrator role', 200, [privileged('team.create')], async (world) => {
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        return { method: 'POST', url: '/v1/admin/teams', payload: { name: `Fraud ${randomUUID()}` } };
      }),
    ],
    refusal: [unsigned('POST', '/v1/admin/teams', {}), signed('without the Administrator role', 403, [queued('access.denied', 'denied')], async () => ({ method: 'POST', url: '/v1/admin/teams', payload: {} }))],
  },
  'PUT /v1/admin/teams/:id': {
    success: [
      signed('with the Administrator role', 200, [privileged('team.rename')], async (world) => {
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        const id = randomUUID();
        await world.app.sql("INSERT INTO teams (id, origin, name) VALUES ($1, 'local', $2)", [id, `Claims ${id}`]);
        return { method: 'PUT', url: `/v1/admin/teams/${id}`, payload: { name: `Renamed ${id}`, expectedVersion: 1 } };
      }),
    ],
    refusal: [unsigned('PUT', `/v1/admin/teams/${NO_ID}`, {}), signed('without the Administrator role', 403, [queued('access.denied', 'denied')], async () => ({ method: 'PUT', url: `/v1/admin/teams/${NO_ID}`, payload: {} }))],
  },
  'DELETE /v1/admin/teams/:id': {
    success: [
      signed('with the Administrator role', 204, [privileged('team.delete')], async (world) => {
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        const id = randomUUID();
        await world.app.sql("INSERT INTO teams (id, origin, name) VALUES ($1, 'local', $2)", [id, `Claims ${id}`]);
        return { method: 'DELETE', url: `/v1/admin/teams/${id}`, headers: { 'if-match': '"1"' } };
      }),
    ],
    refusal: [unsigned('DELETE', `/v1/admin/teams/${NO_ID}`, {}), signed('without the Administrator role', 403, [queued('access.denied', 'denied')], async () => ({ method: 'DELETE', url: `/v1/admin/teams/${NO_ID}` }))],
  },
  'POST /v1/admin/teams/:id/members': {
    success: [
      signed('with the Administrator role', 200, [privileged('team.member.add')], async (world) => {
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        const id = randomUUID();
        await world.app.sql("INSERT INTO teams (id, origin, name) VALUES ($1, 'local', $2)", [id, `Claims ${id}`]);
        const person = randomUUID();
        await world.app.sql("INSERT INTO users (id, issuer, subject, display_name, role, status) VALUES ($1, 'local', $2, 'Morgan Example', 'viewer', 'active')", [person, `morgan.${person}`]);
        return { method: 'POST', url: `/v1/admin/teams/${id}/members`, payload: { userId: person, expectedVersion: 1 } };
      }),
    ],
    refusal: [unsigned('POST', `/v1/admin/teams/${NO_ID}/members`, {}), signed('without the Administrator role', 403, [queued('access.denied', 'denied')], async () => ({ method: 'POST', url: `/v1/admin/teams/${NO_ID}/members`, payload: {} }))],
  },
  'DELETE /v1/admin/teams/:id/members/:userId': {
    success: [
      signed('with the Administrator role', 204, [privileged('team.member.remove')], async (world) => {
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        const id = randomUUID();
        await world.app.sql("INSERT INTO teams (id, origin, name) VALUES ($1, 'local', $2)", [id, `Claims ${id}`]);
        const person = randomUUID();
        await world.app.sql("INSERT INTO users (id, issuer, subject, display_name, role, status) VALUES ($1, 'local', $2, 'Morgan Example', 'viewer', 'active')", [person, `morgan.${person}`]);
        await world.app.sql('INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)', [id, person]);
        return { method: 'DELETE', url: `/v1/admin/teams/${id}/members/${person}`, headers: { 'if-match': '"1"' } };
      }),
    ],
    refusal: [unsigned('DELETE', `/v1/admin/teams/${NO_ID}/members/${NO_ID}`, {}), signed('without the Administrator role', 403, [queued('access.denied', 'denied')], async () => ({ method: 'DELETE', url: `/v1/admin/teams/${NO_ID}/members/${NO_ID}` }))],
  },
  'GET /v1/admin/users': {
    success: [
      signed('with the Administrator role', 200, [durable('user.list')], async (world) => {
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        return get('/v1/admin/users');
      }),
    ],
    refusal: [unsigned('GET', '/v1/admin/users'), signed('without the Administrator role', 403, [queued('access.denied', 'denied')], async () => get('/v1/admin/users'))],
  },
  'GET /v1/admin/invites': {
    success: [
      signed('with the Administrator role', 200, [durable('user.invite.list')], async (world) => {
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        return get('/v1/admin/invites');
      }),
    ],
    refusal: [unsigned('GET', '/v1/admin/invites'), signed('without the Administrator role', 403, [queued('access.denied', 'denied')], async () => get('/v1/admin/invites'))],
  },
  'DELETE /v1/admin/invites/:id': {
    success: [
      signed('with the Administrator role', 204, [privileged('user.invite.revoke')], async (world) => {
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        const id = randomUUID();
        await world.app.sql(`INSERT INTO user_invites (id, purpose, login_name, display_name, role, token_hash, created_by, created_at, expires_at) VALUES ($1, 'invite', 'open.invite', 'Morgan Example', 'viewer', sha256($2::bytea), $3, now(), now() + interval '1 hour')`, [id, id, world.session.userId]);
        return { method: 'DELETE', url: `/v1/admin/invites/${id}` };
      }),
    ],
    refusal: [unsigned('DELETE', `/v1/admin/invites/${randomUUID()}`, {}), signed('without the Administrator role', 403, [queued('access.denied', 'denied')], async () => ({ method: 'DELETE', url: `/v1/admin/invites/${randomUUID()}` }))],
  },
  'GET /v1/admin/policies/limits': {
    success: [
      signed('with the Administrator role and a grant on the source', 200, [durable('admin.limits.read')], async (world) => {
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        return get('/v1/admin/policies/limits?sourceId=demo');
      }),
    ],
    refusal: [
      unsigned('GET', '/v1/admin/policies/limits?sourceId=demo'),
      signed('without the Administrator role', 403, [queued('access.denied', 'denied')], async () => get('/v1/admin/policies/limits?sourceId=demo')),
      signed('of a source that is not configured', 404, [queued('admin.limits.read', 'denied')], async (world) => {
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        return get('/v1/admin/policies/limits?sourceId=absent');
      }),
    ],
  },
  'GET /v1/admin/users/:id/grants': {
    success: [
      signed('with the Administrator role', 200, [durable('user.grants.read')], async (world) => {
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        return get(`/v1/admin/users/${world.session.userId}/grants`);
      }),
    ],
    refusal: [unsigned('GET', `/v1/admin/users/${NO_ID}/grants`), signed('without the Administrator role', 403, [queued('access.denied', 'denied')], async () => get(`/v1/admin/users/${NO_ID}/grants`))],
  },
  'PUT /v1/admin/users/:id/role': {
    success: [
      signed('with the Administrator role', 200, [privileged('user.role.changed')], async (world) => {
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        const id = randomUUID();
        await world.app.sql("INSERT INTO users (id, issuer, subject, display_name, role, status) VALUES ($1, 'local', $2, 'Morgan Example', 'viewer', 'active')", [id, `morgan.${id}`]);
        return { method: 'PUT', url: `/v1/admin/users/${id}/role`, payload: { role: 'investigator', expectedVersion: 1 } };
      }),
      signed('of an Administrator with an open invite they issued', 200, [privileged('user.role.changed'), privileged('user.invite.revoke')], async (world) => {
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        const id = randomUUID();
        await world.app.sql("INSERT INTO users (id, issuer, subject, display_name, role, status) VALUES ($1, 'local', $2, 'Morgan Example', 'administrator', 'active')", [id, `morgan.${id}`]);
        await world.app.sql(`INSERT INTO user_invites (id, purpose, login_name, display_name, role, token_hash, created_by, created_at, expires_at) VALUES (gen_random_uuid(), 'invite', 'demoted.invite', 'Morgan Example', 'viewer', sha256(gen_random_uuid()::text::bytea), $1, now(), now() + interval '1 hour')`, [id]);
        return { method: 'PUT', url: `/v1/admin/users/${id}/role`, payload: { role: 'investigator', expectedVersion: 1 } };
      }),
      signed('of an Administrator with an open recovery link they issued', 200, [privileged('user.role.changed'), privileged('user.recovery_link.revoke')], async (world) => {
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        const id = randomUUID();
        await world.app.sql("INSERT INTO users (id, issuer, subject, display_name, role, status) VALUES ($1, 'local', $2, 'Morgan Example', 'administrator', 'active')", [id, `morgan.${id}`]);
        await world.app.sql(`INSERT INTO user_invites (id, purpose, user_id, token_hash, created_by, created_at, expires_at) VALUES (gen_random_uuid(), 'password_reset', $2, sha256(gen_random_uuid()::text::bytea), $1, now(), now() + interval '1 hour')`, [id, world.session.userId]);
        return { method: 'PUT', url: `/v1/admin/users/${id}/role`, payload: { role: 'investigator', expectedVersion: 1 } };
      }),
    ],
    refusal: [unsigned('PUT', `/v1/admin/users/${NO_ID}/role`, {}), signed('without the Administrator role', 403, [queued('access.denied', 'denied')], async () => ({ method: 'PUT', url: `/v1/admin/users/${NO_ID}/role`, payload: {} }))],
  },
  'POST /v1/admin/users/:id/reset-password': {
    success: [
      signed('with the Administrator role', 200, [privileged('user.password_reset')], async (world) => {
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        const account = await world.app.account(`morgan.${randomUUID().slice(0, 8)}`, 'viewer');
        return { method: 'POST', url: `/v1/admin/users/${account.id}/reset-password`, payload: {} };
      }),
    ],
    refusal: [unsigned('POST', `/v1/admin/users/${NO_ID}/reset-password`, {}), signed('without the Administrator role', 403, [queued('access.denied', 'denied')], async () => ({ method: 'POST', url: `/v1/admin/users/${NO_ID}/reset-password`, payload: {} }))],
  },
  'POST /v1/admin/users/:id/reset-mfa': {
    success: [
      signed('with the Administrator role', 200, [privileged('user.authenticator_reset')], async (world) => {
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        const account = await world.app.account(`morgan.${randomUUID().slice(0, 8)}`, 'viewer');
        return { method: 'POST', url: `/v1/admin/users/${account.id}/reset-mfa`, payload: {} };
      }),
    ],
    refusal: [unsigned('POST', `/v1/admin/users/${NO_ID}/reset-mfa`, {}), signed('without the Administrator role', 403, [queued('access.denied', 'denied')], async () => ({ method: 'POST', url: `/v1/admin/users/${NO_ID}/reset-mfa`, payload: {} }))],
  },
  'POST /v1/admin/users/:id/disable': {
    success: [
      signed('with the Administrator role', 200, [privileged('user.disable')], async (world) => {
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        const id = randomUUID();
        await world.app.sql("INSERT INTO users (id, issuer, subject, display_name, role, status) VALUES ($1, 'local', $2, 'Morgan Example', 'viewer', 'active')", [id, `morgan.${id}`]);
        return { method: 'POST', url: `/v1/admin/users/${id}/disable`, payload: { expectedVersion: 1 } };
      }),
      signed('of a person with an open invite they issued', 200, [privileged('user.disable'), privileged('user.invite.revoke')], async (world) => {
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        const id = randomUUID();
        await world.app.sql("INSERT INTO users (id, issuer, subject, display_name, role, status) VALUES ($1, 'local', $2, 'Morgan Example', 'administrator', 'active')", [id, `morgan.${id}`]);
        await world.app.sql(`INSERT INTO user_invites (id, purpose, login_name, display_name, role, token_hash, created_by, created_at, expires_at) VALUES (gen_random_uuid(), 'invite', 'issued.invite', 'Morgan Example', 'viewer', sha256(gen_random_uuid()::text::bytea), $1, now(), now() + interval '1 hour')`, [id]);
        return { method: 'POST', url: `/v1/admin/users/${id}/disable`, payload: { expectedVersion: 1 } };
      }),
      signed('of a person with an open recovery link they issued', 200, [privileged('user.disable'), privileged('user.recovery_link.revoke')], async (world) => {
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        const id = randomUUID();
        await world.app.sql("INSERT INTO users (id, issuer, subject, display_name, role, status) VALUES ($1, 'local', $2, 'Morgan Example', 'administrator', 'active')", [id, `morgan.${id}`]);
        await world.app.sql(`INSERT INTO user_invites (id, purpose, user_id, token_hash, created_by, created_at, expires_at) VALUES (gen_random_uuid(), 'password_reset', $2, sha256(gen_random_uuid()::text::bytea), $1, now(), now() + interval '1 hour')`, [id, world.session.userId]);
        return { method: 'POST', url: `/v1/admin/users/${id}/disable`, payload: { expectedVersion: 1 } };
      }),
    ],
    refusal: [unsigned('POST', `/v1/admin/users/${NO_ID}/disable`, {}), signed('without the Administrator role', 403, [queued('access.denied', 'denied')], async () => ({ method: 'POST', url: `/v1/admin/users/${NO_ID}/disable`, payload: {} }))],
  },
  'POST /v1/admin/users/:id/enable': {
    success: [
      signed('with the Administrator role', 200, [privileged('user.enable')], async (world) => {
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        const id = randomUUID();
        await world.app.sql("INSERT INTO users (id, issuer, subject, display_name, role, status) VALUES ($1, 'local', $2, 'Morgan Example', 'viewer', 'disabled')", [id, `morgan.${id}`]);
        return { method: 'POST', url: `/v1/admin/users/${id}/enable`, payload: { expectedVersion: 1 } };
      }),
    ],
    refusal: [unsigned('POST', `/v1/admin/users/${NO_ID}/enable`, {}), signed('without the Administrator role', 403, [queued('access.denied', 'denied')], async () => ({ method: 'POST', url: `/v1/admin/users/${NO_ID}/enable`, payload: {} }))],
  },
  'POST /v1/admin/users/:id/transfer-investigations': {
    success: [
      signed('of a disabled account that owns an investigation', 200, [privileged('user.investigations.transfer'), privileged('investigation.transfer')], async (world) => {
        const investigation = await openInvestigation(world);
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        const [leaver, heir] = [randomUUID(), randomUUID()];
        await world.app.sql("INSERT INTO users (id, issuer, subject, display_name, role, status) VALUES ($1, 'local', $2, 'Morgan Example', 'investigator', 'disabled')", [leaver, `morgan.${leaver}`]);
        await world.app.sql("INSERT INTO users (id, issuer, subject, display_name, role, status) VALUES ($1, 'local', $2, 'Riley Example', 'investigator', 'active')", [heir, `riley.${heir}`]);
        await world.app.sql('UPDATE investigations SET owner_id = $1 WHERE id = $2', [leaver, investigation]);
        return { method: 'POST', url: `/v1/admin/users/${leaver}/transfer-investigations`, payload: { toUserId: heir, expectedVersion: 1 } };
      }),
    ],
    refusal: [unsigned('POST', `/v1/admin/users/${NO_ID}/transfer-investigations`, {}), signed('without the Administrator role', 403, [queued('access.denied', 'denied')], async () => ({ method: 'POST', url: `/v1/admin/users/${NO_ID}/transfer-investigations`, payload: {} }))],
  },
  'PUT /v1/admin/users/:id/grants': {
    success: [
      signed('with the Administrator role', 200, [privileged('admin.grants.update')], async (world) => {
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        const [person] = await world.app.sql('SELECT grants_version FROM users WHERE id = $1', [world.session.userId]);
        return { method: 'PUT', url: `/v1/admin/users/${world.session.userId}/grants`, payload: { expectedVersion: Number(person?.['grants_version']), changes: [{ sourceId: 'demo', held: false, sensitive: false }] } };
      }),
    ],
    refusal: [unsigned('PUT', `/v1/admin/users/${NO_ID}/grants`, {}), signed('without the Administrator role', 403, [queued('access.denied', 'denied')], async () => ({ method: 'PUT', url: `/v1/admin/users/${NO_ID}/grants`, payload: {} }))],
  },
  'POST /v1/admin/users': {
    success: [
      signed('with the Administrator role', 200, [privileged('user.invite')], async (world) => {
        await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
        return { method: 'POST', url: '/v1/admin/users', payload: { name: 'Morgan Example', email: 'morgan.example@example.com', signInName: `morgan.${randomUUID().slice(0, 8)}`, role: 'investigator' } };
      }),
    ],
    refusal: [unsigned('POST', '/v1/admin/users', {}), signed('without the Administrator role', 403, [queued('access.denied', 'denied')], async () => ({ method: 'POST', url: '/v1/admin/users', payload: {} }))],
  },
  'GET /v1/sources': {
    success: [
      signed('of a signed-in person', 200, [], async () => get('/v1/sources')),
      // the figures of a stored test are handed out with no event of their own
      needing(
        'tested source',
        signed(
          'after a source was tested',
          200,
          [],
          async (world) => {
            await ok(world, { method: 'POST', url: '/v1/sources/demo/test' });
            return get('/v1/sources');
          },
          (answer) => expect(answer.json()).toMatchObject({ items: [{ id: 'demo', lastTest: { outcome: expect.any(String) } }] }),
        ),
      ),
    ],
    refusal: [unsigned('GET', '/v1/sources')],
  },
  'GET /v1/sources/:id/profile': {
    success: [signed('of a source', 200, [], async () => get('/v1/sources/demo/profile'))],
    refusal: [unsigned('GET', '/v1/sources/demo/profile'), unknownSource('source.profile', async () => get(`/v1/sources/${OTHER}/profile`))],
  },
  'POST /v1/sources/:id/test': {
    success: [
      needing('tested source', {
        ...signed(
          'of a source that fits its mapping',
          200,
          // the duplicates are looked for once for each entity type, and the degree is probed once for each end of each relationship type
          [durable('source.capabilities'), durable('source.privileges', 'failed'), durable('source.schema_tokens'), INDEXES, ...times(4, durable('source.stable_id_duplicates')), ...times(4, durable('source.degree_probe'))],
          async () => ({ method: 'POST', url: '/v1/sources/demo/test' }),
        ),
        // a check of the login's privileges that failed keeps its own answer: the report, with nothing verified
        unrecorded: { 'source.privileges failed': (answer) => expect(answer.json()).toMatchObject({ outcome: 'warn', readOnlyCheck: 'not-verified', loginCanWrite: null }) },
      }),
    ],
    refusal: [unsigned('POST', '/v1/sources/demo/test'), unknownSource('source.test', async () => ({ method: 'POST', url: `/v1/sources/${OTHER}/test` }))],
  },
  'GET /v1/templates': {
    success: [signed('of a source', 200, [], async () => get('/v1/templates?sourceId=demo'))],
    refusal: [unsigned('GET', '/v1/templates?sourceId=demo'), unknownSource('template.list', async () => get(`/v1/templates?sourceId=${OTHER}`))],
  },
  'POST /v1/templates/:id/run': masked('of what a widget shares', 200, [INDEXES, durable('entity.shared_attribute_count'), durable('entity.shared_attribute_run')], templateRun('shared-gizmos'), {
    success: [signed('of what a widget is linked to', 200, [INDEXES, durable('entity.linked_entities_count'), durable('entity.linked_entities_run')], templateRun('linked-gizmos')), repeated(templateRun('shared-gizmos'))],
    refusal: [unsigned('POST', '/v1/templates/shared-gizmos/run', { sourceId: 'demo', params: { ref: REF } }), unknownSource('entity.template_run', templateRun('shared-gizmos', OTHER))],
  }),
  'GET /v1/watchlists': {
    success: [signed('of a signed-in person', 200, [], async () => get('/v1/watchlists'))],
    refusal: [unsigned('GET', '/v1/watchlists')],
  },
  'GET /v1/entities/:sourceId/:entityType/:stableId': {
    success: [signed('of a widget', 200, [INDEXES, durable('entity.load')], readsEntity, showsWidget), revealing(200, [INDEXES, durable('entity.load')], readsEntity, holdsOwner)],
    refusal: [
      unsigned('GET', entityUrl),
      unknownSource('entity.load', async () => get(`/v1/entities/${OTHER}/widget/W-1`)),
      signed('of a widget that is not there', 404, [INDEXES, durable('entity.load')], async () => get(`/v1/entities/demo/widget/${ABSENT}`)),
      notRevealing(200, [INDEXES, durable('entity.load')], readsEntity, hidesOwner),
    ],
  },
  'POST /v1/entities/lookup': {
    success: [signed('of a widget', 200, [INDEXES, durable('entity.load')], looksUp, showsWidget), revealing(200, [INDEXES, durable('entity.load')], looksUp, holdsOwner)],
    refusal: [
      unsigned('POST', '/v1/entities/lookup', { sourceId: 'demo', ref: REF }),
      unknownSource('entity.load', async () => post('/v1/entities/lookup', { sourceId: OTHER, ref: REF })),
      notRevealing(200, [INDEXES, durable('entity.load')], looksUp, hidesOwner),
    ],
  },
  'GET /v1/edges/:ref': masked('of a stored relationship', 200, [INDEXES, durable('edge.load')], async () => get(edgeUrl(STORED)), {
    success: [
      signed('of an aggregate', 200, [INDEXES, durable('edge.aggregate_summary'), durable('edge.aggregate_sample')], async () => get(edgeUrl({ sourceId: 'demo', aggregate: { type: 'USES', from: ANCHOR, to: { sourceId: 'demo', entityType: 'handle', stableId: 'H-1' } } }))),
      signed('of a derived relationship', 200, [INDEXES, durable('edge.derived_support')], async () => get(edgeUrl({ sourceId: 'demo', derived: { ruleId: 'shared-gizmo', from: ANCHOR, to: { ...ANCHOR, stableId: 'W-2' } } }))),
    ],
    refusal: [
      unsigned('GET', edgeUrl(STORED)),
      unknownSource('edge.load', async () => get(edgeUrl({ ...STORED, sourceId: OTHER }))),
      signed('of a relationship that is not there', 404, [INDEXES, durable('edge.load')], async () => get(edgeUrl({ ...STORED, stableId: 'L-absent' }))),
    ],
  }),
  'GET /v1/source-links/:ref': masked('of an entity', 302, [INDEXES, durable('entity.load'), durable('source.link')], async () => get(linkUrl(entityLink)), {
    success: [
      signed('of a relationship', 302, [INDEXES, durable('edge.load'), durable('source.link')], async () => get(`${linkUrl({ form: 'stored', ref: STORED })}?record=${RECORD}`), (answer) => expect(answer.headers['location']).toBe(`https://${RECORDS_HOST}/r/${RECORD}`)),
    ],
    refusal: [
      unsigned('GET', linkUrl(entityLink)),
      unknownSource('source.link', async () => get(linkUrl({ form: 'entity', ref: { ...ANCHOR, sourceId: OTHER } }), JSON_ONLY)),
      signed('followed from another site', 404, [queued('source.link', 'denied')], async () => get(linkUrl(entityLink), { ...JSON_ONLY, 'sec-fetch-site': 'cross-site' })),
    ],
  }),
  'POST /v1/search/entities': masked('of a text', 200, [INDEXES, ...SEARCH_EVENTS], searches, {
    holdsValues: true,
    refusal: [unsigned('POST', '/v1/search/entities', SEARCH), unknownSource('entity.search', async () => post('/v1/search/entities', { ...SEARCH, sourceId: OTHER }))],
  }),
  'POST /v1/search/entities/more': masked('of the exact matches', 200, [INDEXES, durable('entity.search')], moreOf('exact'), {
    success: [
      signed('of the related records', 200, [INDEXES, durable('entity.search_related'), durable('entity.search_context')], moreOf('related')),
      signed('of the evidence', 200, [INDEXES, durable('entity.search_evidence')], moreOf('evidence')),
    ],
    refusal: [
      unsigned('POST', '/v1/search/entities/more', { ...SEARCH, group: 'exact', cursor: 'not-a-cursor' }),
      unknownSource('entity.search', async () => post('/v1/search/entities/more', { ...SEARCH, sourceId: OTHER, group: 'exact', cursor: 'not-a-cursor' })),
    ],
  }),
  'POST /v1/graph/expand': masked('that finds a neighbor', 200, [INDEXES, durable('graph.expand')], expandOf('W-1'), {
    holdsValues: true,
    success: [signed('that finds nothing', 200, [INDEXES, durable('graph.expand'), durable('entity.load')], expandOf(LONE))],
    refusal: [
      unsigned('POST', '/v1/graph/expand', { sourceId: 'demo', ref: REF, neighborTypes: ['gizmo'], direction: 'out' }),
      unknownSource('graph.expand', async () => post('/v1/graph/expand', { sourceId: OTHER, ref: REF, neighborTypes: ['gizmo'], direction: 'out' })),
    ],
  }),
  'POST /v1/graph/preview-expansion': masked('of a widget', 200, [INDEXES, durable('entity.degree_preview')], previewOf(REF), {
    success: [signed('of a type with no relationship', 200, [INDEXES, durable('entity.load')], previewOf({ entityType: 'island', stableId: 'I-1' }))],
    refusal: [unsigned('POST', '/v1/graph/preview-expansion', { sourceId: 'demo', ref: REF }), unknownSource('entity.degree_preview', async () => post('/v1/graph/preview-expansion', { sourceId: OTHER, ref: REF }))],
  }),
  'POST /v1/graph/derived-neighbors': masked('that finds a neighbor', 200, [INDEXES, durable('entity.derived_rule_run')], derivedOf('W-1'), {
    success: [signed('that finds nothing', 200, [INDEXES, durable('entity.derived_rule_run'), durable('entity.load')], derivedOf(LONE))],
    refusal: [unsigned('POST', '/v1/graph/derived-neighbors', { sourceId: 'demo', ref: REF }), unknownSource('entity.derived_rule_run', async () => post('/v1/graph/derived-neighbors', { sourceId: OTHER, ref: REF }))],
  }),
  // coverage counts from what earlier previews left behind: it reads no source, so no index either
  'POST /v1/graph/coverage': masked('of a widget', 200, [durable('entity.degree_preview')], coverageOf('demo'), {
    refusal: [unsigned('POST', '/v1/graph/coverage', { sourceId: 'demo', entities: [{ ref: ANCHOR, loadedRelationships: 0, loadedQuality: 'exact' }] }), unknownSource('entity.degree_preview', coverageOf(OTHER))],
  }),
  'POST /v1/graph/paths': masked('between two entities', 200, [INDEXES, durable('graph.shortest_paths_count'), durable('graph.shortest_paths_run')], pathsIn('demo'), {
    refusal: [unsigned('POST', '/v1/graph/paths', { sourceId: 'demo', from: REF, to: { entityType: 'gizmo', stableId: 'GZ-1' }, relTypes: ['LINKS'], maxHops: 2, limit: 5 }), unknownSource('graph.shortest_paths_run', pathsIn(OTHER))],
  }),
  'POST /v1/graph/read-refs': masked('of an entity and a relationship', 200, [INDEXES, durable('entity.load'), durable('edge.load'), durable('graph.read_refs')], readRefsIn('demo'), {
    refusal: [unsigned('POST', '/v1/graph/read-refs', { sourceId: 'demo', entities: [ANCHOR] }), unknownSource('graph.read_refs', readRefsIn(OTHER))],
  }),
  'GET /v1/lookup/destinations': {
    success: [signed('of a source', 200, [], async () => get('/v1/lookup/destinations?sourceId=demo'))],
    refusal: [unsigned('GET', '/v1/lookup/destinations?sourceId=demo'), unknownSource('lookup.destinations', async () => get(`/v1/lookup/destinations?sourceId=${OTHER}`))],
  },
  'POST /v1/lookup/prepare': masked('of a widget', 200, [INDEXES, durable('entity.load')], prepares, {
    refusal: [
      unsigned('POST', '/v1/lookup/prepare', askedOf(NO_ID)),
      signed('for an investigation that is not there', 404, [], async () => post('/v1/lookup/prepare', askedOf(NO_ID))),
      signed('by a Viewer', 403, [queued('lookup.prepare', 'denied')], asViewer(prepares)),
      signed('after the grant on the source was lost', 404, [queued('lookup.prepare', 'denied')], withoutGrant(prepares)),
    ],
  }),
  'POST /v1/lookup/send': firstAnswers(masked('of what was approved', 200, [INDEXES, ...SEND_EVENTS], sends, {
    success: [signed('to a destination whose address holds the marker', 200, [INDEXES, ...SEND_EVENTS], sends, sentMarked)],
    refusal: [
      unsigned('POST', '/v1/lookup/send', { approvalToken: 'not-a-token' }),
      // the subject is read again before the approval is found to be used
      signed('with an approval already used', 409, [INDEXES, durable('entity.load')], async (world, mask) => {
        const sent = await sends(world, mask);
        await ok(world, sent);
        return sent;
      }),
      signed('by a Viewer', 403, [queued('lookup.send', 'denied')], asViewer(sends)),
    ],
  }), SEND_UNRECORDED),
  'POST /v1/lookup/deny': {
    success: [signed('of what was prepared', 200, [queued('lookup.approval', 'refused')], async (world) => post('/v1/lookup/deny', { approvalToken: await approval(world, undefined) }))],
    refusal: [unsigned('POST', '/v1/lookup/deny', { approvalToken: 'not-a-token' }), signed('with a token that was not issued', 400, [], async () => post('/v1/lookup/deny', { approvalToken: 'not-a-token' }))],
  },
  'POST /v1/patterns/validate': {
    success: [signed('of a definition', 200, [], definitionSent('/v1/patterns/validate'))],
    refusal: [unsigned('POST', '/v1/patterns/validate', { sourceId: 'demo', definition: DEFINITION }), unknownSource('pattern.validate', definitionSent('/v1/patterns/validate', OTHER))],
  },
  'POST /v1/patterns/preview': {
    success: [signed('of a definition', 200, [], definitionSent('/v1/patterns/preview'))],
    refusal: [unsigned('POST', '/v1/patterns/preview', { sourceId: 'demo', definition: DEFINITION }), unknownSource('pattern.preview', definitionSent('/v1/patterns/preview', OTHER))],
  },
  'POST /v1/patterns/run': masked('of a definition', 200, [INDEXES, ...PATTERN_EVENTS], patternRun(), {
    success: [repeated(patternRun())],
    refusal: [unsigned('POST', '/v1/patterns/run', { sourceId: 'demo', definition: DEFINITION, anchor: REF }), unknownSource('pattern.run', patternRun(OTHER))],
  }),
  'POST /v1/patterns/:id/run': masked('of a saved definition', 200, [INDEXES, ...PATTERN_EVENTS], savedRun, {
    success: [repeated(savedRun)],
    refusal: [
      unsigned('POST', `/v1/patterns/${NO_ID}/run`, { anchor: REF }),
      signed('of a pattern that is not there', 404, [], async () => post(`/v1/patterns/${NO_ID}/run`, { anchor: REF }, newKey())),
      signed('after the grant on the source was lost', 404, [queued('pattern.run', 'denied')], withoutGrant(savedRun)),
    ],
  }),
};

/**
 * The routes that read nothing from a source and still record a request for values, which the table's row does not name, so the check of the calls against the table cannot state it: proved
 * here, outside it.
 */
const BESIDE_THE_TABLE: Calls = Object.fromEntries(
  ['validate', 'preview'].map((part) => [
    `POST /v1/patterns/${part}`,
    { success: [revealing(200, [], definitionSent(`/v1/patterns/${part}`))], refusal: [notRevealing(200, [], definitionSent(`/v1/patterns/${part}`))] },
  ]),
);

describe('the source read routes', () => {
  it('have a call for each row, which expects what the table says', () => {
    expect(eventProblems(ROUTE_GROUPS['source reads'].rows, CALLS, ROUTE_RULES)).toEqual([]);
  });

  it('expect, refusals included, only what the events table says, and are refused at each row', () => {
    expect(documentProblems(ROUTE_GROUPS['source reads'].rows, CALLS, GUIDE, ROUTE_RULES)).toEqual([]);
  });

  it.each([...callsOf(ROUTE_GROUPS['source reads'].rows, CALLS), ...callsOf(Object.keys(BESIDE_THE_TABLE), BESIDE_THE_TABLE)])('$row adds the rows expected: $what', async ({ row: route, call }) => {
    const app = await install('user_based', setupOf(NEEDS.get(call)));
    await proveCall(app, call);
  });

  it.each(waitedOn(ROUTE_GROUPS['source reads'].rows, CALLS))('$row ($what) does not answer before $written is stored', async ({ call, written }) => {
    await proveWaits(await install('user_based', setupOf(NEEDS.get(call))), call, written);
  });
});

/** A widget whose stable ID is personal data: it is answered by a token, and its value is sent to the source alone. */
const KEYED_ID = marked('W-keyed');
const KEYED_WIDGET = widgetOf(KEYED_ID);
const KEYED = { ...DECLARES, entities: [{ ...WIDGET_TYPE, pii: [...WIDGET_TYPE.pii, { property: 'widgetId', class: 'text' }], link_carries_value: true }, ...DECLARES.entities.slice(1)] };

function keyedGraph(call: ExecuteCall): ExecuteOutcome | undefined {
  const { templateId, parameters } = call;
  if (templateId === SEARCH_EXACT_ID) return found({ n: KEYED_WIDGET, entityTypes: ['widget'] });
  if (templateId === SEARCH_RELATED_ID || templateId === SEARCH_EVIDENCE_ID) return found();
  if (templateId === 'entity-load') return entityRows(KEYED_WIDGET);
  if (templateId === 'entity-load-many') return found(...listOf(parameters['refs']).map((_ref, i) => ({ i, dup: false, n: KEYED_WIDGET })));
  if (templateId.startsWith('expand')) return found({ a: KEYED_WIDGET, m: GIZMO, rel: linkOf(KEYED_WIDGET, 'L-1'), phase: 2, ts: WHEN, id: 'L-1', rtype: 'LINKS', dir: 'out', ntype: null, flag: null, members: null, first: null });
  return graph(call);
}

describe('the source reads of a person', () => {
  it('send the source the text typed and a stable ID marked as personal data, and no stored event or log line holds either', async () => {
    const app = await install('user_based', { env, declares: KEYED, answers: keyedGraph });
    const world: World = { app, session: await app.signIn(app.people.first) };
    const searched = searchResultSchema.parse((await ok(world, post('/v1/search/entities', SEARCH))).json());
    const token = searched.exactMatches[0]?.ref.stableId ?? '';
    expect(token).not.toBe('');
    expect(token).not.toContain(KEYED_ID);
    const ref = { entityType: 'widget', stableId: token };
    await ok(world, get(`/v1/entities/demo/widget/${encodeURIComponent(token)}`));
    const opened = openInvestigationResponseSchema.parse((await ok(world, post('/v1/investigations', { sourceId: 'demo', caseRef: marked('case'), entity: { sourceId: 'demo', ...ref } }))).json());
    await ok(world, post('/v1/graph/expand', { sourceId: 'demo', ref, neighborTypes: ['gizmo'], direction: 'out' }));
    await ok(world, post(`/v1/investigations/${opened.investigation.id}/exports`, { kind: 'view', format: 'json', entities: [{ sourceId: 'demo', ...ref }] }, newKey()));

    const asked = JSON.stringify(app.executor.calls.map((call) => call.parameters));
    expect(asked).toContain(NEEDLE);
    expect(asked).toContain(KEYED_ID);
    await settled(app);
    await expectNothingMarked(app.database);
  });
});
