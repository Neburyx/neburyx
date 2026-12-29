import { AGENT_PATTERN_LABEL_MAX, AGENT_STEP_NOT_RUN_REASONS, ExtensionRefusal, agentRunStatusParamsSchema, agentRunStatusQuerySchema, agentRunStatusResponseSchema, type AgentRunStatusParams, type AgentRunStatusResponse, type ExtensionRequest, type ExtensionRoute, withheldByPolicy } from '@neburyx/contracts';
import { INCOMPLETE_STEP_STATES, RUN_PATTERNS, type HiddenNames, type RunRow } from './model.js';
import type { AgentRunStore } from './run-store.js';
import { requireRunGrant, RUN_STATUS_READ_ACTION } from './lost-access.js';

/** What the host holds for a source and a person now: the versions a run is bound to. */
export interface CurrentBinding {
  readonly policyVersion: string;
  readonly mappingVersion: string;
  readonly mask: boolean;
}

export interface AgentRunStatusOptions {
  readonly store: AgentRunStore;
  /** Reads the current policy, mask and mapping version host-side, with no gate call and no source read; undefined where one has no readable version. */
  /** Ends the runs of a person whose lease has lapsed (the reaper); a read of a lapsed run calls it before it answers. Absent, a lapsed run is shown as it is. */
  readonly reap?: (userId: string) => Promise<number>;
  /** Removes the rows past their expiry (a read is one of the places it runs, the hourly removal of old run records another). Absent, an expired row is still never shown. */
  readonly expire?: () => Promise<number>;
  /** Also given the mask the run was bound to, for a host whose current mask of a run is the one it started with. */
  readonly currentBinding: (request: ExtensionRequest, sourceId: string, boundMask: boolean) => CurrentBinding | undefined | Promise<CurrentBinding | undefined>;
}

const IN_PROGRESS = new Set(['running', 'waiting']);
type NotRunReason = (typeof AGENT_STEP_NOT_RUN_REASONS)[number];
const NOT_RUN: ReadonlySet<string> = new Set(AGENT_STEP_NOT_RUN_REASONS);
const isNotRun = (code: string): code is NotRunReason => NOT_RUN.has(code);

/** A pattern's label as a route may carry it: none when it is empty or longer than the contract allows. */
export const shownLabel = (label: string | undefined): string | undefined => (label === undefined || label === '' || label.length > AGENT_PATTERN_LABEL_MAX ? undefined : label);

/** Whether a row is answerable at `nowMs`: released, and not past the expiry the end set. */
export const answerable = (row: RunRow, nowMs: number): boolean => row.released && (row.expiresAtMs === undefined || row.expiresAtMs > nowMs);

/** Whether a type of the source is hidden from the person: what a run used and counted then cannot be told, since it cannot be counted again. */
export const hidesTypes = (request: Pick<ExtensionRequest, 'hiddenTypes'>, sourceId: string): boolean => request.hiddenTypes?.(sourceId) !== undefined;

/** Whether a type is hidden from the person now that was not when the run started, or the row does not say what was: a run made with more in view may tell of what is no longer theirs to see. */
export async function narrowedSinceStart(request: Pick<ExtensionRequest, 'hiddenTypes' | 'hiddenTypesNow'>, row: Pick<RunRow, 'sourceId' | 'hiddenTypes'>): Promise<boolean> {
  // read anew where the host can: the request's catalogs hide every type when the policy could not be asked, which is a failed request and not a run that is no longer theirs
  return narrowedFrom(row.hiddenTypes, request.hiddenTypesNow === undefined ? request.hiddenTypes?.(row.sourceId) : await request.hiddenTypesNow(row.sourceId));
}

/** `narrowedSinceStart`, for names already read. */
export function narrowedFrom(then: HiddenNames | undefined, now: HiddenNames | undefined): boolean {
  if (now === undefined) return false;
  return then === undefined || now.entityTypes.some((type) => !then.entityTypes.includes(type)) || now.relationshipTypes.some((type) => !then.relationshipTypes.includes(type));
}

/**
 * Whether the patterns a run numbered may be shown: nothing of the source is hidden from the reader, or their own pattern list holds a pattern, is the run's and the source's mapping, which defines the
 * patterns, is unchanged since. Otherwise a label, a position, a state or a number of patterns could tell of a hidden one. With no pattern of their own there is nothing to show, whatever the run had.
 */
export const seesRunPatterns = (request: Pick<ExtensionRequest, 'hiddenTypes' | 'packPatterns' | 'mappingVersion'>, sourceId: string, run: { readonly patternListVersion: string | undefined; readonly mappingVersion: string }): boolean => {
  if (!hidesTypes(request, sourceId)) return true;
  const own = request.packPatterns?.(sourceId);
  return own !== undefined && own.patterns.length > 0 && own.version === run.patternListVersion && request.mappingVersion?.(sourceId) === run.mappingVersion;
};

/** Whether the source was removed or re-pointed since the run, told with no source read; a host that cannot say is one where it was. */
export async function sourceChangedSince(request: Pick<ExtensionRequest, 'checkStored'>, row: Pick<RunRow, 'investigationId' | 'sourceId' | 'policyVersion'>): Promise<boolean> {
  if (request.checkStored === undefined) return true;
  return (await request.checkStored({ investigationId: row.investigationId, sourceId: row.sourceId, madeUnder: row.policyVersion }, [])).sourceChanged;
}

/** The calls of a step that did not run, by position and reason, from the outcomes the plan noted on it, each with its pattern's label where one is given; none when the step has none. */
function notRunOf(entry: RunRow['summary'][number], labels: readonly string[] | undefined): Pick<AgentRunStatusResponse['steps'][number], 'notRun'> {
  const notRun = (entry.outcomes ?? []).flatMap(({ code, position }) => {
    if (position === undefined || !isNotRun(code)) return [];
    const label = shownLabel(labels?.[position]);
    return [{ position, reason: code, ...(label === undefined ? {} : { label }) }];
  });
  return notRun.length === 0 ? {} : { notRun };
}

/** The status of a run as its owner reads it: the shell and the step summary, nothing from the record. A count of a step is withheld, with no sign, when the versions it was bound to no longer match; with no `figures`, so is everything the run used and every call that did not run, and its configured limits stay. The labels of the calls that did not run are given only by a caller that read them from the pack's list at the run's version. */
export function statusOf(row: RunRow, nowMs: number, matches: boolean, labels?: readonly string[], figures = true): AgentRunStatusResponse {
  const inProgress = IN_PROGRESS.has(row.state);
  const activeEnd = row.state === 'waiting' && row.waitStartedAtMs !== undefined ? row.waitStartedAtMs : (row.endedAtMs ?? nowMs);
  const elapsedMs = Math.max(0, activeEnd - row.startedAtMs - row.waitedMs);
  const completed = row.usage.completedCalls > 0;
  const notRead = row.state === 'limit-reached' ? ('lowerBound' as const) : row.state === 'cancelled' || row.state === 'failed' ? ('unknown' as const) : undefined;
  const used = (value: number): { used?: number } => (figures ? { used: value } : {});
  return {
    runId: row.id,
    state: row.state,
    ...(row.cause === undefined ? {} : { cause: row.cause }),
    partial: (row.state === 'limit-reached' && completed) || ((row.state === 'finished' || row.state === 'found-nothing') && row.summary.some((entry) => INCOMPLETE_STEP_STATES.has(entry.state))),
    ...(figures ? { elapsedMs } : {}),
    usage: {
      reads: { ...used(row.usage.reads), limit: row.limits.reads },
      timeMs: { ...used(Math.min(elapsedMs, Number.MAX_SAFE_INTEGER)), limit: row.limits.timeMs },
      steps: { ...used(row.usage.steps), limit: row.limits.steps },
      rows: { ...used(row.usage.rows), limit: row.limits.rows },
      ...(figures ? { refusedSteps: row.usage.refusedSteps, modelCalls: row.usage.modelCalls } : {}),
    },
    ...(!figures || notRead === undefined || inProgress ? {} : { notRead }),
    steps: row.summary.map((entry) => ({
      key: entry.key,
      producesLeads: entry.producesLeads,
      state: entry.state,
      ...(figures && matches && entry.count !== undefined ? { count: entry.count } : {}),
      ...(entry.reason === undefined ? {} : { reason: entry.reason }),
      ...(figures ? notRunOf(entry, labels) : {}),
    })),
  };
}

/** `GET /v1/agent/investigations/{id}/runs/{runId}`: the status of a run, for the person who started it and no other, while they hold the grant of its source. Every way the run is not theirs to see is one identical NOT_FOUND. */
export function createAgentRunStatusRoute(options: AgentRunStatusOptions): ExtensionRoute {
  return {
    method: 'GET',
    url: '/v1/agent/investigations/:id/runs/:runId',
    permission: 'principal',
    capability: 'ai',
    params: agentRunStatusParamsSchema,
    query: agentRunStatusQuerySchema,
    investigation: { param: 'id', missing: 'NOT_FOUND' },
    responseSchema: agentRunStatusResponseSchema,
    answerTags: 'investigation',
    async handler(request: ExtensionRequest): Promise<AgentRunStatusResponse> {
      const { runId } = request.params as AgentRunStatusParams;
      const { investigation } = request;
      if (investigation === undefined) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
      await requireRunGrant(request, investigation, RUN_STATUS_READ_ACTION, runId);
      await options.expire?.().catch(() => 0);
      let row = await options.store.get(runId);
      const nowMs = await options.store.now();
      if (row !== undefined && row.released && row.userId === request.principalId && row.investigationId === investigation.id && IN_PROGRESS.has(row.state) && row.leaseUntilMs <= nowMs && options.reap !== undefined) {
        await options.reap(row.userId).catch(() => 0);
        row = await options.store.get(runId);
      }
      if (row === undefined || row.userId !== request.principalId || row.investigationId !== investigation.id || !answerable(row, nowMs)) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
      if ((await withheldByPolicy(request, row.mask)) || (await narrowedSinceStart(request, row))) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
      const current = await options.currentBinding(request, row.sourceId, row.mask);
      // of a run on a source that can no longer be read, one taken out of the file among them, not even the figures of what was read are sent
      if (current === undefined && (await request.sourceReadable?.(row.sourceId)) === false) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
      const matches = current !== undefined && current.policyVersion === row.policyVersion && current.mappingVersion === row.mappingVersion && current.mask === row.mask;
      const list = request.packPatterns?.(row.sourceId);
      const labels = list !== undefined && list.version === row.patternListVersion ? list.patterns.map((pattern) => pattern.label) : undefined;
      const figures = current?.policyVersion === row.policyVersion && !hidesTypes(request, row.sourceId) && !(await sourceChangedSince(request, row));
      // the pattern step's state, reason and calls, and whether the run is partial for them, are told only with the patterns
      const told = seesRunPatterns(request, row.sourceId, row) ? row : { ...row, summary: row.summary.filter((entry) => entry.key !== RUN_PATTERNS) };
      return statusOf(told, nowMs, matches, labels, figures);
    },
  };
}
