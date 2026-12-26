import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { AGENT_RUN_ENDED_STATES, agentRunStartResponseSchema, agentRunStatusResponseSchema, edgeRefSegmentOf, entityViewKey } from '@neburyx/contracts';
import { createCaptureRoute } from '@neburyx/ee-evidence';
import { createStubEvidencePackStore, testSigner } from '@neburyx/ee-evidence/testing';
import { afterAll, describe, expect, it } from 'vitest';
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
import { restrictingPolicy } from '../testing/hidden-types-fixtures.js';
import { HIDDEN_MARK, hostileSource, type HiddenRecord, type HostileSource } from '../testing/hostile-source.js';
import { READ_CASES } from '../testing/masking-sweep.js';

afterAll(() => {
  rmSync(exportWebRoot, { recursive: true, force: true });
  removeAskFolders();
});

const person = LOCAL_IDENTITY.principal.id;

interface Asked {
  readonly name: string;
  readonly status: number;
  readonly body: string;
  /** How many rows holding a hidden record the source answered this request with. */
  readonly hidden: number;
}

/** What a hidden record is known by: the mark its values carry, and for a relationship its type too, since one may be shown by its type and its ends alone. */
const knownBy = (record: HiddenRecord): readonly string[] => ('relationshipType' in record ? [HIDDEN_MARK, record.relationshipType] : [HIDDEN_MARK]);

/** What is left of a drive that holds a record the person may not see. */
function holding(record: HiddenRecord, asked: readonly Asked[], rest: Readonly<Record<string, unknown>>): string[] {
  const shows = (text: string): boolean => knownBy(record).some((known) => text.includes(known));
  return [...asked.filter((each) => shows(each.body)).map((each) => `the answer of ${each.name}`), ...Object.entries(rest).filter(([, kept]) => shows(JSON.stringify(kept))).map(([where]) => where)];
}

const given = (asked: readonly Asked[]): string[] => asked.filter((each) => each.hidden > 0).map((each) => each.name);

/** Runs one request and says what the source answered it with. */
async function asks(asked: Asked[], source: HostileSource | undefined, name: string, request: () => Promise<{ readonly statusCode: number; readonly body: string }>) {
  const before = source?.returned() ?? 0;
  const response = await request();
  asked.push({ name, status: response.statusCode, body: response.body, hidden: (source?.returned() ?? 0) - before });
  return response;
}

const names = (rows: readonly { readonly type: string }[]): Set<string> => new Set(rows.map((row) => row.type));

/** The reads that answer a relationship: the ones a hidden relationship can be among. The search answers one in its evidence group. */
const JOINED = [
  'search',
  'more of the search: evidence',
  'derived neighbors',
  'expand',
  'shortest paths',
  'derived edge',
  'stored edge',
  'read by references with an edge',
  'run the template shared-gadgets',
  'run the template linked-gadgets',
  'run the template linked-widgets',
  'run a pattern',
  'run a saved pattern',
];
const WRITTEN = ['export the view as json', 'export the view as csv', 'capture an evidence pack'];

interface Hostile {
  readonly of: string;
  readonly fuzz: HiddenRecord;
  readonly app: HiddenRecord;
  /** The requests and AI paths the source answers with a hidden record: each drive shows the paths it says it drives. */
  readonly reads: readonly string[];
  readonly files: readonly string[];
  readonly ai: readonly string[];
}

/** Each hidden record a source may answer: a node of a restricted type, and a relationship of one. */
const RECORDS: readonly Hostile[] = [
  {
    of: 'a hidden node',
    fuzz: { label: 'Handle' },
    app: { label: 'Vault' },
    reads: ['entity by path', 'entity by reference', 'entity by value', 'type-ahead search', 'more of the search: exact', 'read by references', 'source link', 'aggregate edge', 'open an investigation', ...JOINED],
    files: [...WRITTEN, 'reopen the investigation'],
    ai: ['5 assistant turn, JSON', '5 assistant turn, NDJSON', '6 confirmation resume', '7 stored answer text as agent context', '8 ask', '8 ask continue', '9 AI notes read', 'a case summary', 'an agent run'],
  },
  {
    of: 'a hidden relationship',
    fuzz: { relationshipType: 'USES' },
    app: { relationshipType: 'STORED_IN' },
    reads: JOINED,
    files: WRITTEN,
    ai: ['6 confirmation resume', '8 ask continue'],
  },
];

const ENDED: readonly string[] = AGENT_RUN_ENDED_STATES;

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
  return (call) => {
    if (call.templateId === 'relationship-evidence' || call.templateId === 'entity-related') return searched(call);
    if (call.templateId === 'edge-load') return Promise.resolve({ status: 'rows', rows: [edge] });
    if (call.templateId === 'edge-load-many') return Promise.resolve({ status: 'rows', rows: [{ i: 0, dup: false, ...edge }] });
    if (call.templateId === 'aggregate-sample') return Promise.resolve({ status: 'rows', rows: [{ a: holder, b: widgetNode, sample: [{ t: { $type: 'dateTime', value: '2026-03-01T10:00:00Z' } }] }] });
    return respond(call);
  };
}

/** The cursor of each group of a search answer that has more. */
function nextCursorsOf(body: string): Readonly<Record<string, string>> {
  const answer = JSON.parse(body) as Readonly<Record<string, unknown>>;
  const groups = ['exact', 'startsWith', 'evidence', 'related'] as const;
  return Object.fromEntries(groups.flatMap((group) => {
    const cursor = answer[`${group}NextCursor`] ?? (answer[group] as { readonly nextCursor?: unknown } | undefined)?.nextCursor;
    return typeof cursor === 'string' ? [[group, cursor]] : [];
  }));
}

/** The AI answers no delivery path makes: a case summary drafted, and an agent run to its end with its result read. */
const MORE: readonly Pick<Path, 'name' | 'prepare'>[] = [
  {
    name: 'a case summary',
    prepare: ({ rig }) => {
      rig.stub.script(SUMMARY);
      return Promise.resolve(() => rig.summary());
    },
  },
  {
    name: 'an agent run',
    prepare: ({ rig }) =>
      Promise.resolve(async () => {
        const runs = `/v1/agent/investigations/${rig.investigationId}/runs`;
        const begun = await rig.post(runs, { sourceId: 'demo', selection: [entityViewKey({ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' })] }, { 'idempotency-key': randomUUID() });
        const { runId } = agentRunStartResponseSchema.parse(begun.json());
        await expect.poll(async () => ENDED.includes(agentRunStatusResponseSchema.parse((await rig.get(`${runs}/${runId}`)).json()).state), { timeout: 10_000 }).toBe(true);
        const result = await rig.get(`${runs}/${runId}/result`);
        const saved = await rig.post(`/v1/investigations/${rig.investigationId}/checked-lists`, { runId });
        const list = await rig.get(`/v1/investigations/${rig.investigationId}/checked-list`);
        return { ...result, body: [result.body, saved.body, list.body].join('\n') };
      }),
  },
];

const DELIVERED = RECORDS.flatMap((record) => [...PATHS, ...MORE].map((path) => ({ of: record.of, name: path.name, record, path })));

describe('a source that answers with hidden records whatever a statement asks', () => {
  it('reports a hidden relationship that is shown by its type and its ends alone', () => {
    const body = JSON.stringify({ aggregate: { type: 'USES', from: { entityType: 'widget', stableId: 'W-1' }, to: { entityType: 'phone', stableId: 'P-1' } } });
    expect(holding({ relationshipType: 'USES' }, [{ name: 'planted', status: 200, body, hidden: 0 }], { 'a log line': [] })).toEqual(['the answer of planted']);
  });

  it.each(RECORDS)('shows nothing of $of in an answer, a log or an event of a graph read', async (record) => {
    const events: AuditEvent[] = [];
    const logs: string[] = [];
    const sink: AuditSink = { record: (event) => (events.push(event), Promise.resolve()) };
    const policy = restrictingPolicy({ [person]: { entityTypes: ['phone'], relationshipTypes: ['USES'] } });
    const seams: Partial<Seams> = { policy, audit: sink, readAudit: sink, privilegedAudit: sink };
    const source = hostileSource(record.fuzz);
    let armed = false;
    const scripted = fuzzAnswers();
    const rig = await startFuzzRig({
      mapping: FUZZ_MAPPING,
      seams,
      declaredTypesOf: () => ({ entityTypes: names(FUZZ_ENTITIES), relationshipTypes: names(FUZZ_RELATIONSHIPS) }),
      logLines: logs,
      respond: async (call) => {
        const honest = await scripted(call);
        return armed ? source.answer(honest, call) : honest;
      },
    });
    const made = { anchorType: 'widget', steps: [{ relationshipTypes: ['MADE_FROM'], direction: 'out', arrivesAt: 'gadget' }] };
    // what a later request needs is made while the source still does as it is asked: a cursor of each group of a search, and a saved pattern
    const cursors = nextCursorsOf((await rig.post('/v1/search/entities', { sourceId: FUZZ_SOURCE, text: FUZZ_TEXT })).body);
    const saved = await rig.post('/v1/patterns', { sourceId: FUZZ_SOURCE, kind: 'definition', name: 'Made', definition: made });
    const patternId = (JSON.parse(saved.body) as { readonly id: string }).id;
    armed = true;

    const asked: Asked[] = [];
    for (const read of READ_CASES) await asks(asked, source, read.name, () => (read.method === 'GET' ? rig.app.inject({ method: 'GET', url: read.url }) : rig.post(read.url, read.body)));
    const anchor = { entityType: 'widget', stableId: 'W-1' };
    const runs = [['shared-gadgets', {}], ['linked-gadgets', {}], ['linked-widgets', { maxHops: 2, direction: 'both' }]] as const;
    for (const [preset, choice] of runs) await asks(asked, source, `run the template ${preset}`, () => rig.post(`/v1/templates/${preset}/run`, { sourceId: FUZZ_SOURCE, params: { ref: anchor, ...choice } }));
    await asks(asked, source, 'run a pattern', () => rig.post('/v1/patterns/run', { sourceId: FUZZ_SOURCE, definition: made, anchor }));
    await asks(asked, source, 'run a saved pattern', () => rig.post(`/v1/patterns/${patternId}/run`, { anchor }));
    const stored = linkRef('L-1');
    const tight = (entityType: string, stableId: string) => ({ sourceId: FUZZ_TIGHT_SOURCE, entityType, stableId });
    // a holder is keyed by personal data, so it is named by its token
    const holderToken = makeToken(TEST_REFERENCE_KEYS, { sourceId: FUZZ_TIGHT_SOURCE, entityType: 'holder' }, 'H-1');
    const grouped = { sourceId: FUZZ_TIGHT_SOURCE, aggregate: { type: 'HOLDS', from: tight('holder', holderToken), to: tight('widget', 'W-1') } };
    await asks(asked, source, 'stored edge', () => rig.app.inject({ method: 'GET', url: `/v1/edges/${edgeRefSegmentOf(stored)}` }));
    await asks(asked, source, 'aggregate edge', () => rig.app.inject({ method: 'GET', url: `/v1/edges/${edgeRefSegmentOf(grouped)}` }));
    await asks(asked, source, 'read by references with an edge', () => rig.post('/v1/graph/read-refs', { sourceId: FUZZ_SOURCE, entities: [], edges: [stored] }));
    for (const [group, cursor] of Object.entries(cursors)) await asks(asked, source, `more of the search: ${group}`, () => rig.post('/v1/search/entities/more', { sourceId: FUZZ_SOURCE, text: FUZZ_TEXT, group, cursor }));

    expect(holding(record.fuzz, asked, { 'a log line': logs, 'an audit event': events })).toEqual([]);
    expect(given(asked).sort()).toEqual([...record.reads].sort());
  });

  it.each(RECORDS)('shows nothing of $of in an export, an evidence pack or a reopened investigation', async (record) => {
    const source = hostileSource(record.app);
    let armed = false;
    const logs: string[] = [];
    const audits: AuditEvent[] = [];
    const store = createStubEvidencePackStore();
    const rig = await startExportRig({
      vault: true,
      links: ['L-1'],
      logLines: logs,
      policy: restrictingPolicy({ [person]: { entityTypes: ['vault'], relationshipTypes: ['STORED_IN'] } }),
      declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'gadget', 'vault']), relationshipTypes: new Set(['MADE_FROM', 'STORED_IN']) }),
      tamper: (outcome, call) => (armed ? source.answer(outcome, call) : outcome),
      extension: {
        name: 'evidence',
        routeGroups: [{ routes: [createCaptureRoute({ current: () => ({ ready: true, store, signer: testSigner }), audit: () => ({ record: async (event) => void audits.push(event) }) })] }],
      },
    });
    const investigation = await rig.open();
    armed = true;

    const asked: Asked[] = [];
    const view = { entities: [el('widget', 'W-1'), el('widget', 'W-2')], edges: [linkRef('L-1')] };
    for (const format of ['json', 'csv']) {
      const created = await asks(asked, source, `export the view as ${format}`, () => rig.create(investigation.id, { kind: 'view', format, ...view }));
      // the file of an export that was made is an answer too
      if (created.statusCode < 300) await asks(asked, source, `download the ${format} file`, () => rig.download((JSON.parse(created.body) as { readonly id: string }).id));
    }
    await asks(asked, source, 'capture an evidence pack', () =>
      rig.app.inject({ method: 'POST', url: `/v1/investigations/${investigation.id}/evidence-packs`, headers: { 'content-type': 'application/json', 'idempotency-key': 'capture-key-00000001-abc' }, payload: JSON.stringify(view) }),
    );
    await asks(asked, source, 'reopen the investigation', () => rig.app.inject({ method: 'GET', url: `/v1/investigations/${investigation.id}` }));

    expect(holding(record.app, asked, { 'a log line': logs, 'an audit event': [...audits, ...rig.events] })).toEqual([]);
    expect(given(asked).sort()).toEqual([...record.files].sort());
    await rig.stop();
  });

  it.each(DELIVERED)('shows nothing of $of in the AI answer of $name, or in what was sent to the model or kept', async ({ record, path }) => {
    const source = hostileSource(record.app);
    let armed = false;
    const logs: string[] = [];
    const writer = selectiveWriter();
    const queued: AuditEvent[] = [];
    const rig = await startDeliveryRig(writer, {
      vault: true,
      agent: true,
      queued: { record: async (event) => void queued.push(event) },
      logLines: logs,
      policy: restrictingPolicy({ [person]: { entityTypes: ['vault'], relationshipTypes: ['STORED_IN'] } }),
      declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'gadget', 'vault']), relationshipTypes: new Set(['MADE_FROM', 'STORED_IN']) }),
      tamper: (outcome, call) => (armed ? source.answer(outcome, call) : outcome),
    });
    try {
      const perform = await path.prepare({ rig, writer });
      armed = true;
      const asked: Asked[] = [];
      await asks(asked, source, path.name, perform);
      expect(
        holding(record.app, asked, {
          'a log line': logs,
          'an audit event': [...rig.events, ...writer.stored, ...queued],
          'what was sent to the model': rig.stub.bodies,
          'what the threads hold': rig.threadsKept(),
          'what is kept of a question': rig.askRuns,
          'what is kept of a run': [...rig.agentRuns.rows.values()],
        }),
      ).toEqual([]);
      expect(given(asked)).toEqual(record.ai.filter((name) => name === path.name));
    } finally {
      await rig.stop();
    }
  }, 30_000);
});
