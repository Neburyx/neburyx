import { parseAuditDetail, type AskSearchableType, type ExpandResponse, type GraphNode } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { EXPAND_GATE_READS, createExpandCoverageStore, expandNamesOf, expandTool } from './starter-expand.js';
import { createEvidenceStore, getElementsOperation, getElementsTool } from './starter-get-elements.js';
import { SEARCH_GATE_READS, createCoverageStore, searchEntitiesTool } from './starter-search-entities.js';
import { SOURCE, hostRig, type RigScript } from './testing/host-rig.js';

const control = () => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });
const call = (name: string, args: Record<string, unknown>) => ({ callId: 'model-call-7', name, args });
const stepOf = (event: { readonly detail?: unknown } | undefined) => parseAuditDetail(event?.detail).step;

/** Two packs' worth of names are not needed here: the budget does not depend on any name, so one invented mapping stands for any. */
interface Names {
  readonly name: string;
  readonly entity: string;
  readonly neighbour: string;
  readonly relationship: string;
  readonly property: string;
}
const MAPPINGS: readonly Names[] = [
  { name: 'first mapping', entity: 'alpha', neighbour: 'beta', relationship: 'LINKS', property: 'code' },
  { name: 'second mapping', entity: 'gamma', neighbour: 'delta', relationship: 'TOUCHES', property: 'label' },
];

const nodeOf = (names: Names, id: string): GraphNode => ({
  ref: { sourceId: SOURCE, entityType: names.neighbour, stableId: id },
  display: { title: id, type: names.neighbour },
  properties: [],
  qualityFlags: [],
  provenanceRefs: [],
  authorization: { canInspect: true, canExport: true },
});

/** A source whose every group and every neighbour type has a next page without end: whatever the model asks for, there is more. */
function endless(names: Names, counted: { gate: number }): NonNullable<RigScript['runner']> {
  let serial = 0;
  const page = (): ExpandResponse => {
    serial += 1;
    const id = `n-${serial}`;
    return {
      ref: { sourceId: SOURCE, entityType: names.entity, stableId: 'hub' },
      pageSize: 1,
      nodes: [nodeOf(names, id)],
      edges: [],
      pages: [{ neighborType: names.neighbour, returned: 1, hasMore: true, matchingTotal: { quality: 'unknown', scope: 'neighbours' }, nextCursor: `cursor-${serial}` }],
      warnings: [],
    };
  };
  return (_scope, record) => ({
    searchNarrowed: async () => {
      counted.gate += 1;
      record('searchNarrowed');
      serial += 1;
      return { status: 'ok', result: { narrowed: { group: 'exact', entityTypes: [names.entity] }, result: { exact: [nodeOf(names, `m-${serial}`)], exactNextCursor: `cursor-${serial}`, failures: [], searchable: true } } } as never;
    },
    run: async () => {
      counted.gate += 1;
      record('run');
      return { status: 'ok', result: { templateId: 'expand', result: page() } } as never;
    },
    resume: async (input) => {
      counted.gate += 1;
      record('resume');
      return input.templateId === 'expand' ? ({ status: 'ok', result: { templateId: 'expand', result: page() } } as never) : ({ status: 'ok', result: { templateId: 'search-more', result: { group: 'exact', nodes: [nodeOf(names, `m-${(serial += 1)}`)], matches: [], count: { quality: 'lowerBound', value: 1, scope: 'matches' }, nextCursor: `cursor-${serial}`, dropped: {}, warnings: [] } } } as never);
    },
  });
}

function rig(names: Names, over: { reads?: number; pages?: number; steps?: number; run?: { reads: number }; usage?: number } = {}) {
  const counted = { gate: 0 };
  const types: AskSearchableType[] = [{ entityType: names.entity, exact: [names.property], related: [] }];
  const evidence = createEvidenceStore(() => ({ record: async () => undefined }));
  const search = searchEntitiesTool({ types, record: createCoverageStore(() => ({ record: async () => undefined })).record, pageSize: 25, maxPages: 1 });
  const expand = expandTool({ sourceId: SOURCE, names: expandNamesOf({ entityTypes: [{ type: names.entity, label: '', displayName: '' }, { type: names.neighbour, label: '', displayName: '' }], relationshipTypes: [{ type: names.relationship }] }), record: createExpandCoverageStore(() => ({ record: async () => undefined })).record, pageSize: 1 });
  const elements = getElementsTool({ sourceId: SOURCE, record: evidence.record });
  if (search === undefined || expand === undefined) throw new Error('the mapping gives nothing to search or expand');
  const made = hostRig(
    { runner: endless(names, counted) },
    {
      operations: [search.operation, expand.operation, getElementsOperation()],
      bindings: { search_entities: { operation: 'search_entities' }, expand: { operation: 'expand_neighbours' }, get_elements: { operation: 'get_elements' } },
      ceilings: { steps: over.steps ?? 12, reads: over.reads ?? 10, pages: over.pages ?? 1, concurrentReads: 1, references: 100, hops: 4 },
      ...(over.run === undefined ? {} : { runCeilings: over.run, usage: () => ({ steps: 0, reads: over.usage ?? 0, rows: 0 }) }),
    },
    'ok',
    { spec: search.spec, wrap: search.wrap, counts: search.counts, reads: search.reads, operation: 'search_entities' },
  );
  for (const tool of [
    { spec: expand.spec, wrap: expand.wrap, counts: expand.counts, reads: expand.reads, operation: 'expand_neighbours' },
    { spec: elements.spec, wrap: elements.wrap, counts: elements.counts, reads: undefined, operation: 'get_elements' },
  ]) {
    const implementation = made.dispatch.readTool(tool.spec);
    if (implementation === undefined) throw new Error('a starter tool is not bound');
    made.dispatch.addTool({ implementation: tool.wrap(implementation), kind: 'read', operation: tool.operation, counts: tool.counts, ...(tool.reads === undefined ? {} : { reads: tool.reads }) });
  }
  return { ...made, counted };
}

type Made = ReturnType<typeof rig>;
const run = async (made: Made, name: string, args: Record<string, unknown>) => {
  const text = await made.dispatch.dispatch(call(name, args), control());
  const [first = '', ...notes] = text.split('\n');
  return { text, notes: notes.join('\n'), body: (first.startsWith('{') ? JSON.parse(first) : { status: 'failed', code: first }) as { status: string; code?: string; output?: { continuation?: string }; coverage?: { notRetrieved: { quality: string } } } };
};
const searchArgs = (names: Names, more: Record<string, unknown> = {}) => ({ property: names.property, value: 'v', ...more });
const expandArgs = (names: Names, more: Record<string, unknown> = {}) => ({ entity: { sourceId: SOURCE, entityType: names.entity, stableId: 'hub' }, neighbourTypes: [names.neighbour], ...more });

describe.each(MAPPINGS)('the budget of the starter read tools on the $name', (names) => {
  it('stops repeated paging at the reads budget: the last read says so, no gate call follows, and gate calls never exceed the units spent', async () => {
    const made = rig(names, { reads: 10 });
    const outcomes: string[] = [];
    let searchCursor: string | undefined;
    let expandCursor: string | undefined;
    for (let round = 0; round < 6; round += 1) {
      const search = await run(made, 'search_entities', searchArgs(names, searchCursor === undefined ? {} : { continuation: searchCursor }));
      outcomes.push(search.body.status === 'refused' ? `search:${search.body.code}` : `search:${search.body.status}`);
      searchCursor = search.body.output?.continuation ?? searchCursor;
      const expand = await run(made, 'expand', expandArgs(names, expandCursor === undefined ? {} : { continuation: expandCursor }));
      outcomes.push(expand.body.status === 'refused' ? `expand:${expand.body.code}` : `expand:${expand.body.status}`);
      expandCursor = expand.body.output?.continuation ?? expandCursor;
    }
    expect(outcomes.slice(0, 2)).toEqual(['search:partial', 'expand:partial']);
    expect(outcomes[2]).toBe('search:budget');
    expect(outcomes.slice(2).every((outcome) => outcome.endsWith(':budget'))).toBe(true);
    const gateBefore = made.counted.gate;
    expect(gateBefore).toBe(2);
    const spent = made.dispatch.counts().reads;
    expect(made.counted.gate).toBeLessThanOrEqual(spent);
    await run(made, 'search_entities', searchArgs(names));
    expect(made.counted.gate).toBe(gateBefore);
  });

  it('charges a call that runs the declared maximum, and a call whose extra spend is refused makes no gate call', async () => {
    const made = rig(names, { reads: SEARCH_GATE_READS + 1 });
    expect((await run(made, 'search_entities', searchArgs(names))).body.status).toBe('partial');
    expect(stepOf(made.events[0])?.cost).toMatchObject({ reads: SEARCH_GATE_READS });
    const refused = await run(made, 'expand', expandArgs(names));
    expect(refused.body).toMatchObject({ status: 'refused', code: 'budget' });
    expect(made.counted.gate).toBe(1);
    expect(EXPAND_GATE_READS).toBeGreaterThan(1);
  });

  it('refuses before dispatch a page that would pass a per-run ceiling supplied by the caller, and the step event says so', async () => {
    const made = rig(names, { reads: 20, run: { reads: SEARCH_GATE_READS + 1 } });
    expect((await run(made, 'search_entities', searchArgs(names))).body.status).toBe('partial');
    const refused = await run(made, 'expand', expandArgs(names));
    expect(refused.text).toContain('run-reads limit');
    expect(made.counted.gate).toBe(1);
    expect(stepOf(made.events[1])).toMatchObject({ outcome: 'over-ceiling', ceiling: 'run-reads' });
    const before = made.dispatch.counts().reads;
    expect(before).toBe(SEARCH_GATE_READS);
  });

  it('reports the pages ceiling reached, with the continuation left unread and the not-read label a lower bound or unknown', async () => {
    const made = rig(names, { reads: 20, pages: 1 });
    const search = await run(made, 'search_entities', searchArgs(names));
    const expand = await run(made, 'expand', expandArgs(names));
    for (const out of [search, expand]) {
      expect(out.notes).toContain('Ceiling reached: pages (1)');
      expect(out.body.output?.continuation).toBeDefined();
      expect(['lowerBound', 'unknown']).toContain(out.body.coverage?.notRetrieved.quality);
    }
    expect(made.counted.gate).toBe(2);
  });

  it('refuses get_elements over a spent budget with no gate call and no partial result', async () => {
    const made = rig(names, { reads: 1 });
    const references = { entities: [{ sourceId: SOURCE, entityType: names.entity, stableId: 'a-1' }], relationships: [] };
    expect((await run(made, 'get_elements', references)).body.status).not.toBe('refused');
    expect(made.calls.readElements).toHaveLength(1);
    const spent = await run(made, 'get_elements', references);
    expect(spent.body).toEqual({ status: 'refused', code: 'budget' });
    expect(made.calls.readElements).toHaveLength(1);
  });
});
