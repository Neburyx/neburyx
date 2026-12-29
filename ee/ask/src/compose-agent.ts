import { AGENT_ENABLED_VARIABLE, PATHS_HOPS_MAX, RUN_RANGES, RUN_VARIABLES, type AuditEvent, type AuditSink, type ConfigureContext, type ExtensionLogger, type ExtensionRequest, type ExtensionRoute, type RequestGate, type StoreContext, withheldByPolicy, sourceVersionNow, rulesFailureOf } from '@neburyx/contracts';
import { createCoverageStore, createEvidenceStore, createHostDispatch, createReadRecord, expandNamesOf, expandTool, getElementsOperation, getElementsTool, installAnalysisTools, packPatternTool, type AnalysisSettings } from '@neburyx/ee-assistant-agent';
import { createAgentRunCancelRoute } from './agent-run/cancel.js';
import { createAgentRunContinuationRoute, createAgentRunDecisionRoute } from './agent-run/continuation.js';
import { createAgentRunStartRoute, type PlannedStart } from './agent-run/start.js';
import { createAgentRuns, type AgentRunDeps, type RunDispatchContext, type ScopeResolution, type StartRequest } from './agent-run/lifecycle.js';
import { descriptorFault, type PlanDescriptor } from './agent-run/model.js';
import { createPgAgentRunStore } from './agent-run/pg-run-store.js';
import { createPgRunAuditReader, type RunAuditReader, type RunEventsReader } from './agent-run/audit-reader.js';
import type { AgentRunStore } from './agent-run/run-store.js';
import { readRunSettings, type RunSettings } from './agent-run/settings.js';
import { shownKeys } from './shown-refs.js';
import { createAgentPlanRoute } from './agent-run/plan-route.js';
import { createAgentRunCheckedListRoute } from './agent-run/checked-list.js';
import { createAgentRunResultRoute } from './agent-run/result.js';
import { createRunListBindings, createRunRecordReader } from './agent-run/record.js';
import { createSaveCheckedListRoute } from './agent-run/saved-list.js';
import type { SavedListStore } from './agent-run/saved-list-store.js';
import { createAgentRunStatusRoute } from './agent-run/status.js';
import { CEILING_LIMITS } from './assistant/host-ceilings.js';
import { readAnalysisInput } from './assistant/analysis-input.js';
import { EDGE_ROLE, NODE_ROLES } from './assistant/projection/roles.js';
import { ANALYSIS_POLICY, analysisRunnerOf, DEFAULTS as ASSISTANT_DEFAULTS, readAnalysisSettings } from './assistant/settings.js';
import { AGENT_PLAN_DESCRIPTOR, consideredPatterns, lookForMePlan, packPatternToolName, PLAN_CONSTANTS, selectionOf, widenScopeOf } from './agent/plan.js';

type Env = Readonly<Record<string, string | undefined>>;

/** Why the agent cannot be configured: no source in the mapping, no plan for the sources, or a steps setting below the plan's step keys. */
type NotConfiguredCause = 'no-source' | 'no-plan' | 'steps';

interface AgentConfiguration {
  readonly settings: RunSettings;
  readonly analysis: AnalysisSettings;
  readonly descriptor: PlanDescriptor;
}

/** The agent after `configure`: not composed (not wanted), unavailable with the reason `not configured`, or configured. */
export type AgentState = { readonly status: 'off' } | { readonly status: 'not-configured'; readonly cause: NotConfiguredCause } | { readonly status: 'configured'; readonly configuration: AgentConfiguration };

export type AgentConfigureOutcome = { readonly ok: true; readonly state: AgentState } | { readonly ok: false; readonly problems: readonly string[] };

/** The plan the agent is configured with; a test gives another to see an unbuildable or oversized plan. */
export interface AgentPlanSource {
  readonly descriptor: (sourceIds: readonly string[]) => PlanDescriptor | undefined;
}

const DEFAULT_AGENT_PLAN: AgentPlanSource = { descriptor: () => AGENT_PLAN_DESCRIPTOR };

/**
 * Configures the agent for one start: its settings (the run settings, the heavy share and the analysis runner's settings, by the assistant's own rules) and whether it can run here. A setting that is not valid is a problem whatever the
 * switch says; an agent that cannot be configured is unavailable unless the operator set the switch `on`, which makes it a problem that names the switch and no value.
 */
export function configureAgent(env: Env, context: ConfigureContext, plan: AgentPlanSource = DEFAULT_AGENT_PLAN): AgentConfigureOutcome {
  if (context.agent?.wanted !== true) return { ok: true, state: { status: 'off' } };
  const run = readRunSettings(env);
  const analysis = readAnalysisSettings(env);
  const problems = [...(run.ok ? [] : run.problems), ...(analysis.ok ? [] : analysis.problems)];
  if (!run.ok || !analysis.ok) return { ok: false, problems };
  const descriptor = context.sourceIds.length === 0 ? undefined : plan.descriptor(context.sourceIds);
  const cause: NotConfiguredCause | undefined = context.sourceIds.length === 0 ? 'no-source' : descriptor === undefined ? 'no-plan' : descriptorFault(descriptor, run.settings.limits.steps) === undefined ? undefined : 'steps';
  if (cause !== undefined || descriptor === undefined) {
    if (context.agent.explicit) return { ok: false, problems: [`${AGENT_ENABLED_VARIABLE} is on but the agent cannot be configured`] };
    return { ok: true, state: { status: 'not-configured', cause: cause ?? 'no-plan' } };
  }
  return { ok: true, state: { status: 'configured', configuration: { settings: run.settings, analysis: analysis.settings, descriptor } } };
}

/** The test hooks of the agent's stores: a test gives stores that open no connection and records the order they close in. */
export interface AgentStoreFactories {
  readonly runStore?: (context: StoreContext) => AgentRunStore & { close(): Promise<void> };
  readonly auditReader?: (context: StoreContext) => { readonly read: RunAuditReader; readonly events?: RunEventsReader; close(): Promise<void> };
}

export interface AgentRuntimeParts {
  readonly configuration: AgentConfiguration;
  readonly context: StoreContext;
  readonly durable: () => AuditSink | undefined;
  readonly queued: () => AuditSink | undefined;
  readonly logger: () => ExtensionLogger | undefined;
  readonly stores?: AgentStoreFactories;
  /** The saved checked lists, opened with the extension's stores; absent, no list can be saved. */
  readonly savedLists?: SavedListStore;
  readonly now?: () => number;
  /** A test hook: the lifecycle's own members, to see each is the configured one, and the runs it composed, to decide a wait and verify a run as the owner. */
  readonly onCompose?: (deps: AgentRunDeps, runs: ReturnType<typeof createAgentRuns>) => void;
}

export interface AgentRuntime {
  readonly runs: ReturnType<typeof createAgentRuns>;
  readonly routes: readonly ExtensionRoute[];
  /** Ends every run this process owns, each with its closing event, then closes the run store and the audit reader. */
  readonly stop: () => Promise<void>;
}

/** The version a run is bound to when the application gives no pattern list. */
const NO_PATTERN_LIST = 'none';

/** The codes with which the application's checks refuse a person; anything else they throw is a fault. */
const REFUSAL_CODES: ReadonlySet<unknown> = new Set(['NOT_FOUND', 'CONFLICT', 'ACCESS_DENIED', 'UNAUTHENTICATED']);

/** A refusal that says the source cannot be served now takes nothing from the person, so it is told apart from a refusal of them and from a fault; an unreadable record of the type rules is no answer at all and is thrown. */
const refusedScope = (error: unknown): ScopeResolution => {
  if (rulesFailureOf(error) === 'unread') throw error;
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  if (code === 'SOURCE_UNAVAILABLE') return { status: 'unavailable' };
  return REFUSAL_CODES.has(code) ? { status: 'not-available' } : { status: 'not-available', fault: true };
};

/** The scope of a run from its start request: the investigation the route bound, the caller's policy and the mapping's versions now, and the mask the start asked for. A source that cannot be served now is `unavailable`; an investigation or a source the caller may no longer read, and any other part that cannot be read, is the one identical not-available. */
async function resolveRunScope(request: StartRequest, investigationId: string): Promise<ScopeResolution> {
  const bound = request.investigation;
  if (bound === undefined || bound.id !== investigationId || request.policyVersion === undefined || request.mappingVersion === undefined || request.investigationReadable === undefined || request.sourceReadable === undefined) return { status: 'not-available' };
  let policyVersion: string;
  try {
    await request.investigationReadable(investigationId, bound.sourceId);
    if (!(await request.sourceReadable(bound.sourceId))) return { status: 'not-available' };
    // the grant can go between the look at the source and the look at its version: the refusal is then the decision it is
    policyVersion = await request.policyVersion(bound.sourceId);
  } catch (error) {
    return refusedScope(error);
  }
  const body = request.body;
  const mask = typeof body === 'object' && body !== null && Object.getOwnPropertyDescriptor(body, 'mask')?.value === true;
  return { status: 'ok', scope: { sourceId: bound.sourceId, mask, policyVersion, mappingVersion: request.mappingVersion(bound.sourceId), patternListVersion: request.packPatterns?.(bound.sourceId).version ?? NO_PATTERN_LIST } };
}

/** The scope a stored record is checked against: the run's scope now, with the mask it was bound to, since a read of a record has no start body; a record made without the mask of a person the policy masks is out of its scope. */
export async function resolveRecordScope(request: StartRequest, investigationId: string, boundMask: boolean): Promise<ScopeResolution> {
  const resolved = await resolveRunScope(request, investigationId);
  return resolved.status === 'ok' ? { status: 'ok', scope: { ...resolved.scope, mask: boundMask || (await withheldByPolicy(request, boundMask)) } } : resolved;
}

/** The ceilings the run's dispatch checks: the steps are the run's own setting and range, the per-read bounds the assistant's. */
const RUN_CEILING_LIMITS = { ...CEILING_LIMITS, steps: { setting: RUN_VARIABLES.steps, max: RUN_RANGES.steps.max } };

/** Every member of a request that reaches the gate, one entry each, so a member added to the gate cannot be left out: none of the start request's own is ever called by a run. */
const GATE_MEMBER_SET = { readElements: true, readSourceElements: true, askRunner: true, askSourceReadable: true, investigationReadable: true, investigationIdentity: true, investigationAnchor: true, askPatterns: true, askPatternFind: true, policyVersion: true, sourceReadable: true, mayReveal: true, sourceGranted: true, checkStored: true, policyMasks: true, hiddenTypesNow: true } as const satisfies Record<keyof RequestGate, true>;
const GATE_MEMBERS = Object.keys(GATE_MEMBER_SET) as (keyof RequestGate)[];

/**
 * The request a run's tools read through: the start request with its gate members built again for the same caller with the run's own trace and signal, so a read of the run carries the run's trace and stops on the run's signal, never the
 * request's. A request that cannot build them again gives a run that cannot read, which ends as a dispatch error.
 */
function runRequestOf(request: ExtensionRequest): ExtensionRequest {
  const gate = request.gateFor?.({ traceId: request.traceId, signal: request.signal });
  if (gate === undefined) throw new Error('the request cannot build its gate members for a run');
  const kept: Record<string, unknown> = { ...request };
  for (const member of GATE_MEMBERS) delete kept[member];
  delete kept['gateFor'];
  return { ...(kept as unknown as ExtensionRequest), ...gate };
}

/**
 * The dispatch of one run: bound to the run's scope, request (the run's own trace and signal, the gate members built again for them), deadline and ceilings, its run ceilings the run's limits. The per-read bounds (pages, concurrent reads,
 * references a call) are the assistant's defaults, which the agent's own tools keep. It holds the plan's tools: the read of elements.
 */
function createRunDispatch(durable: () => AuditSink | undefined, analysis: AnalysisSettings, logger: () => ExtensionLogger | undefined): AgentRunDeps['createDispatch'] {
  return (context: RunDispatchContext) => {
    const { sourceId } = context.scope;
    const request = runRequestOf(context.request);
    // the run's read record admits only what the gate returned to a step; the analyses read their input from it and from nothing else
    const record = createReadRecord();
    const elements = getElementsTool({ sourceId, record: createEvidenceStore(durable).record, countsReturned: request.hiddenTypes?.(sourceId) !== undefined });
    // the widening's one read: one hop of one neighbour type, one page of the plan's size, over the names the mapping lists
    const coverage = createCoverageStore(durable);
    const expand = expandTool({ sourceId, names: expandNamesOf(context.request.typeDescriptions?.(sourceId)), record: coverage.record, pageSize: PLAN_CONSTANTS.widenPage });
    // the pack's patterns the plan considers, from the list the run is bound to: a list that changed since the start offers none, and the gate would refuse it too
    const list = context.request.packPatterns?.(sourceId);
    const bound = list !== undefined && list.version === context.scope.patternListVersion ? list.patterns.slice(0, consideredPatterns(list.patterns, PLAN_CONSTANTS)) : [];
    const patterns = bound.map((pattern, position) => packPatternTool({ position, name: packPatternToolName(position), pattern, listVersion: list?.version ?? '', sourceId, pageSize: PLAN_CONSTANTS.patternPage, record: coverage.record }));
    const dispatch = createHostDispatch({
      request,
      scope: context.scope,
      durable,
      ceilings: { steps: context.limits.steps, reads: context.limits.reads, pages: ASSISTANT_DEFAULTS.maxPages, concurrentReads: ASSISTANT_DEFAULTS.concurrentReads, references: ASSISTANT_DEFAULTS.maxReferences, hops: PATHS_HOPS_MAX, rows: context.limits.rows },
      limits: RUN_CEILING_LIMITS,
      deadline: context.deadline,
      runCeilings: context.runCeilings,
      usage: context.usage,
      operations: [getElementsOperation(), ...(expand === undefined ? [] : [expand.operation]), ...patterns.map((pattern) => pattern.operation)],
      bindings: { get_elements: { operation: 'get_elements' }, ...(expand === undefined ? {} : { expand: { operation: 'expand_neighbours' } }), ...Object.fromEntries(patterns.map((pattern) => [pattern.name, { operation: pattern.operationName }])) },
      // each page is admitted against the keys the run may still record
      record,
      checkedRecord: true,
      referencesLeft: context.referencesLeft,
      // a step that failed for no reason a code names leaves a value-free line to find it by
      onFault: (fault) => logger()?.warn({ event: 'agent.step_unexpected_error', traceId: request.traceId, ...fault }, 'a step of an agent run failed for a reason no code names'),
    });
    const implementation = dispatch.readTool(elements.spec);
    const added = implementation !== undefined && dispatch.addTool({ implementation: elements.wrap(implementation), kind: 'read', operation: 'get_elements', rowsAtMost: elements.rowsAtMost, counts: elements.counts });
    if (!added) throw new Error('the read of elements cannot be registered for the run');
    if (expand !== undefined) {
      const reader = dispatch.readTool(expand.spec);
      const offered = reader !== undefined && dispatch.addTool({ implementation: expand.wrap(reader), kind: 'read', operation: 'expand_neighbours', rowsAtMost: expand.rowsAtMost, resolve: expand.resolve, counts: expand.counts, names: expand.names, reads: expand.reads, keysPerPage: 2 * PLAN_CONSTANTS.widenPage });
      if (!offered) throw new Error('the widening read cannot be registered for the run');
    }
    for (const pattern of patterns) {
      const reader = dispatch.readTool(pattern.spec);
      const offered = reader !== undefined && dispatch.addTool({ implementation: reader, kind: 'pattern', operation: pattern.operationName, rowsAtMost: pattern.rowsAtMost, reads: pattern.reads, keysPerPage: pattern.keysPerPage, findings: pattern.findings });
      if (!offered) throw new Error('a pattern of the pack cannot be registered for the run');
    }
    // the analyses the source's roles allow, over the process's one analysis runner and its settings; the input is what the gate returned to the run's earlier steps, read again through the gate in chunks charged to the run's reads, never a key of a view
    const { limits } = analysis;
    const inputScope = { sourceId, investigationId: context.scope.investigationId, mask: context.scope.mask };
    const { installed } = installAnalysisTools({
      dispatch,
      sourceId,
      analysisRoles: request.analysisRoles,
      settings: analysis,
      policy: ANALYSIS_POLICY,
      runner: analysisRunnerOf(analysis),
      readInput: (access) => readAnalysisInput({ request, scope: inputScope, viewKeys: [], recorded: access.recorded, roles: access.roles, limits: { maxElements: limits.maxElements, maxEdges: limits.maxEdges }, charge: access.charge, release: access.release, signal: access.signal, tool: access.tool, relationshipsKnownNone: context.noted('widened-to-none'), wideningCut: context.noted('widening-stopped-at-budget') || context.noted('widening-cut'), onFault: (fault) => logger()?.warn({ event: 'agent.analysis_input_unexpected_error', traceId: request.traceId, tool: access.tool, ...fault }, 'the input of an analysis of an agent run failed for a reason no code names') }),
      record,
      coverage,
      roles: { actorRole: NODE_ROLES.actor, identifierRole: NODE_ROLES.identifier, linkRole: EDGE_ROLE },
      findings: true,
    });
    return Object.assign(dispatch, { analyses: installed });
  };
}

/** The keys of the selection without those of elements the person's view of the source does not hold. */
export const keysInView = (selection: readonly string[], sourceId: string, request: StartRequest): readonly string[] => shownKeys(selection, sourceId, request.hiddenTypes?.(sourceId));

/** The plan of one start, under the configured heavy share, for the keys of the selection on the investigation's source, over the pack's patterns of that source as the application gives them now, with the version of that list. */
const planOfWith = (heavyStepPercent: number) => (selection: readonly string[], sourceId: string, request: StartRequest): PlannedStart | undefined => {
  const read = selectionOf(selection, sourceId);
  if (read === undefined) return undefined;
  const list = request.packPatterns?.(sourceId);
  const patterns = list?.patterns ?? [];
  const widen = widenScopeOf(request.analysisRoles?.(sourceId), request.typeDescriptions?.(sourceId), request.relationshipEnds?.(sourceId), patterns, new Date().toISOString().slice(0, 10));
  return { plan: lookForMePlan(read, patterns, PLAN_CONSTANTS, widen, undefined, heavyStepPercent, request.hiddenTypes?.(sourceId) !== undefined), patterns: consideredPatterns(patterns, PLAN_CONSTANTS), patternListVersion: list?.version ?? NO_PATTERN_LIST };
};

/** Opens the agent's own stores (the run store and the run audit reader, each with its pool), composes the lifecycle over the attached audit writers and builds the start, status and Cancel routes. */
export function openAgentRuntime(parts: AgentRuntimeParts): AgentRuntime {
  const { configuration, context } = parts;
  const store = (parts.stores?.runStore ?? createPgAgentRunStore)(context);
  const reader = (parts.stores?.auditReader ?? createPgRunAuditReader)(context);
  const queue = (event: AuditEvent): void => {
    const sink = parts.queued();
    if (sink === undefined) return;
    sink.record(event).catch(() => parts.logger()?.warn({ event: 'agent.queued_event_failed' }, 'a loss-tolerant event of an agent run could not be queued'));
  };
  const deps: AgentRunDeps = {
    store,
    durable: parts.durable,
    queue,
    resolveScope: resolveRunScope,
    createDispatch: createRunDispatch(parts.durable, configuration.analysis, parts.logger),
    limits: configuration.settings.limits,
    waitExpiryMs: configuration.settings.waitExpiryMs,
    ownerId: context.newId(),
    runEvents: reader.read,
    ...(context.auditWriteTimeoutMs === undefined ? {} : { auditWriteTimeoutMs: context.auditWriteTimeoutMs }),
    ...(parts.now === undefined ? {} : { now: parts.now }),
  };
  const runs = createAgentRuns(deps);
  parts.onCompose?.(deps, runs);
  // the status route refuses a run the policy withholds before it asks, so the current mask of a run is the one it was bound to
  const currentBinding = async (request: ExtensionRequest, sourceId: string, boundMask: boolean) => {
    const policyVersion = await sourceVersionNow(request, sourceId);
    return policyVersion === undefined || request.mappingVersion === undefined ? undefined : { policyVersion, mappingVersion: request.mappingVersion(sourceId), mask: boundMask };
  };
  const readRecord = createRunRecordReader({ store, resolveScope: resolveRecordScope, expire: runs.expire, planVersion: configuration.descriptor.version });
  const routes = [
    createAgentPlanRoute({ descriptor: configuration.descriptor, limits: configuration.settings.limits }),
    createAgentRunStartRoute({ start: runs.start, refuseUnplanned: runs.refuseUnplanned, cancel: runs.cancel, descriptor: configuration.descriptor, planOf: planOfWith(configuration.settings.heavyStepPercent), keysInView, durable: parts.durable }),
    createAgentRunStatusRoute({ store, reap: runs.reap, expire: runs.expire, currentBinding }),
    createAgentRunCancelRoute({ store, cancel: runs.cancel, reap: runs.reap }),
    createAgentRunContinuationRoute({ store, resolveScope: resolveRecordScope }),
    createAgentRunDecisionRoute({ store, resolveScope: resolveRecordScope, decide: runs.decide, accessLost: runs.accessLost, durable: parts.durable }),
    createAgentRunCheckedListRoute({ store, durable: parts.durable, expire: runs.expire, reap: runs.reap, bindingsOf: createRunListBindings({ resolveScope: resolveRecordScope, planVersion: configuration.descriptor.version }), ...(reader.events === undefined ? {} : { runEvents: reader.events }) }),
    createAgentRunResultRoute({ readRecord, durable: parts.durable, bounds: { hops: PLAN_CONSTANTS.widenHops, windowsDays: PLAN_CONSTANTS.widenWindowsDays, flowWindow: PLAN_CONSTANTS.flowWindow } }),
    ...(parts.savedLists === undefined ? [] : [createSaveCheckedListRoute({ runs: store, readRecord, lists: parts.savedLists, durable: parts.durable, newId: context.newId })]),
  ];
  let stopping: Promise<void> | undefined;
  const stop = (): Promise<void> =>
    (stopping ??= runs.shutdown().then(() =>
      Promise.allSettled([store.close(), reader.close()]).then((results) => {
        const failed = results.find((result) => result.status === 'rejected');
        if (failed?.status === 'rejected') throw failed.reason;
      }),
    ));
  return { runs, routes, stop };
}
