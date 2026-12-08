import type { ToolResult } from '@neburyx-kit/contracts';
import { describe, expect, it } from 'vitest';
import { AGENT_FINDING_REFERENCES_MAX } from '@neburyx/contracts';
import { analysisFindings } from './analysis-findings.js';
import { viewKeysOf } from './read-record.js';

const SOURCE = 'src-1';
const node = (id: string) => ({ sourceId: SOURCE, entityType: 'Item', stableId: id });
const stored = (id: string, from = 'Item', to = 'Item') => ({ form: 'stored', sourceId: SOURCE, type: 'LINKS', from, to, stableId: id });
const nodeKey = (id: string) => viewKeysOf({ entities: [node(id)], edges: [], aggregates: [], derived: [] })[0];
const edgeKey = (id: string) => viewKeysOf({ entities: [], edges: [{ sourceId: SOURCE, type: 'LINKS', from: 'Item', to: 'Item', stableId: id }], aggregates: [], derived: [] })[0];
const ok = (output: Record<string, unknown>): ToolResult => ({ status: 'ok', output, citations: [] }) as unknown as ToolResult;
const partial = (output: Record<string, unknown>, codes: readonly string[]): ToolResult => ({ status: 'partial', output, citations: [], omitted: codes.map((code) => ({ code })) }) as unknown as ToolResult;

describe('the findings of an analysis (failure cases first)', () => {
  it('are none for a refused or failed result, and none for an item that names no element', () => {
    for (const result of [{ status: 'refused', code: 'limit' }, { status: 'failed', code: 'library-error' }] as unknown as ToolResult[]) expect(analysisFindings('find_cycles')({}, result)).toEqual([]);
    expect(analysisFindings('find_cycles')({}, ok({ cycles: [{ length: 2, nodes: [], edges: [] }], cycleCount: {} }))).toEqual([]);
  });

  it('carry no value: a member that is not a reference is never read, however it is named', () => {
    const findings = analysisFindings('shared_identifiers')({}, ok({ groups: [{ basis: 'value', value: 'a held value', identifiers: [node('id-1')], actors: [node('a-1'), node('a-2')], counts: [{ name: 'a held value' }] }], skipped: [], valueKeyConfigured: true }));
    expect(JSON.stringify(findings)).not.toContain('a held value');
    expect(findings).toEqual([{ kind: 'shared-identifier', references: [nodeKey('id-1'), nodeKey('a-1'), nodeKey('a-2')], partial: false, notDone: [], size: { quality: 'exact', value: 3 } }]);
  });
});

describe('the findings of an analysis', () => {
  it('are one cycle for each cycle, naming its entities and relationships only', () => {
    const output = { cycles: [{ length: 2, nodes: [node('a'), node('b')], edges: [stored('a-b'), stored('b-a')] }, { length: 3, nodes: [node('c'), node('d'), node('e')], edges: [stored('c-d'), stored('d-e'), stored('e-c')] }], cycleCount: { quality: 'exact', value: 2, scope: 'cycles' } };
    const findings = analysisFindings('find_cycles')({}, ok(output));
    expect(findings.map((finding) => finding.kind)).toEqual(['cycle', 'cycle']);
    expect(findings[0]?.references).toEqual([nodeKey('a'), nodeKey('b'), edgeKey('a-b'), edgeKey('b-a')]);
    expect(findings[1]?.size).toEqual({ quality: 'exact', value: 6 });
  });

  it('are one group for each group of the ranking, its members only, and none for the ranked list', () => {
    const output = { measure: 'degree', ranking: [{ node: node('a'), score: 3, group: 'g1' }], groups: [{ id: 'g1', size: 2, members: [node('a'), node('b')] }], rankingDone: true, groupsDone: true };
    expect(analysisFindings('rank_and_group')({}, ok(output))).toEqual([{ kind: 'group', references: [nodeKey('a'), nodeKey('b')], partial: false, notDone: [], size: { quality: 'exact', value: 2 } }]);
  });

  it('name a link through an intermediary by its intermediary and its two legs', () => {
    const via = { form: 'via', sourceId: SOURCE, intermediary: node('mid'), firstLeg: stored('a-mid'), secondLeg: stored('mid-b') };
    const findings = analysisFindings('find_cycles')({}, ok({ cycles: [{ length: 1, nodes: [node('a')], edges: [via] }], cycleCount: {} }));
    expect(findings[0]?.references).toEqual([nodeKey('a'), nodeKey('mid'), edgeKey('a-mid'), edgeKey('mid-b')]);
  });

  it('of a partial result carry the flag and its codes; for a flow, each part only its own prefixed codes', () => {
    const cycles = analysisFindings('find_cycles')({}, partial({ cycles: [{ length: 2, nodes: [node('a'), node('b')], edges: [stored('a-b')] }], cycleCount: {} }, ['cycle-limit']));
    expect(cycles.map((finding) => [finding.partial, finding.notDone])).toEqual([[true, ['cycle-limit']]]);
    const flowOutput = { fanIn: [{ node: node('hub'), links: [stored('x-hub')] }], fanOut: [], rapidMovement: [{ path: [node('p'), node('q')], links: [stored('p-q')] }], skipped: { fan: [] } };
    const flows = analysisFindings('flow_summary')({}, partial(flowOutput, ['rapid-movement-time', 'rapid-movement-steps']));
    expect(flows.map((finding) => [finding.kind, finding.partial, finding.notDone])).toEqual([
      ['flow', false, []],
      ['flow', true, ['rapid-movement-time', 'rapid-movement-steps']],
    ]);
  });

  it.each(['budget', 'edges-without-end'])('of a result over an input that is not whole (%s) carry the code on every part of a flow, not only on the part of its prefix', (code) => {
    const flowOutput = { fanIn: [{ node: node('hub'), links: [stored('x-hub')] }], fanOut: [], rapidMovement: [{ path: [node('p'), node('q')], links: [stored('p-q')] }], skipped: { fan: [] } };
    const flows = analysisFindings('flow_summary')({}, partial(flowOutput, ['rapid-movement-time', code]));
    expect(flows.map((finding) => [finding.partial, finding.notDone, finding.size.quality])).toEqual([
      [true, [code], 'lowerBound'],
      [true, ['rapid-movement-time', code], 'lowerBound'],
    ]);
  });

  it('name a fan by its centre and the counterparties the tool counted, its size exact only when the tool counted them exactly, and invent none', () => {
    const counted = (quality: string) => [{ name: 'links', count: { quality: 'exact', value: 3, scope: 'members' } }, { name: 'counterparts', count: { quality, value: 2, scope: 'input' } }];
    const output = {
      fanIn: [{ node: node('hub'), direction: 'in', status: 'fan', counterparts: [node('a'), node('b')], counts: counted('exact') }],
      fanOut: [{ node: node('src'), direction: 'out', status: 'fan', counterparts: [node('c'), node('d')], counts: counted('lowerBound') }],
      rapidMovement: [],
      skipped: { fan: [] },
    };
    const [fanIn, fanOut] = analysisFindings('flow_summary')({}, ok(output));
    expect(fanIn).toEqual({ kind: 'flow', references: [nodeKey('hub'), nodeKey('a'), nodeKey('b')], partial: false, notDone: [], size: { quality: 'exact', value: 3 } });
    expect(fanOut).toEqual({ kind: 'flow', references: [nodeKey('src'), nodeKey('c'), nodeKey('d')], partial: false, notDone: [], size: { quality: 'lowerBound', value: 3 } });
    const none = analysisFindings('flow_summary')({}, ok({ ...output, fanIn: [{ node: node('hub'), direction: 'in', status: 'undetermined', counterparts: [], counts: counted('lowerBound') }], fanOut: [] }));
    expect(none).toEqual([{ kind: 'flow', references: [nodeKey('hub')], partial: false, notDone: [], size: { quality: 'lowerBound', value: 1 } }]);
  });

  it('count a finding\'s members before they are cut, and label the size a lower bound when they were cut or the part is partial', () => {
    const members = Array.from({ length: AGENT_FINDING_REFERENCES_MAX + 50 }, (_unused, index) => node(`m-${index}`));
    const [cut] = analysisFindings('rank_and_group')({}, ok({ groups: [{ id: 'g1', size: members.length, members }] }));
    expect([cut?.references.length, cut?.size]).toEqual([AGENT_FINDING_REFERENCES_MAX, { quality: 'lowerBound', value: AGENT_FINDING_REFERENCES_MAX + 50 }]);
    const partial = analysisFindings('find_cycles')({}, { status: 'partial', output: { cycles: [{ nodes: [node('a'), node('b')] }] }, citations: [], omitted: [{ code: 'cycles-cut' }] } as unknown as ToolResult);
    expect(partial[0]?.size).toEqual({ quality: 'lowerBound', value: 2 });
  });

  it('are the same, in the same order, for the same result', () => {
    const output = { groups: [{ id: 'g1', size: 2, members: [node('b'), node('a')] }, { id: 'g2', size: 2, members: [node('c'), node('d')] }] };
    expect(analysisFindings('rank_and_group')({}, ok(output))).toEqual(analysisFindings('rank_and_group')({}, ok(structuredClone(output))));
  });
});
