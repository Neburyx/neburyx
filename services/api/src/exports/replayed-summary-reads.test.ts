import { rmSync } from 'node:fs';
import type { CaseSummarizer } from '@neburyx/contracts';
import { createSummaryRoute, guardAiRouteGroup } from '@neburyx/ee-ask';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { AGGREGATE_PRESENCE_ID, AGGREGATE_SAMPLE_ID, AGGREGATE_SUMMARY_ID } from '../gate/templates/aggregate-evidence.js';
import { DERIVED_EDGE_SUPPORT_ID } from '../gate/templates/derived-edge-support.js';
import type { AppStore } from '../app-store.js';
import { LOCAL_IDENTITY, memoryAppStore } from '../testing/app-store.js';
import { aggregateRef, aggregateSampleRow, derivedRef, el, endIdsOf, exportWebRoot, linkRef, SAME_GADGET_RULE, sameGadgetChain, startExportRig } from '../testing/export-rig.js';
import { restrictingPolicy } from '../testing/hidden-types-fixtures.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const KEY = 'a-key-of-sixteen-characters';
const SENT = 'two widgets';
const EDGE_LOAD = 'edge-load-many';

type Gone = typeof EDGE_LOAD | typeof AGGREGATE_PRESENCE_ID | typeof DERIVED_EDGE_SUPPORT_ID;

async function rigOf({ store, database, restricted = true }: { readonly store?: AppStore; readonly database?: string; readonly restricted?: boolean } = {}) {
  const gone = new Set<Gone>();
  const links = ['L-1'];
  const summarized: unknown[] = [];
  const summarizer: CaseSummarizer = {
    maxElements: 10,
    availability: () => ({ available: true }),
    summarize: async (input) => {
      summarized.push(input);
      return { status: 'unsupported', removedCount: 0, coverage: { retrieval: '2 shown', summary: 'No sentence was kept.' }, sent: SENT, model: 'm', calls: 1 };
    },
  };
  const answer = (call: ExecuteCall): ExecuteOutcome | undefined => {
    const [from = '', to = ''] = endIdsOf(call);
    const none: ExecuteOutcome = { status: 'rows', rows: [] };
    const observed = { $type: 'dateTime', value: '2026-10-03T12:00:00Z' };
    // a check of what is still there asks only whether a member is, never the sample or the count
    if (call.templateId === AGGREGATE_PRESENCE_ID) return gone.has(AGGREGATE_PRESENCE_ID) ? none : { status: 'rows', rows: [{ present: true }] };
    if (call.templateId === AGGREGATE_SAMPLE_ID) return { status: 'rows', rows: [aggregateSampleRow(from, to)] };
    if (call.templateId === AGGREGATE_SUMMARY_ID) return { status: 'rows', rows: [{ members: 1, first: observed, last: observed }] };
    if (call.templateId === DERIVED_EDGE_SUPPORT_ID) return gone.has(DERIVED_EDGE_SUPPORT_ID) ? none : { status: 'rows', rows: [sameGadgetChain(from, to)] };
    return undefined;
  };
  const rig = await startExportRig({
    extension: { name: 'summary', routeGroups: [guardAiRouteGroup({ routes: [createSummaryRoute()] })] },
    previewOn: true,
    caseSummarizer: summarizer,
    derived: [SAME_GADGET_RULE],
    links,
    answer,
    ...(restricted ? { policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: { entityTypes: ['secret'] } }), declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'gadget', 'secret']), relationshipTypes: new Set(['MADE_FROM']) }) } : {}),
    ...(store === undefined ? {} : { store }),
    ...(database === undefined ? {} : { database }),
  });
  const remove = (what: Gone) => {
    gone.add(what);
    if (what === EDGE_LOAD) links.length = 0;
  };
  const ask = (investigationId: string) =>
    rig.app.inject({
      method: 'POST',
      url: '/v1/summary',
      headers: { 'idempotency-key': KEY },
      payload: { investigationId, sourceId: 'demo', entities: [el('widget', 'W-1'), el('widget', 'W-2'), el('gadget', 'GT-1')], edges: [linkRef('L-1')], aggregates: [aggregateRef('W-1')], derived: [derivedRef('same-gadget', 'W-1', 'W-2')] },
    });
  const replayEvents = () => rig.events.filter((event) => event.action === 'request.replay').map(({ result, sourceId }) => ({ result, sourceId }));
  return { rig, summarized, remove, ask, replayEvents };
}

describe('a repeated summary request of a person a type is hidden from, about relationships', () => {
  it.each([
    ['a stored relationship', EDGE_LOAD],
    ['an aggregated relationship', AGGREGATE_PRESENCE_ID],
    ['a rule-derived relationship', DERIVED_EDGE_SUPPORT_ID],
  ] as const)('reads each of them again and is CONFLICT once %s does not come back', async (_name, removed) => {
    const { rig, summarized, remove, ask, replayEvents } = await rigOf();
    const { id } = await rig.open();
    const first = await ask(id);
    expect(first.statusCode, first.body).toBe(200);
    const readSince = (from: number) => rig.executor.calls.slice(from).map((call) => call.templateId);

    const beforeRepeat = rig.executor.calls.length;
    const whole = await ask(id);
    expect([whole.statusCode, whole.headers['idempotent-replay']], whole.body).toEqual([200, 'true']);
    expect(readSince(beforeRepeat)).toEqual(expect.arrayContaining(['entity-load-many', EDGE_LOAD, AGGREGATE_PRESENCE_ID, DERIVED_EDGE_SUPPORT_ID]));

    remove(removed);
    const beforeRefusal = rig.executor.calls.length;
    const repeat = await ask(id);
    expect({ status: repeat.statusCode, body: repeat.json() }).toMatchObject({ status: 409, body: { error: { code: 'CONFLICT' } } });
    expect(repeat.body).not.toContain(SENT);
    expect(repeat.headers['idempotent-replay']).toBeUndefined();
    expect(readSince(beforeRefusal)).toContain(removed);
    expect(summarized).toHaveLength(1);
    expect(replayEvents().at(-1)).toEqual({ result: 'denied', sourceId: 'demo' });
    await rig.stop();
  });
});

describe.each([
  ['a person a type is hidden from', true],
  ['a person nothing is hidden from', false],
])('a repeated summary request after its source changed, of %s', (_name, restricted) => {
  it('is NOT_FOUND once the source was removed, with nothing read and no stored answer sent', async () => {
    const { rig, summarized, ask, replayEvents } = await rigOf({ restricted });
    const { id } = await rig.open();
    expect((await ask(id)).statusCode).toBe(200);
    const reads = rig.executor.calls.length;
    Object.assign(rig.mapping, { sources: [] });
    const repeat = await ask(id);
    expect({ status: repeat.statusCode, body: repeat.json() }).toMatchObject({ status: 404, body: { error: { code: 'NOT_FOUND' } } });
    expect(repeat.body).not.toContain(SENT);
    expect(repeat.headers['idempotent-replay']).toBeUndefined();
    expect(rig.executor.calls).toHaveLength(reads);
    expect(summarized).toHaveLength(1);
    expect(replayEvents()).toEqual([{ result: 'denied', sourceId: undefined }]);
    await rig.stop();
  });

  it('is CONFLICT once the source was re-pointed, with nothing read from the replacement', async () => {
    const store = memoryAppStore();
    const before = await rigOf({ store, restricted });
    const { id } = await before.rig.open();
    expect((await before.ask(id)).statusCode).toBe(200);
    const after = await rigOf({ store, restricted, database: 'elsewhere' });
    const repeat = await after.ask(id);
    expect({ status: repeat.statusCode, body: repeat.json() }).toMatchObject({ status: 409, body: { error: { code: 'CONFLICT' } } });
    expect(repeat.body).not.toContain(SENT);
    expect(repeat.headers['idempotent-replay']).toBeUndefined();
    expect(after.rig.executor.calls).toEqual([]);
    expect(after.summarized).toEqual([]);
    await before.rig.stop();
    await after.rig.stop();
  });
});
