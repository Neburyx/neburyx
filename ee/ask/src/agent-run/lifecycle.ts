import { randomUUID } from 'node:crypto';
import { agentRunEntrySchema, agentRunLeadsSchema, AGENT_RUN_MAX_LEADS, ExtensionRefusal, type AgentRunEntry, type AgentRunLead, type AuditEvent, type AuditResult, type AuditSink, type ExtensionRequest } from '@neburyx/contracts';
import type { createHostDispatch } from '@neburyx/ee-assistant-agent';
import { z } from 'zod';
import {
  combineStepStates,
  descriptorFault,
  EMPTY_USAGE,
  HEARTBEAT_MS,
  initialSummary,
  sumCounts,
  RETENTION_MS,
  STATUS_WINDOW_MS,
  type EndedState,
  type PlanDescriptor,
  type RunBinding,
  type RunCause,
  type RunLimits,
  type RunUsage,
  type StepCount,
  type StepState,
  type SummaryEntry,
} from './model.js';
import { DEFAULT_WAIT_EXPIRY_MS } from './settings.js';
import { AgentRunStoreError, type AgentRunStore } from './run-store.js';

type HostDispatch = ReturnType<typeof createHostDispatch>;
export type StepRequest = Parameters<HostDispatch['run']>[0];
type StepControl = Parameters<HostDispatch['run']>[1];

export const RUN_STARTED_ACTION = 'agent.run.started';
export const RUN_CLOSED_ACTION = 'agent.run.closed';
export const RUN_REFUSED_ACTION = 'agent.run.refused';

/** What a plan answers when it finishes: the plan's own declaration, never inferred by the run. */
export type PlanResult = 'finished' | 'found-nothing';

export type StepAnswer = { readonly ok: true; readonly text: string; readonly stepId: string; readonly outcome: Awaited<ReturnType<HostDispatch['run']>>['outcome'] } | { readonly ok: false; readonly code: 'undeclared-key' | 'run-stopped' };

/** What a plan gets: the one way to take a step. Every call is made through the run's dispatch, under one declared key. */
export interface RunHandle {
  readonly signal: AbortSignal;
  step(key: string, call: StepRequest): Promise<StepAnswer>;
  /** Sets the leads of the run's record: value-free reason codes and references the record already holds. Answers the reason it refused, never a partial write. */
  setLeads(leads: readonly AgentRunLead[]): Promise<{ readonly ok: true } | { readonly ok: false; readonly code: 'invalid-leads' | 'record-size' | 'run-stopped' }>;
}

export type RunPlan = (run: RunHandle) => Promise<PlanResult>;

/** The request of the person who starts a run, without the signal of that request: a run outlives it and has a signal of its own. */
export type StartRequest = Omit<ExtensionRequest, 'signal'>;

export interface StartInput {
  readonly request: StartRequest;
  readonly investigationId: string;
  readonly descriptor: PlanDescriptor;
  readonly plan: RunPlan;
}

export type ScopeResolution = { readonly status: 'ok'; readonly scope: Omit<RunBinding, 'userId' | 'investigationId'> } | { readonly status: 'not-available' } | { readonly status: 'closed' };

/** What the run gives the code that builds the dispatch: the request with the run's own signal, the scope, the run's limits as ceilings and its usage. */
export interface RunDispatchContext {
  readonly request: ExtensionRequest;
  readonly scope: { readonly sourceId: string; readonly investigationId: string; readonly mask: boolean };
  readonly limits: RunLimits;
  readonly runCeilings: { readonly steps: number; readonly reads: number; readonly rows: number };
  readonly usage: () => { readonly steps: number; readonly reads: number; readonly rows: number };
  /** The dispatch reports each model call it makes within the run here; the run counts it exactly, and the plan can never set the count. */
  readonly modelCall: () => void;
}

export interface AgentRunDeps {
  readonly store: AgentRunStore;
  readonly durable: () => AuditSink | undefined;
  /** Writes a loss-tolerant event: it returns at once and a failed write never changes an answer. */
  readonly queue: (event: AuditEvent) => void;
  readonly resolveScope: (request: StartRequest, investigationId: string) => Promise<ScopeResolution>;
  readonly createDispatch: (context: RunDispatchContext) => Pick<HostDispatch, 'run' | 'counts'>;
  readonly limits: RunLimits;
  readonly waitExpiryMs?: number;
  readonly ownerId?: string;
  readonly newId?: () => string;
  readonly now?: () => number;
}

export type StartResult =
  | { readonly ok: true; readonly runId: string; /** Resolves when the run has ended and its end was reported; for a test and for a shutdown. */ readonly settled: Promise<void> }
  | { readonly ok: false; readonly code: 'NOT_AVAILABLE' | 'INVESTIGATION_CLOSED' | 'INVALID_PLAN' | 'AUDIT_UNAVAILABLE' | 'STORE_UNAVAILABLE' }
  | { readonly ok: false; readonly code: 'RUN_IN_PROGRESS'; readonly runId: string };

const startSchema = z.strictObject({
  request: z.custom<StartRequest>((value) => typeof value === 'object' && value !== null),
  investigationId: z.string().min(1).max(64),
  descriptor: z.strictObject({ version: z.string(), steps: z.array(z.strictObject({ key: z.string(), producesLeads: z.boolean() })) }),
  plan: z.custom<RunPlan>((value) => typeof value === 'function'),
});

const RESULT_OF_STATE: Readonly<Record<EndedState, AuditResult>> = { finished: 'success', 'found-nothing': 'success', cancelled: 'partial', failed: 'failed', 'limit-reached': 'partial' };

const isAuditFailure = (error: unknown): boolean => error instanceof ExtensionRefusal && error.code === 'AUDIT_UNAVAILABLE';

interface Call {
  readonly state: StepState;
  readonly count?: StepCount;
}

const REFUSED_OUTCOMES: ReadonlySet<string> = new Set(['refused', 'denied', 'not-offered', 'over-ceiling', 'invalid-arguments']);

const stepStateOf = (outcome: string, stopped: boolean): StepState => {
  if (stopped && outcome !== 'ok' && outcome !== 'partial') return 'stopped';
  if (outcome === 'ok') return 'done';
  if (outcome === 'partial') return 'partial';
  if (outcome === 'waited') return 'waiting';
  if (REFUSED_OUTCOMES.has(outcome)) return 'refused';
  return 'failed';
};

/** Raised inside a plan when the run has ended under it, so the plan stops where it is. */
class RunEnded extends Error {
  constructor() {
    super('the run has ended');
    this.name = 'RunEnded';
  }
}

export function createAgentRuns(deps: AgentRunDeps) {
  const { store } = deps;
  const newId = deps.newId ?? randomUUID;
  const now = deps.now ?? Date.now;
  const ownerId = deps.ownerId ?? randomUUID();
  const waitExpiryMs = deps.waitExpiryMs ?? DEFAULT_WAIT_EXPIRY_MS;
  /** The runs this process owns, by ID: the entries of a wait and a decision reach a run through it. */
  const live = new Map<string, { readonly enterWait: (key: string) => Promise<boolean>; readonly leaveWait: () => Promise<boolean> }>();

  const refusedEvent = (request: StartRequest, reason: 'not-available' | 'closed' | 'already-running' | 'invalid-plan', binding?: { readonly sourceId: string; readonly investigationId: string }): AuditEvent => ({
    actorId: request.principalId,
    actorRole: request.principalRole,
    action: RUN_REFUSED_ACTION,
    result: 'refused',
    ...(binding === undefined ? {} : binding),
    traceId: request.traceId,
    detail: { run: { phase: 'refused', reason } },
  });

  async function start(raw: StartInput): Promise<StartResult> {
    const parsed = startSchema.safeParse(raw);
    if (!parsed.success) {
      const request = (raw as { readonly request?: StartRequest }).request;
      if (request !== undefined) deps.queue(refusedEvent(request, 'invalid-plan'));
      return { ok: false, code: 'INVALID_PLAN' };
    }
    const input = raw;
    const { request, descriptor } = input;
    if (descriptorFault(descriptor, deps.limits.steps) !== undefined) {
      deps.queue(refusedEvent(request, 'invalid-plan'));
      return { ok: false, code: 'INVALID_PLAN' };
    }
    const resolved = await deps.resolveScope(request, input.investigationId);
    if (resolved.status !== 'ok') {
      deps.queue(refusedEvent(request, resolved.status === 'closed' ? 'closed' : 'not-available'));
      return { ok: false, code: resolved.status === 'closed' ? 'INVESTIGATION_CLOSED' : 'NOT_AVAILABLE' };
    }
    const binding: RunBinding = { userId: request.principalId, investigationId: input.investigationId, ...resolved.scope };
    const id = newId();
    const summary = initialSummary(descriptor);
    let inserted;
    try {
      inserted = await store.insert({ ...binding, id, planVersion: descriptor.version, limits: deps.limits, ownerId, summary });
    } catch {
      return { ok: false, code: 'STORE_UNAVAILABLE' };
    }
    if (inserted.status === 'busy') {
      deps.queue(refusedEvent(request, 'already-running', binding));
      return { ok: false, code: 'RUN_IN_PROGRESS', runId: inserted.runId };
    }
    const record = (detail: AuditEvent['detail'], action: string, result: AuditResult): Promise<void> => {
      const writer = deps.durable();
      if (writer === undefined) return Promise.reject(new Error('no durable audit writer is attached'));
      return writer.record({ actorId: request.principalId, actorRole: request.principalRole, action, result, sourceId: binding.sourceId, investigationId: binding.investigationId, traceId: request.traceId, ...(detail === undefined ? {} : { detail }) });
    };
    try {
      await record({ run: { phase: 'started', runId: id, planVersion: descriptor.version, limits: deps.limits, versions: { policy: binding.policyVersion, mapping: binding.mappingVersion, mask: binding.mask } } }, RUN_STARTED_ACTION, 'success');
    } catch {
      await store.remove(id, ownerId).catch(() => false);
      return { ok: false, code: 'AUDIT_UNAVAILABLE' };
    }
    let released = false;
    try {
      released = await store.release(id, ownerId);
    } catch {
      released = false;
    }
    if (!released) {
      await record({ run: { phase: 'closed', runId: id, state: 'failed', cause: 'store', steps: 0, refusedSteps: 0, cost: { reads: 0, rows: 0, timeMs: 0, modelCalls: 0 } } }, RUN_CLOSED_ACTION, 'failed').catch(() => undefined);
      return { ok: false, code: 'STORE_UNAVAILABLE' };
    }

    const controller = new AbortController();
    const started = now();
    let usage: RunUsage = EMPTY_USAGE;
    const calls = new Map<string, Call[]>();
    let ending = false;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    const stopHeartbeat = (): void => {
      if (heartbeat !== undefined) clearInterval(heartbeat);
      heartbeat = undefined;
    };
    const summaryNow = (): readonly SummaryEntry[] =>
      descriptor.steps.map((step) => {
        const list = calls.get(step.key) ?? [];
        const count = sumCounts(list.map((call) => call.count));
        return { key: step.key, producesLeads: step.producesLeads, state: combineStepStates(list.map((call) => call.state)), ...(count === undefined ? {} : { count }) };
      });
    const completed = (): number => [...calls.values()].flat().filter((call) => call.state === 'done' || call.state === 'partial').length;

    const endRun = async (state: EndedState, cause: RunCause | undefined): Promise<void> => {
      if (ending) return;
      ending = true;
      stopHeartbeat();
      live.delete(id);
      controller.abort(cause ?? state);
      let claimed: boolean;
      try {
        claimed = await store.claimEnd(id, ownerId, state, cause);
      } catch {
        return;
      }
      if (!claimed) return;
      let finalState = state;
      let finalCause = cause;
      try {
        await record({ run: { phase: 'closed', runId: id, state, ...(cause === undefined ? {} : { cause }), steps: usage.steps, refusedSteps: usage.refusedSteps, cost: { reads: usage.reads, rows: usage.rows, timeMs: Math.max(0, now() - started), modelCalls: usage.modelCalls } } }, RUN_CLOSED_ACTION, RESULT_OF_STATE[state]);
      } catch {
        finalState = 'failed';
        finalCause = 'audit';
      }
      const withResult = finalState === 'finished' || finalState === 'found-nothing' || (finalState === 'limit-reached' && completed() > 0);
      const summaryFinal = summaryNow().map((entry) => (entry.state === 'running' || entry.state === 'waiting' ? { ...entry, state: 'stopped' as const } : entry));
      await store.finalize(id, ownerId, { state: finalState, cause: finalCause, clearRecord: !withResult, expiresInMs: withResult ? RETENTION_MS : STATUS_WINDOW_MS, summary: summaryFinal, usage }).catch(() => false);
    };

    const persist = async (): Promise<void> => {
      let held = false;
      try {
        held = await store.progress(id, ownerId, usage, summaryNow());
      } catch {
        held = false;
      }
      if (!held) {
        await endRun('failed', 'store');
        throw new RunEnded();
      }
    };

    const dispatch = deps.createDispatch({
      request: { ...request, signal: controller.signal },
      scope: { sourceId: binding.sourceId, investigationId: binding.investigationId, mask: binding.mask },
      limits: deps.limits,
      modelCall: () => {
        if (ending) return;
        usage = { ...usage, modelCalls: usage.modelCalls + 1 };
        void persist().catch(() => undefined);
      },
      runCeilings: { steps: deps.limits.steps, reads: deps.limits.reads, rows: deps.limits.rows },
      usage: () => ({ steps: usage.steps, reads: usage.reads, rows: usage.rows }),
    });
    const entries: AgentRunEntry[] = [];
    const recorded = new Set<string>();
    let referenceCount = 0;
    const control: StepControl = { stop: false, calls: 0, extra: 0, answerOnly: false, answered: false };
    const declared = new Set(descriptor.steps.map((step) => step.key));
    let chain: Promise<unknown> = Promise.resolve();

    const takeStep = async (key: string, call: StepRequest): Promise<StepAnswer> => {
      if (!declared.has(key)) return { ok: false, code: 'undeclared-key' };
      if (ending || controller.signal.aborted) return { ok: false, code: 'run-stopped' };
      const current = await deps.resolveScope(request, input.investigationId).catch(() => ({ status: 'not-available' as const }));
      const same = current.status === 'ok' && current.scope.policyVersion === binding.policyVersion && current.scope.mappingVersion === binding.mappingVersion && current.scope.mask === binding.mask && current.scope.sourceId === binding.sourceId;
      if (!same) {
        await endRun('cancelled', 'access-lost');
        throw new RunEnded();
      }
      const list = calls.get(key) ?? [];
      const index = list.length;
      calls.set(key, [...list, { state: 'running' }]);
      await persist();
      const before = dispatch.counts();
      let answer: Awaited<ReturnType<HostDispatch['run']>>;
      try {
        answer = await dispatch.run(call, control);
      } catch (error) {
        const failed = calls.get(key) ?? [];
        calls.set(key, failed.map((call, at) => (at === index ? { state: 'failed' as const } : call)));
        await endRun('failed', isAuditFailure(error) ? 'audit' : 'dispatch-error');
        throw new RunEnded();
      }
      const after = dispatch.counts();
      const refused = REFUSED_OUTCOMES.has(answer.outcome);
      const parsedEntry = agentRunEntrySchema.safeParse({ stepId: answer.stepId, tool: answer.entry.tool, ...(answer.entry.kind === undefined ? {} : { kind: answer.entry.kind }), outcome: answer.outcome, coverage: answer.entry.coverage, cost: answer.entry.cost, references: answer.entry.references });
      if (!parsedEntry.success) {
        await endRun('failed', 'dispatch-error');
        throw new RunEnded();
      }
      const entry: AgentRunEntry = parsedEntry.data;
      usage = { ...usage, steps: usage.steps + (after.steps - before.steps), reads: usage.reads + (after.reads - before.reads), rows: usage.rows + (after.rows - before.rows), refusedSteps: usage.refusedSteps + (refused ? 1 : 0) };
      const settled = calls.get(key) ?? [];
      if (entries.length >= deps.limits.steps || referenceCount + entry.references.length > deps.limits.references) {
        calls.set(key, settled.map((call, at) => (at === index ? { state: 'stopped' as const } : call)));
        await endRun('limit-reached', 'record-size');
        throw new RunEnded();
      }
      let appended = false;
      try {
        appended = await store.appendEntry(id, ownerId, entry);
      } catch {
        appended = false;
      }
      if (!appended) {
        await endRun('failed', 'store');
        throw new RunEnded();
      }
      entries.push(entry);
      for (const each of entry.references) recorded.add(each);
      referenceCount += entry.references.length;
      const finalState = stepStateOf(answer.outcome, controller.signal.aborted);
      const rowsRead = after.rows - before.rows;
      const count: StepCount | undefined = finalState === 'done' ? { value: rowsRead, quality: 'exact' } : finalState === 'partial' ? { value: rowsRead, quality: 'lowerBound' } : undefined;
      calls.set(key, settled.map((call, at) => (at === index ? { state: finalState, ...(count === undefined ? {} : { count }) } : call)));
      await persist();
      return { ok: true, text: answer.text, stepId: answer.stepId, outcome: answer.outcome };
    };

    const handle: RunHandle = {
      signal: controller.signal,
      step: (key, call) => {
        const next = chain.then(() => takeStep(key, call));
        chain = next.catch(() => undefined);
        return next;
      },
      setLeads: (leads) => {
        const next = chain.then(async () => {
          if (ending || controller.signal.aborted) return { ok: false as const, code: 'run-stopped' as const };
          if (Array.isArray(leads) && leads.length > AGENT_RUN_MAX_LEADS) {
            await endRun('limit-reached', 'record-size');
            return { ok: false as const, code: 'record-size' as const };
          }
          const parsedLeads = agentRunLeadsSchema.safeParse(leads);
          if (!parsedLeads.success || !descriptor.steps.some((step) => step.producesLeads) || parsedLeads.data.some((lead) => lead.references.some((reference) => !recorded.has(reference)))) return { ok: false as const, code: 'invalid-leads' as const };
          let held = false;
          try {
            held = await store.setLeads(id, ownerId, parsedLeads.data);
          } catch {
            held = false;
          }
          if (!held) {
            await endRun('failed', 'store');
            return { ok: false as const, code: 'run-stopped' as const };
          }
          return { ok: true as const };
        });
        chain = next.catch(() => undefined);
        return next;
      },
    };

    live.set(id, {
      enterWait: async (key) => {
        const list = calls.get(key);
        if (ending || list === undefined || list.length === 0) return false;
        const entered = await store.enterWait(id, ownerId, waitExpiryMs).catch(() => false);
        if (!entered) return false;
        calls.set(key, list.map((call, at) => (at === list.length - 1 ? { state: 'waiting' as const } : call)));
        await store.progress(id, ownerId, usage, summaryNow()).catch(() => false);
        return true;
      },
      leaveWait: async () => {
        if (ending) return false;
        const left = await store.leaveWait(id, ownerId).catch(() => false);
        if (!left) return false;
        for (const [key, list] of calls) calls.set(key, list.map((call) => (call.state === 'waiting' ? { state: 'running' as const } : call)));
        await store.progress(id, ownerId, usage, summaryNow()).catch(() => false);
        return true;
      },
    });
    heartbeat = setInterval(() => {
      store
        .renew(id, ownerId)
        .then((held) => {
          if (!held) throw new AgentRunStoreError();
        })
        .catch(() => {
          stopHeartbeat();
          void endRun('failed', 'store');
        });
    }, HEARTBEAT_MS);
    heartbeat.unref();

    const settled = (async (): Promise<void> => {
      try {
        const result = await input.plan(handle);
        await endRun(result, undefined);
      } catch (error) {
        if (error instanceof RunEnded) return;
        await endRun('failed', isAuditFailure(error) ? 'audit' : 'plan-error');
      }
    })();
    return { ok: true, runId: id, settled };
  }

  /** The wait entry: a step of the run waits for the investigator, and the run's clock stops. Only the process that owns the run can enter it. */
  const wait = (runId: string, key: string): Promise<boolean> => live.get(runId)?.enterWait(key) ?? Promise.resolve(false);

  /** The decision entry: a confirm returns the run to `running`. */
  const decide = (runId: string, decision: 'confirm'): Promise<boolean> => (decision === 'confirm' ? (live.get(runId)?.leaveWait() ?? Promise.resolve(false)) : Promise.resolve(false));

  return { start, wait, decide };
}
