import { findCyclesContractCases, rankAndGroupContractCases, toolContractFailures } from '@neburyx-kit/agent-kit/testing';
import { parseAuditDetail } from '@neburyx/contracts';
import { ANALYSIS_LIMIT_DEFAULTS } from '@neburyx/ee-assistant-agent';
import { describe, expect, it } from 'vitest';
import { SHAPES, analysisRig, link, node, rolesOf, type Shape } from '../testing/analysis-rig.js';
import { NO_ROLES } from './projection/roles.js';
import { checkToolPolicy, policyToolOf } from './tool-policy.js';

const POLICY = { operations: [], ceilings: { steps: 12 } };

function ring(s: Shape, size: number, tag = 'n') {
  const nodes = Array.from({ length: size }, (_, index) => node(s.party, `${tag}${index}`));
  const edges = nodes.map((from, index) => link(s.plainRel, from, nodes[(index + 1) % size] as (typeof nodes)[number], `${tag}e${index}`));
  return { nodes, edges };
}

const statusOf = (value: Record<string, unknown>): unknown => value.status;
const omittedOf = (value: Record<string, unknown>): { code: string; count?: { quality: string } }[] => (value.omitted ?? []) as { code: string; count?: { quality: string } }[];

describe.each(SHAPES)('find_cycles and rank_and_group, $name', (s) => {
  const { nodes, edges } = ring(s, 3);
  const make = (over: Partial<Parameters<typeof analysisRig>[0]> = {}) => analysisRig({ nodes, edges, roles: rolesOf(s), ...over });

  describe('what is refused before anything is read', () => {
    it.each(['projection', 'query', 'limit', 'source', 'sourceId', 'mask', 'maxSteps'])('refuses a call that names %s as invalid arguments, with no read and no input', async (field) => {
      const rig = make();
      for (const name of ['find_cycles', 'rank_and_group']) {
        const { result } = await rig.call(name, { [field]: 'x' });
        expect(result).toEqual({ status: 'failed', code: 'invalid-arguments' });
      }
      expect(rig.reads).toHaveLength(0);
      expect(rig.inputs).toHaveLength(0);
    });

    it.each([0, 9, 100, 1.5, '3'])('refuses maxLength %s as invalid arguments before any run', async (maxLength) => {
      const rig = make();
      const { result } = await rig.call('find_cycles', { maxLength });
      expect(result).toEqual({ status: 'failed', code: 'invalid-arguments' });
      expect(rig.reads).toHaveLength(0);
    });

    it.each([{ measure: 'closeness' }, { top: 101 }, { seed: -1 }, { resolution: 11 }])('refuses %j for rank_and_group before any read', async (args) => {
      const rig = make();
      const { result } = await rig.call('rank_and_group', args);
      expect(result).toEqual({ status: 'failed', code: 'invalid-arguments' });
      expect(rig.reads).toHaveLength(0);
    });
  });

  describe('what stops before the analysis starts', () => {
    it('refuses an input over the runner limits with its counts in the sentence, and runs nothing', async () => {
      const rig = make({ limits: { maxElements: 2, maxEdges: 100 } });
      const { result, text } = await rig.call('find_cycles', {});
      expect(result).toEqual({ status: 'refused', code: 'limit-elements' });
      expect(text).toContain('was not analysed');
      expect(text).toContain('Nothing was cut');
    });

    it('refuses an input with no element, saying it was empty and not that the source holds nothing', async () => {
      const rig = make({ nodes: [], edges: [] });
      const { result, text } = await rig.call('rank_and_group', {});
      expect(result).toEqual({ status: 'refused', code: 'input-empty' });
      expect(text).toContain('no analysis was started');
    });
  });

  describe('a run a limit stopped', () => {
    it('is partial with the omitted code and a lower bound, never ok with a cut list', async () => {
      const wide = ring(s, 3, 'a');
      const other = ring(s, 3, 'b');
      const third = ring(s, 3, 'c');
      const rig = make({ nodes: [...wide.nodes, ...other.nodes, ...third.nodes], edges: [...wide.edges, ...other.edges, ...third.edges], settings: { limits: { ...ANALYSIS_LIMIT_DEFAULTS, maxCycles: 1 }, maxWorkers: 1 } });
      const { result, text } = await rig.call('find_cycles', {});
      expect(statusOf(result)).toBe('partial');
      expect(omittedOf(result).length).toBeGreaterThan(0);
      expect((result.output as { cycleCount: { quality: string } }).cycleCount.quality).toBe('lowerBound');
      expect(text).toContain('stopped early');
    });

    it('is not clamped when maxLength is above the configured path length: partial with limit-path-length, a count labelled unknown, and the sentence says so', async () => {
      const rig = make({ settings: { limits: { ...ANALYSIS_LIMIT_DEFAULTS, maxPathLength: 2 }, maxWorkers: 1 } });
      const { result, text } = await rig.call('find_cycles', { maxLength: 5 });
      expect(statusOf(result)).toBe('partial');
      expect(omittedOf(result).find((entry) => entry.code === 'limit-path-length')?.count?.quality).toBe('unknown');
      expect(text).toContain('path limit');
      expect(text).not.toContain('Limit clamped');
    });
  });

  describe('a finished run', () => {
    it('answers find_cycles with exact counts of the input, its coverage under a key of the turn, and a sentence that says the counts are not the source\'s', async () => {
      const rig = make();
      const { result, text } = await rig.call('find_cycles', {});
      expect(statusOf(result)).toBe('ok');
      expect((result.output as { cycleCount: unknown }).cycleCount).toEqual({ quality: 'exact', value: 1, scope: 'input' });
      expect((result.citations as { kind: string; key?: string }[]).filter((citation) => citation.kind === 'coverage')).toEqual([{ kind: 'coverage', key: 'c1' }]);
      expect(rig.coverage.records()).toHaveLength(1);
      expect(rig.coverage.records()[0]?.coverage).toEqual(result.coverage);
      expect(text).toContain('3 nodes and 3 links');
      expect(text).toContain('never of the source');
      expect(rig.reads).toHaveLength(1);
    });

    it('answers rank_and_group with exact counts of the input', async () => {
      const rig = make();
      const { result } = await rig.call('rank_and_group', { measure: 'degree', top: 2, seed: 1, resolution: 1 });
      expect(statusOf(result)).toBe('ok');
      const output = result.output as Record<string, { quality: string; scope: string } | undefined>;
      for (const name of ['nodeCount', 'rankedCount', 'groupCount']) expect(output[name]).toMatchObject({ quality: 'exact', scope: 'input' });
    });

    it('gives two results of one turn two different coverage keys, each with its own record', async () => {
      const rig = make();
      const first = await rig.call('find_cycles', {});
      const second = await rig.call('rank_and_group', {});
      const third = await rig.call('find_cycles', { increasingTime: true });
      const keys = [first, second, third].map(({ result }) => (result.citations as { kind: string; key?: string }[]).find((citation) => citation.kind === 'coverage')?.key);
      expect(keys).toEqual(['c1', 'c2', 'c3']);
      expect(rig.coverage.records().map((entry) => entry.key)).toEqual(keys);
    });

    it('records one step event for each call, with the input size labelled exact and no value of the input', async () => {
      const rig = make();
      await rig.call('find_cycles', {});
      expect(rig.events).toHaveLength(1);
      const step = parseAuditDetail(rig.events[0]?.detail).step;
      expect(step).toMatchObject({ tool: 'find_cycles', kind: 'analysis', outcome: 'ok' });
      expect(step?.parameters).toEqual(expect.arrayContaining([{ name: 'inputNodes', count: 3, quality: 'exact' }, { name: 'inputEdges', count: 3, quality: 'exact' }]));
      expect(JSON.stringify(rig.events)).not.toContain(nodes[0]?.ref.stableId ?? 'missing');
    });
  });

  it('offers both tools for a source whose mapping declares no roles, and answers on the shape alone', async () => {
    const rig = make({ roles: NO_ROLES });
    expect(rig.dispatch.offers().map((offer) => offer.name)).toEqual(expect.arrayContaining(['find_cycles', 'rank_and_group']));
    expect(statusOf((await rig.call('find_cycles', {})).result)).toBe('ok');
    expect(statusOf((await rig.call('rank_and_group', {})).result)).toBe('ok');
  });

  it('passes the policy check and the library\'s contract cases', async () => {
    const rig = make();
    for (const [name, cases] of [['find_cycles', findCyclesContractCases], ['rank_and_group', rankAndGroupContractCases]] as const) {
      expect(checkToolPolicy(policyToolOf(name, rig.tools[name]), POLICY)).toMatchObject({ kind: 'analysis', ok: true, failures: [] });
      expect(await toolContractFailures(rig.tools[name].implementation, cases)).toEqual([]);
    }
  });
});
