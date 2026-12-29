import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { AGENT_RUN_ENDED_STATES, ERROR_TABLE, agentRunStartResponseSchema, agentRunStatusResponseSchema, communityDecision, edgeRefSegmentOf, entityViewKey, type EvidencePackStore, type PolicyProvider } from '@neburyx/contracts';
import { createCaptureRoute, createPackDownloadRoute, createPackReadRoute, readPack } from '@neburyx/ee-evidence';
import { createStubEvidencePackStore, testSigner } from '@neburyx/ee-evidence/testing';
import { parseScreeningList } from '@neburyx-kit/screening';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { AuditEvent, AuditSink, Seams } from '../seams/seams.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { PATHS, SUMMARY, type Path } from '../testing/ai-delivery-paths.js';
import { selectiveWriter, startDeliveryRig } from '../testing/ai-delivery-rig.js';
import { removeAskFolders } from '../testing/ask-folder.js';
import { el, exportWebRoot, linkRef, startExportRig } from '../testing/export-rig.js';
import { plainNode, plainRelationship } from '../testing/normalize-fixtures.js';
import { searchModelOf, type StoredNode, type StoredRelationship } from '../testing/search-fixtures.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { makeToken } from '../reference/token.js';
import { TEST_REFERENCE_KEYS } from '../testing/gate.js';
import { FUZZ_ENTITIES, FUZZ_MAPPING, FUZZ_RELATIONSHIPS, FUZZ_SOURCE, FUZZ_TEXT, FUZZ_TIGHT_SOURCE, respond, startFuzzRig } from '../testing/fuzz-rig.js';
import { restrictingPolicy, ruleDigestForTest } from '../testing/hidden-types-fixtures.js';
import { ANSWERINGS, hostileSource, knownBy, type Answering, type HiddenRecord } from '../testing/hostile-source.js';
import { READ_CASES } from '../testing/masking-sweep.js';
import { differing, given, holding, outcomes, recorder, stable, type Answer, type Drive } from '../testing/observed.js';
import { fixtureList } from '../testing/watchlists.js';
import { createWatchlistRegistry } from '../watchlists/registry.js';

afterAll(() => {
  rmSync(exportWebRoot, { recursive: true, force: true });
  removeAskFolders();
});

const person = LOCAL_IDENTITY.principal.id;
const OVERSEER = '0192f000-0000-7000-8000-000000000002';
const WARNINGS = 'a warning of the gate';

/** The log lines, with the warning the gate writes for a row it refuses apart: it is the one thing a failed read does not leave. */
function logsOf(lines: readonly string[]): Record<string, unknown> {
  const refusal = (line: string): boolean => line.includes('"event":"gate.hidden_record"');
  return { 'a log line': lines.filter((line) => !refusal(line)), [WARNINGS]: lines.filter(refusal) };
}

const without = (drive: Drive, place: string): Drive => ({ ...drive, kept: Object.fromEntries(Object.entries(drive.kept).filter(([where]) => where !== place)) });

async function driven(drive: (answering: Answering) => Promise<Drive>): Promise<Record<Answering, Drive>> {
  const drives: [Answering, Drive][] = [];
  for (const answering of ANSWERINGS) drives.push([answering, await drive(answering)]);
  return Object.fromEntries(drives) as Record<Answering, Drive>;
}

function once<K, V>(make: (key: K) => Promise<V>): (key: K) => Promise<V> {
  const made = new Map<K, Promise<V>>();
  return (key) => {
    const next = made.get(key) ?? make(key);
    made.set(key, next);
    return next;
  };
}

interface Part {
  readonly requests: readonly string[];
  readonly kept?: readonly string[];
}

function shownBy(record: HiddenRecord, drive: Drive, { requests, kept = [] }: Part): string[] {
  const own = drive.answers.filter((answer) => requests.includes(answer.name));
  expect(own.map((answer) => answer.name)).not.toEqual([]);
  return holding(knownBy(record), { answers: own, kept: Object.fromEntries(Object.entries(drive.kept).filter(([where]) => kept.includes(where))) });
}

/** How the requests of a drive over the source with hidden records differ from those over an honest one. */
interface Changes {
  /** The requests the source answers with a hidden record, and what each gets. */
  readonly refused: Readonly<Record<string, string>>;
  /** Requests that are not made, because the answer that names what they read was refused. */
  readonly notMade?: readonly string[];
  /** Requests the source gives no hidden record that are still answered differently, because an earlier one was refused, and what each gets. */
  readonly follows?: Readonly<Record<string, string>>;
}

const nameOf = (line: string): string => line.slice(0, line.lastIndexOf(': '));

const REFUSED = '500 INTERNAL_ERROR';
const refused = (...requests: readonly string[]): Record<string, string> => Object.fromEntries(requests.map((request) => [request, REFUSED]));
const withoutGroups = (...groups: readonly string[]): string => ['200', ...groups.map((group) => `without ${group} INTERNAL_ERROR`)].join(' ');

/** What a refused read is answered with, whatever the source returned. */
const REFUSAL = { code: 'INTERNAL_ERROR', message: ERROR_TABLE.INTERNAL_ERROR.message, retryable: ERROR_TABLE.INTERNAL_ERROR.retryable };
const GATE_WARNING = { event: 'gate.hidden_record', templateId: expect.any(String), msg: 'gate read returned a record its statement should have left out' };

const groupShape = z.looseObject({ hits: z.unknown().optional(), nodes: z.unknown().optional(), count: z.unknown().optional(), nextCursor: z.unknown().optional() });

const searchedShape = groupShape.extend({
  exact: z.unknown().optional(),
  counts: z.looseObject({ exact: z.unknown().optional() }).optional(),
  exactNextCursor: z.unknown().optional(),
  startsWith: groupShape.optional(),
  evidence: groupShape.optional(),
  failures: z.array(z.looseObject({ group: z.enum(['exact', 'startsWith', 'evidence']) })).optional(),
  failure: z.looseObject({ group: z.string() }).optional(),
});

/** A refusal holds no more than the refusal: no detail beside an error, and no row, count or cursor for a group of a search that could not be read. */
function expectBare({ status, body }: Answer): void {
  if (status === 500) return void expect(JSON.parse(body)).toEqual({ error: { ...REFUSAL, traceId: expect.any(String) } });
  const last = body.trim().split('\n').at(-1) ?? '';
  if (last.includes('"event":"error"')) return void expect(JSON.parse(last)).toEqual({ event: 'error', ...REFUSAL, traceId: expect.any(String) });
  if (!body.startsWith('{') || !body.includes('"failure')) return;
  const read = searchedShape.parse(JSON.parse(body));
  const unread = (rows: unknown, count: unknown, cursor: unknown): void => {
    expect([rows, cursor]).toEqual([[], undefined]);
    expect(count).toEqual({ quality: 'unknown', scope: expect.any(String) });
  };
  if (read.failure !== undefined) unread(read.hits ?? read.nodes, read.count, read.nextCursor);
  for (const { group } of read.failures ?? []) {
    if (group === 'exact') unread(read.exact, read.counts?.exact, read.exactNextCursor);
    else unread(read[group]?.hits ?? read[group]?.nodes, read[group]?.count, read[group]?.nextCursor);
  }
}

/** Holds the drive over the source with hidden records to the two that have none. */
function showsNothing(record: HiddenRecord, { honestly, failing, hidden }: Record<Answering, Drive>, delivers: readonly string[], { refused: refusals, notMade = [], follows = {} }: Changes): void {
  expect(holding(knownBy(record), hidden)).toEqual([]);
  // answers, events, files and stores are those of a source that only fails the same reads, so none of them hangs on what a hidden record holds or on there being one
  expect(differing(without(failing, WARNINGS), without(hidden, WARNINGS))).toEqual([]);
  const gets = delivers.flatMap((line) => {
    const name = nameOf(line);
    if (notMade.includes(name)) return [];
    const otherwise = refusals[name] ?? follows[name];
    return [otherwise === undefined ? line : `${name}: ${otherwise}`];
  });
  expect(outcomes(honestly)).toEqual(delivers);
  expect(outcomes(hidden)).toEqual(gets);
  expect(given(hidden)).toEqual(delivers.map(nameOf).filter((name) => name in refusals));
  const untouched = new Set(delivers.map(nameOf).filter((name) => ![...Object.keys(refusals), ...Object.keys(follows), ...notMade].includes(name)));
  expect(differing(honestly, hidden, untouched)).toEqual([]);
  expect(differing(honestly, hidden, new Set(Object.keys(follows)))).toHaveLength(Object.keys(follows).length);
  for (const answer of hidden.answers) if (answer.hidden > 0) expectBare(answer);
  // the gate says that it refused a row, and by which statement, and nothing of the row
  const warnings = (drive: Drive): unknown[] => z.array(z.string()).parse(drive.kept[WARNINGS] ?? []).map((line): unknown => JSON.parse(line));
  expect([warnings(honestly), warnings(failing)]).toEqual([[], []]);
  expect(warnings(hidden).length).toBeGreaterThanOrEqual(given(hidden).length);
  for (const warning of warnings(hidden)) expect(warning).toEqual(GATE_WARNING);
}

const names = (rows: readonly { readonly type: string }[]): Set<string> => new Set(rows.map((row) => row.type));

const GRAPH_DELIVERS = [
  ...['entity by path', 'entity by reference', 'entity by value', 'search', 'type-ahead search', 'degree preview', 'derived neighbors', 'coverage', 'expand', 'read by references'].map((name) => `${name}: 200`),
  'shortest paths: 200 ok',
  'derived edge: 200',
  'source link: 302',
  'validate a pattern: 200 invalid',
  'preview a pattern: 200 invalid',
  'open an investigation: 201',
  ...['run the template shared-gadgets', 'run the template linked-gadgets', 'run the template linked-widgets', 'run a pattern', 'run a saved pattern'].map((name) => `${name}: 200 ok`),
  ...['stored edge', 'aggregate edge', 'read by references with an edge', 'more of the search: exact', 'more of the search: evidence'].map((name) => `${name}: 200`),
];

/** The reads of the graph that can return a relationship, and so a node with it. */
const PATH_READS = ['derived neighbors', 'expand', 'shortest paths', 'derived edge', 'run the template shared-gadgets', 'run the template linked-gadgets', 'run the template linked-widgets', 'run a pattern', 'run a saved pattern', 'stored edge', 'read by references with an edge'];

const EXPORTS = ['the view as json', 'the view as csv', 'the table'];
const SAVED_DELIVERS = [
  'reopen the investigation: 200',
  'open it as oversight: 200',
  'save the draft: 200',
  'restore the named view: 200',
  ...EXPORTS.flatMap((what) => [`export ${what}: 201 ready`, `read the export of ${what}: 200 ready`, `download ${what}: 200`]),
  'capture an evidence pack: 201',
  'read the evidence pack: 200 stored',
  'download the evidence pack: 200',
  'rename the investigation: 200',
  'list the investigations: 200',
  'close the investigation: 200',
  'delete the investigation: 200',
  'restore the investigation: 200',
];

/** What reads the stored elements again: the entities, and with them the stored relationship. */
const STORED_READS = ['reopen the investigation', 'open it as oversight', 'save the draft', 'restore the named view', 'export the view as json', 'export the view as csv', 'capture an evidence pack', 'restore the investigation'];
const madeFrom = (what: string): readonly string[] => [`read the export of ${what}`, `download ${what}`];
const NOT_CAPTURED = ['read the evidence pack', 'download the evidence pack'];

const AI_DELIVERS: Readonly<Record<string, readonly string[]>> = {
  ...Object.fromEntries(['1 thread history', '2 thread list', '9 AI notes read', '10 AI notes copy', 'the thread of a turn over the view', 'a stored screening'].map((name) => [name, [`${name}: 200`]])),
  ...Object.fromEntries(['5 assistant turn, JSON', '5 assistant turn, NDJSON', '6 confirmation resume', '7 stored answer text as agent context'].map((name) => [name, [`${name}: 200 answered`]])),
  ...Object.fromEntries(['8 ask', '8 ask continue'].map((name) => [name, [`${name}: 200 complete`]])),
  'a case summary': ['a case summary: 200 ok'],
  'an agent run': ['start a run: 200', 'a run to its end: 200 found-nothing', 'the result of the run: 200 found-nothing', 'the checked list of the run: 200', 'save the checked list: 201', 'the saved checked list: 200'],
  'a screening': ['a turn that screens: 200 answered', 'the screening of the turn: 200'],
};

interface Hostile {
  readonly of: string;
  readonly fuzz: HiddenRecord;
  readonly app: HiddenRecord;
  readonly graph: Changes;
  readonly saved: Changes;
  /** By the name of an AI path; a path that is not named is given no hidden record. */
  readonly ai: Readonly<Record<string, Changes>>;
}

const one = (...paths: readonly string[]): Record<string, Changes> => Object.fromEntries(paths.map((path) => [path, { refused: refused(path) }]));

/** Each hidden record a source may answer: a node of a restricted type, and a relationship of one. */
const RECORDS: readonly Hostile[] = [
  {
    of: 'a hidden node',
    fuzz: { label: 'Handle' },
    app: { label: 'Vault' },
    graph: {
      refused: {
        ...refused('entity by path', 'entity by reference', 'entity by value', 'read by references', 'source link', 'open an investigation', 'aggregate edge', ...PATH_READS),
        search: withoutGroups('exact', 'evidence'),
        'type-ahead search': withoutGroups('startsWith'),
        'more of the search: exact': withoutGroups('exact'),
        'more of the search: evidence': withoutGroups('evidence'),
      },
    },
    saved: {
      refused: refused(...STORED_READS, 'export the table', 'rename the investigation', 'close the investigation'),
      notMade: [...EXPORTS.flatMap(madeFrom), ...NOT_CAPTURED],
      follows: { 'list the investigations': '200', 'delete the investigation': '200' },
    },
    ai: {
      // a list of threads and a copy into the AI notes read no element from the source
      ...one('1 thread history', '5 assistant turn, JSON', '6 confirmation resume', '7 stored answer text as agent context', '8 ask', '8 ask continue', '9 AI notes read', 'a case summary', 'the thread of a turn over the view', 'a stored screening'),
      '5 assistant turn, NDJSON': { refused: { '5 assistant turn, NDJSON': '200 INTERNAL_ERROR' } },
      // a run goes on without the read that was refused, and ends having looked at less
      'an agent run': { refused: { 'a run to its end': '200 finished' }, follows: { 'the result of the run': '200 finished', 'the checked list of the run': '200', 'the saved checked list': '200' } },
      'a screening': { refused: refused('a turn that screens'), notMade: ['the screening of the turn'] },
    },
  },
  {
    of: 'a hidden relationship',
    fuzz: { relationshipType: 'USES' },
    app: { relationshipType: 'STORED_IN' },
    graph: { refused: { ...refused(...PATH_READS), search: withoutGroups('evidence'), 'more of the search: evidence': withoutGroups('evidence') } },
    saved: {
      // a table of entities reads no relationship
      refused: refused(...STORED_READS),
      notMade: [...madeFrom('the view as json'), ...madeFrom('the view as csv'), ...NOT_CAPTURED],
    },
    // the other AI paths read no relationship from this source
    ai: one('6 confirmation resume', '8 ask continue'),
  },
];

const GRAPH_PARTS: Readonly<Record<string, Part>> = {
  search: { requests: ['search', 'type-ahead search', 'more of the search: exact', 'more of the search: evidence'] },
  'an entity or edge read': { requests: ['entity by path', 'entity by reference', 'entity by value', 'read by references', 'source link', 'stored edge', 'aggregate edge', 'read by references with an edge'] },
  'an expansion': { requests: ['degree preview', 'expand'] },
  'a derived link': { requests: ['derived neighbors', 'derived edge'] },
  'a path search': { requests: ['shortest paths'] },
  'a pattern or template': {
    requests: ['validate a pattern', 'preview a pattern', 'run the template shared-gadgets', 'run the template linked-gadgets', 'run the template linked-widgets', 'run a pattern', 'run a saved pattern'],
  },
};

const SAVED_PARTS: Readonly<Record<string, Part>> = {
  'an export': { requests: EXPORTS.flatMap((what) => [`export ${what}`, `read the export of ${what}`, `download ${what}`]), kept: ['an export row', 'a file on disk'] },
  'an evidence pack': { requests: ['capture an evidence pack', 'read the evidence pack', 'download the evidence pack'], kept: ['a stored evidence pack'] },
};

const partsOf = (parts: Readonly<Record<string, Part>>) => RECORDS.flatMap((record) => Object.entries(parts).map(([name, part]) => ({ ...record, name, part })));

const found = (widgetId: string): StoredNode => ({ elementId: `4:h:${widgetId}`, label: 'Widget', properties: { widgetId, nickname: FUZZ_TEXT } });
const madeOf: StoredNode = { elementId: '4:h:g1', label: 'Gadget', properties: { gadgetId: 'GD-1', region: 'north' } };
const recordOf = (linkId: string, widgetId: string): StoredRelationship => ({ elementId: `5:h:${linkId}`, type: 'MADE_FROM', from: found(widgetId), to: madeOf, properties: { linkId, recordId: FUZZ_TEXT } });

/** The source of the fuzz rig, with what it lacks for some reads to have a record to answer: relationships a search finds by a value they hold, a stored edge and a group of them. */
function fuzzAnswers(): (call: ExecuteCall) => Promise<ExecuteOutcome> {
  // more of each than a page of a search holds, so the exact and evidence groups have a next page to ask for; the related group gives none with this source
  const ids = Array.from({ length: 60 }, (_, at) => String(at + 1));
  const searched = searchModelOf([...ids.map((id) => found(`W-${id}`)), madeOf], undefined, ids.map((id) => recordOf(`L-${id}`, `W-${id}`)));
  const [widgetNode, gadgetNode] = [plainNode(['Widget'], { widgetId: 'W-1' }, '4:h:w'), plainNode(['Gadget'], { gadgetId: 'GD-1' }, '4:h:g')];
  const edge = { r: plainRelationship('MADE_FROM', widgetNode, gadgetNode, { linkId: 'L-1' }, '5:h:e'), a: widgetNode, b: gadgetNode };
  const holder = plainNode(['Holder'], { holderCode: 'H-1' }, '4:h:h');
  return (asked) => {
    // the scripted source takes the rows of a shared attribute by the labels a statement names, so the conditions that refuse a hidden one are left out of what it reads
    const call = asked.templateId.startsWith('shared-attribute') ? { ...asked, cypher: asked.cypher.replaceAll(/NOT \w+:`\w+`/g, '') } : asked;
    if (call.templateId.startsWith('degree-preview')) return Promise.resolve({ status: 'rows', rows: [Object.fromEntries([...call.cypher.matchAll(/\bc(\d+)\b/g)].map((match) => [`c${match[1] ?? ''}`, 3]))] });
    if (call.templateId === 'relationship-evidence' || call.templateId === 'entity-related') return searched(call);
    if (call.templateId === 'edge-load') return Promise.resolve({ status: 'rows', rows: [edge] });
    if (call.templateId === 'edge-load-many') return Promise.resolve({ status: 'rows', rows: [{ i: 0, dup: false, ...edge }] });
    if (call.templateId === 'aggregate-sample') return Promise.resolve({ status: 'rows', rows: [{ a: holder, b: widgetNode, sample: [{ t: { $type: 'dateTime', value: '2026-03-01T10:00:00Z' } }] }] });
    return respond(call);
  };
}

function nextCursorsOf(body: string): Readonly<Record<string, string>> {
  const answer = z.record(z.string(), z.unknown()).parse(JSON.parse(body));
  const groups = ['exact', 'startsWith', 'evidence', 'related'] as const;
  return Object.fromEntries(groups.flatMap((group) => {
    const own = groupShape.safeParse(answer[group]);
    const cursor = answer[`${group}NextCursor`] ?? (own.success ? own.data.nextCursor : undefined);
    return typeof cursor === 'string' ? [[group, cursor]] : [];
  }));
}

async function graphReads(record: HiddenRecord, answering: Answering): Promise<Drive> {
  const events: AuditEvent[] = [];
  const logs: string[] = [];
  const sink: AuditSink = { record: (event) => (events.push(event), Promise.resolve()) };
  const policy = restrictingPolicy({ [person]: { entityTypes: ['phone'], relationshipTypes: ['USES'] } });
  const seams: Partial<Seams> = { policy, audit: sink, readAudit: sink, privilegedAudit: sink };
  const source = hostileSource(record, answering);
  let armed = false;
  const scripted = fuzzAnswers();
  const rig = await startFuzzRig({
    mapping: FUZZ_MAPPING,
    seams,
    declaredTypesOf: () => ({ entityTypes: names(FUZZ_ENTITIES), relationshipTypes: names(FUZZ_RELATIONSHIPS), ruleDigestOf: ruleDigestForTest }),
    logLines: logs,
    gateLogLines: logs,
    respond: async (call) => {
      const honest = await scripted(call);
      return armed ? source.answer(honest, call) : honest;
    },
  });
  const made = { anchorType: 'widget', steps: [{ relationshipTypes: ['MADE_FROM'], direction: 'out', arrivesAt: 'gadget' }] };
  // what a later request needs is made while the source still does as it is asked: a cursor of each group of a search, and a saved pattern
  const cursors = nextCursorsOf((await rig.post('/v1/search/entities', { sourceId: FUZZ_SOURCE, text: FUZZ_TEXT })).body);
  const saved = await rig.post('/v1/patterns', { sourceId: FUZZ_SOURCE, kind: 'definition', name: 'Made', definition: made });
  const patternId = z.looseObject({ id: z.string() }).parse(JSON.parse(saved.body)).id;
  events.length = 0;
  logs.length = 0;
  armed = true;

  const { answers, asks } = recorder(source.returned);
  for (const read of READ_CASES) await asks(read.name, () => (read.method === 'GET' ? rig.app.inject({ method: 'GET', url: read.url }) : rig.post(read.url, read.body)));
  const anchor = { entityType: 'widget', stableId: 'W-1' };
  const runs = [['shared-gadgets', {}], ['linked-gadgets', {}], ['linked-widgets', { maxHops: 2, direction: 'both' }]] as const;
  for (const [preset, choice] of runs) await asks(`run the template ${preset}`, () => rig.post(`/v1/templates/${preset}/run`, { sourceId: FUZZ_SOURCE, params: { ref: anchor, ...choice } }));
  await asks('run a pattern', () => rig.post('/v1/patterns/run', { sourceId: FUZZ_SOURCE, definition: made, anchor }));
  await asks('run a saved pattern', () => rig.post(`/v1/patterns/${patternId}/run`, { anchor }));
  const stored = linkRef('L-1');
  const tight = (entityType: string, stableId: string) => ({ sourceId: FUZZ_TIGHT_SOURCE, entityType, stableId });
  // a holder is keyed by personal data, so it is named by its token
  const holderToken = makeToken(TEST_REFERENCE_KEYS, { sourceId: FUZZ_TIGHT_SOURCE, entityType: 'holder' }, 'H-1');
  const grouped = { sourceId: FUZZ_TIGHT_SOURCE, aggregate: { type: 'HOLDS', from: tight('holder', holderToken), to: tight('widget', 'W-1') } };
  await asks('stored edge', () => rig.app.inject({ method: 'GET', url: `/v1/edges/${edgeRefSegmentOf(stored)}` }));
  await asks('aggregate edge', () => rig.app.inject({ method: 'GET', url: `/v1/edges/${edgeRefSegmentOf(grouped)}` }));
  await asks('read by references with an edge', () => rig.post('/v1/graph/read-refs', { sourceId: FUZZ_SOURCE, entities: [], edges: [stored] }));
  for (const [group, cursor] of Object.entries(cursors)) await asks(`more of the search: ${group}`, () => rig.post('/v1/search/entities/more', { sourceId: FUZZ_SOURCE, text: FUZZ_TEXT, group, cursor }));
  await rig.app.close();
  return { answers, kept: { ...logsOf(logs), 'an audit event': events } };
}

const filesIn = (folder: string): string[] => readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8')).sort();

const VIEW = { entities: [el('widget', 'W-1'), el('widget', 'W-2')], edges: [linkRef('L-1')] };
const node = (id: string) => ({ t: 'widget', id });
const DRAFT_EDGE = { t: 'MADE_FROM', from: node('W-1'), to: { t: 'gadget', id: 'GT-1' }, id: 'L-1' };
const DRAFT = {
  notes: null,
  layout: { schemaVersion: 1, layout: 'force', nodes: ['W-1', 'W-2'].map((id) => ({ ...node(id), pinned: false, hidden: false, groupId: null })), edges: [{ ...DRAFT_EDGE, hidden: false }], groups: [] },
  queryContext: { schemaVersion: 1, loaded: { nodes: [node('W-1'), node('W-2')], edges: [DRAFT_EDGE] }, expansions: [], filters: { entityTypes: [], relTypes: [], time: null, properties: [] } },
};

const HIDDEN_FROM_THE_PERSON = { entityTypes: ['vault'], relationshipTypes: ['STORED_IN'] };

/** A run keeps the names of the types its person cannot see, which are the policy's whatever the source holds. */
function withoutPolicyNames(run: unknown): unknown {
  if (typeof run !== 'object' || run === null || !('hiddenTypes' in run)) return run;
  const { hiddenTypes, ...rest } = run;
  return isDeepStrictEqual(hiddenTypes, HIDDEN_FROM_THE_PERSON) ? rest : run;
}

/** The person and an administrator who opens their work under oversight, both signed in, so their stored elements are read again wherever that work is answered or written, and both with the same types hidden. */
function savedWorkPolicy(): PolicyProvider {
  const own = restrictingPolicy({ [person]: HIDDEN_FROM_THE_PERSON, [OVERSEER]: HIDDEN_FROM_THE_PERSON });
  return {
    ...own,
    // a signed-in person's decisions name the version of what they were granted
    decidePerson: () => Promise.resolve({ ...communityDecision(), sensitiveGrant: false, policyVersion: 'administrator.g1' }),
    decideSource: async (request) => {
      const decision = await own.decideSource?.(request);
      if (decision === undefined) throw new Error('the policy decides sources');
      return { ...decision, sensitiveGrant: false, policyVersion: 'administrator.g1.s0.m0' };
    },
  };
}

/** A stored draft or view without the record of the access it was saved under, which names the types hidden from the person and nothing of the source. */
const withoutAccess = ({ access: _access, ...row }: { readonly access?: unknown }) => row;

/** Every stored pack with what its files say, the signature apart, which is over the ids of one drive. */
async function storedPacks(packs: EvidencePackStore): Promise<unknown[]> {
  const listed = (await packs.list({ limit: 10 })).packs;
  return Promise.all(listed.map(async (record) => {
    const stored = await packs.read(record.packId);
    if (stored === undefined) throw new Error('a listed pack has no file');
    const files = readPack(stored.bytes).files.filter((file) => file.name !== 'SHA256SUMS.sig');
    return { record, files: Object.fromEntries(files.map((file) => [file.name, Buffer.from(file.bytes).toString('utf8')])) };
  }));
}

/** A saved investigation opened, changed and restored, and what is made from it: the export files and an evidence pack, each read back. */
async function savedWork(record: HiddenRecord, answering: Answering): Promise<Drive> {
  const source = hostileSource(record, answering);
  let armed = false;
  const logs: string[] = [];
  const audits: AuditEvent[] = [];
  const sink: AuditSink = { record: async (event) => void audits.push(event) };
  const packs = createStubEvidencePackStore();
  const ready = () => ({ ready: true as const, store: packs, signer: testSigner });
  const packRoutes = { current: ready, durable: () => sink, logger: () => undefined };
  let overseeing = false;
  const rig = await startExportRig({
    vault: true,
    principal: () => ({ id: overseeing ? OVERSEER : person, role: 'administrator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: true }] }),
    links: ['L-1'],
    logLines: logs,
    gateLogLines: logs,
    directAudit: true,
    policy: savedWorkPolicy(),
    declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'gadget', 'vault']), relationshipTypes: new Set(['MADE_FROM', 'STORED_IN']), ruleDigestOf: ruleDigestForTest }),
    tamper: (outcome, call) => (armed ? source.answer(outcome, call) : outcome),
    extension: { name: 'evidence', routeGroups: [{ routes: [createCaptureRoute({ current: ready, audit: () => sink }), createPackReadRoute(packRoutes), createPackDownloadRoute(packRoutes)] }] },
  });
  const investigation = await rig.open();
  const url = `/v1/investigations/${investigation.id}`;
  const ifMatch = (version: number) => ({ 'if-match': `"${String(version)}"`, 'content-type': 'application/json' });
  // the versions the next change of the investigation and of its draft are made against
  const version = (): number => rig.store.investigations.find((row) => row.id === investigation.id)?.version ?? 0;
  const draftVersion = (): number => rig.store.drafts.find((row) => row.investigationId === investigation.id)?.version ?? 0;
  const basisOf = async (): Promise<string> => (await rig.app.inject({ method: 'GET', url })).json<{ readonly basis: string }>().basis;
  const write = async (path: string, payload: unknown) => rig.app.inject({ method: path.endsWith('/draft') ? 'PUT' : 'POST', url: path, headers: ifMatch(draftVersion()), payload: JSON.stringify(payload) });
  expect((await write(`${url}/draft`, { ...DRAFT, basis: await basisOf() })).statusCode).toBe(200);
  const view = await write(`${url}/views`, { name: 'Made', notes: null });
  expect(view.statusCode).toBe(201);
  const named = view.json<{ readonly view: { readonly id: string } }>().view;
  const basis = await basisOf();
  audits.length = 0;
  rig.events.length = 0;
  logs.length = 0;
  armed = true;

  const { answers, asks } = recorder(source.returned);
  const get = (path: string) => () => rig.app.inject({ method: 'GET', url: path });
  await asks('reopen the investigation', get(url));
  overseeing = true;
  await asks('open it as oversight', get(`${url}/oversight`));
  overseeing = false;
  await asks('save the draft', () => write(`${url}/draft`, { ...DRAFT, layout: { ...DRAFT.layout, layout: 'grid' }, basis }));
  await asks('restore the named view', () => rig.app.inject({ method: 'POST', url: `${url}/views/${named.id}/restore`, headers: { 'if-match': `"${String(draftVersion())}"` } }));
  const tableRequest = { kind: 'table-csv', format: 'csv', tab: 'entities', columns: ['entity', 'type', 'keyProperty'], rows: VIEW.entities };
  const exported = [['the view as json', { kind: 'view', format: 'json', ...VIEW }], ['the view as csv', { kind: 'view', format: 'csv', ...VIEW }], ['the table', tableRequest]] as const;
  for (const [what, request] of exported) {
    const created = await asks(`export ${what}`, () => rig.create(investigation.id, request));
    if (created.statusCode >= 300) continue;
    const { id } = created.json<{ readonly id: string }>();
    await asks(`read the export of ${what}`, () => rig.get(id));
    await asks(`download ${what}`, () => rig.download(id));
  }
  const captured = await asks('capture an evidence pack', () =>
    rig.app.inject({ method: 'POST', url: `${url}/evidence-packs`, headers: { 'content-type': 'application/json', 'idempotency-key': 'capture-key-00000001-abc' }, payload: JSON.stringify(VIEW) }),
  );
  if (captured.statusCode < 300) {
    const { packId } = captured.json<{ readonly packId: string }>();
    await asks('read the evidence pack', get(`/v1/evidence-packs/${packId}`));
    await asks('download the evidence pack', get(`/v1/evidence-packs/${packId}/download`));
  }
  await asks('rename the investigation', () => rig.app.inject({ method: 'PUT', url, headers: ifMatch(version()), payload: JSON.stringify({ title: 'Renamed', expectedVersion: version() }) }));
  await asks('list the investigations', get('/v1/investigations'));
  await asks('close the investigation', () => rig.app.inject({ method: 'POST', url: `${url}/status`, headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ status: 'closed', expectedVersion: version() }) }));
  await asks('delete the investigation', () => rig.app.inject({ method: 'DELETE', url, headers: { 'if-match': `"${String(version())}"` } }));
  await asks('restore the investigation', () => rig.app.inject({ method: 'POST', url: `${url}/restore`, headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ expectedVersion: version() }) }));

  const kept = {
    ...logsOf(logs),
    'an audit event': [...audits, ...rig.events],
    'an export row': rig.store.exports.rows,
    'a file on disk': filesIn(rig.directory),
    'a stored evidence pack': await storedPacks(packs),
    'a stored draft': rig.store.drafts.map(withoutAccess),
    'a named view': rig.store.namedViews.map(withoutAccess),
    'a stored investigation': rig.store.investigations,
  };
  await rig.stop();
  return { answers, kept };
}

type Delivery = Awaited<ReturnType<typeof startDeliveryRig>>;
type Asks = ReturnType<typeof recorder>['asks'];

interface AiHarness {
  readonly rig: Delivery;
  readonly writer: ReturnType<typeof selectiveWriter>;
  /** The status answered after each change of the run, which is every status the drive's run can be answered with. */
  readonly atWrites: { readonly status: number; readonly headers: Readonly<Record<string, unknown>>; readonly body: string }[];
  readonly onWrite: (does: () => Promise<void>) => void;
}

interface AiPath {
  readonly name: string;
  /** Makes what the path needs while the source does as it is asked, and returns the requests to record. */
  readonly prepare: (harness: AiHarness) => Promise<(asks: Asks) => Promise<void>>;
}

const single = (path: Path): AiPath => ({
  name: path.name,
  prepare: async (harness) => {
    const perform = await path.prepare(harness);
    return async (asks) => void (await asks(path.name, perform));
  },
});

const AT_WRITES = 'a status answered after a change of the run';
const ENDED: readonly string[] = AGENT_RUN_ENDED_STATES;
const VIEW_KEYS = ['W-1', 'W-2'].map((stableId) => entityViewKey({ sourceId: 'demo', entityType: 'widget', stableId }));

function screens(rig: Delivery) {
  rig.stub.script('{"route":"view"}', '{"tool":"view","values":{}}', '{"tool":"screen_list","values":{"elements":["n1","n2"]}}', '{"done":true}', JSON.stringify({ sentences: [{ text: 'Widget W-1 is in view.', cites: ['n1'] }] }));
  return () => rig.turn('Screen what is in view', { viewElementKeys: VIEW_KEYS });
}

const screeningsOf = (body: string): readonly string[] => [...new Set([...body.matchAll(/"screeningId":"([0-9a-f-]{36})"/g)].map((match) => match[1] ?? ''))];
const screening = (rig: Delivery, id: string) => () => rig.get(`/v1/investigations/${rig.investigationId}/screenings/${id}?mask=false`);

const MORE: readonly AiPath[] = [
  single({
    name: 'a case summary',
    actions: [],
    healthy: () => undefined,
    prepare: ({ rig }) => {
      rig.stub.script(SUMMARY);
      return Promise.resolve(() => rig.summary());
    },
  }),
  {
    name: 'an agent run',
    prepare: ({ rig, writer, atWrites, onWrite }) =>
      Promise.resolve(async (asks) => {
        const runs = `/v1/agent/investigations/${rig.investigationId}/runs`;
        const lists = `/v1/investigations/${rig.investigationId}`;
        let run = '';
        onWrite(async () => {
          const [id] = rig.agentRuns.rows.keys();
          if (id === undefined) return;
          const { statusCode, headers, body } = await rig.get(`${runs}/${id}`);
          atWrites.push({ status: statusCode, headers: stable(headers), body });
        });
        const begun = await asks('start a run', () => rig.post(runs, { sourceId: 'demo', selection: VIEW_KEYS.slice(0, 1) }, { 'idempotency-key': randomUUID() }));
        run = `${runs}/${agentRunStartResponseSchema.parse(begun.json()).runId}`;
        await asks('a run to its end', async () => {
          await expect.poll(() => [...rig.events, ...writer.stored].some((event) => event.action === 'agent.run.closed'), { timeout: 10_000 }).toBe(true);
          return rig.get(run);
        });
        const runId = run.slice(run.lastIndexOf('/') + 1);
        await asks('the result of the run', () => rig.get(`${run}/result`));
        await asks('the checked list of the run', () => rig.get(`${run}/checked-list`));
        await asks('save the checked list', () => rig.post(`${lists}/checked-lists`, { runId }));
        await asks('the saved checked list', () => rig.get(`${lists}/checked-list`));
      }),
  },
  {
    name: 'the thread of a turn over the view',
    prepare: async ({ rig }) => {
      await screens(rig)();
      await rig.threadWritten(1);
      return async (asks) => void (await asks('the thread of a turn over the view', () => rig.get(rig.threadUrl)));
    },
  },
  {
    name: 'a screening',
    prepare: ({ rig }) => {
      const turn = screens(rig);
      return Promise.resolve(async (asks) => {
        const answer = await asks('a turn that screens', turn);
        for (const id of screeningsOf(answer.body)) await asks('the screening of the turn', screening(rig, id));
      });
    },
  },
  {
    name: 'a stored screening',
    prepare: async ({ rig }) => {
      const [id] = screeningsOf((await screens(rig)()).body);
      if (id === undefined) throw new Error('nothing was screened');
      await rig.threadWritten(1);
      return async (asks) => void (await asks('a stored screening', screening(rig, id)));
    },
  },
];

function screeningList() {
  const list = parseScreeningList(fixtureList());
  if (!list.ok) throw new Error('the fixture is a list');
  return list.value;
}

async function aiPath(record: HiddenRecord, path: AiPath, answering: Answering): Promise<Drive> {
  const source = hostileSource(record, answering);
  let armed = false;
  const logs: string[] = [];
  const writer = selectiveWriter();
  const queued: AuditEvent[] = [];
  const atWrites: AiHarness['atWrites'] = [];
  let onWrite = (): Promise<void> => Promise.resolve();
  const rig = await startDeliveryRig(writer, {
    vault: true,
    agent: true,
    widgetMapping: { screening: { names: ['ownerName'] } },
    watchlists: createWatchlistRegistry([{ list: screeningList(), sha256: 'c'.repeat(64) }], new Date('2026-01-15T00:00:00.000Z')),
    queued: { record: async (event) => void queued.push(event) },
    logLines: logs,
    gateLogLines: logs,
    principals: { resolve: () => Promise.resolve({ ...LOCAL_IDENTITY.principal, role: 'administrator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: true }] }) },
    policy: savedWorkPolicy(),
    declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'gadget', 'vault']), relationshipTypes: new Set(['MADE_FROM', 'STORED_IN']), ruleDigestOf: ruleDigestForTest }),
    runWritten: () => onWrite(),
    tamper: (outcome, call) => (armed ? source.answer(outcome, call) : outcome),
  });
  try {
    const perform = await path.prepare({
      rig,
      writer,
      atWrites,
      onWrite: (does) => {
        onWrite = does;
      },
    });
    logs.length = 0;
    armed = true;
    const { answers, asks } = recorder(source.returned);
    await perform(asks);
    // what a turn keeps is written after its answer
    expect(await rig.recordsWritten()).toBe(0);
    // a run is not found until it is released, and from then on every status of it is answered
    const released = atWrites.findIndex((answered) => answered.status === 200);
    expect(atWrites.slice(released).filter((answered) => answered.status !== 200)).toEqual([]);
    return {
      answers,
      kept: {
        ...logsOf(logs),
        [AT_WRITES]: atWrites,
        'an audit event': [...rig.events, ...writer.stored, ...queued],
        'what was sent to the model': rig.stub.bodies,
        'what the threads hold': rig.threadsKept(),
        'what is kept of a question': rig.askRuns,
        'what is kept of a run': [...rig.agentRuns.rows.values()].map(withoutPolicyNames),
        'what else the features keep': rig.kept(),
      },
    };
  } finally {
    await rig.stop();
  }
}

const AI_PATHS = [...PATHS.map(single), ...MORE];
const DELIVERED = RECORDS.flatMap(({ of, app, ai }) => AI_PATHS.map((path) => ({ of, app, name: path.name, path, changes: ai[path.name] ?? { refused: {} } })));

const planted = <T>(drive: Drive, name: string, shape: z.ZodType<T>, change: (body: T) => unknown): Drive => ({
  ...drive,
  answers: drive.answers.map((answer) => (answer.name === name ? { ...answer, body: JSON.stringify(change(shape.parse(JSON.parse(answer.body)))) } : answer)),
});
const anyObject = z.record(z.string(), z.unknown());

/** A cursor that says one more row was held than it does, under the same signature. */
function advanced(cursor: string): string {
  const [version, payload = '', signature] = cursor.split('.');
  const held = z.looseObject({ d: z.looseObject({ held: z.number() }) }).parse(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')));
  return [version, Buffer.from(JSON.stringify({ ...held, d: { ...held.d, held: held.d.held + 1 } })).toString('base64url'), signature].join('.');
}

describe('a source that answers with hidden records whatever a statement asks', () => {
  const graphDrives = once((record: HiddenRecord) => driven((answering) => graphReads(record, answering)));
  const savedDrives = once((record: HiddenRecord) => driven((answering) => savedWork(record, answering)));

  it.each(RECORDS)('shows nothing of $of in an answer, a log or an event of a graph read', async ({ fuzz, graph }) => {
    showsNothing(fuzz, await graphDrives(fuzz), GRAPH_DELIVERS, graph);
  });

  it.each(partsOf(GRAPH_PARTS))('shows nothing of $of in what $name answers', async ({ fuzz, part }) => {
    expect(shownBy(fuzz, (await graphDrives(fuzz)).hidden, part)).toEqual([]);
  });

  it.each(RECORDS)('shows nothing of $of in an export, an evidence pack or a reopened investigation', async ({ app, saved }) => {
    showsNothing(app, await savedDrives(app), SAVED_DELIVERS, saved);
  }, 30_000);

  it.each(partsOf(SAVED_PARTS))('shows nothing of $of in what $name answers or keeps', async ({ app, part }) => {
    expect(shownBy(app, (await savedDrives(app)).hidden, part)).toEqual([]);
  }, 30_000);

  it.each(DELIVERED)('shows nothing of $of in the AI answer of $name, or in what was sent to the model or kept', async ({ app, path, name, changes }) => {
    showsNothing(app, await driven((answering) => aiPath(app, path, answering)), AI_DELIVERS[name] ?? [], changes);
  }, 60_000);

  const relationshipRecord = (): Hostile => {
    const found = RECORDS.find(({ of }) => of === 'a hidden relationship');
    if (found === undefined) throw new Error('a relationship is among the records');
    return found;
  };

  it('reports a count, a label, a cursor and a header planted in what a graph read answered', async () => {
    const { fuzz, graph } = relationshipRecord();
    const drives = await graphDrives(fuzz);
    const holds = (hidden: Drive) => () => showsNothing(fuzz, { ...drives, hidden }, GRAPH_DELIVERS, graph);
    const unlike = (hidden: Drive): string[] => differing(without(drives.failing, WARNINGS), without(hidden, WARNINGS));
    expect(holds(drives.hidden)).not.toThrow();

    const counted = planted(drives.hidden, 'search', z.looseObject({ evidence: anyObject }), (body) => ({ ...body, evidence: { ...body.evidence, count: { value: 25, quality: 'lowerBound', scope: 'search:evidence' } } }));
    expect(holding(knownBy(fuzz), counted)).toEqual([]);
    expect(unlike(counted)).toEqual(['the answer of search']);
    expect(holds(counted)).toThrow();

    const labelled = planted(drives.hidden, 'degree preview', anyObject, (body) => ({ ...body, leftOut: ['USES'] }));
    expect(holding(knownBy(fuzz), labelled)).toEqual(['the answer of degree preview']);
    expect(holds(labelled)).toThrow('the answer of degree preview');
    expect(Object.entries(GRAPH_PARTS).filter(([, part]) => shownBy(fuzz, labelled, part).length > 0).map(([name]) => name)).toEqual(['an expansion']);

    const located = (to: (location: string) => string): Drive => ({
      ...drives.hidden,
      answers: drives.hidden.answers.map((answer) => (answer.name === 'source link' ? { ...answer, headers: { ...answer.headers, location: to(String(answer.headers['location'])) } } : answer)),
    });
    expect(unlike(located((location) => `${location}/more`))).toEqual(['the answer of source link']);
    expect(holds(located((location) => `${location}/more`))).toThrow();
    expect(holding(knownBy(fuzz), located((location) => `${location}/USES`))).toEqual(['the answer of source link']);

    const paged = planted(drives.hidden, 'more of the search: exact', z.looseObject({ nextCursor: z.string() }), (body) => ({ ...body, nextCursor: advanced(body.nextCursor) }));
    expect(holding(knownBy(fuzz), paged)).toEqual([]);
    expect(unlike(paged)).toEqual(['the answer of more of the search: exact']);
    expect(holds(paged)).toThrow();
  });

  it('reports a count or a header planted in one status answered while a run was running', async () => {
    const { app } = relationshipRecord();
    const path = AI_PATHS.find(({ name }) => name === 'an agent run');
    if (path === undefined) throw new Error('an agent run is among the paths');
    const [failing, hidden] = [await aiPath(app, path, 'failing'), await aiPath(app, path, 'hidden')];
    const statuses = z.array(z.strictObject({ status: z.number(), headers: z.record(z.string(), z.unknown()), body: z.string() })).parse(hidden.kept[AT_WRITES]);
    const states = statuses.map(({ status, body }) => (status === 200 ? agentRunStatusResponseSchema.parse(JSON.parse(body)) : undefined));
    expect(differing(without(failing, WARNINGS), without(hidden, WARNINGS))).toEqual([]);

    const at = states.findIndex((each) => each?.state === 'running');
    const running = states[at];
    const answered = statuses[at];
    if (running === undefined || answered === undefined) throw new Error('a status of the run while it ran is among them');
    const rows = running.usage.rows;
    const counted = { ...answered, body: JSON.stringify({ ...running, usage: { ...running.usage, rows: { ...rows, used: (rows.used ?? 0) + 1 } } }) };
    const headed = { ...answered, headers: { ...answered.headers, 'x-left-out': '1' } };
    for (const planted of [counted, headed]) {
      const changed: Drive = { ...hidden, kept: { ...hidden.kept, [AT_WRITES]: statuses.with(at, planted) } };
      expect(holding(knownBy(app), changed)).toEqual([]);
      expect(differing(without(failing, WARNINGS), without(changed, WARNINGS))).toEqual([AT_WRITES]);
    }
  }, 60_000);

  it('reports a hidden relationship that is shown by its type and its ends alone', () => {
    const body = JSON.stringify({ aggregate: { type: 'USES', from: { entityType: 'widget', stableId: 'W-1' }, to: { entityType: 'phone', stableId: 'P-1' } } });
    expect(holding(knownBy({ relationshipType: 'USES' }), { answers: [{ name: 'planted', status: 200, headers: {}, body, hidden: 0 }], kept: {} })).toEqual(['the answer of planted']);
  });
});
