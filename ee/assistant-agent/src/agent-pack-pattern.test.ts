import { PACK_PATTERN_TEMPLATE_ID, parseAuditDetail, type AskRun, type AskRunInput, type GraphEdge, type GraphNode, type PackPattern } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { PACK_PATTERN_GATE_READS, PACK_PATTERN_MATCH_KEYS, packPatternTool } from './agent-pack-pattern.js';
import { createCoverageStore } from './starter-coverage.js';
import { createReadRecord, viewKeysOf } from './read-record.js';
import { RUN_REFERENCES } from './host-dispatch.js';
import { SOURCE, hostRig, node } from './testing/host-rig.js';

const control = () => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });
const stepOf = (event: { readonly detail?: unknown } | undefined) => parseAuditDetail(event?.detail).step;
const PATTERN: PackPattern = { id: 'reach-one', label: 'Reach one', anchorType: 'Item', form: { kind: 'definition', definition: { anchorType: 'Item', steps: [{ direction: 'out', relationshipTypes: ['LINKS'], arrivesAt: 'Item' }] } as never } };
const START = { entityType: 'Item', stableId: 'start' };
const ref = (id: string) => ({ sourceId: SOURCE, entityType: 'Item', stableId: id });
const keyOf = (id: string) => viewKeysOf({ entities: [ref(id)], edges: [], aggregates: [], derived: [] })[0] as string;
const edge = (from: string, to: string): GraphEdge => ({ ref: { form: 'stored', sourceId: SOURCE, type: 'LINKS', from: 'Item', to: 'Item', stableId: `${from}-${to}` } as never, from: ref(from), to: ref(to), type: 'LINKS', direction: 'out', semantics: 'stored', properties: [], evidenceRefs: [], qualityFlags: [] });
const hidden = (id: string): GraphNode => ({ ...node(id), authorization: { canInspect: false, canExport: false } });

/** A definition's answer: each match reached from the start through the entities between, with the shown nodes and the edges along each path. */
const definitionAnswer = (paths: readonly string[][], extra: { nodes?: GraphNode[]; nextCursor?: string } = {}): AskRun => ({
  status: 'ok',
  result: {
    templateId: PACK_PATTERN_TEMPLATE_ID,
    result: {
      status: 'ok',
      templateVersion: '4',
      count: { quality: 'exact', value: paths.length, scope: 'template:pattern' },
      matches: paths.map((path) => ({ match: ref(path.at(-1) as string), hops: path.length, through: path.slice(0, -1).map(ref), relationships: path.map((id, at) => ({ relationshipType: 'LINKS', from: ref(at === 0 ? 'start' : (path[at - 1] as string)), to: ref(id) })) })),
      nodes: [node('start'), ...[...new Set(paths.flat())].map((id) => node(id)), ...(extra.nodes ?? [])],
      edges: paths.flatMap((path) => path.map((id, at) => edge(at === 0 ? 'start' : (path[at - 1] as string), id))),
      ...(extra.nextCursor === undefined ? {} : { nextCursor: extra.nextCursor }),
      notices: [],
      warnings: [],
    },
  },
} as never);

/** The run's dispatch with this one pack pattern registered as a pattern tool, over a scripted runner of the gate. */
function rigOf(answer: (input: AskRunInput) => AskRun, over: Parameters<typeof hostRig>[1] = {}) {
  const tool = packPatternTool({ position: 0, name: 'pack_pattern_0', pattern: PATTERN, listVersion: 'patterns:one', sourceId: SOURCE, pageSize: 25, record: createCoverageStore(() => ({ record: async () => undefined }) as never).record });
  const inputs: AskRunInput[] = [];
  const record = createReadRecord();
  const rig = hostRig({ runner: (_scope, called) => ({ run: async (input: AskRunInput) => (called('run'), inputs.push(input), answer(input)) }) }, { operations: [tool.operation], bindings: { [tool.name]: { operation: tool.operationName } }, record, checkedRecord: true, ceilings: { steps: 4, reads: 12, pages: 5, concurrentReads: 1, references: 100, hops: 4 }, ...over });
  const reader = rig.dispatch.readTool(tool.spec);
  const added = reader !== undefined && rig.dispatch.addTool({ implementation: reader, kind: 'pattern', operation: tool.operationName, rowsAtMost: tool.rowsAtMost, reads: tool.reads, keysPerPage: tool.keysPerPage, findings: tool.findings });
  if (!added) throw new Error('not registered');
  const call = () => rig.dispatch.run({ callId: 'c', name: tool.name, args: { entity: START } }, control());
  return { ...rig, tool, inputs, record, call };
}

describe('a pack pattern on the run\'s dispatch (failure cases first)', () => {
  it('is refused before any read when its declared reads pass what the run has left, and the gate is never asked', async () => {
    const rig = rigOf(() => definitionAnswer([['m-1']]), { runCeilings: { steps: 20, reads: PACK_PATTERN_GATE_READS - 1, rows: 100 }, usage: () => ({ steps: 0, reads: 0, rows: 0 }) });
    const answer = await rig.call();
    expect(rig.inputs).toEqual([]);
    expect(answer.outcome).not.toBe('ok');
    expect(answer.references).toEqual([]);
    expect(answer.findings).toEqual([]);
  });

  it('is not fetched when the keys one page can add pass the references the run has left, and fetched when they fit exactly', async () => {
    const short = rigOf(() => definitionAnswer([['m-1']]), { referencesLeft: () => 1 + 25 * PACK_PATTERN_MATCH_KEYS - 1 });
    expect((await short.call()).entry.limit).toBe(RUN_REFERENCES);
    expect(short.inputs).toEqual([]);
    const fits = rigOf(() => definitionAnswer([['m-1']]), { referencesLeft: () => 1 + 25 * PACK_PATTERN_MATCH_KEYS });
    await fits.call();
    expect(fits.inputs).toHaveLength(1);
  });

  it('records a heavy stop as a page with nothing read and no finding', async () => {
    const rig = rigOf(() => ({ status: 'ok', result: { templateId: PACK_PATTERN_TEMPLATE_ID, result: { status: 'heavy', templateVersion: '4', estimate: { quality: 'lowerBound', value: 500, scope: 'template:pattern:estimate' }, threshold: 500, continueLimit: 25, notices: [], warnings: [] } } }) as never);
    const answer = await rig.call();
    expect(answer.outcome).toBe('partial');
    expect(answer.findings).toEqual([]);
    expect(rig.record.refs().entities).toEqual([]);
  });

  it('asks the gate for the pattern by its id and the list version, from the start, with the page, and no definition or text', async () => {
    const rig = rigOf(() => definitionAnswer([]));
    await rig.call();
    expect(rig.inputs).toEqual([{ templateId: PACK_PATTERN_TEMPLATE_ID, params: { patternId: 'reach-one', listVersion: 'patterns:one', ref: START, limit: 25 } }]);
    expect(stepOf(rig.events[0])).toMatchObject({ tool: 'pack_pattern_0', kind: 'pattern', outcome: 'ok', cost: { reads: PACK_PATTERN_GATE_READS } });
    expect(JSON.stringify(rig.events)).not.toContain('reach-one');
  });
});

describe('the matches of a pack pattern', () => {
  it('are findings, each naming only the elements of its own path that the gate returned, with the pattern\'s position and its size', async () => {
    const rig = rigOf(() => definitionAnswer([['m-1'], ['b-1', 'm-2']], { nodes: [hidden('secret')] }));
    const answer = await rig.call();
    const edgeKey = (from: string, to: string) => viewKeysOf({ entities: [], edges: [{ sourceId: SOURCE, type: 'LINKS', from: 'Item', to: 'Item', stableId: `${from}-${to}` }], aggregates: [], derived: [] })[0] as string;
    expect(answer.findings).toEqual([
      { kind: 'pattern-match', references: [keyOf('start'), keyOf('m-1'), edgeKey('start', 'm-1')], position: 0, partial: false, notDone: [], size: { quality: 'exact', value: 3 } },
      { kind: 'pattern-match', references: [keyOf('start'), keyOf('b-1'), keyOf('m-2'), edgeKey('start', 'b-1'), edgeKey('b-1', 'm-2')], position: 0, partial: false, notDone: [], size: { quality: 'exact', value: 5 } },
    ]);
  });

  it('put in the run\'s record only the elements the gate returned that the caller may inspect, and carry no value', async () => {
    const rig = rigOf(() => definitionAnswer([['m-1']], { nodes: [hidden('secret')] }));
    await rig.call();
    expect(rig.record.refs().entities.map((entity) => entity.stableId).sort()).toEqual(['m-1', 'start']);
    expect(JSON.stringify(rig.events)).not.toContain('Pat');
  });

  it('size a match as a lower bound when one of its own members is not shown, and as exact when only an element outside it is not', async () => {
    const rig = rigOf(() => definitionAnswer([['m-1'], ['b-1', 'm-2']], { nodes: [hidden('secret')] }));
    const hiddenOnPath = rigOf(() => {
      const answer = definitionAnswer([['m-1'], ['b-1', 'm-2']]) as unknown as { result: { result: { nodes: GraphNode[] } } };
      answer.result.result.nodes = answer.result.result.nodes.map((each) => (each.ref.stableId === 'b-1' ? hidden('b-1') : each));
      return answer as never;
    });
    expect(((await rig.call()).findings ?? []).map((finding) => finding.size.quality)).toEqual(['exact', 'exact']);
    expect(((await hiddenOnPath.call()).findings ?? []).map((finding) => finding.size)).toEqual([{ quality: 'exact', value: 3 }, { quality: 'lowerBound', value: 2 }]);
  });

  it('cut a page to the keys one page may add, the matches\' own first, naming only what was kept, and say what was not shown', async () => {
    // one match whose answer carries far more elements beside it than a page may add
    const extra = Array.from({ length: 1 + 25 * PACK_PATTERN_MATCH_KEYS }, (_unused, index) => node(`extra-${index}`));
    const rig = rigOf(() => definitionAnswer([['m-1']], { nodes: extra }), { referencesLeft: () => 1 + 25 * PACK_PATTERN_MATCH_KEYS });
    const answer = await rig.call();
    expect(answer.references?.length).toBeLessThanOrEqual(1 + 25 * PACK_PATTERN_MATCH_KEYS);
    expect(answer.outcome).toBe('partial');
    expect((answer.findings ?? []).map((finding) => [finding.references.length, finding.size])).toEqual([[3, { quality: 'exact', value: 3 }]]);
  });

  it('mark each finding partial when more matches are left than the page shows', async () => {
    const rig = rigOf(() => definitionAnswer([['m-1']], { nextCursor: 'cursor-1' }));
    const answer = await rig.call();
    expect(answer.outcome).toBe('partial');
    expect((answer.findings ?? []).map((finding) => finding.partial)).toEqual([true]);
  });
});
