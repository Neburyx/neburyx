import { ExtensionRefusal, isAccessChanged, isFault, rethrowRulesFailure, type AgentRunEntry, type AgentRunLead } from '@neburyx/contracts';
import type { ScopeResolution, StartRequest } from './lifecycle.js';
import { hasResultOf, type RunRow } from './model.js';
import type { AgentRunStore } from './run-store.js';
import { narrowedSinceStart, sourceChangedSince } from './status.js';

export type RunRecordAnswer =
  | { readonly ok: true; readonly runId: string; readonly entries: readonly AgentRunEntry[]; readonly leads: readonly AgentRunLead[]; /** The row the record was read from, for the result route's other parts (its summary, usage and state). */ readonly row: RunRow; /** The pages the run's steps read, for information; absent when a step's entry is not in the record. */ readonly pages?: number }
  | { readonly ok: false; readonly code: 'NOT_FOUND' }
  | { readonly ok: false; readonly code: 'RECORD_NO_LONGER_VALID'; /** Whether the record was made masked, for the event of a refusal. */ readonly madeMasked: boolean };

export interface RunRecordOptions {
  readonly store: AgentRunStore;
  /** The host-side read of the current policy, mask and mapping version of the investigation's source; no gate call and no source read. */
  /** Also given the mask the run was bound to, for a host whose current mask of a run is the one it started with (a read of a record has no start body to take it from). */
  readonly resolveScope: (request: StartRequest, investigationId: string, boundMask: boolean) => Promise<ScopeResolution>;
  /** Removes the rows past their expiry; a read of a record is one of the places it runs. */
  readonly expire?: () => Promise<number>;
  /** The plan version the caller reads records for; a record stored under another version is not valid for it. */
  readonly planVersion: string;
}

const hasResult = (row: RunRow): boolean => !row.recordCleared && hasResultOf(row);

/** The run's page total for information: the sum of the page cost its entries record. Stated only for a kept record in which every step the run counted has its entry; a cleared record, or one a step's entry was left out of, states none. */
export const pageTotalOf = (row: Pick<RunRow, 'recordCleared' | 'entries' | 'usage'>): number | undefined =>
  row.recordCleared || row.entries.length !== row.usage.steps + row.usage.refusedSteps ? undefined : row.entries.reduce((sum, entry) => sum + entry.cost.pages, 0);

/** A resolution marked as a check that could not be made says nothing of the run's record or of the caller, so it is the request's own fault. */
const decidedOf = (resolution: ScopeResolution): ScopeResolution => {
  if (resolution.status === 'not-available' && resolution.fault === true) throw Object.assign(new Error('the access to the run could not be checked'), { code: 'INTERNAL_ERROR' });
  return resolution;
};

/**
 * The accessor the checked list calls. It answers the record of a run that ended with a result, for the person who started it on the investigation it ran on, and only while its bindings still hold (the policy, the mapping, the pack's pattern list, the mask and the source); any mismatch is one identical
 * answer with nothing partial. What it returns is the stored entries and leads: they are shown to no one until the caller re-authorizes the references and recomputes what the viewer may see.
 */
export function createRunRecordReader(options: RunRecordOptions) {
  return async function readRecord(request: StartRequest, investigationId: string, runId: string): Promise<RunRecordAnswer> {
    await options.expire?.().catch(() => 0);
    const row = await options.store.get(runId);
    const nowMs = await options.store.now();
    if (row === undefined || row.userId !== request.principalId || row.investigationId !== investigationId || !row.released || (row.expiresAtMs !== undefined && row.expiresAtMs <= nowMs) || !hasResult(row)) return { ok: false, code: 'NOT_FOUND' };
    const current = await options.resolveScope(request, investigationId, row.mask).catch((error: unknown) => {
      // a record that could not be checked is not one that stopped being valid
      if (isAccessChanged(error) || isFault(error)) throw error;
      rethrowRulesFailure(error);
      return { status: 'not-available' as const };
    }).then(decidedOf);
    // the record is valid still: it cannot be read now
    if (current.status === 'unavailable') throw new ExtensionRefusal({ code: 'SOURCE_UNAVAILABLE', reason: 'unreachable' });
    if (current.status !== 'ok' || current.scope.policyVersion !== row.policyVersion || current.scope.mappingVersion !== row.mappingVersion || (current.scope.patternListVersion ?? '') !== row.patternListVersion || current.scope.mask !== row.mask || current.scope.sourceId !== row.sourceId || options.planVersion !== row.planVersion || (await narrowedSinceStart(request, row))) return { ok: false, code: 'RECORD_NO_LONGER_VALID', madeMasked: row.mask };
    const pages = pageTotalOf(row);
    return { ok: true, runId: row.id, entries: row.entries, leads: row.leads, row, ...(pages === undefined ? {} : { pages }) };
  };
}

/**
 * How a stored run's bindings stand for a display of its checked list, never a refusal for a change: `current` when the policy, the mapping and the mask are the run's, else `stale` (a fact the caller acts on and never states); the plan
 * version and the pattern list version each as their own fact. A source removed or re-pointed since the run is `stale`, with nothing said of its pattern list. A different source, or an investigation or source no longer readable, is the one NOT_FOUND; a resolution that cannot answer at all is `UNRESOLVED`, and a fault is thrown on.
 */
export type RunListBindings = { readonly ok: true; readonly bindings: 'current' | 'stale'; readonly planVersion: string; readonly planChanged: boolean; readonly patternsChanged: boolean } | { readonly ok: false; readonly code: 'NOT_FOUND' | 'UNRESOLVED' };

export interface RunListBindingsOptions {
  readonly resolveScope: RunRecordOptions['resolveScope'];
  /** The plan version the server runs now. */
  readonly planVersion: string;
}

/** The checked list's variant of the record's accessor: it compares the same six bindings as `createRunRecordReader` and answers what changed instead of refusing, with the plan version the server runs now; a cleared record keeps no plan version, so its plan is compared by the caller from the run's start event. It reads no source and stores nothing. */
export function createRunListBindings(options: RunListBindingsOptions) {
  return async function bindingsOf(request: StartRequest, row: RunRow): Promise<RunListBindings> {
    const planChanged = row.planVersion !== '' && options.planVersion !== row.planVersion;
    if (await sourceChangedSince(request, row)) return { ok: true, bindings: 'stale', planVersion: options.planVersion, planChanged, patternsChanged: false };
    let current: ScopeResolution;
    try {
      current = decidedOf(await options.resolveScope(request, row.investigationId, row.mask));
    } catch (error) {
      if (isAccessChanged(error) || isFault(error)) throw error;
      rethrowRulesFailure(error);
      return { ok: false, code: 'UNRESOLVED' };
    }
    if (current.status === 'unavailable') return { ok: false, code: 'UNRESOLVED' };
    if (current.status !== 'ok' || current.scope.sourceId !== row.sourceId) return { ok: false, code: 'NOT_FOUND' };
    const stale = current.scope.policyVersion !== row.policyVersion || current.scope.mappingVersion !== row.mappingVersion || current.scope.mask !== row.mask;
    return { ok: true, bindings: stale ? 'stale' : 'current', planVersion: options.planVersion, planChanged, patternsChanged: (current.scope.patternListVersion ?? '') !== row.patternListVersion };
  };
}
