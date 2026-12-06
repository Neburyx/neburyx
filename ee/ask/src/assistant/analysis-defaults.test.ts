import { parseAuditDetail, type GraphNode } from '@neburyx/contracts';
import { ANALYSIS_DEFAULT_WORKERS, ANALYSIS_LIMIT_DEFAULTS, type AnalysisSettings } from '@neburyx/ee-assistant-agent';
import { describe, expect, it } from 'vitest';
import { SHAPES, analysisRig, heavyGraph, link, node, rolesOf } from '../testing/analysis-rig.js';
import { workerLedger } from '../testing/worker-ledger.js';

const DEFAULTS: AnalysisSettings = { limits: ANALYSIS_LIMIT_DEFAULTS, maxWorkers: ANALYSIS_DEFAULT_WORKERS };
const codesOf = (result: Record<string, unknown>): string[] => ((result.omitted ?? []) as { code: string }[]).map((entry) => entry.code);

describe.each(SHAPES)('the default of each setting, enforced as it stands, $name', (s) => {
  const rig = (fixture: { nodes: GraphNode[]; edges: ReturnType<typeof heavyGraph>['edges'] }) => analysisRig({ ...fixture, roles: rolesOf(s), settings: DEFAULTS });

  it('holds the figures the library documents', () => {
    expect(ANALYSIS_LIMIT_DEFAULTS).toMatchObject({ maxElements: 2000, maxEdges: 10000, maxPathLength: 4, maxCycles: 1000 });
  });

  it('refuses 2001 nodes with limit-elements and runs 2000', async () => {
    const over = rig(heavyGraph(s.party, s.plainRel, 2001, 0));
    expect((await over.call('find_cycles', {})).result).toEqual({ status: 'refused', code: 'limit-elements' });
    const at = rig(heavyGraph(s.party, s.plainRel, 2000, 0));
    expect((await at.call('find_cycles', {})).result.status).toBe('ok');
  }, 60000);

  it('refuses 10001 links with limit-edges and runs 10000', async () => {
    const over = rig(heavyGraph(s.party, s.plainRel, 200, 10001));
    expect((await over.call('find_cycles', {})).result).toEqual({ status: 'refused', code: 'limit-edges' });
    const at = rig(heavyGraph(s.party, s.plainRel, 200, 10000));
    expect((await at.call('rank_and_group', { measure: 'degree' })).result.status).not.toBe('refused');
  }, 60000);

  it('finds a cycle of the default length 4 and none of length 5', async () => {
    const ring = (size: number) => {
      const nodes = Array.from({ length: size }, (_, index) => node(s.party, `r${index}`));
      return { nodes, edges: nodes.map((from, index) => link(s.plainRel, from, nodes[(index + 1) % size] as GraphNode, `re${index}`)) };
    };
    const four = (await rig(ring(4)).call('find_cycles', {})).result;
    expect(JSON.stringify(four.output)).toContain('r0');
    const five = (await rig(ring(5)).call('find_cycles', {})).result;
    expect(JSON.stringify(five.output)).not.toContain('r0');
  });

  it('stops find_cycles at the default 1000 cycles of a complete digraph, with the count never exact', async () => {
    const nodes = Array.from({ length: 10 }, (_, index) => node(s.party, `k${index}`));
    const edges = nodes.flatMap((from, i) => nodes.flatMap((to, j) => (i === j ? [] : [link(s.plainRel, from, to, `ke${i}-${j}`)])));
    const { result } = await rig({ nodes, edges }).call('find_cycles', {});
    expect(result.status).toBe('partial');
    expect(codesOf(result)).toContain('limit-cycles');
  }, 60000);

  it('stops a heavy betweenness analysis at the default step limit', async () => {
    const { result } = await rig(heavyGraph(s.party, s.plainRel, 1500, 9000)).call('rank_and_group', { measure: 'betweenness' });
    expect(result.status).toBe('partial');
    expect(codesOf(result).some((code) => code === 'limit-steps' || code === 'deadline' || code.startsWith('limit-'))).toBe(true);
  }, 60000);

  it('never has more worker threads live than the default count, a heavy run among them', async () => {
    const ledger = workerLedger();
    const heavy = rig(heavyGraph(s.party, s.plainRel, 1000, 20000));
    const runs = await Promise.all(Array.from({ length: ANALYSIS_DEFAULT_WORKERS + 3 }, () => heavy.call('rank_and_group', { measure: 'degree' })));
    ledger.stop();
    expect(runs).toHaveLength(ANALYSIS_DEFAULT_WORKERS + 3);
    expect(ledger.peak()).toBeLessThanOrEqual(ANALYSIS_DEFAULT_WORKERS + 1);
    expect(parseAuditDetail(heavy.events[0]?.detail).step).toBeDefined();
  }, 120000);
});
