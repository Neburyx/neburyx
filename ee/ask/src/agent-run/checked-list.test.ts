import { AGENT_CHECK_NOT_RUN_REASONS, AGENT_STEP_OUTCOME_CODES, ASSISTANT_STEP_OUTCOMES, ExtensionRefusal, agentCheckedListResponseSchema, entityViewKey, type AgentCheckedListResponse, type AgentRunEntry, type ExtensionRequest, type PackPatternList } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { CHECK_OF_CODE, checkStateOf, checkedListOf, createAgentRunCheckedListRoute } from './checked-list.js';
import { DEFAULT_RUN_LIMITS, EMPTY_USAGE, stepStateOf, type RunRow, type SummaryEntry } from './model.js';
import { createMemoryAgentRunStore, type MemoryAgentRunStore } from './run-store.js';

const PERSON = '0192f000-0000-7000-8000-000000000001';
const OTHER = '0192f000-0000-7000-8000-000000000002';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const ELSEWHERE = '0192f000-0000-7000-8000-0000000000a2';
const RUN = '0192f000-0000-7000-8000-0000000000c1';
const UNKNOWN = '0192f000-0000-7000-8000-0000000000c9';
const SOURCE = 'src-1';
const PLAN = 'plan.1';
const LIST = 'list.1';

const key = (id: string): string => entityViewKey({ sourceId: SOURCE, entityType: 'Item', stableId: id });

const call = (stepId: string, stepKey: string, outcome: AgentRunEntry['outcome'] = 'ok', over: Partial<AgentRunEntry> = {}): AgentRunEntry => ({
  stepId,
  stepKey,
  tool: 'a_tool',
  kind: 'read',
  outcome,
  coverage: outcome === 'ok' || outcome === 'partial' ? ['exact'] : [],
  cost: { reads: 1, pages: 1, rows: 1, timeMs: 3 },
  references: outcome === 'ok' || outcome === 'partial' ? [key(stepId)] : [],
  ...over,
});

const step = (stepKey: string, state: SummaryEntry['state'], outcomes?: SummaryEntry['outcomes'], producesLeads = false): SummaryEntry => ({ key: stepKey, producesLeads, state, ...(outcomes === undefined ? {} : { outcomes }) });

/** The fixture run of the feature's first proof: one check completed, one partial page, one failed analysis the plan went past, one skipped step and one tool whose roles are unmapped. */
function finishedRun(over: Partial<RunRow> = {}): RunRow {
  return {
    id: RUN,
    userId: PERSON,
    investigationId: INVESTIGATION,
    sourceId: SOURCE,
    mask: false,
    policyVersion: 'p1',
    mappingVersion: 'm1',
    patternListVersion: LIST,
    planVersion: PLAN,
    state: 'finished',
    cause: undefined,
    closing: undefined,
    limits: DEFAULT_RUN_LIMITS,
    usage: { ...EMPTY_USAGE, reads: 9, steps: 6, completedCalls: 4 },
    released: true,
    startedAtMs: 1_000_000,
    deadlineAtMs: 1_060_000,
    endedAtMs: 1_010_000,
    expiresAtMs: 1_000_000 + 24 * 3_600_000,
    ownerId: 'owner-1',
    leaseUntilMs: 0,
    cancelRequested: false,
    waitStartedAtMs: undefined,
    waitExpiresAtMs: undefined,
    waitedMs: 0,
    waitDecision: undefined,
    wait: undefined,
    summary: [
      step('read-selection', 'done'),
      step('widen', 'partial'),
      step('run-patterns', 'done', [{ code: 'pattern-called', position: 0, stepId: 'step-4' }]),
      step('find-cycles', 'failed'),
      step('rank-and-group', 'done', undefined, true),
      step('flow-summary', 'not run', [{ code: 'over-allowance' }]),
      step('shared-identifiers', 'not run', [{ code: 'not-mapped' }]),
    ],
    entries: [call('step-1', 'read-selection'), call('step-2', 'widen'), call('step-3', 'widen', 'partial'), call('step-4', 'run-patterns', 'ok', { kind: 'pattern', tool: 'pack_pattern_0' }), call('step-5', 'find-cycles', 'failed', { kind: 'analysis' }), call('step-6', 'rank-and-group', 'ok', { kind: 'analysis' })],
    leads: [],
    recordCleared: false,
    closeLogged: true,
    expiryLogged: false,
    ...over,
  };
}

const PACK_A: PackPatternList = { version: LIST, patterns: [{ id: 'p0', label: 'First pattern of pack A', anchorType: 'Item', form: { kind: 'preset', template: 'shared-attribute', parameters: {} } }] };
const PACK_B: PackPatternList = { version: LIST, patterns: [{ id: 'q0', label: 'Ring of parcels', anchorType: 'Parcel', form: { kind: 'preset', template: 'shared-attribute', parameters: {} } }] };

const storeWith = (...rows: RunRow[]): MemoryAgentRunStore => {
  const store = createMemoryAgentRunStore(1_020_000);
  for (const each of rows) store.rows.set(each.id, each);
  return store;
};

function rig(store: MemoryAgentRunStore, options: { readonly principalId?: string; readonly investigationId?: string; readonly patterns?: PackPatternList } = {}) {
  const reads = { gate: 0, model: 0 };
  const route = createAgentRunCheckedListRoute({ store });
  const investigationId = options.investigationId ?? INVESTIGATION;
  const request = {
    principalId: options.principalId ?? PERSON,
    investigation: { id: investigationId, sourceId: SOURCE },
    readElements: async () => {
      reads.gate += 1;
      throw new Error('the list reads nothing');
    },
    packPatterns: () => options.patterns ?? PACK_A,
  } as unknown as ExtensionRequest;
  const list = async (runId = RUN): Promise<AgentCheckedListResponse> => agentCheckedListResponseSchema.parse(await route.handler({ ...request, params: { id: investigationId, runId } } as ExtensionRequest));
  const refusal = async (runId = RUN): Promise<{ code: string; reason: string | undefined }> => {
    const error = await route.handler({ ...request, params: { id: investigationId, runId } } as ExtensionRequest).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ExtensionRefusal);
    const refused = error as ExtensionRefusal;
    return { code: refused.code, reason: refused.reason };
  };
  return { route, reads, list, refusal };
}

const states = (answer: AgentCheckedListResponse): Record<string, string> => Object.fromEntries(answer.items.map((item) => [item.checkId, item.reason === undefined ? item.state : `${item.state}/${item.reason}`]));

describe('the checked list keeps the four states apart and says why a check did not run', () => {
  it('refuses another person\'s run, one on another investigation, an unknown, expired or unreleased run with the one identical not found', async () => {
    const expired = finishedRun({ expiresAtMs: 1_010_000 });
    const answers = [
      await rig(storeWith(finishedRun()), { principalId: OTHER }).refusal(),
      await rig(storeWith(finishedRun()), { investigationId: ELSEWHERE }).refusal(),
      await rig(storeWith(finishedRun())).refusal(UNKNOWN),
      await rig(storeWith(expired)).refusal(),
      await rig(storeWith(finishedRun({ released: false }))).refusal(),
    ];
    for (const answer of answers) expect(answer).toEqual({ code: 'NOT_FOUND', reason: undefined });
  });

  it('refuses a lost investigation with the same not found', async () => {
    const { route } = rig(storeWith(finishedRun()));
    const error = await route.handler({ principalId: PERSON, params: { id: INVESTIGATION, runId: RUN } } as unknown as ExtensionRequest).catch((caught: unknown) => caught);
    expect((error as ExtensionRefusal).code).toBe('NOT_FOUND');
  });

  it('answers one stable code and no list for a run still running or waiting', async () => {
    for (const state of ['running', 'waiting'] as const) {
      const answer = await rig(storeWith(finishedRun({ state, endedAtMs: undefined, expiresAtMs: undefined, leaseUntilMs: 2_000_000 }))).refusal();
      expect(answer).toEqual({ code: 'CONFLICT', reason: 'run-not-ended' });
    }
  });

  it('maps every outcome code of the plan through one table, and a step outcome of a call never completes a check unless it is ok', () => {
    for (const code of AGENT_STEP_OUTCOME_CODES) expect(CHECK_OF_CODE[code], code).toBeDefined();
    for (const outcome of ASSISTANT_STEP_OUTCOMES) {
      const state = checkStateOf([call('s', 'widen', outcome)], [], 'not-recorded');
      expect(state.state === 'completed', outcome).toBe(stepStateOf(outcome, false) === 'done');
      if (outcome !== 'ok') expect(state.state, outcome).not.toBe('completed');
    }
    expect(checkStateOf([call('s', 'widen', 'ok')], ['widening-cut'], 'not-mapped').state).toBe('partial');
  });

  it('lets the plan\'s code decide over a pattern call the gate refused to compile', () => {
    const run = finishedRun({ summary: [step('run-patterns', 'refused', [{ code: 'pattern-called', position: 0, stepId: 'step-4' }, { code: 'invalid-definition', position: 0 }])], entries: [call('step-4', 'run-patterns', 'invalid-arguments', { kind: 'pattern' })] });
    expect(states(checkedListOf(run, undefined))).toEqual({ 'run-patterns:0': 'not-run/invalid-definition' });
  });

  it('never shows a skipped or unsupported step as completed', () => {
    for (const code of AGENT_STEP_OUTCOME_CODES) {
      const answer = checkedListOf(finishedRun({ summary: [step('flow-summary', 'not run', [{ code }])], entries: [] }), undefined);
      for (const item of answer.items) expect(item.state, code).not.toBe('completed');
    }
  });

  it('gives a check that ran in several calls one state by one rule', () => {
    const at = (outcome: AgentRunEntry['outcome'], index: number): AgentRunEntry => call(`c-${index}`, 'widen', outcome);
    expect(checkStateOf([at('ok', 0), at('ok', 1), at('failed', 2)], [], 'not-mapped')).toEqual({ state: 'partial' });
    expect(checkStateOf([at('ok', 0), at('ok', 1)], [], 'not-mapped')).toEqual({ state: 'completed' });
    expect(checkStateOf([at('failed', 0), at('cancelled', 1), at('denied', 2)], [], 'not-mapped')).toEqual({ state: 'failed' });
    expect(checkStateOf([at('deadline', 0), at('denied', 1)], [], 'not-mapped')).toEqual({ state: 'not-run', reason: 'stopped' });
    expect(checkStateOf([at('over-ceiling', 0), at('denied', 1)], [], 'not-mapped')).toEqual({ state: 'not-run', reason: 'over-limit' });
    expect(checkStateOf([at('invalid-arguments', 0)], [], 'not-mapped')).toEqual({ state: 'not-run', reason: 'refused' });
    expect(checkStateOf([at('partial', 0)], [], 'not-mapped')).toEqual({ state: 'partial' });
    expect(checkStateOf([], ['declined'], 'not-recorded')).toEqual({ state: 'not-run', reason: 'declined' });
    expect(checkStateOf([at('ok', 0)], ['declined'], 'not-recorded')).toEqual({ state: 'partial' });
  });

  it('shows the fixture run\'s five checks in five different expected states, in the plan\'s order, with nothing read and nothing stored', async () => {
    const store = storeWith(finishedRun());
    const before = JSON.stringify([...store.rows.values()]);
    const { list, reads } = rig(store);
    const answer = await list();
    expect(answer.items.map((item) => item.checkId)).toEqual(['read-selection', 'widen', 'run-patterns:0', 'find-cycles', 'rank-and-group', 'flow-summary', 'shared-identifiers']);
    expect(states(answer)).toEqual({ 'read-selection': 'completed', widen: 'partial', 'run-patterns:0': 'completed', 'find-cycles': 'failed', 'rank-and-group': 'completed', 'flow-summary': 'not-run/over-limit', 'shared-identifiers': 'not-run/not-mapped' });
    expect(answer.items.find((item) => item.checkId === 'shared-identifiers')?.reasonClass).toBe('plan');
    expect(answer.items.find((item) => item.checkId === 'flow-summary')?.reasonClass).toBe('execution');
    expect(reads).toEqual({ gate: 0, model: 0 });
    expect(JSON.stringify([...store.rows.values()])).toBe(before);
  });

  it('gives each recorded reason its not-run reason, the patterns past the limit one item of the plan, and a check with nothing recorded no completed state', () => {
    const run = finishedRun({
      summary: [
        step('read-selection', 'done'),
        step('widen', 'not run'),
        step('run-patterns', 'done', [
          { code: 'no-anchor-parameter', position: 0 },
          { code: 'invalid-definition', position: 1 },
          { code: 'cost-unknown', position: 2 },
          { code: 'no-anchor-in-read', position: 3 },
          { code: 'declined', position: 4 },
          { code: 'confirmation-expired', position: 5 },
          { code: 'over-allowance', position: 6 },
          { code: 'over-plan-limit', count: { quality: 'exact', value: 3 } },
        ]),
        step('find-cycles', 'not run'),
      ],
      entries: [call('step-1', 'read-selection')],
    });
    expect(states(checkedListOf(run, undefined))).toEqual({
      'read-selection': 'completed',
      widen: 'not-run/not-mapped',
      'run-patterns:0': 'not-run/no-anchor-parameter',
      'run-patterns:1': 'not-run/invalid-definition',
      'run-patterns:2': 'not-run/not-offered',
      'run-patterns:3': 'not-run/no-anchor-found',
      'run-patterns:4': 'not-run/declined',
      'run-patterns:5': 'not-run/confirmation-expired',
      'run-patterns:6': 'not-run/over-limit',
      'run-patterns:past-limit': 'not-run/over-limit',
      'find-cycles': 'not-run/not-recorded',
    });
    const past = checkedListOf(run, undefined).items.find((item) => item.checkId === 'run-patterns:past-limit');
    expect(past?.reasonClass).toBe('plan');
  });

  it('says why the widening made no call', () => {
    expect(states(checkedListOf(finishedRun({ summary: [step('widen', 'not run', [{ code: 'nothing-to-widen-along' }])], entries: [] }), undefined))).toEqual({ widen: 'not-run/not-mapped' });
    expect(states(checkedListOf(finishedRun({ summary: [step('widen', 'not run', [{ code: 'no-entity-to-widen-from' }])], entries: [] }), undefined))).toEqual({ widen: 'not-run/no-anchor-found' });
    expect(states(checkedListOf(finishedRun({ summary: [step('widen', 'not run', [{ code: 'widening-stopped-at-budget', count: { quality: 'exact', value: 0 } }])], entries: [] }), undefined))).toEqual({ widen: 'not-run/over-limit' });
  });

  it('keeps a run that found nothing and a check that did not run as two facts, never one', () => {
    const run = finishedRun({ state: 'found-nothing', summary: [step('read-selection', 'done'), step('run-patterns', 'done', [{ code: 'declined', position: 0 }])], entries: [call('step-1', 'read-selection')] });
    const answer = checkedListOf(run, undefined);
    expect(answer.runState).toBe('found-nothing');
    const notRun = answer.items.filter((item) => item.state === 'not-run');
    expect(notRun).toHaveLength(1);
    for (const item of notRun) expect(AGENT_CHECK_NOT_RUN_REASONS).toContain(item.reason);
  });

  it('carries each check\'s ID and version, the pack\'s label only while its list is the run\'s, on two packs\' shapes', async () => {
    for (const pack of [PACK_A, PACK_B]) {
      const answer = await rig(storeWith(finishedRun()), { patterns: pack }).list();
      const pattern = answer.items.find((item) => item.checkId === 'run-patterns:0');
      expect(pattern?.label).toBe(pack.patterns[0]?.label);
      expect(pattern?.version).toEqual({ plan: PLAN, patternList: LIST });
      expect(answer.items.find((item) => item.checkId === 'widen')).toEqual({ checkId: 'widen', version: { plan: PLAN }, state: 'partial' });
      for (const item of answer.items) if (!item.checkId.startsWith('run-patterns:')) expect(item.label).toBeUndefined();
    }
    const stale = await rig(storeWith(finishedRun()), { patterns: { ...PACK_A, version: 'list.2' } }).list();
    expect(stale.items.find((item) => item.checkId === 'run-patterns:0')?.label).toBeUndefined();
  });

  it('answers every list in the contract\'s shape', async () => {
    const answer = await rig(storeWith(finishedRun())).list();
    expect(agentCheckedListResponseSchema.safeParse(answer).success).toBe(true);
    expect(agentCheckedListResponseSchema.safeParse({ ...answer, items: [{ ...answer.items[0], state: 'not-run' }] }).success).toBe(false);
    expect(agentCheckedListResponseSchema.safeParse({ ...answer, items: [{ ...answer.items[0], label: 'A label' }] }).success).toBe(false);
  });
});
