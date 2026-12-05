import { SearchConfigError } from '@neburyx-kit/agent-kit';
import { searchEntitiesContractCases, toolContractFailures } from '@neburyx-kit/agent-kit/testing';
import { parseAuditDetail, type AskNarrowedSearchInput, type AskResumeInput, type AskSearchableType, type GraphNode } from '@neburyx/contracts';
import { searchableTypesOf } from '@neburyx/ee-ai-runtime';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SEARCH_GATE_READS, SEARCH_VALUE_TOO_LONG_CODE, searchEntitiesTool, searchPaging, searchableOf } from './starter-search-entities.js';
import { createCoverageStore } from './starter-coverage.js';
import { SOURCE, hostRig, type RigScript } from './testing/host-rig.js';

const control = () => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });
const call = (args: Record<string, unknown>) => ({ callId: 'model-call-7', name: 'search_entities', args });
const stepOf = (event: { readonly detail?: unknown } | undefined) => parseAuditDetail(event?.detail).step;

interface Pack {
  readonly name: string;
  readonly types: readonly (AskSearchableType & { readonly pii: readonly string[] })[];
}

/** The searchable and personal-data properties of each entity type of a shipped pack, read from its mapping: no name of a pack is written here. */
function packOf(name: string): Pack {
  const mapping = readFileSync(new URL(`../../../domain-packs/${name}/neburyx.yaml`, import.meta.url), 'utf8');
  const entities = (mapping.split(/^ +relationships:$/mu)[0] ?? '').split(/^ +- type: /mu).slice(1);
  const types = entities.map((block) => {
    const entityType = /^(\S+)/u.exec(block)?.[1] ?? '';
    const list = (key: string) => (new RegExp(`^ +${key}: \\[(.*)\\]$`, 'mu').exec(block)?.[1] ?? '').split(',').map((item) => item.trim()).filter((item) => item !== '');
    const pii = [...(/^ +pii: \[(.*)\]$/mu.exec(block)?.[1] ?? '').matchAll(/property: (\w+)/gu)].map((match) => match[1] as string);
    return { entityType, exact: list('search'), related: list('reference'), pii };
  });
  if (types.every((type) => type.exact.length === 0)) throw new Error(`the ${name} pack marks nothing searchable`);
  return { name, types };
}

const PACKS = ['banking-fraud', 'insurance-claims'].map(packOf);

/** What the capability of the gate gives: the mapping's lists, the personal-data properties left out while the mask is on. */
const capability = (pack: Pack, mask: boolean): AskSearchableType[] => pack.types.map((type) => ({ entityType: type.entityType, exact: type.exact.filter((property) => !(mask && type.pii.includes(property))), related: type.related }));

const nodeOf = (pack: Pack, id: string, inspect = true): GraphNode => ({
  ref: { sourceId: SOURCE, entityType: pack.types[0]?.entityType ?? '', stableId: id },
  display: { title: id, type: pack.types[0]?.entityType ?? '' },
  properties: [{ key: 'label', dataClass: 'text', masked: false, value: `value-of-${id}` }],
  qualityFlags: [],
  provenanceRefs: [],
  authorization: { canInspect: inspect, canExport: inspect },
});

interface World {
  /** The ids that match, in the order the core pages them. */
  hits: readonly string[];
  /** The ids the caller may not inspect. */
  hidden?: readonly string[];
  pageSize: number;
}

/** A runner for the gate: a narrowed search and its resume over `world`, with cursors the core issued and refuses to take back when it did not. */
function runnerOf(pack: Pack, world: World, seen: { narrowed: AskNarrowedSearchInput[]; resumed: AskResumeInput[] }, mask = true): NonNullable<RigScript['runner']> {
  const cursors = new Map<string, number>();
  const page = (from: number) => {
    const ids = world.hits.slice(from, from + world.pageSize);
    const next = from + world.pageSize < world.hits.length ? `core-cursor-${from + world.pageSize}` : undefined;
    if (next !== undefined) cursors.set(next, from + world.pageSize);
    return { nodes: ids.map((id) => nodeOf(pack, id, !(world.hidden ?? []).includes(id))), next };
  };
  return (_scope, record) => ({
    searchableProperties: async () => ({ status: 'ok', types: capability(pack, mask) }),
    searchNarrowed: async (input) => {
      record('searchNarrowed');
      seen.narrowed.push(input);
      const { nodes, next } = page(0);
      return { status: 'ok', result: { narrowed: { group: 'exact', property: input.narrow.property, entityTypes: input.params.entityTypes }, result: { disabledTypes: [], exact: nodes, exactUnreferenced: undefined, exactNextCursor: next, failures: [], searchable: true } } } as never;
    },
    resume: async (input) => {
      seen.resumed.push(input);
      const from = input.templateId === 'search' ? cursors.get(input.resume.cursor) : undefined;
      if (from === undefined) return { status: 'refused', refusal: { code: 'CURSOR_INVALIDATED' } } as never;
      record('resume');
      const { nodes, next } = page(from);
      return { status: 'ok', result: { templateId: 'search-more', result: { group: 'exact', nodes, matches: [], count: { quality: 'exact', value: 0, scope: 'matches' }, nextCursor: next, dropped: {}, warnings: [] } } } as never;
    },
  });
}

async function rig(pack: Pack, world: World, over: { mask?: boolean; script?: RigScript; paging?: { pageSize: number; maxPages: number }; writer?: 'ok' | 'rejects' | 'none'; reads?: number } = {}) {
  const seen = { narrowed: [] as AskNarrowedSearchInput[], resumed: [] as AskResumeInput[] };
  const mask = over.mask ?? true;
  const script: RigScript = { runner: runnerOf(pack, world, seen, mask), ...over.script };
  const probe = hostRig(script);
  const types = await searchableTypesOf({ runner: (scope) => (probe.request.askRunner as NonNullable<typeof probe.request.askRunner>)(scope) }, { sourceId: SOURCE, mask });
  const coverage = createCoverageStore(() => ({ record: async () => undefined }));
  const paging = over.paging ?? { pageSize: Math.min(25, world.pageSize), maxPages: 1 };
  const tool = searchEntitiesTool({ types, record: coverage.record, ...paging });
  if (tool === undefined) throw new Error('the pack lists no searchable property');
  const made = hostRig(script, { operations: [tool.operation], bindings: { search_entities: { operation: 'search_entities' } }, ceilings: { steps: 4, reads: over.reads ?? 12, pages: 10, concurrentReads: 1, references: 100, hops: 4 } }, over.writer ?? 'ok', { spec: tool.spec, wrap: tool.wrap, counts: tool.counts, names: tool.names, reads: tool.reads, operation: 'search_entities' });
  return { ...made, tool, types, seen, coverage };
}

interface Out {
  readonly status: string;
  readonly code?: string;
  readonly output: { readonly nodes: readonly { readonly ref: { readonly stableId: string } }[]; readonly continuation?: string; readonly coverageKey?: string };
  readonly omitted?: readonly { readonly code: string }[];
  readonly coverage: { readonly retrieved: { readonly quality: string; readonly value?: number } };
}

const searched = async (made: Awaited<ReturnType<typeof rig>>, args: Record<string, unknown>) => {
  const text = await made.dispatch.dispatch(call(args), control());
  return JSON.parse(text.split('\n')[0] ?? '') as Out;
};
const ids = (count: number, prefix = 'm') => Array.from({ length: count }, (_unused, index) => `${prefix}-${index + 1}`);
const firstProperty = (pack: Pack) => pack.types.find((type) => type.exact.length > 0)?.exact[0] ?? '';

describe.each(PACKS)('search_entities on the $name pack', (pack) => {
  it('offers exactly the properties the mapping lists for the exact group, and refuses any other property with no read', async () => {
    const made = await rig(pack, { hits: ids(3), pageSize: 25 }, { mask: false });
    const listed = [...new Set(pack.types.flatMap((type) => type.exact))];
    expect(searchableOf(made.types).properties).toEqual(listed);
    const spec = made.tool.spec;
    expect(((spec.descriptor as { inputSchema: unknown }).inputSchema as { properties: { property: { enum: string[] } } }).properties.property.enum).toEqual(listed);
    const out = await searched(made, { property: 'notListed', value: 'x' });
    expect(out.status).toBe('failed');
    expect(out.code).toBe('invalid-arguments');
    expect(made.calls.runner).toEqual([]);
  });

  it('leaves a personal-data property out of the list while the mask is on, and offers it with the mask off', async () => {
    const pii = pack.types.flatMap((type) => type.pii.filter((property) => type.exact.includes(property)));
    expect(pii.length).toBeGreaterThan(0);
    const masked = await rig(pack, { hits: [], pageSize: 25 }, { mask: true });
    const open = await rig(pack, { hits: [], pageSize: 25 }, { mask: false });
    for (const property of pii) {
      expect(searchableOf(masked.types).properties).not.toContain(property);
      expect(searchableOf(open.types).properties).toContain(property);
    }
    const refusal = await searched(masked, { property: pii[0], value: 'x' });
    expect(refusal.code).toBe('invalid-arguments');
    expect(masked.calls?.runner).toEqual([]);
  });

  it('builds no tool when the source has no searchable property', async () => {
    expect(searchEntitiesTool({ types: capability({ ...pack, types: pack.types.map((type) => ({ ...type, exact: [] })) }, false), record: () => 'c1', pageSize: 25, maxPages: 1 })).toBeUndefined();
    expect(searchEntitiesTool({ types: [], record: () => 'c1', pageSize: 25, maxPages: 1 })).toBeUndefined();
  });

  it('runs a value of 200 code points as a plain parameter narrowed to the exact group of the property, and one source', async () => {
    const made = await rig(pack, { hits: ids(2), pageSize: 25 }, { mask: false });
    const property = firstProperty(pack);
    const value = `x' OR 1=1 //${'y'.repeat(188)}`;
    expect([...value]).toHaveLength(200);
    const out = await searched(made, { property, value });
    expect(out.status).toBe('ok');
    expect(made.seen.narrowed).toHaveLength(1);
    expect(made.seen.narrowed[0]).toMatchObject({ params: { text: value }, narrow: { group: 'exact', property } });
    expect(made.seen.narrowed[0]?.params.entityTypes.length).toBeGreaterThan(0);
    expect(JSON.stringify(made.seen.narrowed[0])).not.toMatch(/MATCH|cypher|query/iu);
  });

  it('refuses a value of 201 to 256 code points before any read, with a code that names the gate bound, and a longer one as invalid', async () => {
    const made = await rig(pack, { hits: ids(2), pageSize: 25 }, { mask: false });
    const property = firstProperty(pack);
    for (const length of [201, 256]) {
      const out = await searched(made, { property, value: 'y'.repeat(length) });
      expect(out).toMatchObject({ status: 'refused', code: SEARCH_VALUE_TOO_LONG_CODE });
    }
    expect(SEARCH_VALUE_TOO_LONG_CODE).toBe('value-over-200');
    expect((await searched(made, { property, value: 'y'.repeat(257) })).code).toBe('invalid-arguments');
    expect(made.calls.runner).toEqual([]);
    expect(made.seen.narrowed).toEqual([]);
  });

  it('is built at the page rule and fails to build when the pages do not fit', async () => {
    expect(searchPaging(10, 20)).toEqual({ pageSize: 10, maxPages: 2 });
    expect(searchPaging(25, 20)).toEqual({ pageSize: 25, maxPages: 1 });
    expect(searchPaging(100, 20)).toEqual({ pageSize: 25, maxPages: 1 });
    expect(searchPaging(10, 1)).toEqual({ pageSize: 10, maxPages: 1 });
    const types = capability(pack, false);
    expect(() => searchEntitiesTool({ types, record: () => 'c1', pageSize: 10, maxPages: 3 })).toThrow(SearchConfigError);
    expect(() => searchEntitiesTool({ types, record: () => 'c1', pageSize: 25, maxPages: 2 })).toThrow(SearchConfigError);
  });

  it('returns a partial result with more-available and the core cursor, and the next batch loses and repeats nothing', async () => {
    const all = ids(60);
    const made = await rig(pack, { hits: all, pageSize: 25 }, { mask: false, reads: SEARCH_GATE_READS * 3 });
    const property = firstProperty(pack);
    const first = await searched(made, { property, value: 'v' });
    expect(first.status).toBe('partial');
    expect(first.omitted).toEqual([{ code: 'more-available' }]);
    expect(first.output.nodes).toHaveLength(25);
    expect(first.output.continuation).toBe('core-cursor-25');
    const second = await searched(made, { property, value: 'v', continuation: first.output.continuation });
    expect(made.seen.resumed[0]).toMatchObject({ templateId: 'search', resume: { group: 'exact', cursor: 'core-cursor-25' }, narrow: { group: 'exact', property }, params: { text: 'v' } });
    const third = await searched(made, { property, value: 'v', continuation: second.output.continuation });
    expect(third.status).toBe('ok');
    expect(third.output.continuation).toBeUndefined();
    const seenIds = [first, second, third].flatMap((out) => out.output.nodes.map((node) => node.ref.stableId));
    expect(seenIds).toEqual(all);
  });

  it('refuses a forged cursor with no read, and the answer is a refusal', async () => {
    const made = await rig(pack, { hits: ids(60), pageSize: 25 }, { mask: false });
    const out = await searched(made, { property: firstProperty(pack), value: 'v', continuation: 'forged' });
    expect(out.status).toBe('refused');
    expect(made.calls.runner).toEqual([]);
  });

  it('reads one page per call whatever the page limit allows, and stops with the cursor, never reading on past the reads the call was charged', async () => {
    const made = await rig(pack, { hits: ids(60), pageSize: 10 }, { mask: false, paging: searchPaging(10, 20) });
    const out = await searched(made, { property: firstProperty(pack), value: 'v' });
    expect(out.output.nodes).toHaveLength(10);
    expect(out.status).toBe('partial');
    expect(out.output.continuation).toBe('core-cursor-10');
    expect(made.calls.runner).toEqual(['searchNarrowed']);
  });

  it('leaves out a node the caller may not inspect as if the source had not matched it: a page of hidden nodes is the page of no match, and nothing of them is counted or named', async () => {
    const mixed = await searched(await rig(pack, { hits: ['h-1', 'm-1'], hidden: ['h-1'], pageSize: 25 }, { mask: false }), { property: firstProperty(pack), value: 'v' });
    expect(mixed.output.nodes.map((node) => node.ref.stableId)).toEqual(['m-1']);
    expect(JSON.stringify(mixed)).not.toContain('h-1');
    const hiddenOnly = await searched(await rig(pack, { hits: ['h-1', 'h-2'], hidden: ['h-1', 'h-2'], pageSize: 25 }, { mask: false }), { property: firstProperty(pack), value: 'v' });
    const none = await searched(await rig(pack, { hits: [], pageSize: 25 }, { mask: false }), { property: firstProperty(pack), value: 'v' });
    expect(hiddenOnly).toEqual(none);
  });

  it('answers a search with no match as an empty page with its coverage record', async () => {
    const none = await rig(pack, { hits: [], pageSize: 25 }, { mask: false });
    const b = await searched(none, { property: firstProperty(pack), value: 'v' });
    expect(b.output.nodes).toEqual([]);
    expect(b.output.coverageKey).toBe('c1');
    expect(b.coverage.retrieved).toEqual({ quality: 'exact', value: 0, scope: 'page' });
  });

  it('fails closed when the gate answers more than 25 nodes', async () => {
    const made = await rig(pack, { hits: ids(30), pageSize: 30 }, { mask: false, paging: { pageSize: 25, maxPages: 1 } });
    const out = await searched(made, { property: firstProperty(pack), value: 'v' });
    expect(out).toMatchObject({ status: 'failed', code: 'over-cap' });
  });

  it('refuses an investigation the caller may not read and a source that does not exist the same way, with no read', async () => {
    const notFound = () => Promise.reject(Object.assign(new Error('x'), { code: 'NOT_FOUND' }));
    const investigation = await rig(pack, { hits: ids(2), pageSize: 25 }, { mask: false, script: { investigationReadable: notFound } });
    const source = await rig(pack, { hits: ids(2), pageSize: 25 }, { mask: false, script: { sourceReadable: notFound } });
    const a = await searched(investigation, { property: firstProperty(pack), value: 'v' });
    const b = await searched(source, { property: firstProperty(pack), value: 'v' });
    expect(a).toEqual(b);
    expect(a.status).toBe('refused');
    expect(investigation.calls?.runner).toEqual([]);
    expect(source.calls?.runner).toEqual([]);
  });

  it('records the length of the value and hashed arguments in the step event, never the value, and spends the declared reads', async () => {
    const made = await rig(pack, { hits: ids(2), pageSize: 25 }, { mask: false });
    const value = 'secret-value-123';
    await searched(made, { property: firstProperty(pack), value });
    const step = stepOf(made.events[0]);
    expect(step).toMatchObject({ tool: 'search_entities', operation: 'search_entities', kind: 'read', outcome: 'ok' });
    expect(step?.parameters).toContainEqual({ name: 'valueLength', count: value.length });
    expect(step?.parameters).toContainEqual({ name: 'searchProperty', names: [firstProperty(pack)] });
    expect(JSON.stringify(made.events)).not.toContain(value);
    expect(JSON.stringify(made.events)).not.toContain('value-of-m-1');
    expect(step?.cost).toMatchObject({ reads: SEARCH_GATE_READS });
    expect(made.calls.runner.length).toBeLessThanOrEqual(SEARCH_GATE_READS);
  });

  it('refuses a call its budget cannot pay in full, with no gate call', async () => {
    const made = await rig(pack, { hits: ids(2), pageSize: 25 }, { mask: false, reads: SEARCH_GATE_READS + 2 });
    expect((await searched(made, { property: firstProperty(pack), value: 'v' })).status).toBe('ok');
    const refused = await searched(made, { property: firstProperty(pack), value: 'v' });
    expect(refused).toMatchObject({ status: 'refused', code: 'budget' });
    expect(made.calls.runner).toEqual(['searchNarrowed']);
  });

  it('gives no answer when the audit cannot be written', async () => {
    const made = await rig(pack, { hits: ids(2), pageSize: 25 }, { mask: false, writer: 'none' });
    await expect(made.dispatch.dispatch(call({ property: firstProperty(pack), value: 'v' }), control())).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  });

  it('passes the library contract cases through the host dispatch reader', async () => {
    const made = await rig(pack, { hits: ids(2), pageSize: 25 }, { mask: false });
    const implementation = made.dispatch.readTool(made.tool.spec);
    expect(implementation).toBeDefined();
    if (implementation !== undefined) expect(await toolContractFailures(implementation, searchEntitiesContractCases(searchableOf(made.types).properties))).toEqual([]);
  });
});

describe('the audit names of the search tool', () => {
  it('keeps two property names that share their first 200 characters apart, each within the label length', async () => {
    const shared = 'p'.repeat(210);
    const pack: Pack = { name: 'long', types: [{ entityType: 'thing', exact: [`${shared}a`, `${shared}b`, '_h.short'], related: [], pii: [] }] };
    const made = await rig(pack, { hits: ['m-1'], pageSize: 25 }, { mask: false, reads: SEARCH_GATE_READS * 4 });
    await searched(made, { property: `${shared}a`, value: 'v' });
    await searched(made, { property: `${shared}b`, value: 'v' });
    await searched(made, { property: '_h.short', value: 'v' });
    const names = made.events.map((event) => stepOf(event)?.parameters?.find((parameter) => parameter.name === 'searchProperty')?.names?.[0]);
    expect(names[0]).toBeDefined();
    expect(new Set(names).size).toBe(3);
    expect(names[0]?.startsWith('_h.')).toBe(true);
    expect(names[2]?.startsWith('_h.')).toBe(false);
    for (const name of names) expect((name ?? '').length).toBeLessThanOrEqual(200);
  });
});

describe('the starter search file', () => {
  it('reaches no reader of its own: reads run only through the host dispatch', () => {
    const text = readFileSync(new URL('starter-search-entities.ts', import.meta.url), 'utf8');
    for (const word of ['createGateReader', 'createReadDispatch', 'readElements', 'readSourceElements', 'runner(', 'fetch(', 'searchNarrowed(', 'resume(']) expect(text).not.toContain(word);
  });
});
