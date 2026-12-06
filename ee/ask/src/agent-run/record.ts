import type { AgentRunEntry, AgentRunLead } from '@neburyx/contracts';
import type { ScopeResolution, StartRequest } from './lifecycle.js';
import type { RunRow } from './model.js';
import type { AgentRunStore } from './run-store.js';

export type RunRecordAnswer =
  | { readonly ok: true; readonly runId: string; readonly entries: readonly AgentRunEntry[]; readonly leads: readonly AgentRunLead[] }
  | { readonly ok: false; readonly code: 'NOT_FOUND' | 'RECORD_NO_LONGER_VALID' };

export interface RunRecordOptions {
  readonly store: AgentRunStore;
  /** The host-side read of the current policy, mask and mapping version of the investigation's source; no gate call and no source read. */
  readonly resolveScope: (request: StartRequest, investigationId: string) => Promise<ScopeResolution>;
  /** Removes the rows past their expiry; a read of a record is one of the places it runs. */
  readonly expire?: () => Promise<number>;
  /** The plan version the caller reads records for; a record stored under another version is not valid for it. */
  readonly planVersion?: string;
}

const hasResult = (row: RunRow): boolean => !row.recordCleared && (row.state === 'finished' || row.state === 'found-nothing' || row.state === 'limit-reached');

/**
 * The accessor the checked list calls. It answers the record of a run that ended with a result, for the person who started it on the investigation it ran on, and only while the four bindings still hold; any mismatch is one identical
 * answer with nothing partial. What it returns is the stored entries and leads: they are shown to no one until the caller re-authorizes the references and recomputes what the viewer may see.
 */
export function createRunRecordReader(options: RunRecordOptions) {
  return async function readRecord(request: StartRequest, investigationId: string, runId: string): Promise<RunRecordAnswer> {
    await options.expire?.().catch(() => 0);
    const row = await options.store.get(runId);
    const nowMs = await options.store.now();
    if (row === undefined || row.userId !== request.principalId || row.investigationId !== investigationId || !row.released || (row.expiresAtMs !== undefined && row.expiresAtMs <= nowMs) || !hasResult(row)) return { ok: false, code: 'NOT_FOUND' };
    const current = await options.resolveScope(request, investigationId).catch(() => ({ status: 'not-available' as const }));
    if (current.status !== 'ok' || current.scope.policyVersion !== row.policyVersion || current.scope.mappingVersion !== row.mappingVersion || current.scope.mask !== row.mask || current.scope.sourceId !== row.sourceId || (options.planVersion !== undefined && options.planVersion !== row.planVersion)) return { ok: false, code: 'RECORD_NO_LONGER_VALID' };
    return { ok: true, runId: row.id, entries: row.entries, leads: row.leads };
  };
}
