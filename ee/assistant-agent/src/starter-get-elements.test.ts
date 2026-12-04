import { getElementsContractCases, toolContractFailures } from '@neburyx-kit/agent-kit/testing';
import { parseAuditDetail, type ElementRefs, type GraphEdge, type GraphNode, type SummaryReading } from '@neburyx/contracts';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createEvidenceStore, getElementsOperation, getElementsTool } from './starter-get-elements.js';
import { INVESTIGATION, SOURCE, hostRig, reading } from './testing/host-rig.js';

const control = () => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });
const call = (args: Record<string, unknown>) => ({ callId: 'model-call-7', name: 'get_elements', args });
const stepOf = (event: { readonly detail?: unknown } | undefined) => parseAuditDetail(event?.detail).step;

interface Pack {
  readonly name: string;
  readonly entity: string;
  readonly rel: string;
  readonly key: string;
}

/** A pack's first relationship, the entity type it starts from and that type's stable-ID property, read from the shipped mapping: no name of a pack is written here. */
function packOf(name: string): Pack {
  const mapping = readFileSync(new URL(`../../../domain-packs/${name}/neburyx.yaml`, import.meta.url), 'utf8');
  const [entities = '', relationships = ''] = mapping.split(/^ +relationships:$/mu);
  const link = /- type: (\S+)\n +from: (\S+)/mu.exec(relationships);
  const entity = link?.[2];
  const key = entity === undefined ? undefined : new RegExp(`- type: ${entity}\\n(?:.*\\n)*?\\s+stable_id: (\\S+)`, 'mu').exec(entities)?.[1];
  if (link?.[1] === undefined || entity === undefined || key === undefined) throw new Error(`the ${name} pack has no relationship to read names from`);
  return { name, entity, rel: link[1], key };
}

const PACKS = ['banking-fraud', 'insurance-claims'].map(packOf);

const ref = (pack: Pack, id: string, sourceId = SOURCE) => ({ sourceId, entityType: pack.entity, stableId: id });
const graphNode = (pack: Pack, id: string, masked = false): GraphNode => ({
  ref: ref(pack, id),
  display: { title: id, type: pack.entity },
  properties: [{ key: pack.key, dataClass: 'text', masked, ...(masked ? { maskedBy: 'request' as const } : { value: `value-of-${id}` }) }],
  qualityFlags: [],
  provenanceRefs: [],
  authorization: { canInspect: true, canExport: true },
});
const LINKS: Record<string, readonly [string, string]> = { 'r-1': ['a-1', 'a-2'], 'l-1': ['a-1', 'm-1'], 'l-2': ['m-1', 'a-2'], 'gone-l': ['m-1', 'a-2'] };
/** A stored reference names its type and the entity types of its ends; the ends themselves are what the gate returns. */
const storedRef = (pack: Pack, id: string, _from: string, _to: string, sourceId = SOURCE) => ({ sourceId, type: pack.rel, from: pack.entity, to: pack.entity, stableId: id });
const graphEdge = (pack: Pack, id: string): GraphEdge => ({
  ref: storedRef(pack, id, '', ''),
  from: ref(pack, (LINKS[id] ?? ['a-1', 'a-2'])[0]),
  to: ref(pack, (LINKS[id] ?? ['a-1', 'a-2'])[1]),
  type: pack.rel,
  direction: 'from-to',
  semantics: 'stored',
  properties: [],
  evidenceRefs: [],
  qualityFlags: [],
});

/** What the gate holds: ids starting with `gone` do not exist and ids starting with `hidden` are left out, and the figures are the ones the gate's reader gives (every requested element not returned is `unresolved`, and `omitted` is set for what the caller may not export). */
const world = (pack: Pack, masked: readonly string[] = []) => (refs: ElementRefs): SummaryReading => {
  const present = (id: string) => !id.startsWith('gone') && !id.startsWith('hidden');
  const nodes = refs.entities.filter((entity) => present(entity.stableId));
  const edges = refs.edges.filter((edge) => present(edge.stableId));
  const hidden = [...refs.entities, ...refs.edges].some((entry) => entry.stableId.startsWith('hidden'));
  return reading(
    nodes.map((entity) => graphNode(pack, entity.stableId, masked.includes(entity.stableId))),
    { edges: edges.map((edge) => graphEdge(pack, edge.stableId)), unresolved: refs.entities.length - nodes.length + refs.edges.length - edges.length, omitted: hidden },
  );
};

function rig(pack: Pack, script: Parameters<typeof hostRig>[0] = {}, writer: 'ok' | 'rejects' | 'none' = 'ok', bypassSourceCheck = false) {
  const store = createEvidenceStore(() => (writer === 'none' ? undefined : { record: async () => undefined }));
  const starter = getElementsTool({ sourceId: SOURCE, record: store.record });
  const made = hostRig({ reading: world(pack), ...script }, { operations: [getElementsOperation()] }, writer, bypassSourceCheck ? { spec: starter.spec, counts: starter.counts } : starter);
  return { ...made, store, starter };
}

interface Out {
  readonly status: string;
  readonly code?: string;
  readonly output: { readonly nodes: readonly { readonly ref: { readonly stableId: string }; readonly values: readonly unknown[] }[]; readonly edges: readonly Record<string, unknown>[] };
  readonly omitted?: readonly unknown[];
  readonly citations: readonly { readonly kind: string }[];
  readonly coverage: { readonly retrieved: unknown; readonly notRetrieved: unknown };
}

const result = async (dispatch: ReturnType<typeof rig>['dispatch'], args: Record<string, unknown>) => JSON.parse(await dispatch.dispatch(call(args), control())) as Out;

describe.each(PACKS)('get_elements on the $name pack', (pack) => {
  it('reads the references through readElements with the scope the host bound and returns what the gate gave', async () => {
    const { dispatch, calls } = rig(pack);
    const out = await result(dispatch, { entities: [ref(pack, 'a-1'), ref(pack, 'a-2')], relationships: [{ form: 'stored', ...storedRef(pack, 'r-1', 'a-1', 'a-2') }] });
    expect(out.status).toBe('ok');
    expect(out.output.nodes.map((node: { ref: { stableId: string } }) => node.ref.stableId)).toEqual(['a-1', 'a-2']);
    expect(out.output.nodes[0].values).toEqual([{ key: pack.key, state: 'present', dataClass: 'text', text: 'value-of-a-1' }]);
    expect(out.output.edges).toHaveLength(1);
    expect(out.output.edges[0].ref).toMatchObject({ form: 'stored', stableId: 'r-1', type: pack.rel });
    expect(calls.readElements).toHaveLength(1);
    expect(calls.readElements[0]?.scope).toMatchObject({ investigationId: INVESTIGATION, sourceId: SOURCE, mask: true });
  });

  it('keeps an aggregate as an aggregate with its member count', async () => {
    const aggregate: GraphEdge = { ...graphEdge(pack, 'x'), ref: { sourceId: SOURCE, aggregate: { type: pack.rel, from: ref(pack, 'a-1'), to: ref(pack, 'a-2') } }, memberCount: { quality: 'exact', value: 7, scope: 'members' } };
    const { dispatch } = rig(pack, { reading: () => reading([], { edges: [aggregate] }) });
    const out = await result(dispatch, { entities: [], relationships: [{ form: 'aggregate', sourceId: SOURCE, type: pack.rel, from: ref(pack, 'a-1'), to: ref(pack, 'a-2') }] });
    expect(out.output.edges[0]).toMatchObject({ ref: { form: 'aggregate' }, memberCount: { quality: 'exact', value: 7, scope: 'members' }, memberData: 'none' });
  });

  it('omits an element that does not exist and one the caller may not read the same way, with one merged count and no separate figures', async () => {
    const gone = rig(pack);
    const hidden = rig(pack);
    const a = await result(gone.dispatch, { entities: [ref(pack, 'a-1'), ref(pack, 'gone-1')], relationships: [] });
    const b = await result(hidden.dispatch, { entities: [ref(pack, 'a-1'), ref(pack, 'hidden-1')], relationships: [] });
    expect(a.status).toBe('partial');
    expect(a.omitted).toEqual([{ code: 'not-available', count: { quality: 'exact', value: 1, scope: 'input' } }]);
    expect(b.omitted).toEqual(a.omitted);
    expect(a.output.nodes).toHaveLength(1);
    const text = JSON.stringify(a);
    expect(text).not.toContain('unresolved');
    expect(text).not.toContain('"omitted","');
    const edgeGone = await result(rig(pack).dispatch, { entities: [], relationships: [{ form: 'stored', ...storedRef(pack, 'gone-r', 'a-1', 'a-2') }] });
    expect(edgeGone.omitted).toEqual(a.omitted);
  });

  it('tells an unknown, an outside and a hidden reference apart in no order and no number: a probe of many mixed references gives one figure', async () => {
    const kinds = ['gone', 'hidden', 'gone-outside'];
    const mixed = Array.from({ length: 25 }, (_unused, index) => ref(pack, index % 5 === 0 ? `a-${index}` : `${kinds[index % 3]}-${index}`));
    const forward = await result(rig(pack).dispatch, { entities: mixed, relationships: [] });
    const reversed = await result(rig(pack).dispatch, { entities: [...mixed].reverse(), relationships: [] });
    const missing = mixed.filter((entity) => !entity.stableId.startsWith('a-')).length;
    expect(forward.omitted).toEqual([{ code: 'not-available', count: { quality: 'exact', value: missing, scope: 'input' } }]);
    expect(reversed.omitted).toEqual(forward.omitted);
    expect(reversed.coverage).toEqual(forward.coverage);
    expect(forward.output.nodes).toHaveLength(25 - missing);
  });

  it('returns a masked element with its values marked masked and never with the values', async () => {
    const { dispatch } = rig(pack, { reading: world(pack, ['a-1']) });
    const out = await result(dispatch, { entities: [ref(pack, 'a-1')], relationships: [] });
    expect(out.output.nodes[0].values).toEqual([{ key: pack.key, state: 'masked' }]);
    expect(JSON.stringify(out)).not.toContain('value-of-a-1');
  });

  it('does not read a reference of another source, counts it apart with its reason and reads the others', async () => {
    const { dispatch, calls } = rig(pack);
    const out = await result(dispatch, {
      entities: [ref(pack, 'a-1'), ref(pack, 'o-1', 'src-other')],
      relationships: [
        { form: 'stored', ...storedRef(pack, 'r-1', 'a-1', 'a-2', 'src-other') },
        { form: 'aggregate', sourceId: SOURCE, type: pack.rel, from: ref(pack, 'a-1', 'src-other'), to: ref(pack, 'a-2') },
        { form: 'via', sourceId: SOURCE, intermediary: ref(pack, 'm-1'), firstLeg: { form: 'stored', ...storedRef(pack, 'l-1', 'a-1', 'm-1') }, secondLeg: { form: 'stored', ...storedRef(pack, 'l-2', 'm-1', 'a-2', 'src-other') } },
      ],
    });
    expect(out.omitted).toEqual([{ code: 'other-source', count: { quality: 'exact', value: 4, scope: 'input' } }]);
    expect(out.output.nodes.map((node: { ref: { stableId: string } }) => node.ref.stableId)).toEqual(['a-1']);
    expect(calls.readElements[0]?.refs).toEqual({ entities: [ref(pack, 'a-1')], edges: [], aggregates: [], derived: [] });
  });

  it('never reaches a read with a reference of another source: the wrapper strips it, and the reader still refuses it when the wrapper is bypassed', async () => {
    const wrapped = rig(pack);
    await result(wrapped.dispatch, { entities: [ref(pack, 'a-1'), ref(pack, 'o-1', 'src-other')], relationships: [] });
    expect(JSON.stringify(wrapped.calls.readElements)).not.toContain('src-other');
    const bypassed = rig(pack, {}, 'ok', true);
    const out = await result(bypassed.dispatch, { entities: [ref(pack, 'a-1'), ref(pack, 'o-1', 'src-other')], relationships: [] });
    expect(out).toEqual({ status: 'refused', code: 'scope-override' });
    expect(bypassed.calls.readElements).toHaveLength(0);
  });

  it('refuses a call whose references are all of another source, with no read and no check of the source', async () => {
    const { dispatch, calls } = rig(pack);
    const out = await result(dispatch, { entities: [ref(pack, 'o-1', 'src-other')], relationships: [] });
    expect(out).toEqual({ status: 'refused', code: 'other-source' });
    expect(calls.readElements).toHaveLength(0);
    expect(calls.checks).toEqual([]);
  });

  it.each([
    ['a repeated leg', (leg: Record<string, unknown>) => ({ firstLeg: leg, secondLeg: leg })],
    ['legs that do not meet the intermediary', (leg: Record<string, unknown>) => ({ firstLeg: { ...leg, to: 'Elsewhere' }, secondLeg: leg })],
  ])('refuses a link through an intermediary with %s before any read', async (_name, legs) => {
    const leg = { form: 'stored', ...storedRef(pack, 'l-1', 'a-1', 'm-1') };
    const { dispatch, calls, events } = rig(pack);
    const out = await result(dispatch, { entities: [], relationships: [{ form: 'via', sourceId: SOURCE, intermediary: ref(pack, 'm-1'), ...legs(leg) }] });
    expect(out).toEqual({ status: 'failed', code: 'invalid-arguments' });
    expect(stepOf(events[0])).toMatchObject({ outcome: 'failed' });
    expect(calls.readElements).toHaveLength(0);
    expect(calls.checks).toEqual([]);
  });

  it('keeps the version of a derived reference: a version the gate did not return is not available', async () => {
    const derivedEdge = (version: number): GraphEdge => ({ ...graphEdge(pack, 'x'), ref: { sourceId: SOURCE, derived: { ruleId: 'rule-1', from: ref(pack, 'a-1'), to: ref(pack, 'a-2') } }, semantics: 'derived', derivation: { ruleId: 'rule-1', ruleVersion: version, supportingEdgeRefs: [] } });
    const asked = { form: 'derived', sourceId: SOURCE, ruleId: 'rule-1', ruleVersion: 2, from: ref(pack, 'a-1'), to: ref(pack, 'a-2') };
    const same = await result(rig(pack, { reading: () => reading([], { edges: [derivedEdge(2)] }) }).dispatch, { entities: [], relationships: [asked] });
    expect(same.output.edges[0]).toMatchObject({ ref: { form: 'derived', ruleVersion: 2 } });
    const other = await result(rig(pack, { reading: () => reading([], { edges: [derivedEdge(3)] }) }).dispatch, { entities: [], relationships: [asked] });
    expect(other.output.edges).toEqual([]);
    expect(other.omitted).toEqual([{ code: 'not-available', count: { quality: 'exact', value: 1, scope: 'input' } }]);
  });

  it('returns a link through an intermediary only when the intermediary and both legs are read', async () => {
    const via = { form: 'via', sourceId: SOURCE, intermediary: ref(pack, 'm-1'), firstLeg: { form: 'stored', ...storedRef(pack, 'l-1', 'a-1', 'm-1') }, secondLeg: { form: 'stored', ...storedRef(pack, 'l-2', 'm-1', 'a-2') } };
    const wholeRig = rig(pack);
    const whole = await result(wholeRig.dispatch, { entities: [], relationships: [via] });
    expect(whole.status).toBe('ok');
    expect(whole.output.edges).toHaveLength(1);
    expect(whole.output.edges[0]).toMatchObject({ ref: { form: 'via' }, from: ref(pack, 'a-1'), to: ref(pack, 'a-2') });
    expect(whole.output.nodes).toEqual([]);
    expect(wholeRig.calls.readElements[0]?.refs).toMatchObject({ entities: [ref(pack, 'm-1')], edges: [{ stableId: 'l-1' }, { stableId: 'l-2' }] });
    const noMiddle = await result(rig(pack).dispatch, { entities: [], relationships: [{ ...via, intermediary: ref(pack, 'gone-m') }] });
    expect(noMiddle.output.edges).toEqual([]);
    expect(noMiddle.omitted).toEqual([{ code: 'not-available', count: { quality: 'exact', value: 1, scope: 'input' } }]);
    const broken = await result(rig(pack).dispatch, { entities: [], relationships: [{ ...via, secondLeg: { form: 'stored', ...storedRef(pack, 'gone-l', 'm-1', 'a-2') } }] });
    expect(broken.output.edges).toEqual([]);
    expect(broken.omitted).toEqual([{ code: 'not-available', count: { quality: 'exact', value: 1, scope: 'input' } }]);
  });

  it.each([
    ['more than 25 references in all', { entities: Array.from({ length: 26 }, (_unused, index) => ref(pack, `e-${index}`)), relationships: [] }],
    ['no reference', {}],
    ['a malformed reference', { entities: [{ sourceId: SOURCE, entityType: pack.entity }], relationships: [] }],
    ['an actor', { entities: [ref(pack, 'a-1')], actor: 'other' }],
    ['an investigation', { entities: [ref(pack, 'a-1')], investigationId: 'inv-9' }],
    ['a mask', { entities: [ref(pack, 'a-1')], mask: false }],
    ['query text', { entities: [ref(pack, 'a-1')], query: 'MATCH (n) RETURN n' }],
  ])('refuses %s before any read', async (_name, args) => {
    const { dispatch, calls, events } = rig(pack);
    const out = await result(dispatch, args);
    expect(out).toEqual({ status: 'failed', code: 'invalid-arguments' });
    expect(calls.readElements).toHaveLength(0);
    expect(calls.checks).toEqual([]);
    expect(stepOf(events[0])).toMatchObject({ outcome: 'invalid-arguments' });
  });

  it('refuses an investigation the caller may not read and a source that does not exist the same way, with no read', async () => {
    const notFound = () => Promise.reject(Object.assign(new Error('x'), { code: 'NOT_FOUND' }));
    const investigation = rig(pack, { investigationReadable: notFound });
    const source = rig(pack, { sourceReadable: notFound });
    const a = await result(investigation.dispatch, { entities: [ref(pack, 'a-1')], relationships: [] });
    const b = await result(source.dispatch, { entities: [ref(pack, 'a-1')], relationships: [] });
    expect(a).toEqual(b);
    expect(a.status).toBe('refused');
    expect(investigation.calls.readElements).toHaveLength(0);
    expect(source.calls.readElements).toHaveLength(0);
  });

  it('reports its size and the coverage the gate gave and cites each element; an element read never continues, so the coverage says what is not retrieved', async () => {
    const more = world(pack);
    const { dispatch } = rig(pack, { reading: (refs) => ({ ...more(refs), notRetrieved: { quality: 'lowerBound', value: 3, scope: 'relationships' } }) });
    const out = await result(dispatch, { entities: [ref(pack, 'a-1'), ref(pack, 'a-2')], relationships: [] });
    expect(out.status).toBe('ok');
    expect(out.coverage.retrieved).toEqual({ quality: 'exact', value: 2, scope: 'input' });
    expect(out.coverage.notRetrieved).toMatchObject({ quality: 'lowerBound', value: 3 });
    expect(out.citations.filter((citation: { kind: string }) => citation.kind === 'element')).toHaveLength(2);
    expect(out.citations.map((citation: { kind: string }) => citation.kind)).toContain('read');
    expect(out.citations.map((citation: { kind: string }) => citation.kind)).toContain('coverage');
  });

  it('records the tool, the operation and the number of references in the step event, and no value and no key', async () => {
    const { dispatch, events, calls } = rig(pack);
    await result(dispatch, { entities: [ref(pack, 'a-1'), ref(pack, 'hidden-9')], relationships: [] });
    const step = stepOf(events[0]);
    expect(step).toMatchObject({ tool: 'get_elements', operation: 'get_elements', kind: 'read', outcome: 'partial' });
    expect(step?.parameters).toContainEqual({ name: 'references', count: 2 });
    const text = JSON.stringify(events);
    expect(text).not.toContain('value-of-a-1');
    expect(text).not.toContain('hidden-9');
    expect(text).not.toContain('a-1');
    expect(calls.readElements).toHaveLength(1);
  });

  it('spends no more gate reads than the operation declares: one call is one gate read', async () => {
    const { dispatch, calls, events } = rig(pack);
    await result(dispatch, { entities: [ref(pack, 'a-1')], relationships: [] });
    expect(calls.readElements).toHaveLength(1);
    expect(stepOf(events[0])?.cost).toMatchObject({ reads: 1 });
  });

  it('gives no answer when the audit cannot be written', async () => {
    const none = rig(pack, {}, 'none');
    await expect(none.dispatch.dispatch(call({ entities: [ref(pack, 'a-1')], relationships: [] }), control())).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    const rejects = rig(pack, {}, 'rejects');
    await expect(rejects.dispatch.dispatch(call({ entities: [ref(pack, 'a-1')], relationships: [] }), control())).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  });

  it('passes the library contract cases and reaches no reader but the host dispatch reader', async () => {
    const { dispatch, store } = rig(pack);
    const implementation = dispatch.readTool(getElementsTool({ sourceId: SOURCE, record: store.record }).spec);
    expect(implementation).toBeDefined();
    if (implementation !== undefined) expect(await toolContractFailures(implementation, getElementsContractCases)).toEqual([]);
  });

  it('names no word of the pack in the description the model sees', () => {
    const { starter } = rig(pack);
    const text = JSON.stringify([starter.spec.description, starter.spec.descriptor]);
    for (const word of [pack.entity, pack.rel, pack.key]) expect(text).not.toMatch(new RegExp(`\\b${word}\\b`));
  });
});

describe('the counts of a step', () => {
  it('never repeat the name of an argument', async () => {
    const pack = PACKS[0] as Pack;
    const store = createEvidenceStore(() => ({ record: async () => undefined }));
    const starter = getElementsTool({ sourceId: SOURCE, record: store.record });
    const { dispatch, events } = hostRig({ reading: world(pack) }, { operations: [getElementsOperation()] }, 'ok', { ...starter, counts: () => ({ entities: 5, references: 1 }) });
    await dispatch.dispatch(call({ entities: [ref(pack, 'a-1')], relationships: [] }), control());
    const names = (stepOf(events[0])?.parameters ?? []).map((parameter) => parameter.name);
    expect(names.filter((name) => name === 'entities')).toHaveLength(1);
    expect(names).toContain('references');
  });
});

describe('the starter files', () => {
  it.each(['starter-specs.ts', 'starter-get-elements.ts'])('%s reaches no reader of its own: reads run only through the host dispatch', (name) => {
    const text = readFileSync(new URL(name, import.meta.url), 'utf8');
    for (const word of ['createGateReader', 'createReadDispatch', 'readElements', 'readSourceElements', 'runner(', 'fetch(']) expect(text).not.toContain(word);
  });
});
