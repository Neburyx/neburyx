import type { AnalysisRunner } from '@neburyx-kit/agent-kit';
import type { AnalysisResult } from '@neburyx-kit/contracts';
import { parseAuditDetail, type GraphEdge, type GraphNode } from '@neburyx/contracts';
import { ANALYSIS_LIMIT_CEILINGS, ANALYSIS_LIMIT_DEFAULTS, AnalysisSettingError, analysisRunnerFor, checkAnalysisSettings, type AnalysisSettings } from '@neburyx/ee-assistant-agent';
import { analysisRunnerForTest } from '@neburyx/ee-assistant-agent/testing';
import { describe, expect, it } from 'vitest';
import { SHAPES, analysisRig, heavyGraph, link, node, prop, rolesOf, runnerFor, type Shape } from '../testing/analysis-rig.js';

type RefusedCode = Extract<AnalysisResult['completion'], { status: 'refused' }>['code'];
const settingsOf = (over: Partial<typeof ANALYSIS_LIMIT_DEFAULTS> = {}): AnalysisSettings => ({ limits: { ...ANALYSIS_LIMIT_DEFAULTS, ...over }, maxWorkers: 1 });
const WINDOW = { windowStart: '2026-03-01T00:00:00Z', windowEnd: '2026-03-02T00:00:00Z', minLinks: 2, maxDelaySeconds: 3600 };
const TOOLS = ['find_cycles', 'rank_and_group', 'flow_summary', 'shared_identifiers'] as const;
const argsOf = (name: string): Record<string, unknown> => (name === 'flow_summary' ? WINDOW : name === 'rank_and_group' ? { measure: 'degree' } : {});
const SOURCE_TOTAL_PHRASES = ['source total', 'total in the source', 'the source has', 'the source contains', 'the source holds', 'whole source', 'entire source', 'all of the source', 'in the whole graph', 'no more in the source'];

type Fixture = { readonly nodes: GraphNode[]; readonly edges: GraphEdge[] };
const ringOf = (s: Shape, size: number, tag: string): Fixture => {
  const nodes = Array.from({ length: size }, (_, index) => node(s.party, `${tag}${index}`));
  return { nodes, edges: nodes.map((from, index) => link(s.plainRel, from, nodes[(index + 1) % size] as GraphNode, `${tag}e${index}`)) };
};
const joined = (...parts: Fixture[]): Fixture => ({ nodes: parts.flatMap((part) => part.nodes), edges: parts.flatMap((part) => part.edges) });
const flowsOf = (s: Shape): Fixture => {
  const [a, b, c, z] = ['A', 'B', 'C', 'Z'].map((id) => node(s.party, id)) as [GraphNode, GraphNode, GraphNode, GraphNode];
  const moves = (from: GraphNode, to: GraphNode, id: string, amount: string, at: string) => link(s.rel, from, to, id, [prop(s.amount, amount, 'number'), prop(s.when, at, 'dateTime'), prop(s.code, 'xu')]);
  return { nodes: [a, b, c, z], edges: [moves(a, z, 'E1', '100', '2026-03-01T10:00:00Z'), moves(b, z, 'E2', '90', '2026-03-01T10:05:00Z'), moves(z, c, 'E3', '95', '2026-03-01T10:10:00Z')] };
};
const sharingOf = (s: Shape): Fixture => {
  const holders = ['H1', 'H2', 'H3'].map((id) => node(s.party, id)) as [GraphNode, GraphNode, GraphNode];
  const first = node(s.ident, 'I1', [prop(s.number, '555', 'text')]);
  const second = node(s.ident, 'I2', [prop(s.number, '555', 'text')]);
  return { nodes: [...holders, first, second], edges: [link(s.plainRel, holders[0], first, 'U1'), link(s.plainRel, holders[1], second, 'U2'), link(s.plainRel, holders[2], first, 'U3')] };
};
const fixtureOf = (s: Shape, name: string): Fixture => (name === 'flow_summary' ? flowsOf(s) : name === 'shared_identifiers' ? sharingOf(s) : ringOf(s, 4, 'a'));

const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const stepOf = (events: readonly { readonly detail?: unknown }[]) => parseAuditDetail(events[0]?.detail).step;
const omittedOf = (result: Record<string, unknown>): { code: string; count?: { quality: string } }[] => (result.omitted ?? []) as { code: string; count?: { quality: string } }[];
const codesOf = (result: Record<string, unknown>): string[] => omittedOf(result).map((entry) => entry.code);

describe.each(SHAPES)('the limits of the four analysis tools, $name', (s) => {
  const make = (name: string, settings: AnalysisSettings, fixture: Fixture = fixtureOf(s, name), over: Partial<Parameters<typeof analysisRig>[0]> = {}) => analysisRig({ ...fixture, roles: rolesOf(s), settings, ...over });

  describe('elements and edges: refused with the code, before any run', () => {
    it.each(TOOLS)('%s: an input over the node limit is refused with limit-elements, the counts are in the sentence and the step event, and nothing runs', async (name) => {
      const calls: string[] = [];
      const runner = runnerFor(settingsOf({ maxElements: 2 }));
      const wrapped: AnalysisRunner = { run: async (request) => (calls.push(request.algorithm), runner.run(request)) };
      const rig = make(name, settingsOf({ maxElements: 2 }), undefined, { runner: wrapped });
      const { result, text } = await rig.call(name, argsOf(name));
      expect(result).toEqual({ status: 'refused', code: 'limit-elements' });
      expect(Object.keys(result)).toEqual(['status', 'code']);
      expect(text).toMatch(/over a limit and was not analysed: \d+ \(exact\) nodes and \d+ \(exact\) links against limits of 2 and/);
      expect(text).toContain('Nothing was cut');
      expect(calls).toEqual([]);
      expect(stepOf(rig.events)).toMatchObject({ outcome: 'refused', codes: ['limit-elements'], coverage: ['exact'] });
      expect(stepOf(rig.events)?.parameters).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'inputNodes', quality: 'exact' })]));
    });

    it.each(TOOLS)('%s: an input over the link limit is refused with limit-edges', async (name) => {
      const rig = make(name, settingsOf({ maxEdges: 2 }));
      const { result } = await rig.call(name, argsOf(name));
      expect(result).toEqual({ status: 'refused', code: 'limit-edges' });
      expect(stepOf(rig.events)).toMatchObject({ outcome: 'refused', codes: ['limit-edges'] });
    });
  });

  describe('steps', () => {
    it('find_cycles past maxSteps is partial with limit-steps, its count never exact', async () => {
      const rig = make('find_cycles', settingsOf({ maxSteps: 5 }), joined(ringOf(s, 4, 'a'), ringOf(s, 4, 'b'), ringOf(s, 4, 'c')));
      const { result, text } = await rig.call('find_cycles', {});
      expect(result.status).toBe('partial');
      expect(codesOf(result)).toContain('limit-steps');
      for (const entry of omittedOf(result)) if (entry.count !== undefined) expect(['lowerBound', 'unknown']).toContain(entry.count.quality);
      expect(text).toContain('stopped early');
      expect(stepOf(rig.events)).toMatchObject({ outcome: 'partial', codes: ['limit-steps'] });
    });

    it('rank_and_group is refused when neither run can be charged, and partial when only one was stopped', async () => {
      const both = make('rank_and_group', settingsOf({ maxSteps: 1 }));
      expect((await both.call('rank_and_group', argsOf('rank_and_group'))).result).toEqual({ status: 'refused', code: 'limit-steps' });
      expect(stepOf(both.events)).toMatchObject({ outcome: 'refused', codes: ['limit-steps'] });
      const one = make('rank_and_group', settingsOf({ maxSteps: 24 }));
      const { result } = await one.call('rank_and_group', argsOf('rank_and_group'));
      expect(result.status).toBe('partial');
      expect(result.output).toMatchObject({ rankingDone: false, groupsDone: true });
      expect(codesOf(result)).toContain('limit-steps');
      expect(stepOf(one.events)).toMatchObject({ outcome: 'partial' });
    });

    it('flow_summary is refused when the fan run\'s first pass stops, and partial with the prefixed code once the run has findings', async () => {
      const first = make('flow_summary', settingsOf({ maxSteps: 1 }));
      expect((await first.call('flow_summary', WINDOW)).result).toEqual({ status: 'refused', code: 'limit-steps' });
      const later = make('flow_summary', settingsOf({ maxSteps: 7 }));
      const { result } = await later.call('flow_summary', WINDOW);
      expect(result.status).toBe('partial');
      expect(codesOf(result)).toEqual(['fan-limit-steps']);
      expect(stepOf(later.events)).toMatchObject({ outcome: 'partial', codes: ['fan-limit-steps'] });
    });

    it('shared_identifiers is refused before any finding and partial after one', async () => {
      const first = make('shared_identifiers', settingsOf({ maxSteps: 1 }));
      expect((await first.call('shared_identifiers', { basis: 'both' })).result).toEqual({ status: 'refused', code: 'limit-steps' });
      const later = make('shared_identifiers', settingsOf({ maxSteps: 7 }));
      const { result } = await later.call('shared_identifiers', { basis: 'both' });
      expect(result.status).toBe('partial');
      expect(codesOf(result)).toContain('limit-steps');
      expect((result.output as { groups: unknown[] }).groups.length).toBeGreaterThan(0);
    });
  });

  describe('the deadline', () => {
    const heavyRing = heavyGraph(s.party, s.plainRel, 300, 1500);

    it('find_cycles is refused with deadline, never ok with a cut list', async () => {
      const rig = make('find_cycles', settingsOf({ deadlineMs: 150, maxPathLength: 8, maxCycles: 100000, maxSteps: 50000000 }), heavyRing);
      const { result } = await rig.call('find_cycles', { maxLength: 8 });
      expect(result).toEqual({ status: 'refused', code: 'deadline' });
      expect(stepOf(rig.events)).toMatchObject({ outcome: 'refused', codes: ['deadline'] });
    });

    it('rank_and_group is refused with deadline when both runs are stopped', async () => {
      const rig = make('rank_and_group', settingsOf({ deadlineMs: 1 }), heavyRing);
      expect((await rig.call('rank_and_group', argsOf('rank_and_group'))).result).toEqual({ status: 'refused', code: 'deadline' });
    });

    it('flow_summary is partial with rapid-movement-deadline when too little time is left for its second run', async () => {
      const settings = settingsOf({ deadlineMs: 1000 });
      let calls = 0;
      const clock = () => ((calls += 1) === 1 ? 0 : 999.5);
      const rig = make('flow_summary', settings, undefined, { runner: analysisRunnerForTest(settings, clock), clock });
      const { result } = await rig.call('flow_summary', WINDOW);
      expect(result.status).toBe('partial');
      expect(codesOf(result)).toContain('rapid-movement-deadline');
      expect(stepOf(rig.events)).toMatchObject({ outcome: 'partial', codes: expect.arrayContaining(['rapid-movement-deadline']) });
    });

    it('flow_summary is refused when the fan run\'s deadline passes', async () => {
      const timed = heavyGraph(s.party, s.rel, 3000, 3000, (index) => [prop(s.amount, '10', 'number'), prop(s.when, '2026-03-01T10:00:00Z', 'dateTime'), prop(s.code, `u${index % 3}`)]);
      const rig = make('flow_summary', settingsOf({ deadlineMs: 1, maxEdges: 10000, maxElements: 10000 }), timed);
      expect((await rig.call('flow_summary', WINDOW)).result).toEqual({ status: 'refused', code: 'deadline' });
    });

    it('shared_identifiers is refused with deadline', async () => {
      const holders = Array.from({ length: 1500 }, (_, index) => node(s.party, `p${index}`));
      const identifiers = Array.from({ length: 1500 }, (_, index) => node(s.ident, `q${index}`, [prop(s.number, `v${index % 40}`, 'text')]));
      const edges = holders.flatMap((holder, index) => [0, 1, 2].map((offset) => link(s.plainRel, holder, identifiers[(index * 7 + offset) % 1500] as GraphNode, `r${index}-${offset}`)));
      const rig = make('shared_identifiers', settingsOf({ deadlineMs: 1, maxEdges: 10000, maxElements: 10000 }), { nodes: [...holders, ...identifiers], edges });
      expect((await rig.call('shared_identifiers', { basis: 'both' })).result).toEqual({ status: 'refused', code: 'deadline' });
    });
  });

  describe('path length and cycles (find_cycles only)', () => {
    it('a length above the configured path length is partial with limit-path-length and an unknown count', async () => {
      const rig = make('find_cycles', settingsOf({ maxPathLength: 2 }));
      const { result } = await rig.call('find_cycles', { maxLength: 5 });
      expect(result.status).toBe('partial');
      expect(omittedOf(result).find((entry) => entry.code === 'limit-path-length')?.count?.quality).toBe('unknown');
      expect(stepOf(rig.events)).toMatchObject({ outcome: 'partial', codes: ['limit-path-length'] });
    });

    it('more cycles than maxCycles is partial with limit-cycles and a lower bound', async () => {
      const rig = make('find_cycles', settingsOf({ maxCycles: 1 }), joined(ringOf(s, 3, 'a'), ringOf(s, 3, 'b'), ringOf(s, 3, 'c')));
      const { result } = await rig.call('find_cycles', {});
      expect(result.status).toBe('partial');
      expect(omittedOf(result).find((entry) => entry.code === 'limit-cycles')?.count?.quality).toBe('lowerBound');
      expect((result.output as { cycleCount: { quality: string } }).cycleCount.quality).toBe('lowerBound');
    });

    it.each(['rank_and_group', 'flow_summary', 'shared_identifiers'])('%s is not touched by a path length of 1 and a cycle limit of 1', async (name) => {
      const rig = make(name, settingsOf({ maxPathLength: 1, maxCycles: 1 }));
      expect((await rig.call(name, argsOf(name))).result.status).toBe('ok');
    });
  });

  describe('what a result and its sentence say', () => {
    it.each(TOOLS)('%s: an ok result carries the library\'s coverage and labelled counts in its own fields, and the sentence adds the size of the input', async (name) => {
      const fixture = fixtureOf(s, name);
      const rig = make(name, settingsOf(), fixture);
      const { result, text } = await rig.call(name, argsOf(name));
      expect(result.status).toBe('ok');
      expect(result.coverage).toMatchObject({ retrieved: { quality: 'exact', scope: 'input' } });
      expect(text).toContain(`The input read holds ${fixture.nodes.length} nodes and ${fixture.edges.length} links`);
      expect(text).toContain('never of the source');
      expect(stepOf(rig.events)).toMatchObject({ outcome: 'ok', cost: { reads: 0, pages: 0, rows: 0 } });
    });

    it('a refused or failed result carries only its code, and its size and coverage are in the sentence and the step event', async () => {
      const refused = make('rank_and_group', settingsOf({ maxSteps: 1 }));
      const { result } = await refused.call('rank_and_group', {});
      expect(Object.keys(result).sort()).toEqual(['code', 'status']);
      expect(stepOf(refused.events)?.parameters).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'inputNodes', count: 4, quality: 'exact' })]));
      const invalid = make('find_cycles', settingsOf());
      expect((await invalid.call('find_cycles', { maxLength: 0 })).result).toEqual({ status: 'failed', code: 'invalid-arguments' });
    });

    it('says nothing a person could read as a total of the source, in any answer of any tool, ok, partial or refused', async () => {
      const texts: string[] = [];
      for (const name of TOOLS) {
        for (const settings of [settingsOf(), settingsOf({ maxSteps: 7 }), settingsOf({ maxSteps: 1 }), settingsOf({ maxElements: 2 })]) {
          const rig = make(name, settings);
          const { text } = await rig.call(name, argsOf(name));
          texts.push(text.split('\n').slice(1).join('\n'));
          texts.push(rig.tools[name].implementation.description.split(READ_NOTE_START).slice(1).join(READ_NOTE_START));
        }
      }
      const said = texts.join('\n').toLowerCase();
      expect(said).toContain('never of the source');
      for (const phrase of SOURCE_TOTAL_PHRASES) expect(said).not.toContain(phrase);
    });
  });
});

const READ_NOTE_START = 'Every count and list is of the input read';

describe('a limit configured above its ceiling', () => {
  const names = { maxElements: 'ELEMENTS', maxEdges: 'EDGES', maxPathLength: 'PATH', maxCycles: 'CYCLES', maxSteps: 'STEPS', deadlineMs: 'DEADLINE', maxWorkers: 'WORKERS' } as const;

  it.each(Object.keys(ANALYSIS_LIMIT_CEILINGS) as (keyof typeof ANALYSIS_LIMIT_CEILINGS)[])('is refused at start-up for %s, naming the setting and never clamped', (limit) => {
    const above = settingsOf({ [limit]: ANALYSIS_LIMIT_CEILINGS[limit] + 1 });
    expect(() => checkAnalysisSettings(above, names, 8)).toThrow(AnalysisSettingError);
    expect(() => checkAnalysisSettings(above, names, 8)).toThrow(names[limit]);
    expect(() => analysisRunnerFor(above, { names, maxWorkersCeiling: 8 })).toThrow(AnalysisSettingError);
  });

  it('is accepted at its ceiling and below it', () => {
    expect(() => checkAnalysisSettings(settingsOf({ ...ANALYSIS_LIMIT_CEILINGS }), names, 8)).not.toThrow();
    expect(() => checkAnalysisSettings(settingsOf(), names, 8)).not.toThrow();
  });
});

const rapidPartIsAbsent = (result: Record<string, unknown>, text: string): void => {
  const part = (result.output as { rapidMovement?: unknown[] }).rapidMovement ?? [];
  expect(part.filter((entry) => JSON.stringify(entry).includes('count'))).toEqual([]);
  expect(JSON.stringify(part)).not.toContain('"value"');
  expect(text).toMatch(/rapid-movement part of this summary was not done or not finished, so it is not covered/);
  expect(text).toMatch(/no count or finding is given for it/);
  expect(text).toMatch(/findings in the parts that were done/);
  expect(text).not.toMatch(/(\b0|\bzero|\bnone|\bno) (findings? )?(of |in )?(the )?rapid[- ]movement/i);
};

describe.each(SHAPES)('a stop of one part of an analysis, by the injected runner, $name', (s) => {
  const settings = settingsOf();
  const stopping = (match: (algorithm: string) => boolean, code: RefusedCode): AnalysisRunner => {
    const real = runnerFor(settings);
    return { run: async (request) => (match(request.algorithm) ? { ...(await real.run(request)), findings: [], completion: { status: 'refused', code } } : real.run(request)) };
  };

  it('rank_and_group: one half answering deadline leaves the other half\'s lists and is partial with the code, never ok', async () => {
    for (const [stopped, done] of [['louvain', 'rankingDone'], ['degree', 'groupsDone']] as const) {
      const rig = analysisRig({ ...ringOf(s, 4, 'a'), roles: rolesOf(s), settings, runner: stopping((algorithm) => algorithm.includes(stopped), 'deadline') });
      const { result } = await rig.call('rank_and_group', { measure: 'degree' });
      expect(result.status).toBe('partial');
      expect(result.output).toMatchObject({ [done]: true });
      expect(codesOf(result)).toEqual(['deadline']);
      expect(stepOf(rig.events)).toMatchObject({ outcome: 'partial', codes: ['deadline'] });
    }
  });

  it('flow_summary: only the rapid-movement first pass stopping leaves the fan result and is partial with the prefixed code, as the library gives it', async () => {
    const rig = analysisRig({ ...flowsOf(s), roles: rolesOf(s), settings, runner: stopping((algorithm) => algorithm.includes('rapid'), 'limit-steps') });
    const { result, text } = await rig.call('flow_summary', WINDOW);
    expect(result.status).toBe('partial');
    expect(codesOf(result)).toEqual(['rapid-movement-limit-steps']);
    rapidPartIsAbsent(result, text);
    expect(listOf((result.output as { fanIn?: unknown }).fanIn).length).toBeGreaterThan(0);
    expect(text).toMatch(/\d+ \(exact\) nodes|holds \d+ nodes/);
    expect(text).toContain('What it left out is not counted as none.');
    expect(stepOf(rig.events)).toMatchObject({ outcome: 'partial', codes: ['rapid-movement-limit-steps'] });
  });
});

describe.each(SHAPES)('a rapid-movement pass of flow_summary that stops later and keeps findings, by the injected runner, $name', (s) => {
  const settings = settingsOf();
  const real = runnerFor(settings);
  const later: AnalysisRunner = {
    run: async (request) => {
      const done = await real.run(request);
      return request.algorithm.includes('rapid') ? { ...done, completion: { status: 'partial', notDone: [{ code: 'limit-steps', count: { quality: 'lowerBound', value: 7, scope: 'input' } }] } } : done;
    },
  };

  it('describes the returned rapid-movement findings as partial, keeps the labelled omission count and never says there is no count or finding', async () => {
    const rig = analysisRig({ ...flowsOf(s), roles: rolesOf(s), settings, runner: later });
    const { result, text } = await rig.call('flow_summary', WINDOW);
    expect(result.status).toBe('partial');
    expect(codesOf(result)).toEqual(['rapid-movement-limit-steps']);
    expect(omittedOf(result)[0]?.count).toMatchObject({ quality: 'lowerBound', value: 7 });
    expect(listOf((result.output as { rapidMovement?: unknown }).rapidMovement).length).toBeGreaterThan(0);
    expect(text).not.toMatch(/no count or finding/);
    expect(text).not.toMatch(/was not done or not finished/);
    expect(text).toMatch(/rapid-movement findings listed are partial/);
    expect(text).toContain('rapid-movement-limit-steps 7 (lowerBound)');
    expect(stepOf(rig.events)).toMatchObject({ outcome: 'partial', codes: ['rapid-movement-limit-steps'] });
  });
});

describe.each(SHAPES)('a first pass of flow_summary that stops over a fan pass with no finding, by the injected runner, $name', (s) => {
  const settings = settingsOf();
  const single = (): Fixture => {
    const [a, z] = ['A', 'Z'].map((id) => node(s.party, id)) as [GraphNode, GraphNode];
    return { nodes: [a, z], edges: [link(s.rel, a, z, 'E1', [prop(s.amount, '100', 'number'), prop(s.when, '2026-03-01T10:00:00Z', 'dateTime'), prop(s.code, 'xu')])] };
  };
  const real = runnerFor(settings);
  const stopping: AnalysisRunner = { run: async (request) => (request.algorithm.includes('rapid') ? { ...(await real.run(request)), findings: [], completion: { status: 'refused', code: 'limit-steps' } } : real.run(request)) };

  it('is answered as the library answers it: partial with the prefixed code and no finding, never ok, and the event records the same code', async () => {
    const rig = analysisRig({ ...single(), roles: rolesOf(s), settings, runner: stopping });
    const { result, text } = await rig.call('flow_summary', WINDOW);
    expect(result.status).toBe('partial');
    expect(codesOf(result)).toEqual(['rapid-movement-limit-steps']);
    rapidPartIsAbsent(result, text);
    expect(listOf((result.output as { fanIn?: unknown }).fanIn)).toHaveLength(0);
    expect(listOf((result.output as { fanOut?: unknown }).fanOut)).toHaveLength(0);
    expect(stepOf(rig.events)).toMatchObject({ outcome: 'partial', codes: ['rapid-movement-limit-steps'] });
    expect(stepOf(rig.events)?.parameters).toEqual(expect.arrayContaining([{ name: 'findings', count: 0, quality: 'lowerBound' }]));
  });

  it('shows the labelled omission count and never says there is no count when the stop left no rapid-movement finding', async () => {
    const counted: AnalysisRunner = { run: async (request) => (request.algorithm.includes('rapid') ? { ...(await real.run(request)), findings: [], completion: { status: 'partial', notDone: [{ code: 'limit-steps', count: { quality: 'lowerBound', value: 7, scope: 'input' } }] } } : real.run(request)) };
    const rig = analysisRig({ ...single(), roles: rolesOf(s), settings, runner: counted });
    const { result, text } = await rig.call('flow_summary', WINDOW);
    expect(result.status).toBe('partial');
    expect(listOf((result.output as { rapidMovement?: unknown }).rapidMovement)).toHaveLength(0);
    expect(omittedOf(result)[0]?.count).toMatchObject({ quality: 'lowerBound', value: 7 });
    expect(text).toContain('rapid-movement-limit-steps 7 (lowerBound)');
    expect(text).toMatch(/rapid-movement findings listed are partial/);
    expect(text).not.toMatch(/no count or finding/);
    expect(text).not.toMatch(/was not done or not finished/);
  });
});

describe.each(SHAPES)('the lists rank_and_group cuts for display, $name', (s) => {
  const pairs = (count: number): Fixture => {
    const nodes = Array.from({ length: count * 2 }, (_, index) => node(s.party, `p${index}`));
    return { nodes, edges: Array.from({ length: count }, (_, index) => link(s.plainRel, nodes[index * 2] as GraphNode, nodes[index * 2 + 1] as GraphNode, `pe${index}`)) };
  };

  it('is partial with the groups left out counted exactly, and the sentence says the lists are cut', async () => {
    const rig = analysisRig({ ...pairs(30), roles: rolesOf(s), settings: settingsOf() });
    const { result, text } = await rig.call('rank_and_group', { measure: 'degree' });
    expect(result.status).toBe('partial');
    expect(omittedOf(result)).toEqual([{ code: 'groups-cut', count: { quality: 'exact', value: 5, scope: 'input' } }]);
    expect(text).toContain('The lists are cut for display: 5 groups and 0 members');
    expect(stepOf(rig.events)).toMatchObject({ outcome: 'partial', codes: ['groups-cut'] });
  });

  it('counts the members of a group cut to the display limit', async () => {
    const nodes = Array.from({ length: 24 }, (_, index) => node(s.party, `m${index}`));
    const edges = nodes.flatMap((from, index) => nodes.slice(index + 1).map((to, offset) => link(s.plainRel, from, to, `me${index}-${offset}`)));
    const rig = analysisRig({ nodes, edges, roles: rolesOf(s), settings: settingsOf() });
    const { result, text } = await rig.call('rank_and_group', { measure: 'degree' });
    expect(result.status).toBe('partial');
    expect(omittedOf(result)).toEqual([{ code: 'members-cut', count: { quality: 'exact', value: 4, scope: 'input' } }]);
    expect(text).toContain('0 groups and 4 members');
  });

  it('is ok and says nothing of a cut when no list was cut', async () => {
    const rig = analysisRig({ ...pairs(3), roles: rolesOf(s), settings: settingsOf() });
    const { result, text } = await rig.call('rank_and_group', { measure: 'degree' });
    expect(result.status).toBe('ok');
    expect(text).not.toContain('cut for display');
  });
});
