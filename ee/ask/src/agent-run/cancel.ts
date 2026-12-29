import { ExtensionRefusal, agentRunCancelRequestSchema, agentRunCancelResponseSchema, agentRunStatusParamsSchema, type AgentRunCancelResponse, type AgentRunStatusParams, type ExtensionRequest, type ExtensionRoute, withheldByPolicy, rethrowRulesFailure } from '@neburyx/contracts';
import type { RunRow } from './model.js';
import type { AgentRunStore } from './run-store.js';
import { answerable, narrowedSinceStart } from './status.js';
import { requireRunGrant, RUN_CANCEL_ACTION } from './lost-access.js';
import { writeLook } from './write-look.js';

export interface AgentRunCancelOptions {
  readonly store: AgentRunStore;
  /** The lifecycle's cancel entry. */
  readonly cancel: (runId: string, beforeWrite: () => Promise<void>) => Promise<'cancelled' | 'cancelling' | 'not-in-progress'>;
  /** Ends the runs of a person whose lease has lapsed before the cancel is judged; absent, a lapsed run is cancelled as it is. */
  readonly reap?: (userId: string) => Promise<number>;
}

const IN_PROGRESS = new Set(['running', 'waiting']);

/**
 * `POST /v1/agent/investigations/{id}/runs/{runId}/cancel`: stops a run of the person who started it, while they hold the grant of its source. Every way the run is not theirs to stop is one identical NOT_FOUND and nothing is aborted; a run that has ended answers its own state, which stands.
 * A run made without the mask is still stopped for a person the policy masks, and how it ended is not told: it reads as not found, as its status does.
 */
export function createAgentRunCancelRoute(options: AgentRunCancelOptions): ExtensionRoute {
  return {
    method: 'POST',
    url: '/v1/agent/investigations/:id/runs/:runId/cancel',
    permission: 'principal',
    capability: 'ai',
    params: agentRunStatusParamsSchema,
    requestSchema: agentRunCancelRequestSchema,
    investigation: { param: 'id', missing: 'NOT_FOUND' },
    responseSchema: agentRunCancelResponseSchema,
    async handler(request: ExtensionRequest): Promise<AgentRunCancelResponse> {
      const { runId } = request.params as AgentRunStatusParams;
      const { investigation } = request;
      if (investigation === undefined) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
      await requireRunGrant(request, investigation, RUN_CANCEL_ACTION, runId);
      const read = async () => {
        const row = await options.store.get(runId);
        const nowMs = await options.store.now();
        if (row === undefined || row.userId !== request.principalId || row.investigationId !== investigation.id || !answerable(row, nowMs)) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
        return row;
      };
      let row = await read();
      // Maintenance runs only once the run is known to be this person's in this investigation.
      if (options.reap !== undefined && IN_PROGRESS.has(row.state)) {
        await options.reap(row.userId);
        row = await read();
      }
      // a policy that cannot be asked does not hold up a cancel, and nothing of the run is told then
      let unchecked: unknown;
      const withheld = (await withheldByPolicy(request, row.mask)) || (await narrowedSinceStart(request, row).catch((error: unknown) => {
        unchecked = error;
        return true;
      }));
      const ended = (state: RunRow['state']): AgentRunCancelResponse => {
        // with nothing left to stop, a failure of the type rules is the answer: it says nothing of the run
        rethrowRulesFailure(unchecked);
        if (withheld) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
        return { runId, outcome: 'already-ended', state };
      };
      if (!IN_PROGRESS.has(row.state)) return ended(row.state);
      const look = writeLook(() => request.confirmBeforeKeeping?.());
      const result = await options.cancel(runId, look.beforeWrite).catch((error: unknown) => {
        look.throwRefusal();
        throw error;
      });
      if (result === 'not-in-progress') return ended((await read()).state);
      // The lifecycle's answer decides the outcome; the reread only names the state, and when it fails the answer stands on its own.
      const after = await read().catch(() => undefined);
      if (result === 'cancelling') return { runId, outcome: 'cancelling', state: after !== undefined && IN_PROGRESS.has(after.state) ? after.state : 'running' };
      return { runId, outcome: 'cancelled', state: withheld || after === undefined || IN_PROGRESS.has(after.state) ? 'cancelled' : after.state };
    },
  };
}
