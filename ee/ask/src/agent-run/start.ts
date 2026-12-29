import { AGENT_RUN_ANSWER_NOT_KEPT_REASONS, ExtensionRefusal, agentRunStartParamsSchema, agentRunStartRequestSchema, agentRunStartResponseSchema, type AgentRunStartRequest, type AgentRunStartResponse, type AuditSink, type ExtensionRequest, type ExtensionRoute, rulesFailureOf } from '@neburyx/contracts';
import { runTraceOf } from './audit-reader.js';
import type { RunPlan, StartInput, StartRequest, StartResult } from './lifecycle.js';
import type { PlanDescriptor } from './model.js';

/** The action of the event that says a start's answer was not kept for a retry with its key. */
export const RUN_ANSWER_NOT_KEPT_ACTION = 'agent.run.answer-not-kept';

const [NOT_KEPT_REASON] = AGENT_RUN_ANSWER_NOT_KEPT_REASONS;

/** The plan of one start, the number of the pack's patterns it considers and the version of the pattern list it was built from. */
export interface PlannedStart {
  readonly plan: RunPlan;
  readonly patterns: number;
  readonly patternListVersion: string;
}

export interface AgentRunStartOptions {
  /** The lifecycle's start entry. */
  readonly start: (input: StartInput) => Promise<StartResult>;
  /** The lifecycle's refusal of a start with nothing to plan: what refuses the start, with its event, or undefined when nothing but the keys does. */
  readonly refuseUnplanned: (request: StartRequest, investigationId: string, notHad: 'refused' | 'failed' | undefined) => Promise<Exclude<StartResult, { readonly ok: true }> | undefined>;
  /** The lifecycle's cancel entry: a run whose answer was not kept and whose event of that could not be stored is stopped. */
  readonly cancel: (runId: string) => Promise<unknown>;
  readonly descriptor: PlanDescriptor;
  /** The plan for the keys of the selection on the investigation's source, or undefined when the keys name nothing the plan can read. */
  readonly planOf: (selection: readonly string[], sourceId: string, request: StartRequest) => PlannedStart | undefined;
  /** The keys of the selection without those of elements the person's view of the source does not hold. */
  readonly keysInView: (selection: readonly string[], sourceId: string, request: StartRequest) => readonly string[];
  /** The application's durable audit writer. */
  readonly durable: () => AuditSink | undefined;
}

/** The public refusal of each refusal of the lifecycle's start; a server fault is no refusal and leaves as `INTERNAL_ERROR`, which a retry with the key runs again. */
function refusalOf(result: Exclude<StartResult, { readonly ok: true }>): Error {
  switch (result.code) {
    case 'NOT_AVAILABLE':
      // an unreachable source and a source the person may no longer read are one answer, which says nothing about either
      return new ExtensionRefusal({ code: 'SOURCE_UNAVAILABLE', reason: 'run-source-unavailable' });
    case 'INVESTIGATION_CLOSED':
      return new ExtensionRefusal({ code: 'CONFLICT', reason: 'investigation-read-only' });
    case 'RUN_IN_PROGRESS':
      return new ExtensionRefusal({ code: 'CONFLICT', reason: 'run-in-progress', runId: result.runId });
    case 'AUDIT_UNAVAILABLE':
      return new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
    case 'INVALID_PLAN':
    case 'STORE_UNAVAILABLE':
      return new Error('the run could not be started');
  }
}

/**
 * `POST /v1/agent/investigations/{id}/runs`: starts a run of the fixed plan on the caller's investigation over the selection, and answers the run's ID while the run goes on. The investigation is bound by the path before the handler runs, the source of
 * the body is checked against the investigation's own before anything starts, and a retry with the same key answers the first answer. When that answer cannot be kept, the run's audit says so, or the run is stopped.
 */
export function createAgentRunStartRoute(options: AgentRunStartOptions): ExtensionRoute {
  const notKept = async (answer: unknown, request: ExtensionRequest): Promise<void> => {
    const parsed = agentRunStartResponseSchema.safeParse(answer);
    if (!parsed.success) return;
    const { runId } = parsed.data;
    const { investigation } = request;
    try {
      const writer = options.durable();
      if (writer === undefined || investigation === undefined) throw new Error('no durable audit writer is attached');
      await writer.record({
        actorId: request.principalId,
        actorRole: request.principalRole,
        action: RUN_ANSWER_NOT_KEPT_ACTION,
        result: 'failed',
        sourceId: investigation.sourceId,
        investigationId: investigation.id,
        traceId: runTraceOf(runId),
        detail: { run: { phase: 'answer-not-kept', runId, reason: NOT_KEPT_REASON } },
      });
    } catch {
      // a second run that the audit could not tell apart from the first is not allowed to happen
      await options.cancel(runId);
    }
  };
  return {
    method: 'POST',
    url: '/v1/agent/investigations/:id/runs',
    permission: 'principal',
    capability: 'ai',
    params: agentRunStartParamsSchema,
    requestSchema: agentRunStartRequestSchema,
    investigation: { param: 'id', missing: 'NOT_FOUND' },
    // the run it starts keeps this: every read of the run is of the access its first was made under
    oneDecision: true,
    responseSchema: agentRunStartResponseSchema,
    idempotent: { restricted: 'facts', sourceOf: (body) => (body as AgentRunStartRequest).sourceId, notKept },
    async handler(request: ExtensionRequest): Promise<AgentRunStartResponse> {
      const { investigation } = request;
      if (investigation === undefined) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
      const body = request.body as AgentRunStartRequest;
      // one investigation and one source a run: the source named is the investigation's own, compared before the start and before any read
      if (body.sourceId !== investigation.sourceId) throw new ExtensionRefusal({ code: 'INVALID_REQUEST', reason: 'agent-source-mismatch' });
      // the run outlives the request: it is given the request without its signal, and has a signal of its own
      const { signal: _signal, ...startRequest } = request;
      let selection: readonly string[] = [];
      // why nothing of the source is in view: its rules failed, or no type of it came into view
      let notHad: { readonly result: 'refused' | 'failed'; readonly error: unknown } | undefined;
      const unreachable = () => new ExtensionRefusal({ code: 'SOURCE_UNAVAILABLE', reason: 'unreachable' });
      try {
        selection = options.keysInView(body.selection, investigation.sourceId, startRequest);
        // a rule never leaves a role with no entity type, so none in view means the view was not had: a refusal that is not kept under the key
        if (selection.length === 0 && request.hiddenTypes?.(investigation.sourceId)?.shown.entityTypes.length === 0) notHad = { result: 'refused', error: unreachable() };
      } catch (error) {
        if (rulesFailureOf(error) === undefined) throw error;
        notHad = { result: 'failed', error };
      }
      if (selection.length === 0) {
        // the start is asked about first: a person without the source is answered and recorded as such, whatever the keys name and whether or not the rules can be read
        const refused = await options.refuseUnplanned(startRequest, investigation.id, notHad?.result);
        if (refused !== undefined) throw refusalOf(refused);
        if (notHad !== undefined) throw notHad.error;
        throw new ExtensionRefusal({ code: 'INVALID_REQUEST', reason: 'view-keys' });
      }
      const planned = options.planOf(selection, investigation.sourceId, startRequest);
      // the schema has read the keys on this source already: a selection the plan cannot read here is a fault of the server
      if (planned === undefined) throw new Error('the selection cannot be read');
      const descriptor = { ...options.descriptor, patterns: planned.patterns };
      const started = await options.start({ request: startRequest, investigationId: investigation.id, descriptor, plan: planned.plan, patternListVersion: planned.patternListVersion });
      if (!started.ok) throw refusalOf(started);
      return { runId: started.runId };
    },
  };
}
