import { ExtensionRefusal, agentCheckedListResponseSchema, entityViewKey, type AgentCheckedListResponse, type AgentRunEntry, type ExtensionRequest, type PackPatternList } from '@neburyx/contracts';
import { createAgentRunCheckedListRoute } from './checked-list.js';
import { DEFAULT_RUN_LIMITS, EMPTY_USAGE, type RunRow, type SummaryEntry } from './model.js';
import { createMemoryAgentRunStore, type MemoryAgentRunStore } from './run-store.js';

/** The fixtures of the checked list's suites: a finished run of the feature's first proof, two packs' pattern lists and the route over the in-memory store. */
export const PERSON = '0192f000-0000-7000-8000-000000000001';
export const OTHER = '0192f000-0000-7000-8000-000000000002';
export const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
export const ELSEWHERE = '0192f000-0000-7000-8000-0000000000a2';
export const RUN = '0192f000-0000-7000-8000-0000000000c1';
export const UNKNOWN = '0192f000-0000-7000-8000-0000000000c9';
export const SOURCE = 'src-1';
export const PLAN = 'plan.1';
export const LIST = 'list.1';

export const key = (id: string): string => entityViewKey({ sourceId: SOURCE, entityType: 'Item', stableId: id });

export const call = (stepId: string, stepKey: string, outcome: AgentRunEntry['outcome'] = 'ok', over: Partial<AgentRunEntry> = {}): AgentRunEntry => ({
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

export const step = (stepKey: string, state: SummaryEntry['state'], outcomes?: SummaryEntry['outcomes'], producesLeads = false): SummaryEntry => ({ key: stepKey, producesLeads, state, ...(outcomes === undefined ? {} : { outcomes }) });

/** The fixture run of the feature's first proof: one check completed, one partial page, one failed analysis the plan went past, one skipped step and one tool whose roles are unmapped. */
export function finishedRun(over: Partial<RunRow> = {}): RunRow {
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

export const PACK_A: PackPatternList = { version: LIST, patterns: [{ id: 'p0', label: 'First pattern of pack A', anchorType: 'Item', form: { kind: 'preset', template: 'shared-attribute', parameters: {} } }] };
export const PACK_B: PackPatternList = { version: LIST, patterns: [{ id: 'q0', label: 'Ring of parcels', anchorType: 'Parcel', form: { kind: 'preset', template: 'shared-attribute', parameters: {} } }] };

export const storeWith = (...rows: RunRow[]): MemoryAgentRunStore => {
  const store = createMemoryAgentRunStore(1_020_000);
  for (const each of rows) store.rows.set(each.id, each);
  return store;
};

export function rig(store: MemoryAgentRunStore, options: { readonly principalId?: string; readonly investigationId?: string; readonly patterns?: PackPatternList } = {}) {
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
    if (!(error instanceof ExtensionRefusal)) throw new Error('the route answered where it should have refused');
    const refused = error;
    return { code: refused.code, reason: refused.reason };
  };
  return { route, reads, list, refusal };
}

export const states = (answer: AgentCheckedListResponse): Record<string, string> => Object.fromEntries(answer.items.map((item) => [item.checkId, item.reason === undefined ? item.state : `${item.state}/${item.reason}`]));
