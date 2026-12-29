import type { AnalysisRoles, AuditSink } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { HostTool } from './host-dispatch.js';
import { installAnalysisTools, type AnalysisInstallOptions } from './analysis-installer.js';
import { createReadRecord } from './read-record.js';
import { ANALYSIS_LIMIT_DEFAULTS } from './starter-analysis.js';
import { analysisRunnerForTest } from './testing.js';
import { createCoverageStore } from './starter-coverage.js';

const NONE: AnalysisRoles = { actors: [], identifiers: [], relationships: [], intermediaries: [] };
const SHAPES = [
  { name: 'first shape', party: 'node_a', ident: 'node_i', rel: 'MOVES' },
  { name: 'second shape', party: 'unit_p', ident: 'unit_i', rel: 'PASSES' },
];
const POLICY = { names: { maxElements: 'A', maxEdges: 'B', maxPathLength: 'C', maxCycles: 'D', maxSteps: 'E', deadlineMs: 'F', maxWorkers: 'G' }, maxWorkersCeiling: 4 };
const settings = { limits: ANALYSIS_LIMIT_DEFAULTS, maxWorkers: 1 };
const sink: AuditSink = { record: async () => undefined };

const nameOf = (tool: HostTool): string => {
  const descriptor: unknown = tool.implementation.descriptor;
  return typeof descriptor === 'object' && descriptor !== null && 'name' in descriptor && typeof descriptor.name === 'string' ? descriptor.name : '';
};

function fake() {
  const added: string[] = [];
  const signal = new AbortController().signal;
  return {
    added,
    dispatch: {
      signal,
      stopReason: () => undefined,
      admitInputRead: () => () => undefined,
      addTool: (tool: HostTool) => (added.push(nameOf(tool)), true),
    } satisfies AnalysisInstallOptions['dispatch'],
  };
}

const install = (over: Partial<AnalysisInstallOptions>, dispatch: AnalysisInstallOptions['dispatch']) =>
  installAnalysisTools({
    dispatch,
    sourceId: 'src',
    analysisRoles: () => NONE,
    settings,
    policy: POLICY,
    readInput: async () => ({ status: 'failed', code: 'not-readable' }),
    record: createReadRecord(),
    coverage: createCoverageStore(() => sink),
    roles: { actorRole: 'a', identifierRole: 'i', linkRole: 'l' },
    runner: analysisRunnerForTest(settings),
    ...over,
  });

describe.each(SHAPES)('the analysis tools bound to a request, $name', (s) => {
  const timed: AnalysisRoles = { ...NONE, relationships: [{ type: s.rel, valueProperty: 'qty', hasTime: true }] };
  const identified: AnalysisRoles = { ...NONE, actors: [s.party], identifiers: [{ entityType: s.ident }] };

  it('installs only the shape tools when the source declares no role or the request carries no roles', () => {
    for (const analysisRoles of [() => NONE, undefined]) {
      const held = fake();
      expect(install({ analysisRoles }, held.dispatch).installed).toEqual(['find_cycles', 'rank_and_group']);
      expect(held.added).toEqual(['find_cycles', 'rank_and_group']);
    }
  });

  it('decides from the roles of the bound source: two sources get their own tools, and the source asked for is the one bound', () => {
    const asked: string[] = [];
    const bySource = (sourceId: string): AnalysisRoles => (asked.push(sourceId), sourceId === 'one' ? timed : identified);
    const first = fake();
    const second = fake();
    expect(install({ sourceId: 'one', analysisRoles: bySource }, first.dispatch).installed).toEqual(['find_cycles', 'rank_and_group', 'flow_summary']);
    expect(install({ sourceId: 'two', analysisRoles: bySource }, second.dispatch).installed).toEqual(['find_cycles', 'rank_and_group', 'shared_identifiers']);
    expect(asked).toEqual(['one', 'two']);
  });

  it('reads the roles again at each request, so a reloaded mapping changes the next request\'s tools and not the earlier one\'s', () => {
    let live = timed;
    const analysisRoles = (): AnalysisRoles => live;
    const before = fake();
    const first = install({ analysisRoles }, before.dispatch);
    live = { ...identified, relationships: [] };
    const after = fake();
    const second = install({ analysisRoles }, after.dispatch);
    expect(first.installed).toContain('flow_summary');
    expect(first.installed).not.toContain('shared_identifiers');
    expect(second.installed).toContain('shared_identifiers');
    expect(second.installed).not.toContain('flow_summary');
    expect(before.added).toEqual(first.installed);
  });

  it('gives each input read the roles the mapping declares for the bound source at that moment, and a charge whose slot the release frees', async () => {
    let live = timed;
    const seen: AnalysisRoles[] = [];
    const events: string[] = [];
    const base = fake();
    const dispatch = { ...base.dispatch, admitInputRead: () => (events.push('admitted'), () => void events.push('released')) };
    const bound = install(
      {
        analysisRoles: () => live,
        readInput: async (access) => {
          seen.push(access.roles);
          expect(access.charge()).toBe(true);
          access.release();
          return { status: 'failed', code: 'not-readable' };
        },
      },
      dispatch,
    );
    const control = { stop: false, calls: 0, extra: 0, answerOnly: false, answered: false };
    await bound.tools.find_cycles.implementation.run({}, control);
    live = identified;
    await bound.tools.find_cycles.implementation.run({}, control);
    expect(seen).toEqual([timed, identified]);
    expect(events).toEqual(['admitted', 'released', 'admitted', 'released']);
  });

  it('passes on a failure of the type rules from an input read that the turn stopped during', async () => {
    const rules = Object.assign(new Error('the rules could not be read'), { rulesFailure: 'unread' });
    let stopped: 'cancelled' | undefined;
    const bound = install(
      {
        readInput: async () => {
          stopped = 'cancelled';
          throw rules;
        },
      },
      { ...fake().dispatch, stopReason: () => stopped },
    );
    await expect(bound.tools.find_cycles.implementation.run({}, { stop: false, calls: 0, extra: 0, answerOnly: false, answered: false })).rejects.toBe(rules);
    expect(stopped).toBe('cancelled');
  });

  it('gives an input read no roles at all when the request carries none', async () => {
    const seen: AnalysisRoles[] = [];
    const bound = install({ analysisRoles: undefined, readInput: async (access) => (seen.push(access.roles), { status: 'failed', code: 'not-readable' }) }, fake().dispatch);
    await bound.tools.find_cycles.implementation.run({}, { stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });
    expect(seen).toEqual([NONE]);
  });

  it('counts only the tools the dispatch took, and installs a timed intermediary without an amount property as a flow link', () => {
    const rejecting = { ...fake().dispatch, addTool: () => false };
    expect(install({ analysisRoles: () => timed }, rejecting).installed).toEqual([]);
    const held = fake();
    const intermediary: AnalysisRoles = { ...NONE, intermediaries: [{ entityType: `${s.party}_m`, firstLeg: 'IN', secondLeg: 'OUT', hasTime: true }] };
    expect(install({ analysisRoles: () => intermediary }, held.dispatch).installed).toContain('flow_summary');
  });
});
