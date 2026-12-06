import { ExtensionRefusal, agentRunCancelRequestSchema, agentRunCancelResponseSchema, agentRunStatusParamsSchema, type AgentRunCancelResponse, type AgentRunStatusParams, type ExtensionRequest, type ExtensionRoute } from '@neburyx/contracts';
import type { AgentRunStore } from './run-store.js';
import { answerable } from './status.js';

export interface AgentRunCancelOptions {
  readonly store: AgentRunStore;
  /** The lifecycle's cancel entry. */
  readonly cancel: (runId: string) => Promise<'cancelled' | 'cancelling' | 'not-in-progress'>;
  /** Ends the runs of a person whose lease has lapsed before the cancel is judged; absent, a lapsed run is cancelled as it is. */
  readonly reap?: (userId: string) => Promise<number>;
}

const IN_PROGRESS = new Set(['running', 'waiting']);

/**
 * `POST /v1/agent/investigations/{id}/runs/{runId}/cancel`: stops a run of the person who started it. Every way the run is not theirs to stop is one identical NOT_FOUND and nothing is aborted; a run that has ended answers its own state, which stands.
 */
export function createAgentRunCancelRoute(options: AgentRunCancelOptions): ExtensionRoute {
  return {
    method: 'POST',
    url: '/v1/agent/investigations/:id/runs/:runId/cancel',
    permission: 'principal',
    params: agentRunStatusParamsSchema,
    requestSchema: agentRunCancelRequestSchema,
    investigation: { param: 'id', missing: 'NOT_FOUND' },
    responseSchema: agentRunCancelResponseSchema,
    async handler(request: ExtensionRequest): Promise<AgentRunCancelResponse> {
      const { runId } = request.params as AgentRunStatusParams;
      const { investigation } = request;
      if (investigation === undefined) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
      const read = async () => {
        const row = await options.store.get(runId);
        const nowMs = await options.store.now();
        if (row === undefined || row.userId !== request.principalId || row.investigationId !== investigation.id || !answerable(row, nowMs)) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
        return row;
      };
      let row = await read();
      if (!IN_PROGRESS.has(row.state)) return { runId, outcome: 'already-ended', state: row.state };
      await options.cancel(runId);
      row = await read().catch(() => row);
      if (IN_PROGRESS.has(row.state)) return { runId, outcome: 'cancelling', state: row.state };
      return { runId, outcome: row.state === 'cancelled' ? 'cancelled' : 'already-ended', state: row.state };
    },
  };
}
