import { ExtensionRefusal, agentRunContinuationResponseSchema, agentRunStatusParamsSchema, agentRunStatusQuerySchema, type AgentRunContinuationResponse, type AgentRunStatusParams, type ExtensionRequest, type ExtensionRoute } from '@neburyx/contracts';
import type { ScopeResolution, StartRequest } from './lifecycle.js';
import type { RunRow } from './model.js';
import type { AgentRunStore } from './run-store.js';
import { answerable } from './status.js';

export interface AgentRunContinuationOptions {
  readonly store: AgentRunStore;
  /** The run's scope now, resolved host-side with the mask the run was bound to: no gate call and no source read. */
  readonly resolveScope: (request: StartRequest, investigationId: string, boundMask: boolean) => Promise<ScopeResolution>;
}

/** Why a waiting step cannot be described or decided for the owner of an answerable run: `access` when the person may no longer read the source, `binding` when what the run was bound to changed, `unavailable` when the run does not wait on an open, undecided-by-Cancel wait now. */
type ContinuationRefusal = 'access' | 'binding' | 'unavailable';

type ContinuationCheck = { readonly ok: true; readonly row: RunRow & { readonly wait: NonNullable<RunRow['wait']> }; readonly nowMs: number } | { readonly ok: false; readonly refusal: ContinuationRefusal };

/**
 * The checks of a waiting step, in order, for a run already known to be the caller's on the investigation: the source readable now (with the run's bound mask), the policy, mapping and pattern-list versions, mask and source unchanged, and the run
 * waiting on a wait whose window is open on the store's clock, held by a live owner and not decided by Cancel. Nothing is written.
 */
async function checkContinuation(request: StartRequest, row: RunRow, resolveScope: AgentRunContinuationOptions['resolveScope'], store: AgentRunStore): Promise<ContinuationCheck> {
  const current = await resolveScope(request, row.investigationId, row.mask).catch((): ScopeResolution => ({ status: 'not-available' }));
  if (current.status !== 'ok') return { ok: false, refusal: 'access' };
  const { scope } = current;
  if (scope.policyVersion !== row.policyVersion || scope.mappingVersion !== row.mappingVersion || (scope.patternListVersion ?? '') !== row.patternListVersion || scope.mask !== row.mask || scope.sourceId !== row.sourceId) return { ok: false, refusal: 'binding' };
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

/** The description of a waiting step, from the row alone: counts and bounds, the label rendered from the pack's list only while its version is the run's. */
function continuationOf(row: RunRow & { readonly wait: NonNullable<RunRow['wait']> }, nowMs: number, labels: readonly string[] | undefined): AgentRunContinuationResponse {
  const { wait } = row;
  const label = wait.position === undefined ? undefined : labels?.[wait.position];
  const waitStartedAtMs = row.waitStartedAtMs ?? nowMs;
  return {
    runId: row.id,
    waitId: wait.id,
    stepKey: wait.stepKey,
    ...(wait.position === undefined ? {} : { position: wait.position }),
    ...(label === undefined || label === '' ? {} : { label }),
    ...(wait.maxReads === undefined || wait.maxReads < 1 ? {} : { cost: { quality: 'maximum' as const, reads: wait.maxReads } }),
    readsLeft: Math.max(0, wait.readsLeft),
    runTimeLeftMs: Math.max(0, row.deadlineAtMs - waitStartedAtMs),
    decideTimeLeftMs: Math.max(0, (row.waitExpiresAtMs ?? nowMs) - nowMs),
    decided: row.waitDecision === 'confirm' || row.waitDecision === 'decline',
  };
}

/**
 * `GET /v1/agent/investigations/{id}/runs/{runId}/continuation`: the waiting step of a run, for the person who started it, answered from the run's row so every copy answers the same. It makes no gate call and no source read and writes
 * nothing. Every way the run is not the caller's is the one identical NOT_FOUND; a source the person may no longer read is SOURCE_UNAVAILABLE; anything else that keeps the step from being decided now is CONTINUATION_UNAVAILABLE.
 */
export function createAgentRunContinuationRoute(options: AgentRunContinuationOptions): ExtensionRoute {
  return {
    method: 'GET',
    url: '/v1/agent/investigations/:id/runs/:runId/continuation',
    permission: 'principal',
    params: agentRunStatusParamsSchema,
    query: agentRunStatusQuerySchema,
    investigation: { param: 'id', missing: 'NOT_FOUND' },
    responseSchema: agentRunContinuationResponseSchema,
    async handler(request: ExtensionRequest): Promise<AgentRunContinuationResponse> {
      const { runId } = request.params as AgentRunStatusParams;
      const row = await ownedRun(options.store, request, runId);
      const checked = await checkContinuation(request, row, options.resolveScope, options.store);
      if (!checked.ok) throw refusalOf(checked.refusal);
      const list = request.packPatterns?.(row.sourceId);
      const labels = list !== undefined && list.version === row.patternListVersion ? list.patterns.map((pattern) => pattern.label) : undefined;
      return continuationOf(checked.row, checked.nowMs, labels);
    },
  };
}
