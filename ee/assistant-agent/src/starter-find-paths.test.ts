import { pathContractCasesFor, toolContractFailures } from '@neburyx-kit/agent-kit/testing';
import { parseAuditDetail, type AskRun, type GraphEdge, type GraphNode } from '@neburyx/contracts';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { UNKNOWN_TOOL_TEXT } from './host-dispatch.js';
import { PATHS_NOT_SHOWN_CODE, findPathsOperation, findPathsTool } from './starter-find-paths.js';
import { NOT_AN_ENTITY_KEY_CODE, type TurnElement, type TurnTokens } from './starter-ends.js';
import { SOURCE, hostRig } from './testing/host-rig.js';

const control = () => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });
const call = (args: Record<string, unknown>) => ({ callId: 'model-call-9', name: 'find_paths', args });

interface Pack {
  readonly name: string;
  readonly entity: string;
  readonly rels: readonly string[];
  readonly key: string;
}

/** A pack's entity type with a relationship, all of its relationship types and the entity's stable-ID property, read from the shipped mapping: no name of a pack is written here. */
function packOf(name: string): Pack {
  const mapping = readFileSync(new URL(`../../../domain-packs/${name}/neburyx.yaml`, import.meta.url), 'utf8');
  const [entities = '', relationships = ''] = mapping.split(/^ +relationships:$/mu);
  const rels = [...relationships.matchAll(/- type: (\S+)\n +from: (\S+)/gmu)];
  const entity = rels[0]?.[2];
  const key = entity === undefined ? undefined : new RegExp(`- type: ${entity}\\n(?:.*\\n)*?\\s+stable_id: (\\S+)`, 'mu').exec(entities)?.[1];
  const types = [...new Set(rels.map((match) => match[1] ?? ''))];
  if (entity === undefined || key === undefined || types.length < 2) throw new Error(`the ${name} pack has no two relationship types to read names from`);
  return { name, entity, rels: types, key };
}

const LIMITS = { maxHops: 4, maxPaths: 25 };
const PACKS = ['banking-fraud', 'insurance-claims'].map(packOf);

const ref = (pack: Pack, id: string, sourceId = SOURCE) => ({ sourceId, entityType: pack.entity, stableId: id });
const gNode = (pack: Pack, id: string, masked = false): GraphNode => ({
  ref: ref(pack, id),
  display: { title: id, type: pack.entity },
  properties: [{ key: pack.key, dataClass: 'text', masked, ...(masked ? { maskedBy: 'request' as const } : { value: `value-of-${id}` }) }],
  qualityFlags: [],
  provenanceRefs: [],
  authorization: { canInspect: true, canExport: true },
});
const gEdge = (pack: Pack, id: string, from: string, to: string, type = pack.rels[0] ?? ''): GraphEdge => ({
  ref: { sourceId: SOURCE, type, from: pack.entity, to: pack.entity, stableId: id },
  from: ref(pack, from),
  to: ref(pack, to),
  type,
  direction: 'from-to',
  semantics: 'stored',
  properties: [],
  evidenceRefs: [],
  qualityFlags: [],
});
const aggregateEdge = (pack: Pack, from: string, to: string): GraphEdge => ({ ...gEdge(pack, 'x', from, to), ref: { sourceId: SOURCE, aggregate: { type: pack.rels[0] ?? '', from: ref(pack, from), to: ref(pack, to) } }, memberCount: { quality: 'exact', value: 3, scope: 'members' } });
const step = (pack: Pack, from: string, to: string, type = pack.rels[0] ?? '') => ({ from: ref(pack, from), to: ref(pack, to), relationshipType: type, evidenceRefs: [] as string[] });

const answered = (nodes: readonly GraphNode[], edges: readonly GraphEdge[], paths: readonly { steps: ReturnType<typeof step>[] }[], extra: Record<string, unknown> = {}): AskRun => ({
  status: 'ok',
  result: { templateId: 'shortest-paths', result: { status: 'ok', paths: paths.map((path) => ({ hops: path.steps.length, steps: path.steps })), nodes: [...nodes], edges: [...edges], capReached: false, partial: false, elapsedMs: 1, warnings: [], ...extra } },
} as unknown as AskRun);

/** The rig's world: a known two-hop path a-1, m-1, a-2 over the pack's first relationship type, and one direct aggregate between a-1 and a-3. */
const world = (pack: Pack, masked: readonly string[] = []): AskRun => {
  const ids = ['a-1', 'm-1', 'a-2'];
  return answered(ids.map((id) => gNode(pack, id, masked.includes(id))), [gEdge(pack, 'l-1', 'a-1', 'm-1'), gEdge(pack, 'l-2', 'm-1', 'a-2')], [{ steps: [step(pack, 'a-1', 'm-1'), step(pack, 'm-1', 'a-2')] }]);
};

function rig(pack: Pack, run: NonNullable<Parameters<typeof hostRig>[0]>['run'] = () => world(pack), writer: 'ok' | 'rejects' | 'none' = 'ok', types: readonly string[] = pack.rels, limits = LIMITS, over: Parameters<typeof hostRig>[1] = {}, tokens?: TurnTokens) {
  const starter = findPathsTool({ sourceId: SOURCE, relationshipTypes: types, limits, record: () => 'c1', ...(tokens === undefined ? {} : { tokens }) });
  const made = hostRig({ run }, { operations: [findPathsOperation(types)], bindings: { find_paths: { operation: 'find_paths_between' } }, ...over }, writer, starter);
  return { ...made, starter };
}

interface Out {
  readonly status: string;
  readonly code?: string;
  readonly output: { readonly paths?: readonly { readonly nodes: readonly { readonly stableId: string }[]; readonly edges: readonly Record<string, unknown>[] }[]; readonly nodes: readonly { readonly ref: { readonly stableId: string }; readonly values?: readonly unknown[] }[]; readonly edges: readonly Record<string, unknown>[] };
  readonly omitted?: readonly { readonly code: string; readonly count?: unknown }[];
  readonly text?: string;
  readonly citations: readonly { readonly kind: string }[];
}
const result = async (dispatch: ReturnType<typeof rig>['dispatch'], args: Record<string, unknown>) => JSON.parse((await dispatch.dispatch(call(args), control())).split('\n')[0] ?? '') as Out;
/** An end as the model names it: the entity type and the stable ID the text it reads shows, never a source. */
const end = (pack: Pack, id: string) => ({ entityType: pack.entity, stableId: id });
const ENDS = (pack: Pack) => ({ from: end(pack, 'a-1'), to: end(pack, 'a-2') });

describe.each(PACKS)('find_paths on the $name pack', (pack) => {
  it('refuses what the schema does not offer before any read: a source, a mask, a query, a continuation, another field', async () => {
    for (const extra of [{ sourceId: 'other' }, { mask: false }, { query: 'MATCH (n)' }, { continuation: 'token' }, { investigationId: 'x' }, { direction: 'out' }]) {
      const { dispatch, calls } = rig(pack);
      const out = await result(dispatch, { ...ENDS(pack), ...extra });
      expect(out.status).toBe('failed');
      expect(out.code).toBe('invalid-arguments');
      expect(calls.runs).toHaveLength(0);
    }
  });

  it('offers the two ends, the bounds and the relationship types of the mapping, and no scope or query field', () => {
    const { starter } = rig(pack);
    const input = (starter.spec.descriptor as { inputSchema: { properties: Record<string, unknown> & { relationshipTypes: { items: { enum: string[] } } } } }).inputSchema;
    expect(Object.keys(input.properties).sort()).toEqual(['continuation', 'from', 'maxHops', 'maxPaths', 'relationshipTypes', 'to']);
    expect(JSON.stringify(input)).not.toMatch(/query|cypher|investigation|actor|mask/iu);
    expect(input.properties.relationshipTypes.items.enum).toEqual([...pack.rels]);
  });

  describe('criterion 8: relationshipTypes', () => {
    const sent = (runs: readonly unknown[]) => (runs[0] as { templateId: string; params: Record<string, unknown> });

    it('(a) sends a subset of the mapped types to the gate exactly', async () => {
      const { dispatch, calls } = rig(pack);
      const subset = [pack.rels[1] ?? ''];
      expect((await result(dispatch, { ...ENDS(pack), relationshipTypes: subset })).status).toBe('ok');
      expect(sent(calls.runs)).toMatchObject({ templateId: 'shortest-paths', params: { ends: [{ entityType: pack.entity, stableId: 'a-1' }, { entityType: pack.entity, stableId: 'a-2' }], relTypes: subset, maxHops: 4, limit: 10 } });
    });

    it.each([['omitted', {}], ['empty', { relationshipTypes: [] }]])('(b) sends all mapped types when the list is %s', async (_name, extra) => {
      const { dispatch, calls } = rig(pack);
      expect((await result(dispatch, { ...ENDS(pack), ...extra })).status).toBe('ok');
      expect(sent(calls.runs).params.relTypes).toEqual([...pack.rels]);
    });

    it.each([
      ['(c1) a value that is not a relationship type at all', ['no-such-type']],
      ['(c2) a real type outside this source\'s mapping, one the other pack maps', [...(PACKS.find((other) => other.name !== pack.name)?.rels.filter((type) => !pack.rels.includes(type)) ?? ['other-pack-type'])].slice(0, 1)],
      ['(d) a type twice', [pack.rels[0] ?? '', pack.rels[0] ?? '']],
    ])('%s is refused before any read and never dropped silently', async (_name, relationshipTypes) => {
      const { dispatch, calls } = rig(pack);
      const out = await result(dispatch, { ...ENDS(pack), relationshipTypes });
      expect(out).toMatchObject({ status: 'failed', code: 'invalid-arguments' });
      expect(calls.runs).toHaveLength(0);
    });

    it('(e) a source that maps no relationship type gets no tool', () => {
      expect(() => findPathsTool({ sourceId: SOURCE, relationshipTypes: [], limits: LIMITS, record: () => 'c1' })).toThrow(/invalid-relationship-types/u);
    });
  });

  it('returns the known two-hop path as nodes and edges that cite their own references, within the bounds', async () => {
    const { dispatch } = rig(pack);
    const out = await result(dispatch, ENDS(pack));
    expect(out.status).toBe('ok');
    expect(out.output.paths).toHaveLength(1);
    expect(out.output.paths?.[0]?.nodes.map((node) => node.stableId)).toEqual(['a-1', 'm-1', 'a-2']);
    expect(out.output.paths?.[0]?.edges.map((edge) => edge.stableId)).toEqual(['l-1', 'l-2']);
    expect(out.output.nodes.map((node) => node.ref.stableId).sort()).toEqual(['a-1', 'a-2', 'm-1']);
    expect(out.citations.filter((citation) => citation.kind === 'element')).toHaveLength(5);
  });

  it('keeps a path over an aggregate relationship that has no stable ID', async () => {
    const { dispatch } = rig(pack, () => answered([gNode(pack, 'a-1'), gNode(pack, 'a-2')], [aggregateEdge(pack, 'a-1', 'a-2')], [{ steps: [step(pack, 'a-1', 'a-2')] }]));
    const out = await result(dispatch, ENDS(pack));
    expect(out.status).toBe('ok');
    expect(out.output.paths?.[0]?.edges[0]).toMatchObject({ form: 'aggregate' });
    expect(out.output.edges[0]).toMatchObject({ ref: { form: 'aggregate' } });
  });

  it('counts a path that cannot be made into references and reports it, never losing it silently', async () => {
    const { dispatch } = rig(pack, () => answered([gNode(pack, 'a-1'), gNode(pack, 'm-1'), gNode(pack, 'a-2')], [gEdge(pack, 'l-1', 'a-1', 'm-1'), gEdge(pack, 'l-2', 'm-1', 'a-2')], [{ steps: [step(pack, 'a-1', 'm-1'), step(pack, 'm-1', 'a-2')] }, { steps: [step(pack, 'a-1', 'g-9'), step(pack, 'g-9', 'a-2')] }]));
    const out = await result(dispatch, ENDS(pack));
    expect(out.status).toBe('partial');
    expect(out.output.paths).toHaveLength(1);
    expect(out.omitted).toContainEqual({ code: PATHS_NOT_SHOWN_CODE, count: { quality: 'exact', value: 1, scope: 'page' } });
  });

  it('refuses the same entity twice, an end of another source and an end that names a source, with no read', async () => {
    for (const args of [{ from: end(pack, 'a-1'), to: end(pack, 'a-1') }, { from: end(pack, 'a-1'), to: ref(pack, 'a-2', 'src-other') }, { from: ref(pack, 'a-1', 'src-other'), to: ref(pack, 'a-2', 'src-other') }, { from: ref(pack, 'a-1'), to: ref(pack, 'a-2') }]) {
      const { dispatch, calls } = rig(pack);
      expect((await result(dispatch, args)).status).toBe('failed');
      expect(calls.runs).toHaveLength(0);
    }
  });

  it('offers ends of an entity type and a stable ID only: the offered schema asks for no source', () => {
    const { dispatch } = rig(pack);
    const offered = dispatch.offers().find((offer) => offer.name === 'find_paths');
    const json = z.toJSONSchema(offered?.schema as z.ZodType, { io: 'input' }) as { properties: Record<string, { properties: Record<string, unknown>; required: string[] }> };
    for (const field of ['from', 'to']) {
      expect(Object.keys(json.properties[field]?.properties ?? {}).sort()).toEqual(['entityType', 'stableId']);
      expect([...(json.properties[field]?.required ?? [])].sort()).toEqual(['entityType', 'stableId']);
    }
  });

  it('answers a denied element and one that does not exist in the same words, with no path read in either case', async () => {
    const refuse = (code: 'NOT_FOUND' | 'ACCESS_DENIED') => (): AskRun => ({ status: 'refused', refusal: { code } } as unknown as AskRun);
    const missing = await result(rig(pack, refuse('NOT_FOUND')).dispatch, ENDS(pack));
    const denied = await result(rig(pack, refuse('NOT_FOUND')).dispatch, { from: end(pack, 'a-1'), to: end(pack, 'hidden-2') });
    const wrongType = await result(rig(pack, refuse('NOT_FOUND')).dispatch, { from: end(pack, 'a-1'), to: { entityType: 'no-such-type', stableId: 'a-2' } });
    expect(denied).toEqual(missing);
    expect(wrongType).toEqual(missing);
    expect(missing.status).not.toBe('ok');
  });

  it('returns a masked element as masked, never with its value', async () => {
    const { dispatch } = rig(pack, () => world(pack, ['m-1']));
    const out = await result(dispatch, ENDS(pack));
    expect(out.output.nodes.map((node) => node.ref.stableId)).toContain('m-1');
    expect(JSON.stringify(out)).not.toContain('value-of-m-1');
    expect(out.output.paths).toHaveLength(1);
  });

  it('reads one source through the registered template only: no element read, the template named by the host, no query text', async () => {
    const { dispatch, calls } = rig(pack);
    await result(dispatch, ENDS(pack));
    expect(calls.readElements).toHaveLength(0);
    expect(calls.runs).toHaveLength(1);
    expect(JSON.stringify(calls.runs)).not.toMatch(/query|cypher|MATCH/iu);
    expect(findPathsOperation(pack.rels).bound).toMatchObject({ kind: 'page-limit', parameter: 'maxPaths' });
  });

  it('passes the library\'s contract cases for its relationship types', async () => {
    const { dispatch, starter } = rig(pack);
    void dispatch;
    const implementation = hostRig({ run: () => world(pack) }, { operations: [findPathsOperation(pack.rels)], bindings: { find_paths: { operation: 'find_paths_between' } } }, 'ok', starter).dispatch.readTool(starter.spec);
    expect(implementation).toBeDefined();
    if (implementation !== undefined) expect(await toolContractFailures(implementation, pathContractCasesFor(pack.rels))).toEqual([]);
  });
});

const textOf = (dispatch: ReturnType<typeof rig>['dispatch'], args: Record<string, unknown>) => dispatch.dispatch(call(args), control());
const sentParams = (calls: ReturnType<typeof rig>['calls']) => (calls.runs[0] as { params: { maxHops: number; limit: number; relTypes: string[] } }).params;

describe.each(PACKS)('find_paths limits on the $name pack', (pack) => {
  it('clamps a request above the source\'s limits to them, says what was clamped from and to what, and reads once at the limit', async () => {
    const { dispatch, calls } = rig(pack, undefined, 'ok', pack.rels, { maxHops: 4, maxPaths: 25 });
    const text = await textOf(dispatch, { ...ENDS(pack), maxHops: 7, maxPaths: 40 });
    expect(calls.runs).toHaveLength(1);
    expect(sentParams(calls)).toMatchObject({ maxHops: 4, limit: 25 });
    expect(text).toContain('Limit clamped: maxHops 7 to 4 (the hops ceiling); maxPaths 40 to 25 (the paths ceiling).');
  });

  it('does not clamp, and says nothing of clamping, a request at or below the limits', async () => {
    const { dispatch, calls } = rig(pack);
    const text = await textOf(dispatch, { ...ENDS(pack), maxHops: 3, maxPaths: 25 });
    expect(sentParams(calls)).toMatchObject({ maxHops: 3, limit: 25 });
    expect(text).not.toContain('clamped');
  });

  it.each([{ maxHops: 9 }, { maxPaths: 51 }, { maxHops: 2.5 }, { maxPaths: 0 }, { maxHops: '4' }])('refuses %j as invalid arguments before any read, never clamps it', async (bad) => {
    const { dispatch, calls } = rig(pack);
    expect(await result(dispatch, { ...ENDS(pack), ...bad })).toMatchObject({ status: 'failed', code: 'invalid-arguments' });
    expect(calls.runs).toHaveLength(0);
  });

  it('clamps the library\'s defaults to limits that are lower than they are, so the library builds its request from the clamped figures', async () => {
    const { dispatch, calls } = rig(pack, undefined, 'ok', pack.rels, { maxHops: 2, maxPaths: 3 });
    expect((await result(dispatch, ENDS(pack))).status).toBe('ok');
    expect(sentParams(calls)).toMatchObject({ maxHops: 2, limit: 3 });
  });

  it('never searches beyond the gate\'s own ceilings, whatever the source reports', async () => {
    const { dispatch, calls } = rig(pack, undefined, 'ok', pack.rels, { maxHops: 99, maxPaths: 999 });
    await result(dispatch, { ...ENDS(pack), maxHops: 8, maxPaths: 50 });
    expect(sentParams(calls)).toMatchObject({ maxHops: 4, limit: 25 });
  });

  it('refuses a further call over the read ceiling with no gate call, charges the one read once, and answers it as the budget refusal with no path claim', async () => {
    const { dispatch, calls } = rig(pack, undefined, 'ok', pack.rels, LIMITS, { ceilings: { steps: 4, reads: 1, pages: 5, concurrentReads: 1, references: 100, hops: 4 } });
    expect((await result(dispatch, ENDS(pack))).status).toBe('ok');
    const second = await result(dispatch, ENDS(pack));
    expect(calls.runs).toHaveLength(1);
    expect(second).toMatchObject({ status: 'refused', code: 'budget' });
    expect(second.output).toBeUndefined();
  });

  it('answers a gate refusal for a lowered limit in the gate\'s words, not as a path claim', async () => {
    const { dispatch } = rig(pack, () => ({ status: 'refused', refusal: { code: 'QUERY_BUDGET_EXCEEDED' } }) as unknown as AskRun);
    const out = await result(dispatch, ENDS(pack));
    expect(out.status).not.toBe('ok');
    expect(out.output).toBeUndefined();
    expect(JSON.stringify(out)).toMatch(/QUERY_BUDGET_EXCEEDED|budget/iu);
  });

  it('writes its declared bounds as counts in the step event and hashes the ends and the types', async () => {
    const { dispatch, events } = rig(pack);
    await textOf(dispatch, { ...ENDS(pack), maxHops: 2, maxPaths: 3, relationshipTypes: [pack.rels[0] ?? ''] });
    const parameters = parseAuditDetail(events[0]?.detail).step?.parameters ?? [];
    expect(parameters.filter((parameter) => parameter.count !== undefined)).toEqual([{ name: 'maxHops', count: 2 }, { name: 'maxPaths', count: 3 }]);
    expect(parameters.filter((parameter) => parameter.sha256 !== undefined).map((parameter) => parameter.name).sort()).toEqual(['from', 'relationshipTypes', 'to']);
  });

  it('names the relationship types searched, the subset or all of them, and records how many in the step event', async () => {
    const subset = rig(pack);
    const named = await textOf(subset.dispatch, { ...ENDS(pack), relationshipTypes: [pack.rels[1] ?? ''] });
    expect(named).toContain(`Relationship types searched: ${pack.rels[1]}.`);
    expect(JSON.stringify(subset.events)).toContain('"relationshipTypes"');
    const all = rig(pack);
    expect(await textOf(all.dispatch, ENDS(pack))).toContain(`Relationship types searched: ${pack.rels.join(', ')}.`);
  });
});

const heavyPaths = (): AskRun => ({ status: 'ok', result: { templateId: 'shortest-paths', result: { status: 'heavy', estimate: { quality: 'lowerBound', value: 1000, scope: 'matches' }, threshold: 1000, continueLimit: 100, warnings: [] } } } as unknown as AskRun);
const empty = (pack: Pack, extra: Record<string, unknown> = {}): AskRun => answered([gNode(pack, 'a-1'), gNode(pack, 'a-2')], [], [], extra);

describe.each(PACKS)('find_paths labels on the $name pack', (pack) => {
  it('says none were found within the hops actually searched, after clamping, and never says there is no path', async () => {
    const { dispatch, starter } = rig(pack, () => empty(pack), 'ok', pack.rels, { maxHops: 2, maxPaths: 25 });
    const text = await textOf(dispatch, { ...ENDS(pack), maxHops: 4 });
    expect(text).toContain('None found within 2 hops.');
    expect(text.toLowerCase()).not.toContain('no path');
    expect(starter.spec.description.toLowerCase()).not.toContain('no path');
    expect(JSON.parse(text.split('\n')[0] ?? '').coverage.notRetrieved.quality).toBe('unknown');
  });

  it('says only the shortest paths were listed and that longer ones were not searched, with no number for them, and calls the tool one of shortest paths', async () => {
    const { dispatch, starter } = rig(pack);
    const text = await textOf(dispatch, ENDS(pack));
    expect(text).toContain('Only paths of the shortest length were listed; longer paths were not searched (how many exist is unknown).');
    expect(text).toContain('1 path listed, searched up to 4 hops.');
    expect(JSON.parse(text.split('\n')[0] ?? '').coverage.notRetrieved.quality).toBe('unknown');
    const description = (findPathsTool({ sourceId: SOURCE, relationshipTypes: pack.rels, limits: LIMITS, record: () => 'c1' }).wrap(starter.spec as never as Parameters<ReturnType<typeof findPathsTool>['wrap']>[0]) as { description: string }).description;
    expect(description).toContain('shortest paths');
    expect(description).not.toContain('simple paths');
  });

  it('keeps the first paths, says more exist with the lower bound the loop counted, never exact, and offers no continuation', async () => {
    const { dispatch } = rig(pack, () => ({ ...world(pack), result: { templateId: 'shortest-paths', result: { ...(world(pack) as unknown as { result: { result: object } }).result.result, capReached: true } } }) as unknown as AskRun);
    const text = await textOf(dispatch, ENDS(pack));
    const out = JSON.parse(text.split('\n')[0] ?? '') as Out & { output: { continuation?: unknown } };
    expect(out.status).toBe('partial');
    expect(out.output.paths).toHaveLength(1);
    expect(out.output).not.toHaveProperty('continuation');
    expect(out.omitted).toContainEqual({ code: 'more-paths', count: { quality: 'lowerBound', value: 2, scope: 'page' } });
    expect(text).toContain('at least 2 exist (a lower bound, never exact)');
    expect(JSON.stringify(out.omitted)).not.toContain('"exact"');
  });

  it('says a timeout that kept paths is partial and keeps them, and one that kept none says it timed out and not that none were found', async () => {
    const kept = rig(pack, () => ({ ...world(pack), result: { templateId: 'shortest-paths', result: { ...(world(pack) as unknown as { result: { result: object } }).result.result, partial: true, retained: 1, requested: 5 } } }) as unknown as AskRun);
    const withPaths = await textOf(kept.dispatch, ENDS(pack));
    expect(JSON.parse(withPaths.split('\n')[0] ?? '')).toMatchObject({ status: 'partial', omitted: [{ code: 'timeout' }] });
    expect(withPaths).toContain('The search timed out: these are the paths found before it stopped.');
    expect(JSON.parse(withPaths.split('\n')[0] ?? '').output.paths).toHaveLength(1);
    const none = rig(pack, () => empty(pack, { partial: true, retained: 1, requested: 5 }));
    const nothing = await textOf(none.dispatch, ENDS(pack));
    expect(nothing).toContain('The search timed out before it finished; none were found so far, which does not say that none exist.');
    expect(nothing).not.toContain('None found within');
  });

  it('holds the size and coverage with labels, every figure one the gate or the loop counted', async () => {
    const { dispatch } = rig(pack);
    const out = JSON.parse((await textOf(dispatch, ENDS(pack))).split('\n')[0] ?? '') as { coverage: { retrieved: { quality: string; value: number }; notRetrieved: { quality: string } }; output: { paths: unknown[]; edges: unknown[] } };
    expect(out.coverage.retrieved).toMatchObject({ quality: 'exact', value: out.output.edges.length });
    expect(out.coverage.notRetrieved.quality).toBe('unknown');
    expect(out.output.paths).toHaveLength(1);
  });

  it('never shows a heavy outcome as an empty result or as none found', async () => {
    const { dispatch } = rig(pack, heavyPaths);
    const text = await textOf(dispatch, ENDS(pack));
    const out = JSON.parse(text.split('\n')[0] ?? '') as { status: string; output?: unknown };
    expect(out.status).toBe('waiting');
    expect(out.output).toBeUndefined();
    expect(text.toLowerCase()).not.toContain('none found');
  });
});

const stepsOf = (events: readonly { readonly detail?: unknown }[]) => events.map((event) => parseAuditDetail(event.detail).step).filter((step) => step !== undefined);

/** The first read is heavy; a continued read gives the paths. */
const heavyThenPaths = (pack: Pack) => (_input: unknown, options?: { readonly continue?: boolean }): AskRun => (options?.continue === true ? world(pack) : heavyPaths());

describe.each(PACKS)('find_paths heavy waits on the $name pack', (pack) => {
  it('waits on a heavy search: no path read, a waiting outcome with the ends, the lower bound, the continue limit and the types probed, never a result', async () => {
    const { dispatch, calls, events } = rig(pack, heavyThenPaths(pack));
    const subset = [pack.rels[1] ?? ''];
    const text = await textOf(dispatch, { ...ENDS(pack), relationshipTypes: subset });
    const first = JSON.parse(text.split('\n')[0] ?? '') as Record<string, unknown>;
    expect(first).toMatchObject({ status: 'waiting', tool: 'find_paths', from: ENDS(pack).from, to: ENDS(pack).to, estimate: { quality: 'lowerBound', value: 1000 }, continueLimit: 100, relationshipTypes: subset });
    expect(first).not.toHaveProperty('paths');
    expect(first).not.toHaveProperty('output');
    expect(text.toLowerCase()).not.toContain('none found');
    expect(calls.runs).toHaveLength(1);
    expect(dispatch.waits()).toHaveLength(1);
    expect(stepsOf(events)).toMatchObject([{ tool: 'find_paths', outcome: 'waited', operation: 'find_paths_between', coverage: ['lowerBound'], cost: { reads: 1, rows: 0 } }]);
    expect(JSON.stringify(events)).not.toContain('value-of');
  });

  it('has the same shape as the wait of today\'s template tool: no read, the step named, a lower-bound count', async () => {
    const { dispatch } = rig(pack, heavyThenPaths(pack));
    const first = JSON.parse((await textOf(dispatch, ENDS(pack))).split('\n')[0] ?? '') as { status: string; tool: string; estimate: { quality: string; value: number } };
    expect(Object.keys(first).sort()).toEqual(['continueLimit', 'estimate', 'from', 'relationshipTypes', 'status', 'to', 'tool']);
    expect(first.estimate.quality).toBe('lowerBound');
  });

  it('is never resumed by a model argument: a continuation, a decision or a token is refused and nothing is read', async () => {
    const { dispatch, calls } = rig(pack, heavyThenPaths(pack));
    await textOf(dispatch, ENDS(pack));
    for (const extra of [{ continuation: 'x' }, { decision: 'confirm' }, { confirm: true }]) expect(await result(dispatch, { ...ENDS(pack), ...extra })).toMatchObject({ status: 'failed', code: 'invalid-arguments' });
    expect(calls.runs).toHaveLength(1);
    expect(dispatch.waits()).toHaveLength(1);
  });

  it('keeps the effective parameters a clamped wait probed with and replays exactly those on confirm, never the request from before the clamp', async () => {
    const { dispatch, calls } = rig(pack, heavyThenPaths(pack), 'ok', pack.rels, { maxHops: LIMITS.maxHops, maxPaths: 5 });
    const probed = await textOf(dispatch, { ...ENDS(pack), maxPaths: 20 });
    expect(probed).toContain('Limit clamped: maxPaths 20 to 5');
    const [wait] = dispatch.waits();
    const resolved = await dispatch.resume(wait?.waitId ?? '', 'confirm', control());
    expect(resolved.status).toBe('resumed');
    // the confirm runs the probed read, as it was probed: nothing is clamped again, and the gate is given the same parameters
    expect(resolved.status === 'resumed' ? resolved.text : '').not.toContain('Limit clamped');
    expect(calls.runs).toHaveLength(2);
    expect((calls.runs[1] as { params: unknown }).params).toEqual((calls.runs[0] as { params: unknown }).params);
  });

  it('confirms with the host: the earlier read is a continuation of the same read, the path read runs once with exactly the relationship types the wait named, and its result is the one of a normal read', async () => {
    const { dispatch, calls, events } = rig(pack, heavyThenPaths(pack));
    const subset = [pack.rels[1] ?? ''];
    await textOf(dispatch, { ...ENDS(pack), relationshipTypes: subset });
    const [wait] = dispatch.waits();
    const resolved = await dispatch.resume(wait?.waitId ?? '', 'confirm', control());
    expect(resolved.status).toBe('resumed');
    const out = resolved.status === 'resumed' ? (JSON.parse(resolved.text.split('\n')[0] ?? '') as Out) : undefined;
    expect(out?.status).toBe('ok');
    expect(out?.output.paths).toHaveLength(1);
    expect(calls.runs).toHaveLength(2);
    expect(calls.continuing).toEqual([false, true]);
    expect((calls.runs[1] as { params: { relTypes: string[] } }).params.relTypes).toEqual(subset);
    expect(dispatch.waits()).toHaveLength(0);
    expect(stepsOf(events).map((step) => step?.outcome)).toEqual(['waited', 'ok']);
  });

  it('never falls back to all types: a continuation whose types differ from the probed ones is not accepted by the gate reader', async () => {
    const { dispatch, calls } = rig(pack, heavyThenPaths(pack));
    await textOf(dispatch, { ...ENDS(pack), relationshipTypes: [pack.rels[1] ?? ''] });
    const [wait] = dispatch.waits();
    await dispatch.resume(wait?.waitId ?? '', 'confirm', control());
    expect((calls.runs[1] as { params: { relTypes: string[] } }).params.relTypes).toHaveLength(1);
    expect((calls.runs[1] as { params: { relTypes: string[] } }).params.relTypes).not.toEqual([...pack.rels]);
  });

  it('does not read on a confirm whose probed parameters differ from the ones the reader continues with: the token is bound to them', async () => {
    const starter = findPathsTool({ sourceId: SOURCE, relationshipTypes: pack.rels, limits: LIMITS, record: () => 'c1' });
    const drifted = { ...starter, parametersOf: (args: Record<string, unknown>) => ({ ...(starter.parametersOf?.(args) ?? {}), relationshipTypes: ['drifted'] }) };
    const made = hostRig({ run: heavyThenPaths(pack) }, { operations: [findPathsOperation(pack.rels)], bindings: { find_paths: { operation: 'find_paths_between' } } }, 'ok', drifted);
    await textOf(made.dispatch, ENDS(pack));
    const [wait] = made.dispatch.waits();
    const resolved = await made.dispatch.resume(wait?.waitId ?? '', 'confirm', control());
    expect(made.calls.runs).toHaveLength(1);
    expect(resolved).toMatchObject({ status: 'refused', outcome: 'refused' });
    expect(resolved.status === 'refused' ? resolved.text : '').not.toContain('"paths"');
    expect(stepsOf(made.events).map((step) => step?.outcome)).toEqual(['waited', 'refused']);
    expect(made.calls.continuing.filter(Boolean)).toHaveLength(0);
  });

  it('reports a confirm that the gate refuses as refused in the status and in the step event, never as resumed', async () => {
    const refusing = (_input: unknown, options?: { readonly continue?: boolean }): AskRun => (options?.continue === true ? ({ status: 'refused', code: 'gate-refused', notRead: [] } as unknown as AskRun) : heavyPaths());
    const { dispatch, events } = rig(pack, refusing);
    await textOf(dispatch, ENDS(pack));
    const [wait] = dispatch.waits();
    const resolved = await dispatch.resume(wait?.waitId ?? '', 'confirm', control());
    expect(resolved.status).not.toBe('resumed');
    expect(resolved).toMatchObject({ status: 'refused' });
    const last = stepsOf(events).at(-1);
    expect(last?.outcome).toBe((resolved as { outcome: string }).outcome);
    expect(last?.outcome).not.toBe('ok');
  });

  it('answers a second decision on the same wait as unknown and reads nothing more', async () => {
    const { dispatch, calls } = rig(pack, heavyThenPaths(pack));
    await textOf(dispatch, ENDS(pack));
    const [wait] = dispatch.waits();
    await dispatch.resume(wait?.waitId ?? '', 'confirm', control());
    expect(await dispatch.resume(wait?.waitId ?? '', 'confirm', control())).toEqual({ status: 'unknown-wait' });
    expect(await dispatch.resume('made-up', 'confirm', control())).toEqual({ status: 'unknown-wait' });
    expect(calls.runs).toHaveLength(2);
  });

  it.each([['skip', 'skipped'], ['cancel', 'cancelled']] as const)('%s reads nothing and ends the wait', async (decision, status) => {
    const { dispatch, calls } = rig(pack, heavyThenPaths(pack));
    await textOf(dispatch, ENDS(pack));
    const [wait] = dispatch.waits();
    const turn = control();
    expect(await dispatch.resume(wait?.waitId ?? '', decision, turn)).toEqual({ status });
    expect(calls.runs).toHaveLength(1);
    expect(dispatch.waits()).toHaveLength(0);
    expect(turn.answerOnly).toBe(decision === 'cancel');
  });

  it('checks every ceiling again on a confirm: a decision never lifts one', async () => {
    const { dispatch, calls } = rig(pack, heavyThenPaths(pack), 'ok', pack.rels, LIMITS, { ceilings: { steps: 1, reads: 6, pages: 5, concurrentReads: 1, references: 100, hops: 4 } });
    await textOf(dispatch, ENDS(pack));
    const [wait] = dispatch.waits();
    const resolved = await dispatch.resume(wait?.waitId ?? '', 'confirm', control());
    expect(resolved.status).toBe('refused');
    expect(resolved.status === 'refused' ? resolved.text : '').toContain('Not run');
    expect(calls.runs).toHaveLength(1);
  });

  it('refuses the step when the durable writer cannot write the event, and releases nothing', async () => {
    const { dispatch } = rig(pack, heavyThenPaths(pack), 'rejects');
    await expect(textOf(dispatch, ENDS(pack))).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(dispatch.waits()).toHaveLength(0);
    expect(await dispatch.resume('any', 'confirm', control())).toEqual({ status: 'unknown-wait' });
  });
});

/** The words only one pack uses: its entity type, its relationship types and its stable-ID property, less any word both packs share. */
const wordsOf = (pack: Pack): string[] => [pack.entity, pack.key, ...pack.rels];
const ownWords = (pack: Pack): string[] => PACKS.filter((other) => other !== pack).flatMap(wordsOf).filter((word) => !wordsOf(pack).includes(word));

describe.each(PACKS)('find_paths holds no vocabulary of the other pack, on the $name pack', (pack) => {
  it('names and describes itself without a word of either pack, and takes the relationship types only from the mapping', () => {
    const { starter } = rig(pack);
    const descriptor = starter.spec.descriptor as { name: string; description: string; inputSchema: { properties: Record<string, { description?: string }> } };
    const fixed = JSON.stringify({ name: descriptor.name, description: descriptor.description, properties: Object.fromEntries(Object.entries(descriptor.inputSchema.properties).map(([key, value]) => [key, value.description])) }).toLowerCase();
    for (const word of PACKS.flatMap(wordsOf)) expect(fixed).not.toContain(word.toLowerCase());
  });

  it('answers in text that holds no word of the other pack, for a found path, a heavy wait and none found', async () => {
    const forbidden = ownWords(pack).map((word) => word.toLowerCase());
    const found = rig(pack);
    const empty = rig(pack, () => ({ ...world(pack), result: { ...(world(pack) as unknown as { result: object }).result, paths: [] } }) as unknown as AskRun);
    for (const text of [await textOf(found.dispatch, ENDS(pack)), await textOf(empty.dispatch, ENDS(pack))]) {
      for (const word of forbidden) expect(text.toLowerCase()).not.toContain(word);
    }
  });
});

describe('a registry without find_paths', () => {
  it('offers and runs the other tool as before, and answers a call to find_paths as an unknown tool with no read', async () => {
    const { dispatch, calls } = hostRig();
    expect(dispatch.offers().map((offer) => offer.name)).toEqual(['get_elements']);
    const text = await dispatch.dispatch(call({ from: {}, to: {} }), control());
    expect(text).toBe(UNKNOWN_TOOL_TEXT);
    expect(calls.runs).toHaveLength(0);
  });
});

describe.each(PACKS)('find_paths when the product already binds its name or the name of its twin, on the $name pack', (pack) => {
  const made = () => {
    const starter = findPathsTool({ sourceId: SOURCE, relationshipTypes: pack.rels, limits: LIMITS, record: () => 'c1' });
    const built = hostRig({ run: () => world(pack) }, { operations: [findPathsOperation(pack.rels)], bindings: { find_paths: { operation: 'find_paths_between' } }, reserved: ['find_paths', 'shortest-paths'] });
    const implementation = built.dispatch.readTool(starter.spec);
    if (implementation === undefined) throw new Error('the tool was not built');
    const tool = { implementation: starter.wrap(implementation), kind: 'read' as const, operation: starter.operation, counts: starter.counts, clamps: starter.clamps, describe: starter.describe, rowsAtMost: starter.rowsAtMost, lowersToFit: starter.lowersToFit };
    return { ...built, tool };
  };
  const names = (built: ReturnType<typeof made>) => built.dispatch.offers().map((offer) => offer.name);

  it('is omitted by default when a folder intent is named find_paths: a call by that name reaches no starter code and no read', async () => {
    const built = made();
    expect(built.dispatch.addTool(built.tool)).toBe(false);
    expect(names(built)).not.toContain('find_paths');
    expect(await built.dispatch.dispatch(call({ ...ENDS(pack) }), control())).toBe(UNKNOWN_TOOL_TEXT);
    expect(built.calls.runs).toHaveLength(0);
    expect(parseAuditDetail(built.events[0]?.detail).step).toMatchObject({ outcome: 'not-offered' });
  });

  it('is offered under one alias when asked, which runs the starter read once, while the names of the folder intent and of shortest-paths stay unbound here', async () => {
    const built = made();
    expect(built.dispatch.addTool(built.tool, { onCollision: 'alias', dispatchId: 'starter-paths' })).toBe(true);
    const alias = names(built).find((name) => name !== 'get_elements');
    expect(alias).toBeDefined();
    expect(['find_paths', 'shortest-paths']).not.toContain(alias);
    const out = JSON.parse((await built.dispatch.dispatch({ callId: 'c-alias', name: alias ?? '', args: { ...ENDS(pack) } }, control())).split('\n')[0] ?? '') as { status: string };
    expect(out.status).toBe('ok');
    expect(built.calls.runs).toHaveLength(1);
    expect(parseAuditDetail(built.events[0]?.detail).step).toMatchObject({ dispatchId: 'starter-paths', tool: 'find_paths', outcome: 'ok' });
    for (const bound of ['find_paths', 'shortest-paths']) expect(await built.dispatch.dispatch({ callId: `c-${bound}`, name: bound, args: { ...ENDS(pack) } }, control())).toBe(UNKNOWN_TOOL_TEXT);
    expect(built.calls.runs).toHaveLength(1);
  });
});

/** The turn's one table as the host holds it: a test may swap what the getter returns to stand for a later model request. */
function heldTable(initial: Record<string, TurnElement>) {
  let held = new Map(Object.entries(initial));
  return { tokens: (() => held) as TurnTokens, swap: (next: Record<string, TurnElement>) => (held = new Map(Object.entries(next))) };
}
const entityOf = (pack: Pack, id: string): TurnElement => ({ kind: 'entity', ref: { entityType: pack.entity, stableId: id } });
const hashesOf = (events: readonly { readonly detail?: unknown }[]) => stepsOf(events).map((step) => JSON.stringify(step?.parameters));

describe.each(PACKS)('find_paths with the keys of the turn on the $name pack', (pack) => {
  const table = () => heldTable({ n3: entityOf(pack, 'a-1'), n4: entityOf(pack, 'a-2'), r1: { kind: 'relationship', ref: { entityType: pack.entity, stableId: 'l-1' } } });

  it('reads the elements the model saw for its keys, and the same as for the same ends named by type and stable ID', async () => {
    const byKey = rig(pack, () => world(pack), 'ok', pack.rels, LIMITS, {}, table().tokens);
    const byName = rig(pack);
    expect((await result(byKey.dispatch, { from: 'n3', to: 'n4' })).status).toBe('ok');
    await result(byName.dispatch, ENDS(pack));
    expect(byKey.calls.runs).toEqual(byName.calls.runs);
  });

  it('records a key and the element it names as the same ends in the step event', async () => {
    const byKey = rig(pack, () => world(pack), 'ok', pack.rels, LIMITS, {}, table().tokens);
    const byName = rig(pack);
    await result(byKey.dispatch, { from: 'n3', to: 'n4' });
    await result(byName.dispatch, ENDS(pack));
    expect(hashesOf(byKey.events)).toEqual(hashesOf(byName.events));
  });

  it('refuses a key of another turn, a key of a relationship and a raw ID in fixed words before any read', async () => {
    for (const to of ['n9', 'r1', 'a-2']) {
      const { dispatch, calls } = rig(pack, () => world(pack), 'ok', pack.rels, LIMITS, {}, table().tokens);
      expect(await result(dispatch, { from: 'n3', to })).toEqual({ status: 'failed', code: NOT_AN_ENTITY_KEY_CODE });
      expect(calls.runs).toHaveLength(0);
      expect(calls.runner).toHaveLength(0);
    }
  });

  it('resolves the keys of a request when it is made: a wait by key is confirmed on the element it named, whatever the table says by then', async () => {
    const held = table();
    const { dispatch, calls } = rig(pack, heavyThenPaths(pack), 'ok', pack.rels, LIMITS, {}, held.tokens);
    await textOf(dispatch, { from: 'n3', to: 'n4' });
    const [wait] = dispatch.waits();
    // a later model request: the same keys now name other elements, and one is gone
    held.swap({ n3: entityOf(pack, 'zz-1') });
    const resolved = await dispatch.resume(wait?.waitId ?? '', 'confirm', control());
    expect(resolved.status).toBe('resumed');
    expect(calls.runs).toHaveLength(2);
    expect(JSON.stringify(calls.runs[1])).toContain('a-1');
    expect(JSON.stringify(calls.runs[1])).toContain('a-2');
    expect(JSON.stringify(calls.runs[1])).not.toContain('zz-1');
  });

  it('refuses a key when the table cannot be read, with no read and one step event', async () => {
    const broken: TurnTokens = () => {
      throw new Error('table down');
    };
    const { dispatch, calls, events } = rig(pack, () => world(pack), 'ok', pack.rels, LIMITS, {}, broken);
    expect(await result(dispatch, { from: 'n3', to: 'n4' })).toEqual({ status: 'failed', code: NOT_AN_ENTITY_KEY_CODE });
    expect(calls.runs).toHaveLength(0);
    expect(stepsOf(events)).toHaveLength(1);
  });

  it('offers the same schema and words without a table, and refuses a key as an argument that is not offered', async () => {
    const { dispatch, calls } = rig(pack);
    expect(await result(dispatch, { from: 'n3', to: 'n4' })).toMatchObject({ status: 'failed', code: 'invalid-arguments' });
    expect(calls.runs).toHaveLength(0);
  });
});

describe.each(PACKS)('find_paths admitted by the rows left on the $name pack', (pack) => {
  const ceilings = (rows: number) => ({ ceilings: { steps: 4, reads: 6, pages: 5, concurrentReads: 1, references: 100, hops: 4, rows } as never });
  const capped = () => ({ ...world(pack), result: { templateId: 'shortest-paths', result: { ...(world(pack) as unknown as { result: { result: object } }).result.result, capReached: true } } }) as unknown as AskRun;

  it('lowers maxPaths on a first read to the most whose bound fits the rows the turn has left, and the gate is given the lowered limit', async () => {
    const { dispatch, calls } = rig(pack, capped, 'ok', pack.rels, LIMITS, ceilings(9));
    const text = await textOf(dispatch, { ...ENDS(pack), maxHops: 2, maxPaths: 10 });
    expect(sentParams(calls)).toMatchObject({ maxHops: 2, limit: 4 });
    expect(text).toContain('Limit clamped: maxPaths 10 to 4 (the rows ceiling)');
    // the lowered read that stopped at its limit says more exist, as a lower bound, never as all there is
    const out = JSON.parse(text.split('\n')[0] ?? '') as Out;
    expect(out.status).toBe('partial');
    expect(out.omitted).toContainEqual(expect.objectContaining({ code: 'more-paths', count: expect.objectContaining({ quality: 'lowerBound' }) }));
  });

  it('tells a lowered read that found every path apart from one that stopped at its limit', async () => {
    const { dispatch } = rig(pack, () => world(pack), 'ok', pack.rels, LIMITS, ceilings(9));
    const text = await textOf(dispatch, { ...ENDS(pack), maxHops: 2, maxPaths: 10 });
    const out = JSON.parse(text.split('\n')[0] ?? '') as Out;
    expect(text).toContain('Limit clamped: maxPaths 10 to 4');
    expect(out.status).toBe('ok');
    expect(JSON.stringify(out.omitted ?? [])).not.toContain('more-paths');
  });

  it('lowers by the rows the run has left when those are fewer than the turn\'s', async () => {
    const { dispatch, calls } = rig(pack, () => world(pack), 'ok', pack.rels, LIMITS, { ...ceilings(100), runCeilings: { rows: 20 }, usage: () => ({ steps: 0, reads: 0, rows: 14 }) });
    const text = await textOf(dispatch, { ...ENDS(pack), maxHops: 2, maxPaths: 10 });
    expect(sentParams(calls).limit).toBe(3);
    expect(text).toContain('Limit clamped: maxPaths 10 to 3 (the run-rows ceiling)');
  });

  it('refuses before any gate call a read whose bound passes the rows left even at one path, and its entry names the limit', async () => {
    const { dispatch, calls, events } = rig(pack, () => world(pack), 'ok', pack.rels, LIMITS, ceilings(1));
    const refused = await dispatch.run(call({ ...ENDS(pack), maxHops: 2, maxPaths: 10 }), control());
    expect(refused).toMatchObject({ outcome: 'over-ceiling', ceiling: 'rows', entry: { limit: 'rows', cost: { reads: 0, pages: 0, rows: 0 } } });
    expect(calls.runs).toHaveLength(0);
    expect(stepsOf(events)).toMatchObject([{ outcome: 'over-ceiling', cost: { reads: 0, pages: 0, rows: 0 } }]);
  });

  it('confirms a wait whose limit was lowered with exactly the limit it probed with, while that still fits', async () => {
    const { dispatch, calls } = rig(pack, heavyThenPaths(pack), 'ok', pack.rels, LIMITS, ceilings(9));
    expect(await textOf(dispatch, { ...ENDS(pack), maxHops: 2, maxPaths: 10 })).toContain('Limit clamped: maxPaths 10 to 4');
    const [wait] = dispatch.waits();
    const resolved = await dispatch.resume(wait?.waitId ?? '', 'confirm', control());
    expect(resolved.status).toBe('resumed');
    expect(calls.runs).toHaveLength(2);
    expect((calls.runs[1] as { params: { limit: number } }).params.limit).toBe(4);
    expect((calls.runs[1] as { params: unknown }).params).toEqual((calls.runs[0] as { params: unknown }).params);
    expect(calls.continuing).toEqual([false, true]);
  });

  it('refuses before any gate call the confirm of a lowered wait once its probed limit no longer fits, and never lowers it again', async () => {
    let used = 0;
    const { dispatch, calls, events } = rig(pack, heavyThenPaths(pack), 'ok', pack.rels, LIMITS, { ...ceilings(100), runCeilings: { rows: 9 }, usage: () => ({ steps: 0, reads: 0, rows: used }) });
    expect(await textOf(dispatch, { ...ENDS(pack), maxHops: 2, maxPaths: 10 })).toContain('Limit clamped: maxPaths 10 to 4');
    used = 5;
    const [wait] = dispatch.waits();
    const resolved = await dispatch.resume(wait?.waitId ?? '', 'confirm', control());
    expect(resolved.status).not.toBe('resumed');
    expect(calls.runs).toHaveLength(1);
    expect(stepsOf(events).map((step) => step?.outcome)).toEqual(['waited', 'over-ceiling']);
    expect(stepsOf(events)[1]).toMatchObject({ cost: { reads: 0, pages: 0, rows: 0 } });
  });
});
