import { parseAuditDetail, type GraphNode } from '@neburyx/contracts';
import { ANALYSIS_DEFAULT_WORKERS, ANALYSIS_LIMIT_CEILINGS, ANALYSIS_LIMIT_DEFAULTS, type AnalysisSettings } from '@neburyx/ee-assistant-agent';
import { analysisRunnerForTest } from '@neburyx/ee-assistant-agent/testing';
import { describe, expect, it } from 'vitest';
import { SHAPES, analysisRig, heavyGraph, link, node, rolesOf } from '../testing/analysis-rig.js';
import { workerLedger } from '../testing/worker-ledger.js';

const DEFAULTS: AnalysisSettings = { limits: ANALYSIS_LIMIT_DEFAULTS, maxWorkers: ANALYSIS_DEFAULT_WORKERS };
const UNHURRIED: AnalysisSettings = { limits: { ...ANALYSIS_LIMIT_DEFAULTS, deadlineMs: ANALYSIS_LIMIT_CEILINGS.deadlineMs }, maxWorkers: ANALYSIS_DEFAULT_WORKERS };
const codesOf = (result: Record<string, unknown>): string[] => ((result.omitted ?? []) as { code: string }[]).map((entry) => entry.code);

describe.each(SHAPES)('the default of each setting, enforced as it stands, $name', (s) => {
  const rig = (fixture: { nodes: GraphNode[]; edges: ReturnType<typeof heavyGraph>['edges'] }) => analysisRig({ ...fixture, roles: rolesOf(s), settings: DEFAULTS });
  const unhurried = (fixture: { nodes: GraphNode[]; edges: ReturnType<typeof heavyGraph>['edges'] }) => analysisRig({ ...fixture, roles: rolesOf(s), settings: UNHURRIED });

  it('holds the figures the library documents', () => {
    expect(ANALYSIS_LIMIT_DEFAULTS).toMatchObject({ maxElements: 2000, maxEdges: 10000, maxPathLength: 4, maxCycles: 1000 });
  });

  it('refuses 2001 nodes with limit-elements and runs 2000', async () => {
    const over = rig(heavyGraph(s.party, s.plainRel, 2001, 0));
    expect((await over.call('find_cycles', {})).result).toEqual({ status: 'refused', code: 'limit-elements' });
    const at = unhurried(heavyGraph(s.party, s.plainRel, 2000, 0));
    // 2000 nodes and no link: it runs, and answers partial since no relationship was read
    expect((await at.call('find_cycles', {})).result).toMatchObject({ status: 'partial', omitted: [{ code: 'no-relationship-read' }] });
  }, 60000);

  it('refuses 10001 links with limit-edges and runs 10000', async () => {
    const over = rig(heavyGraph(s.party, s.plainRel, 200, 10001));
    expect((await over.call('find_cycles', {})).result).toEqual({ status: 'refused', code: 'limit-edges' });
    const at = unhurried(heavyGraph(s.party, s.plainRel, 200, 10000));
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
    const { result } = await unhurried({ nodes, edges }).call('find_cycles', {});
    expect(result.status).toBe('partial');
    expect(codesOf(result)).toContain('limit-cycles');
  }, 60000);

  it('stops find_cycles at the default step limit with the code limit-steps and no other, on a clock that never reaches the deadline', async () => {
    const size = 120;
    const nodes = Array.from({ length: size }, (_, index) => node(s.party, `d${index}`));
    const edges = nodes.flatMap((from, i) => nodes.slice(i + 1).map((to, j) => link(s.plainRel, from, to, `de${i}-${j}`)));
    const runner = analysisRunnerForTest(DEFAULTS, () => 0);
    const { result } = await analysisRig({ nodes, edges, roles: rolesOf(s), settings: DEFAULTS, runner }).call('find_cycles', {});
    expect(result.status).toBe('partial');
    expect(codesOf(result)).toEqual(['limit-steps']);
  }, 60000);

  it('stops a run at the default deadline and not a millisecond before, on a clock the test moves and a step budget the run does not reach', async () => {
    const ring = Array.from({ length: 6 }, (_, index) => node(s.party, `t${index}`));
    const fixture = { nodes: ring, edges: ring.map((from, index) => link(s.plainRel, from, ring[(index + 1) % ring.length] as GraphNode, `te${index}`)) };
    const clockAt = (reading: number) => {
      let calls = 0;
      return () => ((calls += 1) === 1 ? 0 : reading);
    };
    const within = await analysisRig({ ...fixture, roles: rolesOf(s), settings: DEFAULTS, runner: analysisRunnerForTest(DEFAULTS, clockAt(ANALYSIS_LIMIT_DEFAULTS.deadlineMs - 1)) }).call('find_cycles', {});
    expect(within.result.status).toBe('ok');
    const spent = analysisRig({ ...fixture, roles: rolesOf(s), settings: DEFAULTS, runner: analysisRunnerForTest(DEFAULTS, clockAt(ANALYSIS_LIMIT_DEFAULTS.deadlineMs)) });
    expect((await spent.call('find_cycles', {})).result).toEqual({ status: 'refused', code: 'deadline' });
    expect(parseAuditDetail(spent.events[0]?.detail).step).toMatchObject({ outcome: 'refused', codes: ['deadline'] });
  });

  it('has exactly the default count of worker threads live at the peak and none left, over an input under the default projection limit, with the deadline out of the way', async () => {
    const ledger = workerLedger();
    const fixture = heavyGraph(s.party, s.plainRel, 300, 2000);
    const rigs = Array.from({ length: ANALYSIS_DEFAULT_WORKERS + 3 }, () => unhurried(fixture));
    const runs = await Promise.all(rigs.map((one) => one.call('rank_and_group', { measure: 'degree' })));
    ledger.stop();
    expect(runs).toHaveLength(ANALYSIS_DEFAULT_WORKERS + 3);
    expect(runs.flatMap((run) => (run.result.status === 'ok' ? [] : run.result.status === 'partial' ? codesOf(run.result) : ['not-run'])).filter((code) => code !== 'groups-cut' && code !== 'members-cut')).toEqual([]);
    expect(ledger.peak()).toBeGreaterThan(0);
    expect(ledger.peak()).toBe(ANALYSIS_DEFAULT_WORKERS);
    expect(ledger.live()).toBe(0);
    expect(rigs.every((one) => parseAuditDetail(one.events[0]?.detail).step !== undefined)).toBe(true);
  }, 120000);
});
