import { AGENT_RUN_MAX_LEAD_REFERENCES, entityViewKey, type AgentRunLead, type AgentStepFinding, type AuditEvent, type AuditSink } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createAgentRuns, type RunHandle, type StartRequest, type StepAnswer } from '../agent-run/lifecycle.js';
import { DEFAULT_RUN_LIMITS } from '../agent-run/model.js';
import { createMemoryAgentRunStore } from '../agent-run/run-store.js';
import { rowEvidence } from '../agent-run/run-test-support.js';
import { buildLeads } from './leads.js';
import { AGENT_PLAN_DESCRIPTOR, lookForMePlan, PLAN_CONSTANTS, type PlanSelection, type WidenScope } from './plan.js';

const SOURCE = 'demo';
const key = (id: string) => entityViewKey({ sourceId: SOURCE, entityType: 'Alpha', stableId: id });
const selection: PlanSelection = { entities: [{ sourceId: SOURCE, entityType: 'Alpha', stableId: 'alpha-1' }], relationships: [] };
const NO_WIDENING: WidenScope = { neighbourTypes: [], relationshipTypes: [], timedRelationshipTypes: [], ends: [], mappedEnds: [], today: '2026-03-31' };
const finding = (kind: AgentStepFinding['kind'], ids: readonly string[], extra: Partial<AgentStepFinding> = {}): AgentStepFinding => ({ kind, references: ids.map(key), partial: false, notDone: [], size: { quality: 'exact', value: ids.length }, ...extra });
const shuffled = <T>(items: readonly T[], seed: number): T[] => [...items].map((item, at) => ({ item, at: (at * 7919 + seed * 104_729) % 1_000_003 })).sort((a, b) => a.at - b.at).map((entry) => entry.item);

describe('the leads of a run\'s findings (failure cases first)', () => {
  it('drop a finding with no key a step of the run returned and count it; keep only the citable keys of the others', () => {
    const citable = new Set([key('a'), key('b')]);
    const built = buildLeads([finding('cycle', ['x', 'y']), finding('cycle', ['a', 'x', 'b'])], citable, 10);
    expect(built.dropped).toBe(1);
    expect(built.leads).toEqual([{ reason: 'cycle', references: [key('a'), key('b')], finding: { partial: false, notDone: [], size: { quality: 'exact', value: 3 } } }]);
  });

  it('keep at most the record\'s references a lead and the finding\'s own size, larger than them, never their count', () => {
    const ids = Array.from({ length: 30 }, (_unused, at) => `e-${String(at).padStart(2, '0')}`);
    const [lead] = buildLeads([finding('group', ids)], new Set(ids.map(key)), 10).leads;
    expect(lead?.references).toHaveLength(AGENT_RUN_MAX_LEAD_REFERENCES);
    expect(lead?.finding?.size).toEqual({ quality: 'exact', value: 30 });
  });

  it('give a cycle its own reason, never a connecting path, and a cycle through one entity, a relationship back to itself, the self-loop reason: a cycle of length 1', () => {
    const loop = JSON.stringify(['edge', SOURCE, 'LINKS', 'Alpha', 'Alpha', 'l-1']);
    const findings = [finding('cycle', ['a', 'b']), { ...finding('cycle', ['c']), references: [key('c'), loop], size: { quality: 'exact' as const, value: 2 } }, finding('flow', ['d', 'e'])];
    const built = buildLeads(findings, new Set([key('a'), key('b'), key('c'), loop, key('d'), key('e')]), 10);
    expect(built.leads.map((lead) => [lead.reason, lead.references])).toEqual(expect.arrayContaining([
      ['cycle', [key('a'), key('b')]],
      ['self-loop', [key('c'), loop].sort()],
      ['connecting-path', [key('d'), key('e')]],
    ]));
    expect(built.leads.map((lead) => lead.reason)).not.toContain(undefined);
  });

  it('rank a lead that touches more of the selection first, whatever its kind: a self-loop on one selected entity never outranks a cycle through four', () => {
    const loop = JSON.stringify(['edge', SOURCE, 'LINKS', 'Alpha', 'Alpha', 'l-1']);
    const findings = [
      { ...finding('cycle', ['s1']), references: [key('s1'), loop], size: { quality: 'exact' as const, value: 2 } },
      finding('cycle', ['s1', 's2', 's3', 's4']),
      finding('pattern-match', ['s1', 'x'], { position: 0 }),
      finding('group', ['s2', 's3', 'y']),
    ];
    const hops = new Map([[key('s1'), 0], [key('s2'), 0], [key('s3'), 0], [key('s4'), 0], [key('x'), 1], [key('y'), 1], [loop, 1]]);
    const citable = new Set(findings.flatMap((each) => each.references));
    const built = buildLeads(findings, citable, 10, hops);
    for (const seed of [1, 2, 3]) expect(buildLeads(shuffled(findings, seed), citable, 10, hops)).toEqual(built);
    expect(built.leads.map((lead) => lead.reason)).toEqual(['cycle', 'shared-connection', 'repeated-structure', 'self-loop']);
  });

  it('rank, of two leads that hold as many selected elements, the larger finding first: on the shape of two selected entities, the two relationships between them and a self-loop on each, the two-cycle, then what they share, then the self-loops', () => {
    const [s1, s2] = ['s1', 's2'];
    const between = [JSON.stringify(['edge', SOURCE, 'aggregate', 'LINKS', key(s1), key(s2)]), JSON.stringify(['edge', SOURCE, 'aggregate', 'LINKS', key(s2), key(s1)])];
    const loops = [s1, s2].map((id) => JSON.stringify(['edge', SOURCE, 'aggregate', 'LINKS', key(id), key(id)]));
    const sized = (kind: AgentStepFinding['kind'], references: string[]): AgentStepFinding => ({ kind, references, partial: true, notDone: ['widening-cut'], size: { quality: 'exact', value: references.length } });
    const findings = [
      sized('cycle', [key(s1), key(s2), ...between]),
      sized('cycle', [key(s1), loops[0] as string]),
      sized('cycle', [key(s2), loops[1] as string]),
      sized('group', [key(s1), ...['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(key)]),
      sized('group', [key(s2), ...['i', 'j', 'k', 'l', 'm', 'n'].map(key)]),
    ];
    const hops = new Map([key(s1), key(s2), ...between].map((reference) => [reference, 0]));
    const citable = new Set(findings.flatMap((each) => each.references));
    const built = buildLeads(findings, citable, 10, hops);
    for (const seed of [1, 2, 3]) expect(buildLeads(shuffled(findings, seed), citable, 10, hops)).toEqual(built);
    expect(built.leads.map((lead) => [lead.reason, lead.references.length])).toEqual([
      ['cycle', 4],
      ['shared-connection', 9],
      ['shared-connection', 7],
      ['self-loop', 2],
      ['self-loop', 2],
    ]);
  });

  it('keep of the not-done codes only those of the closed list', () => {
    const [lead] = buildLeads([finding('flow', ['a'], { partial: true, notDone: ['rapid-movement-deadline', 'a-code-of-no-list'] })], new Set([key('a')]), 10).leads;
    expect(lead?.finding).toEqual({ partial: true, notDone: ['rapid-movement-deadline'], size: { quality: 'exact', value: 1 } });
  });
});

describe('the leads of a run\'s findings', () => {
  const findings = [
    finding('group', ['g1', 'g2', 'g3']),
    finding('cycle', ['c1', 'c2']),
    finding('pattern-match', ['p1', 'p2'], { position: 1 }),
    finding('pattern-match', ['q1', 'q2', 'q3'], { position: 0 }),
    finding('shared-identifier', ['s1', 's2'], { partial: true }),
    finding('shared-identifier', ['t1', 't2']),
    finding('flow', ['f1', 'f2']),
    // the same keys for the same reason as the pattern at position 0, from another pattern: one lead
    finding('pattern-match', ['q1', 'q2', 'q3'], { position: 3 }),
  ];
  const citable = new Set(findings.flatMap((each) => each.references));

  it('are ranked the same for the same findings in any order: the larger finding first, then the pack\'s matches, what entities share, the paths and the groups; whole before partial; the stable key last', () => {
    const first = buildLeads(findings, citable, 10);
    for (const seed of [1, 2, 3, 4, 5]) expect(buildLeads(shuffled(findings, seed), citable, 10)).toEqual(first);
    expect(first.leads.map((lead) => [lead.reason, lead.finding?.position, lead.references.length])).toEqual([
      ['repeated-structure', 0, 3],
      ['shared-connection', undefined, 3],
      ['repeated-structure', 1, 2],
      ['shared-connection', undefined, 2],
      ['shared-connection', undefined, 2],
      ['cycle', undefined, 2],
      ['connecting-path', undefined, 2],
    ]);
    expect(first.leads[4]?.finding?.partial).toBe(true);
  });

  it('put a lead that touches more of the selection first, then one more patterns support, then one nearer the selection, before the kind of its finding', () => {
    const supported = [
      finding('group', ['far', 'm1']),
      finding('flow', ['near', 'x']),
      finding('pattern-match', ['m1', 'm2'], { position: 0 }),
      finding('pattern-match', ['m1', 'm3'], { position: 2 }),
      finding('cycle', ['y', 'z']),
    ];
    const hops = new Map([[key('near'), 0], [key('far'), 2], [key('m2'), 1], [key('m3'), 1]]);
    const built = buildLeads(supported, new Set(supported.flatMap((each) => each.references)), 10, hops);
    for (const seed of [1, 2, 3]) expect(buildLeads(shuffled(supported, seed), new Set(supported.flatMap((each) => each.references)), 10, hops)).toEqual(built);
    expect(built.leads.map((lead) => lead.references)).toEqual([
      // the one lead that holds a selected element
      [key('near'), key('x')],
      [key('m1'), key('m2')],
      [key('m1'), key('m3')],
      [key('far'), key('m1')],
      [key('y'), key('z')],
    ]);
  });

  it('are cut by rank to the shown leads, and those past it are counted', () => {
    const many = Array.from({ length: 60 }, (_unused, at) => finding('cycle', [`n-${String(at).padStart(2, '0')}`, 'hub']));
    const built = buildLeads(many, new Set(many.flatMap((each) => each.references)), PLAN_CONSTANTS.leadsShown);
    expect(built.leads).toHaveLength(10);
    expect(built.notShown).toBe(50);
    expect(built.leads[0]?.references).toEqual([key('hub'), key('n-00')].sort());
  });
});

/** A handle whose analysis calls answer as the test says, the ranking's among them, and that records the leads set and the notes. */
function handleOf(answers: Partial<Record<string, StepAnswer>>, held: readonly string[] = []) {
  const notes: [string, unknown][] = [];
  const leads: (readonly AgentRunLead[])[] = [];
  const ok = (findings: AgentStepFinding[] = []): StepAnswer => ({ ok: true, text: '', stepId: 's', outcome: 'ok', references: held.map(key), findings });
  const handle: RunHandle = {
    signal: new AbortController().signal,
    wait: async () => ({ ok: false, code: 'invalid-wait' }),
    step: async (stepKey, request) => (stepKey === 'read-selection' ? { ...(ok() as Extract<StepAnswer, { ok: true }>), references: [key('alpha-1'), ...held.map(key)] } : (answers[request.name] ?? ok())),
    note: async (stepKey, outcome) => (notes.push([stepKey, outcome]), { ok: true }),
    setLeads: async (given) => (leads.push(given), { ok: true }),
    remaining: () => ({ reads: 40, entries: 20, references: 2_000, held: 10, analyses: ['find_cycles', 'rank_and_group', 'flow_summary', 'shared_identifiers'] }),
  };
  return { handle, notes, leads, ok };
}

const run = (handle: RunHandle) => lookForMePlan(selection, [], PLAN_CONSTANTS, NO_WIDENING)(handle);
const answer = (outcome: Extract<StepAnswer, { ok: true }>['outcome'], findings: AgentStepFinding[] = [], references: string[] = []): StepAnswer => ({ ok: true, text: '', stepId: 's', outcome, references, findings });

describe('the end of a run, one decision with its leads (failure cases first)', () => {
  it('declares found-nothing only when the ranking ended done and every count the run measured is an exact zero, and sets no lead', async () => {
    const empty = handleOf({});
    expect(await run(empty.handle)).toBe('found-nothing');
    expect(empty.leads).toEqual([]);
  });

  it('is finished with no lead and the dropped count when the findings have nothing to cite', async () => {
    const { handle, leads, notes } = handleOf({ find_cycles: answer('ok', [finding('cycle', ['not-returned'])]) });
    expect(await run(handle)).toBe('finished');
    expect(leads).toEqual([]);
    expect(notes).toContainEqual(['rank-and-group', { code: 'dropped-no-citable-element', count: { quality: 'exact', value: 1 } }]);
  });

  it('is finished with no lead, never found-nothing, when a result was partial with no finding', async () => {
    for (const tool of ['find_cycles', 'rank_and_group']) {
      const { handle, leads } = handleOf({ [tool]: answer('partial') });
      expect(await run(handle)).toBe('finished');
      expect(leads).toEqual([]);
    }
  });

  it('sets no lead and is finished, never found-nothing, when the ranking was refused or failed, even with findings elsewhere', async () => {
    for (const outcome of ['refused', 'failed', 'over-ceiling'] as const) {
      const { handle, leads } = handleOf({ rank_and_group: answer(outcome), find_cycles: answer('ok', [finding('cycle', ['a', 'b'])], [key('a'), key('b')]) }, ['a', 'b']);
      expect(await run(handle)).toBe('finished');
      expect(leads).toEqual([]);
    }
  });

  it('sets no lead when the ranking call was not answered: the run ended or waits', async () => {
    const { handle, leads } = handleOf({ rank_and_group: { ok: false, code: 'run-stopped' } });
    expect(await run(handle)).toBe('finished');
    expect(leads).toEqual([]);
  });
});

describe('the end of a run, one decision with its leads', () => {
  it('sets the ranked leads after the ranking call, citing only keys the steps returned, and is finished', async () => {
    const cycle = finding('cycle', ['a', 'b']);
    const { handle, leads } = handleOf({ find_cycles: answer('ok', [cycle], [key('a'), key('b')]) }, ['a', 'b']);
    expect(await run(handle)).toBe('finished');
    expect(leads).toEqual([[{ reason: 'cycle', references: [key('a'), key('b')], finding: { partial: false, notDone: [], size: { quality: 'exact', value: 2 } } }]]);
  });

  it('ranks a lead that holds a selected element before a lead of an earlier kind that holds none', async () => {
    const { handle, leads } = handleOf({ find_cycles: answer('ok', [finding('cycle', ['b', 'c'])], [key('b'), key('c')]), flow_summary: answer('ok', [finding('flow', ['alpha-1', 'w'])], [key('w')]) });
    await run(handle);
    expect(leads[0]?.map((lead) => lead.references)).toEqual([[key('alpha-1'), key('w')], [key('b'), key('c')]]);
  });

  it('notes the leads past the shown leads with their exact count on the lead step', async () => {
    const many = Array.from({ length: 60 }, (_unused, at) => finding('cycle', [`n-${at}`, 'hub']));
    const held = ['hub', ...many.map((_each, at) => `n-${at}`)];
    const { handle, leads, notes } = handleOf({ find_cycles: answer('ok', many, held.map(key)) }, held);
    await run(handle);
    expect(leads[0]).toHaveLength(10);
    expect(notes).toContainEqual(['rank-and-group', { code: 'leads-not-shown', count: { quality: 'exact', value: 50 } }]);
  });

  it('marks the ranking\'s step as the plan\'s one step that produces the leads', () => {
    expect(AGENT_PLAN_DESCRIPTOR.steps.filter((step) => step.producesLeads).map((step) => step.key)).toEqual(['rank-and-group']);
  });
});

describe('the leads through the run\'s lifecycle', () => {
  const PERSON = '0192f000-0000-7000-8000-000000000001';
  const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
  const request = (): StartRequest => ({ principalId: PERSON, principalRole: 'investigator', previewOn: true, traceId: 't', audit: { record: () => undefined } as unknown as AuditSink, askClassifier: undefined as never, caseSummarizer: undefined as never });

  /** The real lifecycle over a dispatch whose cycle analysis returns `count` cycles, each through a shared hub, and every key of them. */
  async function ranWith(count: number) {
    const store = createMemoryAgentRunStore();
    const cycles = Array.from({ length: count }, (_unused, at) => finding('cycle', [`n-${at}`, 'hub']));
    const keys = [...new Set(cycles.flatMap((each) => each.references))];
    let steps = 0;
    const agent = createAgentRuns({
      store,
      runEvents: rowEvidence(store),
      durable: () => ({ record: async (_event: AuditEvent) => undefined }) as unknown as AuditSink,
      queue: () => undefined,
      resolveScope: () => Promise.resolve({ status: 'ok', scope: { sourceId: SOURCE, mask: false, policyVersion: 'p1', mappingVersion: 'm1' } }),
      createDispatch: () => ({
        run: async (call) => {
          steps += 1;
          const name = call.name;
          const references = name === 'get_elements' ? [key('alpha-1')] : name === 'find_cycles' ? keys : [];
          const findings = name === 'find_cycles' ? cycles : [];
          return { text: 't', stepId: `step-${steps}`, outcome: 'ok' as const, entry: { tool: name, kind: name === 'get_elements' ? ('read' as const) : ('analysis' as const), coverage: ['exact' as const], cost: { reads: 1, pages: 1, rows: 1, timeMs: 1 }, references }, references, findings };
        },
        counts: () => ({ steps, rows: steps, reads: steps, reached: undefined }),
        takeFailedStep: () => undefined,
        analyses: ['find_cycles', 'rank_and_group'],
      }),
      limits: DEFAULT_RUN_LIMITS,
      ownerId: 'owner-1',
    });
    const started = await agent.start({ request: request(), investigationId: INVESTIGATION, descriptor: AGENT_PLAN_DESCRIPTOR, plan: lookForMePlan(selection, [], PLAN_CONSTANTS, NO_WIDENING) });
    if (!started.ok) throw new Error(`start ${started.code}`);
    await started.settled;
    const [row] = [...store.rows.values()];
    if (row === undefined) throw new Error('no run');
    return row;
  }

  it('stores the shown leads, each citing only keys in the record, and ends finished, never at the record\'s size, with 60 findings', async () => {
    const row = await ranWith(60);
    expect(row.state).toBe('finished');
    expect(row.leads).toHaveLength(10);
    const recorded = new Set(row.entries.flatMap((entry) => entry.references));
    expect(row.leads.every((lead) => lead.references.every((reference) => recorded.has(reference)))).toBe(true);
    expect(row.summary.find((entry) => entry.key === 'rank-and-group')?.outcomes).toEqual([{ code: 'leads-not-shown', count: { quality: 'exact', value: 50 } }]);
  });

  it('stores no lead and ends found-nothing when every analysis measured nothing', async () => {
    const row = await ranWith(0);
    expect(row.state).toBe('found-nothing');
    expect(row.leads).toEqual([]);
  });
});
