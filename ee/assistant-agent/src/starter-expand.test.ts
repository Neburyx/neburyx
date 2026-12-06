import { createReadDispatch, createTurnBudget, EXPAND_OPERATION, READS } from '@neburyx-kit/agent-kit';
import { EXPAND_CONTRACT_CASES, expandBehaviourFailures, toolContractFailures } from '@neburyx-kit/agent-kit/testing';
import { parseAuditDetail, type AskResumeInput, type AskRunInput, type ExpandResponse, type GraphEdge, type GraphNode } from '@neburyx/contracts';
import { createGateReader } from '@neburyx/ee-ai-runtime';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXPAND_GATE_READS, EXPAND_NOT_FOUND_CODE, EXPAND_NEIGHBOUR_TYPE_REQUIRED_CODE, EXPAND_ONE_NEIGHBOUR_TYPE_CODE, EXPAND_WINDOW_BOTH_ENDS_CODE, EXPAND_WINDOW_SPAN_CODE, expandNamesOf, expandOperation, expandTool } from './starter-expand.js';
import { createCoverageStore } from './starter-coverage.js';
import { NOT_AN_ENTITY_KEY_CODE, type TurnTokens } from './starter-ends.js';
import { SOURCE, hostRig, type RigScript } from './testing/host-rig.js';

const control = () => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });
const call = (args: Record<string, unknown>) => ({ callId: 'model-call-7', name: 'expand', args });
const stepOf = (event: { readonly detail?: unknown } | undefined) => parseAuditDetail(event?.detail).step;

interface Pack {
  readonly name: string;
  readonly entities: readonly string[];
  readonly relationships: readonly string[];
}

/** The entity and relationship types of a shipped pack, read from its mapping: no name of a pack is written here. */
function packOf(name: string): Pack {
  const mapping = readFileSync(new URL(`../../../domain-packs/${name}/neburyx.yaml`, import.meta.url), 'utf8');
  const [entities = '', relationships = ''] = mapping.split(/^ +relationships:$/mu);
  const types = (text: string) => [...text.matchAll(/^ +- type: (\S+)$/gmu)].map((match) => match[1] as string);
  return { name, entities: types(entities), relationships: types(relationships) };
}

const PACKS = ['banking-fraud', 'insurance-claims'].map(packOf);
const namesOf = (pack: Pack) => expandNamesOf({ entityTypes: pack.entities.map((type) => ({ type, label: type, displayName: type })), relationshipTypes: pack.relationships.map((type) => ({ type })) });

/** The entity as the model names it: the type and the stable ID the text it reads shows, never a source. */
const anchorOf = (pack: Pack, sourceId?: string) => ({ ...(sourceId === undefined ? {} : { sourceId }), entityType: pack.entities[0] as string, stableId: 'hub' });
const neighbourType = (pack: Pack) => pack.entities[1] as string;

const nodeOf = (pack: Pack, id: string, over: { inspect?: boolean; masked?: boolean } = {}): GraphNode => ({
  ref: { sourceId: SOURCE, entityType: neighbourType(pack), stableId: id },
  display: { title: id, type: neighbourType(pack) },
  properties: [{ key: 'label', dataClass: 'text', masked: over.masked === true, ...(over.masked === true ? { maskedBy: 'request' as const } : { value: `value-of-${id}` }) }],
  qualityFlags: [],
  provenanceRefs: [],
  authorization: { canInspect: over.inspect !== false, canExport: over.inspect !== false },
});
const edgeOf = (pack: Pack, id: string): GraphEdge => ({
  ref: { sourceId: SOURCE, type: pack.relationships[0] as string, from: pack.entities[0] as string, to: neighbourType(pack), stableId: `r-${id}` },
  from: { sourceId: SOURCE, entityType: pack.entities[0] as string, stableId: 'hub' },
  to: { sourceId: SOURCE, entityType: neighbourType(pack), stableId: id },
  type: pack.relationships[0] as string,
  direction: 'out',
  semantics: 'stored',
  properties: [],
  evidenceRefs: [],
  qualityFlags: [],
});

interface World {
  readonly neighbours: readonly string[];
  readonly hidden?: readonly string[];
  readonly masked?: readonly string[];
  readonly pageSize: number;
  readonly window?: boolean;
}

const seen = () => ({ runs: [] as AskRunInput[], resumes: [] as AskResumeInput[] });

/** A runner for the gate: the expansion of one neighbour type and its resume, over `world`, with the cursors it issued and a refusal for any other. */
function runnerOf(pack: Pack, world: World, record: ReturnType<typeof seen>): NonNullable<RigScript['runner']> {
  const cursors = new Map<string, number>();
  const page = (from: number): ExpandResponse => {
    const ids = world.neighbours.slice(from, from + world.pageSize);
    const more = from + world.pageSize < world.neighbours.length;
    const next = more ? `core-expand-${from + world.pageSize}` : undefined;
    if (next !== undefined) cursors.set(next, from + world.pageSize);
    const total = from === 0 && !more ? { quality: 'exact' as const, value: ids.length, scope: 'neighbours' } : { quality: 'unknown' as const, scope: 'neighbours' };
    return {
      ref: { sourceId: SOURCE, entityType: pack.entities[0] as string, stableId: 'hub' },
      pageSize: world.pageSize,
      ...(world.window === true ? { window: { from: '2026-01-01T00:00:00Z', to: '2026-02-01T00:00:00Z' } } : {}),
      nodes: ids.map((id) => nodeOf(pack, id, { inspect: !(world.hidden ?? []).includes(id), masked: (world.masked ?? []).includes(id) })),
      edges: ids.map((id) => edgeOf(pack, id)),
      pages: [{ neighborType: neighbourType(pack), returned: ids.length, hasMore: more, matchingTotal: total, ...(next === undefined ? {} : { nextCursor: next }), ...(world.window === true ? { window: { applied: 'full' as const, notAppliedTo: [] } } : {}) }],
      warnings: [],
    };
  }
  return (_scope, log) => ({
    run: async (input) => {
      log('run');
      record.runs.push(input);
      return { status: 'ok', result: { templateId: 'expand', result: page(0) } } as never;
    },
    resume: async (input) => {
      const from = cursors.get('resume' in input ? input.resume.cursor : '');
      if (from === undefined) return { status: 'refused', refusal: { code: 'CURSOR_INVALIDATED' } } as never;
      log('resume');
      record.resumes.push(input);
      return { status: 'ok', result: { templateId: 'expand', result: page(from) } } as never;
    },
  });
}

function rig(pack: Pack, world: World, over: { script?: RigScript; reads?: number; pageSize?: number; maxPages?: number; tokens?: TurnTokens } = {}) {
  const log = seen();
  const script: RigScript = { runner: runnerOf(pack, world, log), ...over.script };
  const coverage = createCoverageStore(() => ({ record: async () => undefined }));
  const tool = expandTool({ sourceId: SOURCE, names: namesOf(pack), record: coverage.record, pageSize: over.pageSize ?? world.pageSize, ...(over.tokens === undefined ? {} : { tokens: over.tokens }) });
  if (tool === undefined) throw new Error('the pack names nothing to expand');
  const made = hostRig(script, { operations: [tool.operation], bindings: { expand: { operation: 'expand_neighbours' } }, ceilings: { steps: 10, reads: over.reads ?? 12, pages: over.maxPages ?? 20, concurrentReads: 1, references: 100, hops: 4 } }, 'ok', { spec: tool.spec, wrap: tool.wrap, resolve: tool.resolve, counts: tool.counts, names: tool.names, reads: tool.reads, operation: 'expand_neighbours' });
  return { ...made, tool, log, coverage };
}

interface Out {
  readonly status: string;
  readonly code?: string;
  readonly output: { readonly neighbours: readonly { readonly ref: { readonly stableId: string } }[]; readonly edges: readonly { readonly ref: { readonly stableId: string } }[]; readonly continuation?: string; readonly coverageKey?: string; readonly facets?: readonly { readonly by: string; readonly value: string; readonly count: unknown }[] };
  readonly omitted?: readonly { readonly code: string }[];
  readonly coverage: { readonly retrieved: unknown; readonly notRetrieved: unknown };
}

const expanded = async (made: ReturnType<typeof rig>, args: Record<string, unknown>) => {
  const text = await made.dispatch.dispatch(call(args), control());
  const first = text.split('\n')[0] ?? '';
  return (first.startsWith('{') ? JSON.parse(first) : { status: 'failed', code: first }) as Out;
};
const ids = (count: number) => Array.from({ length: count }, (_unused, index) => `n-${index + 1}`);
const args = (pack: Pack, more: Record<string, unknown> = {}) => ({ entity: anchorOf(pack), neighbourTypes: [neighbourType(pack)], ...more });

describe.each(PACKS)('expand on the $name pack', (pack) => {
  it('reads one hop of the one neighbour type through the runner, with the mapping names and the host page size', async () => {
    const made = rig(pack, { neighbours: ids(3), pageSize: 10 });
    const out = await expanded(made, args(pack, { direction: 'out', relationshipTypes: [pack.relationships[0]] }));
    expect(out.status).toBe('ok');
    expect(out.output.neighbours.map((neighbour) => neighbour.ref.stableId)).toEqual(ids(3));
    expect(out.output.edges).toHaveLength(3);
    expect(made.log.runs).toEqual([{ templateId: 'expand', params: { ref: { entityType: pack.entities[0], stableId: 'hub' }, neighborTypes: [neighbourType(pack)], direction: 'out', relTypes: [pack.relationships[0]], limit: 10 } }]);
    expect(JSON.stringify(made.log.runs)).not.toContain(SOURCE);
  });

  it('reads all relationship types when the subset is empty or absent, and refuses an unknown or a duplicate one before any read', async () => {
    const empty = rig(pack, { neighbours: ids(2), pageSize: 10 });
    await expanded(empty, args(pack, { relationshipTypes: [] }));
    await expanded(empty, args(pack));
    for (const run of empty.log.runs) expect(JSON.stringify(run)).not.toContain('relTypes');
    expect(empty.log.runs).toHaveLength(2);
    const bad = rig(pack, { neighbours: ids(2), pageSize: 10 });
    expect(await expanded(bad, args(pack, { relationshipTypes: ['NOT_A_TYPE'] }))).toMatchObject({ status: 'failed', code: 'invalid-arguments' });
    expect((await expanded(bad, args(pack, { relationshipTypes: [pack.relationships[0], pack.relationships[0]] }))).status).toBe('failed');
    expect(bad.log.runs).toEqual([]);
  });

  it('offers the neighbour type as exactly one name of the mapping and the relationship types as names of it, and refuses any other call as invalid, before any read', async () => {
    const made = rig(pack, { neighbours: ids(2), pageSize: 10 });
    const shape = (made.tool.wrap(made.dispatch.readTool(made.tool.spec) as never).schema as unknown as { shape: Record<string, { def: { type: string } }> }).shape;
    expect(shape.neighbourTypes?.def.type).toBe('array');
    for (const bad of [{ entity: anchorOf(pack) }, { entity: anchorOf(pack), neighbourTypes: [] }, { entity: anchorOf(pack), neighbourTypes: pack.entities.slice(0, 2) }, { entity: anchorOf(pack), neighbourTypes: ['NOT_A_TYPE'] }]) {
      expect(await expanded(made, bad)).toMatchObject({ status: 'failed', code: 'invalid-arguments' });
    }
    expect(made.log.runs).toEqual([]);
  });

  it('takes the entity as a type and a stable ID, fills the source of the turn, and refuses an entity that names a source, its own or another, as an invalid argument with no read', async () => {
    const made = rig(pack, { neighbours: ids(2), pageSize: 10 });
    expect((await expanded(made, args(pack))).status).toBe('ok');
    expect(made.log.runs).toHaveLength(1);
    for (const named of [SOURCE, 'other-source']) expect(await expanded(made, args(pack, { entity: anchorOf(pack, named) }))).toMatchObject({ status: 'failed', code: 'invalid-arguments' });
    expect(made.log.runs).toHaveLength(1);
  });

  it('returns one bounded page of a supernode with a continuation and no total, and asks for one page of the host size only', async () => {
    const made = rig(pack, { neighbours: ids(100), pageSize: 10 });
    const out = await expanded(made, args(pack));
    expect(out.status).toBe('partial');
    expect(out.output.neighbours).toHaveLength(10);
    expect(out.output.continuation).toBe('core-expand-10');
    expect(out.output.facets).toBeUndefined();
    expect(out.coverage.notRetrieved).toMatchObject({ quality: 'unknown' });
    expect(made.log.runs).toHaveLength(1);
    expect(made.log.runs[0]).toMatchObject({ params: { limit: 10, neighborTypes: [neighbourType(pack)] } });
  });

  it('gives the facet of a page that holds everything, with the gate label', async () => {
    const made = rig(pack, { neighbours: ids(7), pageSize: 10 });
    const out = await expanded(made, args(pack));
    expect(out.output.facets).toEqual([{ by: 'entityType', value: neighbourType(pack), count: { quality: 'exact', value: 7, scope: 'neighbours' } }]);
  });

  it('continues with the core cursor of the type, losing and repeating nothing, and refuses a forged cursor with no read', async () => {
    const all = ids(25);
    const made = rig(pack, { neighbours: all, pageSize: 10 }, { reads: EXPAND_GATE_READS * 4 });
    const first = await expanded(made, args(pack));
    const second = await expanded(made, args(pack, { continuation: first.output.continuation }));
    const third = await expanded(made, args(pack, { continuation: second.output.continuation }));
    expect(made.log.resumes[0]).toMatchObject({ templateId: 'expand', resume: { cursor: 'core-expand-10' }, params: { neighborTypes: [neighbourType(pack)], limit: 10 } });
    expect(third.status).toBe('ok');
    expect([first, second, third].flatMap((out) => out.output.neighbours.map((neighbour) => neighbour.ref.stableId))).toEqual(all);
    const runsBefore = made.log.runs.length + made.log.resumes.length;
    expect((await expanded(made, args(pack, { continuation: 'forged' }))).status).toBe('refused');
    expect(made.log.runs.length + made.log.resumes.length).toBe(runsBefore);
  });

  it('reads a window with both ends as whole UTC days and says so, and refuses a one-sided window and a span of 3650 days with a code that names the bound', async () => {
    const made = rig(pack, { neighbours: ids(2), pageSize: 10, window: true });
    const out = await expanded(made, args(pack, { from: '2026-01-01T10:30:00Z', to: '2026-01-31T23:59:59Z' }));
    expect(made.log.runs[0]).toMatchObject({ params: { window: { from: '2026-01-01', to: '2026-01-31' } } });
    expect(out.omitted).toContainEqual({ code: 'window-whole-utc-days' });
    expect(await expanded(made, args(pack, { from: '2026-01-01T00:00:00Z' }))).toMatchObject({ status: 'refused', code: EXPAND_WINDOW_BOTH_ENDS_CODE });
    expect(await expanded(made, args(pack, { to: '2026-01-01T00:00:00Z' }))).toMatchObject({ status: 'refused', code: EXPAND_WINDOW_BOTH_ENDS_CODE });
    expect((await expanded(made, args(pack, { from: '2026-02-01T00:00:00Z', to: '2026-01-01T00:00:00Z' }))).status).toBe('failed');
    expect(await expanded(made, args(pack, { from: '2016-01-01T00:00:00Z', to: '2026-01-01T00:00:00Z' }))).toMatchObject({ status: 'refused', code: EXPAND_WINDOW_SPAN_CODE });
    expect(EXPAND_WINDOW_SPAN_CODE).toBe('window-span-under-3650-days');
    const runs = made.log.runs.length;
    const last = await expanded(made, args(pack, { from: '2016-01-05T00:00:00Z', to: '2026-01-01T00:00:00Z' }));
    expect(last.status).not.toBe('refused');
    expect(made.log.runs.length).toBe(runs + 1);
  });

  it('reads one whole UTC day for bounds within one day, refuses bounds reversed within it as invalid, and fails an impossible calendar date without a figure', async () => {
    const made = rig(pack, { neighbours: ids(2), pageSize: 10, window: true });
    expect(await expanded(made, args(pack, { from: '2026-03-05T18:00:00Z', to: '2026-03-05T02:00:00Z' }))).toMatchObject({ status: 'failed', code: 'invalid-arguments' });
    expect(made.log.runs).toEqual([]);
    expect((await expanded(made, args(pack, { from: '2026-03-05T02:00:00Z', to: '2026-03-05T18:00:00Z' }))).status).not.toBe('refused');
    expect(made.log.runs[0]).toMatchObject({ params: { window: { from: '2026-03-05', to: '2026-03-05' } } });
    const impossible = await expanded(rig(pack, { neighbours: ids(2), pageSize: 10, window: true }), args(pack, { from: '2026-02-30T00:00:00Z', to: '2026-03-05T00:00:00Z' }));
    expect(impossible.status).not.toBe('ok');
  });

  it('notes a window that did not apply, and what had no usable time', async () => {
    const made = rig(pack, { neighbours: ids(2), pageSize: 10, window: true });
    const base = runnerOf(pack, { neighbours: ids(2), pageSize: 10, window: true }, seen());
    const patched = rig(pack, { neighbours: ids(2), pageSize: 10, window: true }, {
      script: {
        runner: (scope, log) => ({
          run: async (input) => {
            const answered = (await (base(scope, log).run as NonNullable<ReturnType<typeof base>['run']>)(input)) as unknown as { result: { result: ExpandResponse } };
            const [page] = answered.result.result.pages;
            if (page !== undefined) answered.result.result.pages = [{ ...page, window: { applied: 'partial', notAppliedTo: [pack.relationships[0] as string], undatedLeftOut: 4 } }];
            return answered as never;
          },
        }),
      },
    });
    expect(made).toBeDefined();
    const out = await expanded(patched, args(pack, { from: '2026-01-01T00:00:00Z', to: '2026-01-31T00:00:00Z' }));
    expect(out.omitted).toEqual(expect.arrayContaining([{ code: 'window-partly-applied', count: { quality: 'exact', value: 1, scope: 'relationship-types' } }, { code: 'undated-left-out', count: { quality: 'exact', value: 4, scope: 'relationships' } }]));
  });

  it('marks a masked neighbour masked, and leaves a neighbour the caller may not inspect out with its relationship as if the source had not given it, counting nothing', async () => {
    const out = await expanded(rig(pack, { neighbours: ['n-1', 'n-2', 'h-1'], pageSize: 10, masked: ['n-2'], hidden: ['h-1'] }), args(pack));
    expect(out.output.neighbours.map((neighbour) => neighbour.ref.stableId)).toEqual(['n-1', 'n-2']);
    expect(out.output.edges.map((edge) => edge.ref.stableId)).toEqual(['r-n-1', 'r-n-2']);
    expect(out.output.facets).toBeUndefined();
    expect(JSON.stringify(out)).not.toMatch(/h-1|value-of-n-2/u);
    const only = await expanded(rig(pack, { neighbours: ['h-1'], pageSize: 10, hidden: ['h-1'] }), args(pack));
    const none = await expanded(rig(pack, { neighbours: [], pageSize: 10 }), args(pack));
    expect(only).toEqual(none);
  });

  it('gives a facet only when the gate total is the number of distinct neighbours shown', async () => {
    const parallel = rig(pack, { neighbours: ids(2), pageSize: 10 }, { script: { runner: (scope, log) => ({ run: async (input) => {
      const answered = (await (runnerOf(pack, { neighbours: ids(2), pageSize: 10 }, seen())(scope, log).run as NonNullable<ReturnType<ReturnType<typeof runnerOf>>['run']>)(input)) as unknown as { result: { result: ExpandResponse } };
      const [page] = answered.result.result.pages;
      if (page !== undefined) answered.result.result.pages = [{ ...page, matchingTotal: { quality: 'exact', value: 5, scope: 'neighbours' } }];
      return answered as never;
    } }) } });
    expect((await expanded(parallel, args(pack))).output.facets).toBeUndefined();
  });

  it('gives an empty page one coverage record, so nothing found differs from not read, with or without a window', async () => {
    const out = await expanded(rig(pack, { neighbours: [], pageSize: 10 }), args(pack));
    expect(out.output.neighbours).toEqual([]);
    expect(out.output.coverageKey).toBe('c1');
    const windowed = await expanded(rig(pack, { neighbours: [], pageSize: 10, window: true }), args(pack, { from: '2026-01-01T00:00:00Z', to: '2026-01-31T00:00:00Z' }));
    expect(windowed.output.neighbours).toEqual([]);
    expect(windowed.output.coverageKey).toBe('c1');
    expect(windowed.omitted).toContainEqual({ code: 'window-whole-utc-days' });
  });

  it('refuses the exact span of 3650 days through the registered tool with no read, reads 3649, and refuses an impossible date with no read', async () => {
    const made = rig(pack, { neighbours: ids(2), pageSize: 10, window: true });
    expect(await expanded(made, args(pack, { from: '2016-01-04T00:00:00Z', to: '2026-01-01T00:00:00Z' }))).toMatchObject({ status: 'refused', code: EXPAND_WINDOW_SPAN_CODE });
    expect(made.log.runs).toEqual([]);
    expect((await expanded(made, args(pack, { from: '2016-01-05T00:00:00Z', to: '2026-01-01T00:00:00Z' }))).status).not.toBe('refused');
    expect(made.log.runs).toHaveLength(1);
    const impossible = rig(pack, { neighbours: ids(2), pageSize: 10, window: true });
    expect((await expanded(impossible, args(pack, { from: '2026-02-30T00:00:00Z', to: '2026-03-05T00:00:00Z' }))).status).not.toBe('ok');
    expect(impossible.log.runs).toEqual([]);
  });

  it('records the applied UTC days of the window, the effective direction and the page limit in the step event, so two windows of one length stay apart', async () => {
    const a = rig(pack, { neighbours: ids(2), pageSize: 10, window: true });
    const b = rig(pack, { neighbours: ids(2), pageSize: 10, window: true });
    await expanded(a, args(pack, { from: '2026-01-01T10:00:00Z', to: '2026-01-10T00:00:00Z' }));
    await expanded(b, args(pack, { from: '2026-03-01T00:00:00Z', to: '2026-03-10T00:00:00Z' }));
    const stepA = stepOf(a.events[0]);
    const stepB = stepOf(b.events[0]);
    expect(stepA?.parameters).toContainEqual({ name: 'windowFrom', names: ['2026-01-01'] });
    expect(stepB?.parameters).toContainEqual({ name: 'windowFrom', names: ['2026-03-01'] });
    expect(stepA?.parameters).toContainEqual({ name: 'windowTo', names: ['2026-01-10'] });
    expect(stepA?.parameters).toContainEqual({ name: 'direction', names: ['any'] });
    expect(stepA?.parameters).toContainEqual({ name: 'pageLimit', count: 10 });
  });

  it('refuses an investigation the caller may not read and a source that does not exist the same way, with no read', async () => {
    const notFound = () => Promise.reject(Object.assign(new Error('x'), { code: 'NOT_FOUND' }));
    const investigation = rig(pack, { neighbours: ids(2), pageSize: 10 }, { script: { investigationReadable: notFound } });
    const source = rig(pack, { neighbours: ids(2), pageSize: 10 }, { script: { sourceReadable: notFound } });
    const a = await expanded(investigation, args(pack));
    expect(a).toEqual(await expanded(source, args(pack)));
    expect(a.status).toBe('refused');
    expect(investigation.log.runs).toEqual([]);
    expect(source.log.runs).toEqual([]);
  });

  it('records hashed arguments and the number of relationship types used in the step event, no value, and spends the declared reads', async () => {
    const made = rig(pack, { neighbours: ids(2), pageSize: 10 });
    await expanded(made, args(pack));
    const step = stepOf(made.events[0]);
    expect(step).toMatchObject({ tool: 'expand', operation: 'expand_neighbours', kind: 'read' });
    expect(step?.parameters).toContainEqual({ name: 'relationshipTypesNamed', count: 0 });
    expect(step?.parameters).toContainEqual({ name: 'neighbourType', names: [neighbourType(pack)] });
    expect(step?.parameters?.some((parameter) => parameter.name === 'relationshipTypes')).toBe(false);
    expect((step?.parameters ?? []).map((parameter) => parameter.name)).toEqual(expect.arrayContaining(['entity', 'neighbourTypes']));
    const text = JSON.stringify(made.events);
    for (const word of ['value-of-n-1', 'hub', '"n-1"']) expect(text).not.toContain(word);
    expect(step?.cost).toMatchObject({ reads: EXPAND_GATE_READS });
    expect(made.log.runs.length + made.log.resumes.length).toBeLessThanOrEqual(EXPAND_GATE_READS);
  });

  it('refuses a call its budget cannot pay in full, with no gate call', async () => {
    const made = rig(pack, { neighbours: ids(2), pageSize: 10 }, { reads: EXPAND_GATE_READS + 1 });
    expect((await expanded(made, args(pack))).status).toBe('ok');
    expect(await expanded(made, args(pack))).toMatchObject({ status: 'refused', code: 'budget' });
    expect(made.log.runs).toHaveLength(1);
  });

  it('is not built when the mapping names no neighbour type or no relationship type', () => {
    expect(expandTool({ sourceId: SOURCE, names: { neighbourTypes: [], relationshipTypes: ['R'] }, record: () => 'c1', pageSize: 10 })).toBeUndefined();
    expect(expandTool({ sourceId: SOURCE, names: { neighbourTypes: ['T'], relationshipTypes: [] }, record: () => 'c1', pageSize: 10 })).toBeUndefined();
    expect(expandNamesOf(undefined)).toEqual({ neighbourTypes: [], relationshipTypes: [] });
  });

  it('passes the library contract cases and the behaviour suite over the host dispatch and the gate reader', async () => {
    const made = rig(pack, { neighbours: ids(2), pageSize: 10 });
    const implementation = made.dispatch.readTool(made.tool.spec);
    expect(implementation).toBeDefined();
    if (implementation !== undefined) expect(await toolContractFailures(implementation, EXPAND_CONTRACT_CASES)).toEqual([]);
    const failures = await expandBehaviourFailures({
      toolFor: (reader, limits) => {
        const dispatch = createReadDispatch({ operations: [EXPAND_OPERATION], reader, budget: createTurnBudget({ [READS]: 100 }), signal: new AbortController().signal, bindings: { expand: { operation: 'expand_neighbours' } }, maxPages: limits.maxPages, pageSize: limits.pageSize });
        return dispatch.tool(made.tool.spec) as NonNullable<ReturnType<typeof dispatch.tool>>;
      },
    });
    expect(failures).toEqual([]);
  });
});

describe('the operation of the expansion', () => {
  it('is registered for the reader with one neighbour type, a page limit of the host size, and the declared reads', () => {
    const operation = expandOperation({ neighbourTypes: ['A', 'B'], relationshipTypes: ['R'] }, { pageSize: 12 });
    expect(operation.bound).toEqual({ kind: 'page-limit', parameter: 'limit', max: 12, fallback: 12 });
    expect(operation.maxGateReads).toBe(EXPAND_GATE_READS);
    expect(operation.resumesWithCursor).toBe(true);
    expect(() => createGateReader({ gate: {}, binding: { sourceId: SOURCE, mask: false }, operations: [operation] })).not.toThrow();
  });
});

describe('the starter expand file', () => {
  it('reaches no reader of its own: reads run only through the host dispatch', () => {
    const text = readFileSync(new URL('starter-expand.ts', import.meta.url), 'utf8');
    for (const word of ['createGateReader', 'createReadDispatch', 'readElements', 'readSourceElements', 'runner(', 'fetch(', '.resume(']) expect(text).not.toContain(word);
  });
});

describe.each(PACKS)('expand with the turn tokens on the $name pack', (pack) => {
  const held = (id: string, kind = 'entity') => new Map([['n3', { kind, ref: { entityType: anchorOf(pack).entityType, stableId: id } }]]);

  it('reads the element the model saw for a key of this turn', async () => {
    const made = rig(pack, { neighbours: ids(2), pageSize: 10 }, { tokens: () => held('hub') });
    const out = await expanded(made, { entity: 'n3', neighbourTypes: [neighbourType(pack)] });
    expect(out.status).not.toBe('failed');
    expect(made.log.runs).toHaveLength(1);
  });

  it('records a key and the element it names as the same entity in the step event', async () => {
    const byKey = rig(pack, { neighbours: ids(2), pageSize: 10 }, { tokens: () => held('hub') });
    const byName = rig(pack, { neighbours: ids(2), pageSize: 10 });
    await expanded(byKey, { entity: 'n3', neighbourTypes: [neighbourType(pack)] });
    await expanded(byName, { entity: { entityType: anchorOf(pack).entityType, stableId: 'hub' }, neighbourTypes: [neighbourType(pack)] });
    const parameters = (made: ReturnType<typeof rig>) => made.events.map((event) => JSON.stringify(parseAuditDetail(event.detail).step?.parameters));
    expect(parameters(byKey)).toEqual(parameters(byName));
  });

  it.each([['a key of another turn', 'n9'], ['a raw ID', 'hub'], ['a key of a relationship', 'r3']])('refuses %s before any read, in fixed words', async (_name, entity) => {
    const tokens = () => new Map([...held('hub'), ['r3', { kind: 'relationship', ref: { entityType: 'x', stableId: 'r-1' } }]]);
    const made = rig(pack, { neighbours: ids(2), pageSize: 10 }, { tokens });
    const out = await expanded(made, { entity, neighbourTypes: [neighbourType(pack)] });
    expect(out).toMatchObject({ status: 'failed', code: NOT_AN_ENTITY_KEY_CODE });
    expect(made.log.runs).toHaveLength(0);
    expect(made.calls.runner).toHaveLength(0);
  });
});
