import { ExtensionRefusal, rethrowRulesFailure, agentRunContinuationResponseSchema, agentRunDecisionRequestSchema, agentRunDecisionResponseSchema, agentRunStatusParamsSchema, agentRunStatusQuerySchema, type AgentRunContinuationResponse, type AgentRunDecisionRequest, type AgentRunDecisionResponse, type AgentRunStatusParams, type AuditEvent, type AuditSink, type AuditTransaction, type ExtensionRequest, type ExtensionRoute } from '@neburyx/contracts';
import { runTraceOf } from './audit-reader.js';
import type { ScopeResolution, StartRequest } from './lifecycle.js';
import type { RunRow } from './model.js';
import { DecisionNotRecordedError, type AgentRunStore, type DecisionWrite, type LoggedWrite } from './run-store.js';
import { writeLook } from './write-look.js';
import { answerable, hidesTypes, narrowedSinceStart, shownLabel } from './status.js';
import { recordLostAccess, requireRunGrant } from './lost-access.js';

export interface AgentRunContinuationOptions {
  readonly store: AgentRunStore;
  /** The run's scope now, resolved host-side with the mask the run was bound to: no gate call and no source read. */
  readonly resolveScope: (request: StartRequest, investigationId: string, boundMask: boolean) => Promise<ScopeResolution>;
}

/** Why a waiting step cannot be described or decided for the owner of an answerable run: `access` when the person may no longer read the source, `binding` when what the run was bound to changed, `unavailable` when the run does not wait on an open, undecided-by-Cancel wait now. */
type ContinuationRefusal = 'access' | 'binding' | 'unavailable';

type ContinuationCheck = { readonly ok: true; readonly row: RunRow & { readonly wait: NonNullable<RunRow['wait']> }; readonly nowMs: number } | { readonly ok: false; readonly refusal: ContinuationRefusal; readonly fault?: true };

/**
 * The checks of a waiting step, in order, for a run already known to be the caller's on the investigation: the source readable now (with the run's bound mask), the policy, mapping and pattern-list versions, mask and source unchanged, and the run
 * waiting on a wait whose window is open on the store's clock, held by a live owner and not decided by Cancel. Nothing is written.
 */
async function checkContinuation(request: StartRequest, row: RunRow, resolveScope: AgentRunContinuationOptions['resolveScope'], store: AgentRunStore): Promise<ContinuationCheck> {
  const current = await resolveScope(request, row.investigationId, row.mask).catch((error: unknown): ScopeResolution => {
    rethrowRulesFailure(error);
    return { status: 'not-available', fault: true };
  });
  // nothing is recorded and the run is not ended here: its own check ends it
  if (current.status === 'unavailable') throw new ExtensionRefusal({ code: 'SOURCE_UNAVAILABLE', reason: 'unreachable' });
  if (current.status !== 'ok') return { ok: false, refusal: 'access', ...(current.status === 'not-available' && current.fault === true ? { fault: true as const } : {}) };
  const { scope } = current;
  if (scope.policyVersion !== row.policyVersion || scope.mappingVersion !== row.mappingVersion || (scope.patternListVersion ?? '') !== row.patternListVersion || scope.mask !== row.mask || scope.sourceId !== row.sourceId) return { ok: false, refusal: 'binding' };
  // a policy that cannot be asked is a fault: it ends no run and records no denial
  const narrowed = await narrowedSinceStart(request, row).catch((error: unknown) => {
    rethrowRulesFailure(error);
    return undefined;
  });
  if (narrowed === undefined) return { ok: false, refusal: 'access', fault: true };
  if (narrowed) return { ok: false, refusal: 'binding' };
  const nowMs = await store.now();
  const { wait } = row;
  const open = row.state === 'waiting' && row.closing === undefined && row.waitDecision !== 'cancel' && wait !== undefined && row.waitExpiresAtMs !== undefined && row.waitExpiresAtMs > nowMs && row.leaseUntilMs > nowMs;
  return open ? { ok: true, row: { ...row, wait }, nowMs } : { ok: false, refusal: 'unavailable' };
}

/** The run as the caller may address it: the caller's own, on the investigation of the path, released and not past its expiry; any other is the one identical NOT_FOUND. */
async function ownedRun(store: AgentRunStore, request: ExtensionRequest, runId: string): Promise<RunRow> {
  const { investigation } = request;
  if (investigation === undefined) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
  const row = await store.get(runId);
  const nowMs = await store.now();
  if (row === undefined || row.userId !== request.principalId || row.investigationId !== investigation.id || !answerable(row, nowMs)) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
  return row;
}

const refusalOf = (refusal: ContinuationRefusal): ExtensionRefusal => (refusal === 'access' ? new ExtensionRefusal({ code: 'SOURCE_UNAVAILABLE', reason: 'run-source-unavailable' }) : new ExtensionRefusal({ code: 'CONTINUATION_UNAVAILABLE' }));

/** The description of a waiting step, from the row alone: counts and bounds, the label rendered from the pack's list only while its version is the run's. With no `figures`, neither the call's cost nor what the run has left is told. */
function continuationOf(row: RunRow & { readonly wait: NonNullable<RunRow['wait']> }, nowMs: number, labels: readonly string[] | undefined, figures: boolean): AgentRunContinuationResponse {
  const { wait } = row;
  const label = wait.position === undefined ? undefined : shownLabel(labels?.[wait.position]);
  const waitStartedAtMs = row.waitStartedAtMs ?? nowMs;
  return {
    runId: row.id,
    waitId: wait.id,
    stepKey: wait.stepKey,
    ...(wait.position === undefined ? {} : { position: wait.position }),
    ...(label === undefined ? {} : { label }),
    ...(!figures || wait.maxReads === undefined || wait.maxReads < 1 ? {} : { cost: { quality: 'maximum' as const, reads: wait.maxReads } }),
    ...(figures ? { readsLeft: Math.max(0, wait.readsLeft), runTimeLeftMs: Math.max(0, row.deadlineAtMs - waitStartedAtMs) } : {}),
    decideTimeLeftMs: Math.max(0, (row.waitExpiresAtMs ?? nowMs) - nowMs),
    decided: row.waitDecision === 'confirm' || row.waitDecision === 'decline',
  };
}

/**
 * `GET /v1/agent/investigations/{id}/runs/{runId}/continuation`: the waiting step of a run, for the person who started it, answered from the run's row so every copy answers the same. It makes no gate call and no source read; it writes nothing
 * but the `denied` event of a source the person has lost. Every way the run is not the caller's, a source whose grant they no longer hold among them, is the one identical NOT_FOUND; a source that cannot be read for them, or one that cannot be served now, is SOURCE_UNAVAILABLE; anything else that keeps the step from being decided now is CONTINUATION_UNAVAILABLE.
 */
export function createAgentRunContinuationRoute(options: AgentRunContinuationOptions): ExtensionRoute {
  return {
    method: 'GET',
    url: '/v1/agent/investigations/:id/runs/:runId/continuation',
    permission: 'principal',
    capability: 'ai',
    params: agentRunStatusParamsSchema,
    query: agentRunStatusQuerySchema,
    investigation: { param: 'id', missing: 'NOT_FOUND' },
    responseSchema: agentRunContinuationResponseSchema,
    answerTags: 'investigation',
    async handler(request: ExtensionRequest): Promise<AgentRunContinuationResponse> {
      const { runId } = request.params as AgentRunStatusParams;
      if (request.investigation !== undefined) await requireRunGrant(request, request.investigation, RUN_CONTINUATION_READ_ACTION, runId);
      const row = await ownedRun(options.store, request, runId);
      const checked = await checkContinuation(request, row, options.resolveScope, options.store);
      if (!checked.ok) {
        // the other refusals follow a source just found readable
        if (checked.refusal === 'access') await recordLostAccess(request, row.sourceId, { action: RUN_CONTINUATION_READ_ACTION, investigationId: row.investigationId, resourceType: 'agent-run', resourceRef: runId });
        throw refusalOf(checked.refusal);
      }
      const list = request.packPatterns?.(row.sourceId);
      const labels = list !== undefined && list.version === row.patternListVersion ? list.patterns.map((pattern) => pattern.label) : undefined;
      return continuationOf(checked.row, checked.nowMs, labels, !hidesTypes(request, row.sourceId));
    },
  };
}

const RUN_CONTINUATION_READ_ACTION = 'agent.run.continuation.read';
export const RUN_DECISION_ACTION = 'agent.run.decision';
export const RUN_DECISION_REFUSED_ACTION = 'agent.run.decision-refused';

export interface AgentRunDecisionOptions extends AgentRunContinuationOptions {
  /** The lifecycle's decision entry, with the decision's event written in the transaction of its compare-and-set. */
  readonly decide: (runId: string, waitId: string, decision: 'confirm' | 'decline', write: LoggedWrite) => Promise<DecisionWrite>;
  /** The lifecycle's access-lost entry: ends a run this copy owns; on another copy the owner's own bindings check ends it at its heartbeat. */
  readonly accessLost: (runId: string) => Promise<boolean>;
  /** The durable audit writer: a decision and a refusal are recorded on it before they are answered. */
  readonly durable: () => AuditSink | undefined;
}

/**
 * `POST /v1/agent/investigations/{id}/runs/{runId}/continuation`: the owner's decision on a waiting step, `{ waitId, decision }`. The checks run in order and nothing changes before the last: the run is the caller's (else the one identical
 * NOT_FOUND, nothing recorded), the grant of its source is held (else the same NOT_FOUND), the source is readable and the bindings hold (a source that cannot be served now is answered as unreachable, with nothing recorded and the run left to its own check; else either refusal is recorded and the run ends access-lost), the run waits on that wait with nothing decided (else recorded, CONTINUATION_UNAVAILABLE), and the
 * compare-and-set writes the decision with its event in one transaction. A win answers 202 `{ accepted: true }`; an event that cannot be written is AUDIT_UNAVAILABLE with nothing decided.
 */
export function createAgentRunDecisionRoute(options: AgentRunDecisionOptions): ExtensionRoute {
  const record = async (event: AuditEvent, transaction?: AuditTransaction): Promise<void> => {
    const writer = options.durable();
    if (writer === undefined) throw new Error('no durable audit writer is attached');
    if (transaction === undefined) await writer.record(event);
    else await writer.record(event, { transaction });
  };
  const eventOf = (request: ExtensionRequest, row: RunRow, action: string, result: AuditEvent['result'], run: NonNullable<Extract<AuditEvent['detail'], { run: unknown }>['run']>): AuditEvent => ({
    actorId: request.principalId,
    actorRole: request.principalRole,
    action,
    result,
    sourceId: row.sourceId,
    investigationId: row.investigationId,
    traceId: runTraceOf(row.id),
    detail: { run },
  });
  return {
    method: 'POST',
    url: '/v1/agent/investigations/:id/runs/:runId/continuation',
    permission: 'principal',
    capability: 'ai',
    params: agentRunStatusParamsSchema,
    requestSchema: agentRunDecisionRequestSchema,
    investigation: { param: 'id', missing: 'NOT_FOUND' },
    responseSchema: agentRunDecisionResponseSchema,
    successStatus: 202,
    async handler(request: ExtensionRequest): Promise<AgentRunDecisionResponse> {
      const { runId } = request.params as AgentRunStatusParams;
      const { waitId, decision } = request.body as AgentRunDecisionRequest;
      const row = await ownedRun(options.store, request, runId);
      const refuse = async (refusal: ContinuationRefusal, answer = refusalOf(refusal), fault = false): Promise<never> => {
        // the refusal is recorded before it is answered; when it cannot be, nothing is written to the run
        try {
          await record(eventOf(request, row, RUN_DECISION_REFUSED_ACTION, refusal === 'unavailable' ? 'refused' : fault ? 'failed' : 'denied', { phase: 'decision-refused', runId, cause: refusal }));
        } catch {
          throw new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
        }
        if (refusal !== 'unavailable' && !fault) await options.accessLost(runId).catch(() => false);
        throw answer;
      };
      if (request.sourceGranted === undefined) throw new Error('the request cannot tell whether the source is granted');
      if (!(await request.sourceGranted(row.sourceId, RUN_DECISION_REFUSED_ACTION))) return refuse('access', new ExtensionRefusal({ code: 'NOT_FOUND' }));
      const checked = await checkContinuation(request, row, options.resolveScope, options.store);
      if (!checked.ok) return refuse(checked.refusal, refusalOf(checked.refusal), checked.fault);
      if (checked.row.wait.id !== waitId || checked.row.waitDecision !== undefined) return refuse('unavailable');
      const event = eventOf(request, row, RUN_DECISION_ACTION, 'success', { phase: 'decision', runId, waitId, stepKey: checked.row.wait.stepKey, decision });
      // the person is read again inside the write, with the run's row held and ahead of the event
      const look = writeLook(() => request.confirmBeforeKeeping?.());
      let written: DecisionWrite;
      try {
        written = await options.decide(runId, waitId, decision, async (transaction) => {
          await look.beforeWrite();
          await record(event, transaction);
        });
      } catch (error) {
        look.throwRefusal();
        if (error instanceof DecisionNotRecordedError) throw new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
        throw error;
      }
      if (!written.won) return refuse('unavailable');
      return { accepted: true };
    },
  };
}
