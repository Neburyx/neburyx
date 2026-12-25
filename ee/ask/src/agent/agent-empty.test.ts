import { ExtensionRefusal, agentRunResultResponseSchema, entityViewKey, type AgentRunResultResponse, type AgentStepFinding, type AuditEvent, type AuditSink, type ElementRefs, type ExtensionRequest, type PackPattern, type SummaryReading } from '@neburyx/contracts';
import { EXPAND_GATE_READS, PACK_PATTERN_GATE_READS } from '@neburyx/ee-assistant-agent';
import { describe, expect, it } from 'vitest';
import { createAgentRuns, type RunPlan, type StartRequest } from '../agent-run/lifecycle.js';
import { DEFAULT_RUN_LIMITS, type RunLimits, type RunRow } from '../agent-run/model.js';
import { createRunRecordReader } from '../agent-run/record.js';
import { createAgentRunResultRoute } from '../agent-run/result.js';
import { createMemoryAgentRunStore } from '../agent-run/run-store.js';
import { rowEvidence } from '../agent-run/run-test-support.js';
import { statusOf } from '../agent-run/status.js';
import { AGENT_PLAN_DESCRIPTOR, consideredPatterns, lookForMePlan, PLAN_CONSTANTS, type PatternBound, type PlanSelection, type WidenScope } from './plan.js';

const SOURCE = 'demo';
const PERSON = '0192f000-0000-7000-8000-000000000001';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const key = (id: string, type = 'Alpha') => entityViewKey({ sourceId: SOURCE, entityType: type, stableId: id });
const SELECTED = key('alpha-1');
const selection: PlanSelection = { entities: [{ sourceId: SOURCE, entityType: 'Alpha', stableId: 'alpha-1' }], relationships: [] };
const NO_WIDENING: WidenScope = { neighbourTypes: [], relationshipTypes: [], timedRelationshipTypes: [], ends: [], mappedEnds: [], today: '2026-03-31' };
const WIDEN_TO_BETA: WidenScope = { neighbourTypes: ['Beta'], relationshipTypes: ['LINKS'], timedRelationshipTypes: [], ends: [{ type: 'LINKS', from: 'Alpha', to: 'Beta' }], mappedEnds: [{ type: 'LINKS', from: 'Alpha', to: 'Beta' }], today: '2026-03-31' };
const ALL_ANALYSES = ['find_cycles', 'rank_and_group', 'flow_summary', 'shared_identifiers'];
const preset = (id: string, anchorType: string, template = 'shared-attribute'): PackPattern => ({ id, label: `Label ${id}`, anchorType, form: { kind: 'preset', template, parameters: { anchor: anchorType || 'Alpha', attribute: 'Gamma', via: 'LINKS' } } } as PackPattern);
const finding = (kind: AgentStepFinding['kind'], ids: readonly string[], extra: Partial<AgentStepFinding> = {}): AgentStepFinding => ({ kind, references: ids.map((id) => key(id)), partial: false, notDone: [], size: { quality: 'exact', value: ids.length }, ...extra });

type Outcome = 'ok' | 'partial' | 'refused' | 'failed' | 'not-offered';
interface Answer {
  readonly outcome?: Outcome;
  readonly references?: readonly string[];
  readonly findings?: readonly AgentStepFinding[];
  readonly coverage?: readonly ('exact' | 'estimated' | 'lowerBound' | 'unknown')[];
}

interface Script {
  readonly patterns?: readonly PackPattern[];
  readonly widen?: WidenScope;
  readonly analyses?: readonly string[];
  /** What a call of a tool answers; `throw` throws the error given. */
  readonly answer?: (name: string) => Answer | { readonly throws: Error } | undefined;
  readonly limits?: Partial<RunLimits>;
  readonly boundOf?: (position: number) => PatternBound | undefined;
  readonly plan?: RunPlan;
  /** Store operations that fail once the run has started. */
  readonly storeFails?: 'appendEntry';
  /** References the gate does not return at the result's re-read. */
  readonly hidden?: ReadonlySet<string>;
}

const READS_OF: Readonly<Record<string, number>> = { expand: EXPAND_GATE_READS };
const readsOf = (name: string): number => READS_OF[name] ?? (name.startsWith('pack_pattern_') ? PACK_PATTERN_GATE_READS : 1);
const kindOf = (name: string) => (name === 'get_elements' || name === 'expand' ? ('read' as const) : name.startsWith('pack_pattern_') ? ('pattern' as const) : ('analysis' as const));

/** The real lifecycle and the fixed plan over a dispatch that answers as the script says; then the run's result through the real result route and record reader, and its status. */
async function ran(script: Script = {}) {
  const store = createMemoryAgentRunStore();
  let steps = 0;
  let reads = 0;
  const patterns = script.patterns ?? [];
  const agent = createAgentRuns({
    store,
    runEvents: rowEvidence(store),
    durable: () => ({ record: async (_event: AuditEvent) => undefined }) as unknown as AuditSink,
    queue: () => undefined,
    resolveScope: () => Promise.resolve({ status: 'ok', scope: { sourceId: SOURCE, mask: false, policyVersion: 'p1', mappingVersion: 'm1', patternListVersion: 'list.1' } }),
    createDispatch: () => ({
      run: async (call) => {
        if (script.storeFails !== undefined) store.failing.add(script.storeFails);
        const scripted = script.answer?.(call.name);
        if (scripted !== undefined && 'throws' in scripted) throw scripted.throws;
        steps += 1;
        reads += readsOf(call.name);
        const references = [...(scripted?.references ?? (call.name === 'get_elements' ? [SELECTED] : []))];
        return { text: 't', stepId: `step-${steps}`, outcome: scripted?.outcome ?? 'ok', entry: { tool: call.name, kind: kindOf(call.name), coverage: [...(scripted?.coverage ?? ['exact'])], cost: { reads: readsOf(call.name), pages: 1, rows: references.length, timeMs: 1 }, references }, references, findings: [...(scripted?.findings ?? [])] };
      },
      counts: () => ({ steps, rows: steps, reads, reached: undefined }),
      takeFailedStep: () => undefined,
      analyses: [...(script.analyses ?? ALL_ANALYSES)],
    }),
    limits: { ...DEFAULT_RUN_LIMITS, ...script.limits },
    ownerId: 'owner-1',
  });
  const request = { principalId: PERSON, principalRole: 'investigator', previewOn: true, traceId: 't', audit: { record: () => undefined } as unknown as AuditSink, askClassifier: undefined as never, caseSummarizer: undefined as never } as StartRequest;
  const plan = script.plan ?? lookForMePlan(selection, patterns, PLAN_CONSTANTS, script.widen ?? NO_WIDENING, script.boundOf);
  const started = await agent.start({ request, investigationId: INVESTIGATION, descriptor: { ...AGENT_PLAN_DESCRIPTOR, patterns: consideredPatterns(patterns, PLAN_CONSTANTS) }, plan });
  if (!started.ok) throw new Error(`start ${started.code}`);
  await started.settled;
  const [row] = [...store.rows.values()];
  if (row === undefined) throw new Error('no run');
  store.failing.clear();
  const route = createAgentRunResultRoute({
    durable: () => ({ record: () => Promise.resolve() }),
    readRecord: createRunRecordReader({ store, resolveScope: async (_request, _id, mask) => ({ status: 'ok', scope: { sourceId: SOURCE, mask, policyVersion: 'p1', mappingVersion: 'm1', patternListVersion: 'list.1' } }), planVersion: AGENT_PLAN_DESCRIPTOR.version }),
    bounds: { hops: PLAN_CONSTANTS.widenHops, windowsDays: PLAN_CONSTANTS.widenWindowsDays },
  });
  const hidden = script.hidden ?? new Set<string>();
  const readElements = async (_scope: unknown, refs: ElementRefs): Promise<SummaryReading> => ({ nodes: refs.entities.filter((ref) => !hidden.has(entityViewKey(ref))).map((ref) => ({ ref })), edges: [], unresolved: 0, omitted: false, notRetrieved: { quality: 'exact', value: 0 }, uncounted: 0 }) as unknown as SummaryReading;
  const resultRequest = { principalId: PERSON, params: { id: INVESTIGATION, runId: row.id }, investigation: { id: INVESTIGATION, sourceId: SOURCE }, sourceGranted: async () => true, readElements, packPatterns: () => ({ version: 'list.1', patterns }) } as unknown as ExtensionRequest;
  const result = async (): Promise<AgentRunResultResponse> => agentRunResultResponseSchema.parse(await route.handler(resultRequest));
  const refusal = async (): Promise<unknown> => route.handler(resultRequest).then(() => undefined, (error: unknown) => error);
  return { row: row as RunRow, result, refusal, status: statusOf(row, row.endedAtMs ?? 0, true) };
}

const stepOf = (result: AgentRunResultResponse, stepKey: string) => result.steps.find((step) => step.key === stepKey);
const codesOf = (result: AgentRunResultResponse, stepKey: string) => stepOf(result, stepKey)?.outcomes.map((outcome) => outcome.code);

/** No item that was not run reads as checked: a pattern not run has no call, and a step not run has no count. */
function nothingNotRunReadsAsChecked(result: AgentRunResultResponse): void {
  for (const pattern of result.patterns) if (pattern.code !== 'pattern-called') expect(pattern.call).toBeUndefined();
  for (const step of result.steps) if (step.state === 'not run') expect(step.count).toBeUndefined();
}

describe('a run that found nothing, and what it checked (failure cases first)', () => {
  it('is finished with no lead and the dropped findings said, never found-nothing, when the findings name nothing a step returned', async () => {
    const { row, result } = await ran({ answer: (name) => (name === 'find_cycles' ? { findings: [finding('cycle', ['not-returned'])] } : undefined) });
    expect(row.state).toBe('finished');
    const answer = await result();
    expect(answer.leads).toEqual([]);
    expect(stepOf(answer, 'rank-and-group')?.outcomes).toEqual([{ code: 'dropped-no-citable-element', count: { quality: 'unknown' } }]);
  });

  it('is finished with no lead and its partial labels, never found-nothing, when a result was partial with no finding', async () => {
    const { row, result } = await ran({ answer: (name) => (name === 'find_cycles' ? { outcome: 'partial', coverage: ['lowerBound'] } : undefined) });
    expect(row.state).toBe('finished');
    const answer = await result();
    expect(stepOf(answer, 'find-cycles')).toMatchObject({ state: 'partial', coverage: ['lowerBound'] });
    expect(answer.leads).toEqual([]);
  });

  it('is finished with no lead, the lead step shown refused or failed, never found-nothing, when the ranking returned a refusal or a failure', async () => {
    for (const outcome of ['refused', 'failed'] as const) {
      const { row, result } = await ran({ answer: (name) => (name === 'rank_and_group' ? { outcome } : undefined) });
      expect(row.state).toBe('finished');
      const answer = await result();
      expect(stepOf(answer, 'rank-and-group')?.state).toBe(outcome);
      expect(answer.leads).toEqual([]);
    }
  });

  it('names every pattern not run with its own code and position, the patterns past the plan\'s limit as one over-plan-limit with their exact count', async () => {
    const patterns = [
      preset('called', 'Alpha'),
      preset('no-start', ''),
      preset('bad-form', 'Alpha', 'no-such-template'),
      preset('elsewhere', 'Beta'),
      preset('unbounded', 'Alpha'),
      preset('not-offered', 'Alpha'),
      ...Array.from({ length: 3 * PLAN_CONSTANTS.patternsMax - 6 }, (_unused, at) => preset(`more-${at}`, 'Beta')),
    ];
    const { row, result } = await ran({ patterns, boundOf: (position) => (position === 4 ? undefined : { reads: PACK_PATTERN_GATE_READS, keysPerPage: 51 }), answer: (name) => (name === 'pack_pattern_5' ? { outcome: 'not-offered' } : undefined) });
    expect(row.state).toBe('found-nothing');
    const answer = await result();
    expect(stepOf(answer, 'run-patterns')?.outcomes[0]).toEqual({ code: 'over-plan-limit', count: { quality: 'exact', value: 2 * PLAN_CONSTANTS.patternsMax } });
    expect(answer.patterns.map((pattern) => [pattern.position, pattern.code])).toEqual([
      [0, 'pattern-called'],
      [1, 'no-anchor-parameter'],
      [2, 'invalid-definition'],
      [3, 'no-anchor-in-read'],
      [4, 'cost-unknown'],
      [5, 'pattern-called'],
      [5, 'not-offered'],
      [6, 'no-anchor-in-read'],
      [7, 'no-anchor-in-read'],
    ]);
    expect(answer.patterns[0]?.call?.outcome).toBe('ok');
    nothingNotRunReadsAsChecked(answer);
  });

  it('names a pattern call the run cannot afford as over-allowance and an analysis result it did not use as result-not-used', async () => {
    const { result } = await ran({ patterns: [preset('called', 'Alpha')], limits: { reads: 1 + PLAN_CONSTANTS.readsReserve + PACK_PATTERN_GATE_READS - 1 }, answer: (name) => (name === 'find_cycles' ? { outcome: 'refused' } : undefined) });
    const answer = await result();
    expect(answer.patterns).toEqual([{ position: 0, label: 'Label called', code: 'over-allowance' }]);
    expect(codesOf(answer, 'find-cycles')).toEqual(['result-not-used']);
    nothingNotRunReadsAsChecked(answer);
  });

  it('gives an analysis a count only when it counted: a measured zero exact, a partial a lower bound, a tool not mapped none', async () => {
    const { result } = await ran({ analyses: ['find_cycles', 'rank_and_group'], answer: (name) => (name === 'find_cycles' ? { outcome: 'partial', findings: [finding('cycle', ['alpha-1'], { partial: true })], references: [SELECTED] } : undefined) });
    const answer = await result();
    expect(stepOf(answer, 'rank-and-group')?.count).toEqual({ quality: 'exact', value: 0 });
    expect(stepOf(answer, 'find-cycles')?.count).toEqual({ quality: 'lowerBound', value: 1 });
    for (const stepKey of ['flow-summary', 'shared-identifiers']) expect(stepOf(answer, stepKey)).toMatchObject({ state: 'not run', outcomes: [{ code: 'not-mapped' }] });
    nothingNotRunReadsAsChecked(answer);
  });

  it.each([
    ['a plan that throws', { plan: async () => Promise.reject(new Error('the plan broke')) }, 'plan-error'],
    ['a thrown dispatch error', { answer: (name: string) => (name === 'get_elements' ? { throws: new Error('the dispatch broke') } : undefined) }, 'dispatch-error'],
    ['a failed audit write', { answer: (name: string) => (name === 'get_elements' ? { throws: new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' }) } : undefined) }, 'audit'],
    ['a failed store write', { storeFails: 'appendEntry' as const }, 'store'],
  ] as const)('ends failed on %s, releases no result (NOT_FOUND) and shows the failed state and cause on the status', async (_name, script, cause) => {
    const { row, refusal, status } = await ran(script as Script);
    expect([row.state, row.cause]).toEqual(['failed', cause]);
    expect([status.state, status.cause]).toEqual(['failed', cause]);
    const refused = await refusal();
    expect(refused).toBeInstanceOf(ExtensionRefusal);
    expect((refused as ExtensionRefusal).code).toBe('NOT_FOUND');
    expect(row.leads).toEqual([]);
  });
});

describe('a run that found nothing, and what it checked', () => {
  it.each([
    ['nothing found', {}, [], {}],
    ['nothing found with a tool not mapped', { analyses: ['find_cycles', 'rank_and_group'] }, [], { 'flow-summary': ['not-mapped'], 'shared-identifiers': ['not-mapped'] }],
    ['nothing found with the widening stopped at the budget', { widen: WIDEN_TO_BETA, limits: { reads: 1 + PLAN_CONSTANTS.readsReserve + EXPAND_GATE_READS - 1 } }, [], { widen: ['widening-stopped-at-budget'] }],
  ] as const)('%s: found-nothing, with every step\'s state, count and outcomes from the record', async (_name, script, _unused, notes) => {
    const { row, result } = await ran(script as Script);
    expect(row.state).toBe('found-nothing');
    const answer = await result();
    expect(answer.state).toBe('found-nothing');
    expect(answer.leads).toEqual([]);
    expect(answer.steps.map((step) => step.key)).toEqual(AGENT_PLAN_DESCRIPTOR.steps.map((step) => step.key));
    expect(codesOf(answer, 'run-patterns')).toEqual(['no-pattern-defined']);
    for (const [stepKey, codes] of Object.entries(notes as Record<string, readonly string[]>)) expect(codesOf(answer, stepKey)).toEqual(codes);
    expect(stepOf(answer, 'rank-and-group')).toMatchObject({ state: 'done', count: { quality: 'exact', value: 0 } });
    expect(answer.usage.reads.used).toBe(row.usage.reads);
    expect(answer.bounds).toEqual({ hops: PLAN_CONSTANTS.widenHops, windowsDays: [...PLAN_CONSTANTS.widenWindowsDays] });
    nothingNotRunReadsAsChecked(answer);
  });

  it('says the widening stopped with the exact number of calls it made', async () => {
    const { result } = await ran({ widen: WIDEN_TO_BETA, limits: { reads: 1 + PLAN_CONSTANTS.readsReserve + EXPAND_GATE_READS - 1 } });
    expect(stepOf(await result(), 'widen')?.outcomes).toEqual([{ code: 'widening-stopped-at-budget', count: { quality: 'exact', value: 0 } }]);
  });

  it('is finished with its leads when a lead was set', async () => {
    const { row, result } = await ran({ answer: (name) => (name === 'find_cycles' ? { findings: [finding('cycle', ['alpha-1'])], references: [SELECTED] } : undefined) });
    expect(row.state).toBe('finished');
    // a cycle through one entity is a relationship back to itself: a self-loop
    expect((await result()).leads.map((lead) => lead.reason)).toEqual(['self-loop']);
  });

  it('carries the stored coverage labels of a finished run whose coverage was incomplete, and no unread number', async () => {
    const { result } = await ran({ answer: (name) => (name === 'get_elements' ? { references: [SELECTED], coverage: ['exact', 'unknown'] } : undefined) });
    const answer = await result();
    expect(stepOf(answer, 'read-selection')?.coverage).toEqual(['exact', 'unknown']);
    expect(answer).not.toHaveProperty('notRead');
  });

  it('invents no count: each count shown is the one the run stored, or unknown, and a hidden reference makes its step\'s count unknown', async () => {
    const script: Script = { answer: (name) => (name === 'find_cycles' ? { findings: [finding('cycle', ['alpha-1', 'alpha-2'])], references: [SELECTED, key('alpha-2')] } : undefined) };
    const open = await ran(script);
    const stored = new Map(open.row.summary.map((entry) => [entry.key, entry.count]));
    for (const step of (await open.result()).steps) if (step.count !== undefined) expect(step.count).toEqual(stored.get(step.key));
    const masked = await ran({ ...script, hidden: new Set([key('alpha-2')]) });
    const answer = await masked.result();
    expect(stepOf(answer, 'find-cycles')?.count).toEqual({ quality: 'unknown' });
    expect(stepOf(answer, 'read-selection')?.count).toEqual(stored.get('read-selection'));
    expect(answer.leads[0]?.references).toEqual([SELECTED]);
  });
});
