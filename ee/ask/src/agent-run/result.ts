import { ExtensionRefusal, agentRunResultResponseSchema, agentRunStatusParamsSchema, agentRunStatusQuerySchema, readViewKeys, storedCopyOf, type AuditSink, type AgentRunEntry, type AgentRunLead, type AgentRunResultResponse, type AgentRunStatusParams, type ElementRefs, type ExtensionRequest, type ExtensionRoute } from '@neburyx/contracts';
import { viewKeysOf } from '@neburyx/ee-assistant-agent';
import { chunksOf, refsOfReading } from '../assistant/analysis-input.js';
import { storeThreadDelivery } from '../assistant/thread-delivery.js';
import { leadTextOf } from './lead-text.js';
import { STOPPED_SHORT, type StartRequest } from './lifecycle.js';
import type { RunRow, SummaryEntry } from './model.js';
import type { RunRecordAnswer } from './record.js';
import { hidesTypes, shownLabel, statusOf } from './status.js';
import { recordLostAccess, requireRunGrant } from './lost-access.js';

type Result = AgentRunResultResponse;
type ResultStep = Result['steps'][number];
type ResultPattern = Result['patterns'][number];
type Outcome = NonNullable<SummaryEntry['outcomes']>[number];

/** The plan's configured bounds of its widening and of its flow analysis's window, reported as configured: no call's arguments are stored. A result is only served for a run of the current plan version, so these are the run's own. */
export interface ResultBounds {
  readonly hops: number;
  readonly windowsDays: readonly number[];
  readonly flowWindow?: 'all-dates';
}

export interface AgentRunResultOptions {
  /** The record's accessor: the stored entries and leads of a run with a result, for its owner, while its bindings hold. */
  readonly readRecord: (request: StartRequest, investigationId: string, runId: string) => Promise<RunRecordAnswer>;
  readonly bounds: ResultBounds;
  readonly durable: () => AuditSink | undefined;
}

/** The codes whose count names what was not stored (the dropped findings and the leads past the cut): their references were never kept, so no number of theirs can be re-authorized and none is shown. */
const UNSTORED_COUNTS: ReadonlySet<string> = new Set(['dropped-no-citable-element', 'leads-not-shown']);

const RUN_RESULT_READ_ACTION = 'agent.run.result.read';

const EMPTY: ElementRefs = { entities: [], edges: [], aggregates: [], derived: [] };

/**
 * The keys of the record the viewer may read now: every key read again through the gate's registered read by references, for the run's investigation and source and the mask it was bound to (the `mask` of the request says only whether the reader asked for values), in chunks of at most `MAX_READ_REFS`; a key
 * the gate did not return is withheld. A refusal of the gate (its source unavailable, its audit unavailable) is the answer, and nothing is returned.
 */
export async function readableKeys(request: ExtensionRequest, row: Pick<RunRow, 'sourceId' | 'investigationId' | 'mask'>, keys: readonly string[]): Promise<ReadonlySet<string>> {
  if (keys.length === 0) return new Set();
  const reader = request.readElements;
  // every host of the agent's routes gives the gate's read by references; one that does not is wired wrong, and nothing is answered
  if (reader === undefined) throw new Error('the request has no read of elements by references');
  const parsed = readViewKeys(keys, row.sourceId);
  // a stored key the source's reader cannot parse is one it cannot vouch for: withheld, as one it did not return
  const refs = parsed.ok ? parsed.refs : EMPTY;
  const returned = new Set<string>();
  for (const chunk of chunksOf(refs)) {
    const reading = await reader({ sourceId: row.sourceId, investigationId: row.investigationId, mask: row.mask }, chunk);
    for (const key of viewKeysOf(refsOfReading(reading))) returned.add(key);
  }
  return returned;
}

async function checkedKeys(request: ExtensionRequest, row: Pick<RunRow, 'sourceId' | 'investigationId' | 'mask' | 'policyVersion' | 'limits'>, keys: readonly string[]): Promise<ReadonlySet<string>> {
  if (request.checkStored === undefined) throw new Error('the request has no check of stored copies');
  const { sourceId, investigationId, policyVersion: madeUnder } = row;
  const checked = await request.checkStored({ investigationId, sourceId, madeUnder, rejectUnfinished: true, oneRecord: { mostCopies: row.limits.references } }, keys.map((key) => storedCopyOf(key, sourceId)));
  if (checked.sourceChanged) throw new ExtensionRefusal({ code: 'CONFLICT', reason: 'record-no-longer-valid' });
  return new Set(keys.filter((_key, at) => checked.copies[at] === 'checked'));
}

/** A count of a step or an outcome: its stored figure only when every reference of the step's own entries is readable now; otherwise unknown, with no number someone could subtract to find a hidden one. */
const countShown = (count: SummaryEntry['count'], whole: boolean): ResultStep['count'] => (count === undefined ? undefined : whole ? (count.quality === 'unknown' ? { quality: 'unknown' } : { quality: count.quality, value: count.value }) : { quality: 'unknown' });

function stepOf(entry: SummaryEntry, own: readonly AgentRunEntry[], whole: boolean, figures: boolean): ResultStep {
  const count = figures ? countShown(entry.count, whole) : undefined;
  const read = [...new Set(own.flatMap((each) => each.coverage))];
  // a step that stopped at the budget or was cut read less than it set out to: its coverage is never exact alone
  const cut = (entry.outcomes ?? []).some((outcome) => STOPPED_SHORT.has(outcome.code)) && read.every((quality) => quality === 'exact');
  const coverage = cut ? [...read, 'lowerBound' as const] : read;
  const outcomes = (entry.outcomes ?? []).map((outcome) => {
    const shown = !figures || outcome.count === undefined ? undefined : UNSTORED_COUNTS.has(outcome.code) ? { quality: 'unknown' as const } : countShown(outcome.count, whole);
    return { code: outcome.code, ...(outcome.position === undefined ? {} : { position: outcome.position }), ...(shown === undefined ? {} : { count: shown }) };
  });
  return { key: entry.key, producesLeads: entry.producesLeads, state: entry.state, ...(count === undefined ? {} : { count }), outcomes, ...(figures ? { coverage } : {}) };
}

function patternOf(outcome: Outcome & { readonly position: number }, entries: ReadonlyMap<string, AgentRunEntry>, labels: readonly string[] | undefined, figures: boolean): ResultPattern {
  const call = outcome.code === 'pattern-called' && outcome.stepId !== undefined ? entries.get(outcome.stepId) : undefined;
  const label = shownLabel(labels?.[outcome.position]);
  return { position: outcome.position, ...(label === undefined ? {} : { label }), code: outcome.code, ...(call === undefined ? {} : { call: { outcome: call.outcome, ...(figures ? { coverage: [...call.coverage], cost: { ...call.cost } } : {}) } }) };
}

/** The leads the viewer may see: each lead's readable references in their stable-key order, its subject the first of them, its count a lower bound of them, exact for a finding read whole and shown whole, and with no `figures` never exact, which would tell whether something is left out; a lead with none left is dropped and the rest ranked again in their stored order. */
function leadsOf(leads: readonly AgentRunLead[], readable: ReadonlySet<string>, labels: readonly string[] | undefined, limitReached: boolean, figures: boolean): Result['leads'] {
  const shown: Result['leads'][number][] = [];
  for (const lead of leads) {
    const references = lead.references.filter((reference) => readable.has(reference)).sort();
    const subject = references[0];
    if (subject === undefined) continue;
    const position = lead.finding?.position;
    const label = position === undefined ? undefined : shownLabel(labels?.[position]);
    const partial = limitReached || lead.finding?.partial === true;
    // a lead is counted exactly only when its finding was read whole and every element of it is shown; anything else is a lower bound of what is shown
    const exact = figures && !partial && lead.finding?.size.quality === 'exact' && lead.finding.size.value === references.length && references.length === lead.references.length;
    shown.push({
      rank: shown.length + 1,
      reason: lead.reason,
      text: leadTextOf({ reason: lead.reason, elements: references.length, partial, exact }),
      ...(position === undefined ? {} : { position }),
      ...(label === undefined ? {} : { label }),
      partial,
      notDone: [...(lead.finding?.notDone ?? [])],
      count: { quality: exact ? 'exact' : 'lowerBound', value: references.length },
      subject,
      references,
    });
  }
  return shown;
}

/**
 * The result of a run, every reference re-authorized now for the viewer: the leads, the steps and the patterns, each from its stored source. A step's count and its outcomes' counts keep their stored figure only while every reference of
 * the step's own entries is readable; the leads cut and the findings dropped are said with no number. Labels come from the pack's list only while its version is the one the run was bound to; no label is stored.
 * With no `figures`, nothing the run used is told: no reads used, step or outcome count, coverage or cost.
 */
export function resultOf(row: RunRow, leads: readonly AgentRunLead[], readable: ReadonlySet<string>, labels: readonly string[] | undefined, bounds: ResultBounds, figures = true): Result {
  const byStep = new Map<string, AgentRunEntry[]>();
  for (const entry of row.entries) if (entry.stepKey !== undefined) byStep.set(entry.stepKey, [...(byStep.get(entry.stepKey) ?? []), entry]);
  // an entry with no step key cannot be told apart: then no step's counted scope is known, and no stored count is shown
  const placed = row.entries.every((entry) => entry.stepKey !== undefined);
  const entries = new Map(row.entries.map((entry) => [entry.stepId, entry]));
  const steps = row.summary.map((entry) => {
    const own = byStep.get(entry.key) ?? [];
    return stepOf(entry, own, placed && own.every((each) => each.references.every((reference) => readable.has(reference))), figures);
  });
  const patterns = row.summary.flatMap((entry) => (entry.outcomes ?? []).flatMap((outcome) => (outcome.position === undefined ? [] : [patternOf({ ...outcome, position: outcome.position }, entries, labels, figures)])));
  const status = statusOf(row, row.endedAtMs ?? row.startedAtMs, false, undefined, figures);
  const limitReached = row.state === 'limit-reached';
  const cut = row.summary.some((entry) => entry.producesLeads && (entry.outcomes ?? []).some((outcome) => outcome.code === 'leads-not-shown'));
  return {
    runId: row.id,
    state: row.state as Result['state'],
    planVersion: row.planVersion,
    partial: status.partial,
    ...(limitReached && status.notRead !== undefined ? { notRead: status.notRead } : {}),
    usage: { reads: { ...status.usage.reads } },
    bounds: { hops: bounds.hops, windowsDays: [...bounds.windowsDays], ...(bounds.flowWindow === undefined ? {} : { flowWindow: bounds.flowWindow }) },
    leads: leadsOf(leads, readable, labels, limitReached, figures),
    ...(cut ? { leadsNotShown: { quality: 'unknown' as const } } : {}),
    steps,
    patterns,
  };
}

/** `GET /v1/agent/investigations/{id}/runs/{runId}/result`: the result of a run for the person who started it, while they hold the grant of its source. A run that is not theirs, or has no result, is the one identical NOT_FOUND; a record whose bindings changed is a CONFLICT. */
export function createAgentRunResultRoute(options: AgentRunResultOptions): ExtensionRoute {
  return {
    method: 'GET',
    url: '/v1/agent/investigations/:id/runs/:runId/result',
    refusalAction: 'agent.run.result.read',
    permission: 'principal',
    capability: 'ai',
    oneDecision: true,
    params: agentRunStatusParamsSchema,
    query: agentRunStatusQuerySchema,
    investigation: { param: 'id', missing: 'NOT_FOUND' },
    responseSchema: agentRunResultResponseSchema,
    answerTags: 'investigation',
    async handler(request: ExtensionRequest): Promise<Result> {
      const { id, runId } = request.params as AgentRunStatusParams;
      if (request.investigation === undefined) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
      await requireRunGrant(request, request.investigation, RUN_RESULT_READ_ACTION, runId);
      const answer = await options.readRecord(request, id, runId);
      if (!answer.ok && answer.code === 'RECORD_NO_LONGER_VALID') await recordLostAccess(request, request.investigation.sourceId, { action: RUN_RESULT_READ_ACTION, investigationId: id, resourceType: 'agent-run', resourceRef: runId }, { madeMasked: answer.madeMasked });
      if (!answer.ok) throw answer.code === 'RECORD_NO_LONGER_VALID' ? new ExtensionRefusal({ code: 'CONFLICT', reason: 'record-no-longer-valid' }) : new ExtensionRefusal({ code: 'NOT_FOUND' });
      const { row } = answer;
      const keys = [...new Set([...answer.entries.flatMap((entry) => entry.references), ...answer.leads.flatMap((lead) => lead.references)])];
      // under a restriction the whole record is one check with one deadline, and no chunk of it is a request of its own
      const readable = hidesTypes(request, row.sourceId) ? await checkedKeys(request, row, keys) : await readableKeys(request, row, keys);
      const list = request.packPatterns?.(row.sourceId);
      const labels = list !== undefined && list.version === row.patternListVersion ? list.patterns.map((pattern) => pattern.label) : undefined;
      const result = resultOf(row, answer.leads, readable, labels, options.bounds, !hidesTypes(request, row.sourceId));
      await storeThreadDelivery(options.durable, request, RUN_RESULT_READ_ACTION, { id, sourceId: row.sourceId }, { resourceType: 'agent-run', resourceRef: runId, detail: { delivered: { items: result.leads.length } } });
      return result;
    },
  };
}
