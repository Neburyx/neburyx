import { entityViewKey, ExtensionRefusal, type AuditEvent, type AuditSink, type ExtensionRequest, type PackPattern } from '@neburyx/contracts';
import { assert } from 'vitest';
import { PACK_PATTERN_GATE_READS, PACK_PATTERN_MATCH_KEYS } from '@neburyx/ee-assistant-agent';
import { checkedAuditSink } from '@neburyx/contracts/testing';
import { createAgentRuns, type RunDispatchContext, type RunPlan, type ScopeResolution, type StartRequest } from '../agent-run/lifecycle.js';
import { DEFAULT_RUN_LIMITS, type RunLimits, type RunRow } from '../agent-run/model.js';
import { createMemoryAgentRunStore, type MemoryAgentRunStore } from '../agent-run/run-store.js';
import { rowEvidence } from '../agent-run/run-test-support.js';
import { AGENT_PLAN_DESCRIPTOR, lookForMePlan, PLAN_CONSTANTS, type PatternBound, type PlanSelection } from '../agent/plan.js';

// The heavy-call rig of the agent's fixed plan, for tests: the real lifecycle and plan over a dispatch that counts every call (the rig's gate), holds the continuation of a probe that answered `waited`, and counts each resume by decision.

export const SOURCE = 'demo';
export const PERSON = '0192f000-0000-7000-8000-000000000001';
export const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
export const SELECTED_ID = 'Kq739184265137';
const key = (id: string) => entityViewKey({ sourceId: SOURCE, entityType: 'Alpha', stableId: id });
export const SELECTED = key(SELECTED_ID);
export const selection: PlanSelection = { entities: [{ sourceId: SOURCE, entityType: 'Alpha', stableId: SELECTED_ID }], relationships: [] };
const LABEL = 'Zr582047391626 label';
export const preset = (id: string): PackPattern => ({ id, label: LABEL, anchorType: 'Alpha', form: { kind: 'preset', template: 'shared-attribute', parameters: { anchor: 'Alpha', attribute: 'Gamma', via: 'LINKS' } } }) as PackPattern;
export const KEYS_PER_PAGE = 1 + PLAN_CONSTANTS.patternPage * PACK_PATTERN_MATCH_KEYS;
/** The scope the rig's runs are bound to. */
export const RIG_SCOPE = { sourceId: SOURCE, mask: false, policyVersion: 'p1', mappingVersion: 'm1', patternListVersion: 'list.1' };
export const ANALYSES = ['find_cycles', 'rank_and_group', 'flow_summary', 'shared_identifiers'];
/** A pattern call of the pack's tool reads at most this, as its registered tool declares it. */
export const PATTERN_READS = PACK_PATTERN_GATE_READS;
/** The run's reads at which, after the selection read (one unit), a pattern call is heavy under the default share and still fits beside the plan's reserve. */
export const HEAVY_READS = 1 + PATTERN_READS + PLAN_CONSTANTS.readsReserve;

type Coverage = 'exact' | 'estimated' | 'lowerBound' | 'unknown';
export interface Script {
  readonly patterns?: readonly PackPattern[];
  readonly limits?: Partial<RunLimits>;
  readonly heavyStepPercent?: number;
  readonly boundOf?: (position: number) => PatternBound | undefined;
  /** A pattern call the operation answers heavy after its probe: its probe is read and charged, and its continuation is held. */
  readonly probeWaits?: (position: number) => boolean;
  /** The coverage of the resumed call's answer. */
  readonly resumedCoverage?: readonly Coverage[];
  readonly plan?: RunPlan;
  readonly waitExpiryMs?: number;
  /** A probe that answers `waited` with no continuation the lifecycle can find. */
  readonly nothingHeld?: boolean;
  /** The run's scope as the lifecycle resolves it now, at its start and at each heartbeat; absent, `RIG_SCOPE`. */
  readonly scope?: () => ScopeResolution;
  /** The durable audit writer of the run; absent, one that keeps nothing. */
  readonly durable?: () => AuditSink | undefined;
}

/** The real lifecycle over a dispatch that counts every call it is asked to make (the rig's gate), holds the continuation of a probe that answered `waited`, and counts each resume of it by decision. */
export async function heavyRig(script: Script = {}, store: MemoryAgentRunStore = createMemoryAgentRunStore()) {
  let steps = 0;
  let reads = 0;
  const gate: string[] = [];
  const resumes: { readonly waitId: string; readonly decision: string }[] = [];
  const held = new Map<string, string>();
  /** The scope each dispatch of the run was built with: the run's investigation, source, mask and pattern list. */
  const scopes: RunDispatchContext['scope'][] = [];
  const patterns = script.patterns ?? [preset('p0')];
  const answer = (name: string, stepId: string, outcome: 'ok' | 'waited', coverage: readonly Coverage[]) => {
    const references = name === 'get_elements' ? [SELECTED] : [];
    return { text: 't', stepId, outcome, entry: { tool: name, kind: name === 'get_elements' ? ('read' as const) : name.startsWith('pack_pattern_') ? ('pattern' as const) : ('analysis' as const), coverage: [...coverage], cost: { reads: name.startsWith('pack_pattern_') ? PATTERN_READS : 1, pages: 1, rows: references.length, timeMs: 1 }, references }, references, findings: [] };
  };
  const charge = (name: string): void => {
    steps += 1;
    reads += name.startsWith('pack_pattern_') ? PATTERN_READS : 1;
    gate.push(name);
  };
  const deps = {
    store,
    runEvents: rowEvidence(store),
    durable: () => {
      const writer = script.durable === undefined ? { record: async (_event: AuditEvent) => undefined } : script.durable();
      return writer === undefined ? undefined : checkedAuditSink<AuditSink>(writer);
    },
    queue: () => undefined,
    resolveScope: (): Promise<ScopeResolution> => Promise.resolve(script.scope?.() ?? { status: 'ok' as const, scope: RIG_SCOPE }),
    createDispatch: (context: RunDispatchContext) => {
      scopes.push(context.scope);
      return {
        run: async (call: { readonly name: string }) => {
          charge(call.name);
          const position = call.name.startsWith('pack_pattern_') ? Number(call.name.slice('pack_pattern_'.length)) : undefined;
          if (position !== undefined && script.probeWaits?.(position) === true) {
            const waitId = `wait-${steps}`;
            held.set(waitId, call.name);
            return answer(call.name, `step-${steps}`, 'waited', ['lowerBound']);
          }
          return answer(call.name, `step-${steps}`, 'ok', ['exact']);
        },
        waits: () => (script.nothingHeld === true ? [] : [...held.entries()].map(([waitId, tool]) => ({ waitId, tool, detail: {} }))),
        resume: async (waitId: string, decision: 'confirm' | 'skip' | 'cancel') => {
          resumes.push({ waitId, decision });
          const tool = held.get(waitId);
          if (tool === undefined) return { status: 'unknown-wait' as const };
          held.delete(waitId);
          if (decision !== 'confirm') return { status: decision === 'skip' ? ('skipped' as const) : ('cancelled' as const) };
          charge(tool);
          return { status: 'resumed' as const, ...answer(tool, `step-${steps}`, 'ok', script.resumedCoverage ?? ['exact']) };
        },
        counts: () => ({ steps, rows: steps, reads, reached: undefined }),
        takeFailedStep: () => undefined,
        analyses: ANALYSES,
      };
    },
    limits: { ...DEFAULT_RUN_LIMITS, ...script.limits },
    ...(script.waitExpiryMs === undefined ? {} : { waitExpiryMs: script.waitExpiryMs }),
    ownerId: 'owner-1',
  };
  const agent = createAgentRuns(deps);
  const request = { principalId: PERSON, principalRole: 'investigator', previewOn: true, traceId: 't', audit: checkedAuditSink<AuditSink>({ record: async () => undefined }), askClassifier: undefined as never, caseSummarizer: undefined as never } as StartRequest;
  const plan = script.plan ?? lookForMePlan(selection, patterns, PLAN_CONSTANTS, undefined, script.boundOf, script.heavyStepPercent);
  const started = await agent.start({ request, investigationId: INVESTIGATION, descriptor: { ...AGENT_PLAN_DESCRIPTOR, patterns: patterns.length }, plan });
  if (!started.ok) throw new Error(`start ${started.code}`);
  const row = (): RunRow => {
    const found = store.rows.get(started.runId);
    if (found === undefined) throw new Error('no run');
    return found;
  };
  /** Waits until the run waits through its plan's handle, and answers what the investigator is shown. */
  const waiting = async () => {
    // yields to the run until it waits through its plan's handle; a timer the test fakes is not used
    for (let turn = 0; turn < 10_000; turn += 1) {
      const described = agent.waiting(started.runId);
      if (described !== undefined) return described;
      await new Promise((resolve) => setImmediate(resolve));
    }
    throw new Error('the run never waited');
  };
  const stepOf = (stepKey: string) => row().summary.find((step) => step.key === stepKey);
  const patternCalls = () => gate.filter((name) => name.startsWith('pack_pattern_'));
  return { agent, store, deps, scopes, runId: started.runId, settled: started.settled, gate, resumes, row, waiting, stepOf, patternCalls, reads: () => reads };
}

/** A request of the person to a route of the run: the host has resolved the investigation of the path, unless `investigationId` is `null` (the person may not see it). */
export const routeRequest = (runId: string, body: unknown, over: { readonly principalId?: string; readonly investigationId?: string | null } = {}): ExtensionRequest =>
  ({
    principalId: over.principalId ?? PERSON,
    principalRole: 'investigator',
    params: { id: over.investigationId ?? INVESTIGATION, runId },
    query: {},
    policyMasks: async () => false,
    sourceGranted: async () => true,
    ...(over.investigationId === null ? {} : { investigation: { id: over.investigationId ?? INVESTIGATION, sourceId: RIG_SCOPE.sourceId } }),
    body,
  }) as unknown as ExtensionRequest;

/** The refusal a route answered, as the host would send it; a route that answered is an error. */
export async function refusalOf(promise: Promise<unknown>): Promise<{ readonly code: string; readonly reason: unknown; readonly message: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ExtensionRefusal) return { code: error.code, reason: error.reason, message: error.message };
    throw error;
  }
  // an assertion, so that a route which no longer refuses is told from a test that broke
  return assert.fail('the route did not refuse');
}
