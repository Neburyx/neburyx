import { SEARCH_GROUP_CAP, parseAuditDetail, type AskSearchableType, type ExpandResponse, type GraphNode } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { EXPAND_GATE_READS, expandNamesOf, expandTool } from './starter-expand.js';
import { createCoverageStore } from './starter-coverage.js';
import { createEvidenceStore, getElementsOperation, getElementsTool } from './starter-get-elements.js';
import { SEARCH_GATE_READS, searchEntitiesTool } from './starter-search-entities.js';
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
function endless(names: Names, counted: { gate: number }, hold?: { current?: Promise<void>; started?: () => void }): NonNullable<RigScript['runner']> {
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
      if (hold?.current !== undefined) {
        hold.started?.();
        await hold.current;
      }
      record('searchNarrowed');
      serial += 1;
      return { status: 'ok', result: { narrowed: { group: 'exact', entityTypes: [names.entity], property: names.property }, result: { disabledTypes: [], exact: [nodeOf(names, `m-${serial}`)], exactNextCursor: `cursor-${serial}`, failures: [], searchable: true } } } as never;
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

function rig(names: Names, over: { hold?: { current?: Promise<void>; started?: () => void }; reads?: number; rows?: number; pages?: number; steps?: number; run?: { reads: number }; usage?: number } = {}) {
  const counted = { gate: 0 };
  const types: AskSearchableType[] = [{ entityType: names.entity, exact: [names.property], related: [] }];
  const evidence = createEvidenceStore(() => ({ record: async () => undefined }));
  const search = searchEntitiesTool({ types, record: createCoverageStore(() => ({ record: async () => undefined })).record, pageSize: 25, maxPages: 1 });
  const expand = expandTool({ sourceId: SOURCE, names: expandNamesOf({ entityTypes: [{ type: names.entity, label: '', displayName: '' }, { type: names.neighbour, label: '', displayName: '' }], relationshipTypes: [{ type: names.relationship }] }), record: createCoverageStore(() => ({ record: async () => undefined })).record, pageSize: 1 });
  const elements = getElementsTool({ sourceId: SOURCE, record: evidence.record });
  if (search === undefined || expand === undefined) throw new Error('the mapping gives nothing to search or expand');
  const made = hostRig(
    { runner: endless(names, counted, over.hold) },
    {
      operations: [search.operation, expand.operation, getElementsOperation()],
      bindings: { search_entities: { operation: 'search_entities' }, expand: { operation: 'expand_neighbours' }, get_elements: { operation: 'get_elements' } },
      ceilings: { steps: over.steps ?? 12, reads: over.reads ?? SEARCH_GATE_READS + EXPAND_GATE_READS, pages: over.pages ?? 20, concurrentReads: over.hold === undefined ? 1 : 2, references: 100, hops: 4, ...(over.rows === undefined ? {} : { rows: over.rows }) },
      ...(over.run === undefined ? {} : { runCeilings: over.run, usage: () => ({ steps: 0, reads: over.usage ?? 0, rows: 0 }) }),
    },
    'ok',
    { spec: search.spec, wrap: search.wrap, counts: search.counts, reads: search.reads, operation: 'search_entities', rowsAtMost: search.rowsAtMost },
  );
  for (const tool of [
    { spec: expand.spec, wrap: expand.wrap, counts: expand.counts, reads: expand.reads, operation: 'expand_neighbours', rowsAtMost: expand.rowsAtMost },
    { spec: elements.spec, wrap: elements.wrap, counts: elements.counts, reads: undefined, operation: 'get_elements', rowsAtMost: elements.rowsAtMost },
  ]) {
    const implementation = made.dispatch.readTool(tool.spec);
    if (implementation === undefined) throw new Error('a starter tool is not bound');
    made.dispatch.addTool({ implementation: tool.wrap(implementation), kind: 'read', rowsAtMost: tool.rowsAtMost, operation: tool.operation, counts: tool.counts, ...(tool.reads === undefined ? {} : { reads: tool.reads }) });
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
const expandArgs = (names: Names, more: Record<string, unknown> = {}) => ({ entity: { entityType: names.entity, stableId: 'hub' }, neighbourTypes: [names.neighbour], ...more });

describe.each(MAPPINGS)('the budget of the starter read tools on the $name', (names) => {
  it('admits a search and an expansion with exactly one page of rows left under a page ceiling above one, and refuses either one row short before any gate call', async () => {
    const search = rig(names, { rows: SEARCH_GROUP_CAP, pages: 3 });
    expect((await run(search, 'search_entities', searchArgs(names))).body.status).toBe('partial');
    expect(search.counted.gate).toBe(1);
    const expand = rig(names, { rows: 1, pages: 3 });
    expect((await run(expand, 'expand', expandArgs(names))).body.status).toBe('partial');
    expect(expand.counted.gate).toBe(1);
    const short = rig(names, { rows: SEARCH_GROUP_CAP - 1, pages: 3 });
    const refused = await run(short, 'search_entities', searchArgs(names));
    expect(refused.text).toContain('rows');
    expect(short.counted.gate).toBe(0);
    expect(stepOf(short.events[0])).toMatchObject({ outcome: 'over-ceiling', cost: { reads: 0, pages: 0, rows: 0 } });
  });

  it('stops repeated paging at the reads budget: the last read says so, no gate call follows, and gate calls never exceed the units spent', async () => {
    const made = rig(names, { reads: SEARCH_GATE_READS + EXPAND_GATE_READS });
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
    expect(stepOf(made.events[1])?.cost.pages).toBe(0);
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

  it('shares the pages ceiling between the tools of the turn: the call that spends the last page says so, with the continuation left unread, and the next makes no gate call', async () => {
    const made = rig(names, { reads: 40, pages: 2 });
    const search = await run(made, 'search_entities', searchArgs(names));
    const expand = await run(made, 'expand', expandArgs(names));
    expect(search.notes).not.toContain('Ceiling reached');
    expect(expand.notes).toContain('Ceiling reached: pages (2)');
    for (const out of [search, expand]) {
      expect(out.body.output?.continuation).toBeDefined();
      expect(['lowerBound', 'unknown']).toContain(out.body.coverage?.notRetrieved.quality);
    }
    expect(made.counted.gate).toBe(2);
    expect((await run(made, 'search_entities', searchArgs(names))).body).toMatchObject({ status: 'refused' });
    expect(made.counted.gate).toBe(2);
  });

  it('lets both tools resume successfully through the host before the budget is spent, then stops with no gate call past the units spent', async () => {
    const made = rig(names, { reads: (SEARCH_GATE_READS + EXPAND_GATE_READS) * 2, pages: 10 });
    const search = await run(made, 'search_entities', searchArgs(names));
    const expand = await run(made, 'expand', expandArgs(names));
    const searchNext = await run(made, 'search_entities', searchArgs(names, { continuation: search.body.output?.continuation }));
    const expandNext = await run(made, 'expand', expandArgs(names, { continuation: expand.body.output?.continuation }));
    for (const out of [search, expand, searchNext, expandNext]) expect(out.body.status).toBe('partial');
    expect(made.counted.gate).toBe(4);
    expect(made.dispatch.counts().reads).toBe((SEARCH_GATE_READS + EXPAND_GATE_READS) * 2);
    expect((await run(made, 'search_entities', searchArgs(names))).body).toMatchObject({ status: 'refused', code: 'budget' });
    expect(made.counted.gate).toBe(4);
  });

  it('reserves a page before any gate work: a second read cannot take the slot a first one holds open, and the first read still completes', async () => {
    let release: () => void = () => undefined;
    let started: () => void = () => undefined;
    const running = new Promise<void>((resolve) => (started = resolve));
    const hold = { current: new Promise<void>((resolve) => (release = resolve)), started };
    const made = rig(names, { reads: 40, pages: 1, hold });
    const first = run(made, 'search_entities', searchArgs(names));
    await running;
    const second = await run(made, 'expand', expandArgs(names));
    expect(second.body).toMatchObject({ status: 'refused', code: 'budget' });
    expect(made.counted.gate).toBe(1);
    release();
    expect((await first).body.status).toBe('partial');
  });

  it('names the pages ceiling in the answer and in the step event when a complete page used the last slot and the next call is refused before any gate work', async () => {
    const made = rig(names, { reads: 40, pages: 1 });
    const references = { entities: [{ sourceId: SOURCE, entityType: names.entity, stableId: 'a-1' }], relationships: [] };
    const first = await run(made, 'get_elements', references);
    expect(first.body.output?.continuation).toBeUndefined();
    const second = await run(made, 'get_elements', references);
    expect(second.body).toMatchObject({ status: 'refused', code: 'budget' });
    expect(second.text).toContain('pages limit');
    expect(stepOf(made.events[1])?.parameters).toContainEqual({ name: 'budgetDimension', names: ['pages'] });
    expect(made.dispatch.counts().reached).toBe('pages');
  });

  it('takes no page slot for a read refused the rest of its charge, so a later affordable read still has the slot; and a refusal at the pages ceiling is recorded as a pages stop', async () => {
    const made = rig(names, { reads: EXPAND_GATE_READS - 1, pages: 1 });
    expect((await run(made, 'expand', expandArgs(names))).body).toMatchObject({ status: 'refused', code: 'budget' });
    expect(stepOf(made.events[0])?.cost.pages).toBe(0);
    const references = { entities: [{ sourceId: SOURCE, entityType: names.entity, stableId: 'a-1' }], relationships: [] };
    expect((await run(made, 'get_elements', references)).body.status).not.toBe('refused');
    const atCeiling = rig(names, { reads: 40, pages: 1 });
    await run(atCeiling, 'search_entities', searchArgs(names));
    expect((await run(atCeiling, 'expand', expandArgs(names))).body).toMatchObject({ status: 'refused', code: 'budget' });
    expect(atCeiling.dispatch.counts().reached).toBe('pages');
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
