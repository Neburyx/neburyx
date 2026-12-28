import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AGENT_LEAD_REASONS, AGENT_PATTERN_LABEL_MAX, ExtensionRefusal, MAX_READ_REFS, agentRunResultResponseSchema, entityViewKey, storedCopyOf, type AgentRunEntry, type AgentRunLead, type AgentRunResultResponse, type AuditEvent, type ElementRefs, type ExtensionRequest, type PackPatternList, type SummaryReading, type StoredElements } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { leadTextOf } from './lead-text.js';
import type { ScopeResolution } from './lifecycle.js';
import { DEFAULT_RUN_LIMITS, EMPTY_USAGE, type RunRow, type SummaryEntry } from './model.js';
import { createRunRecordReader } from './record.js';
import { createAgentRunResultRoute, resultOf } from './result.js';
import { createMemoryAgentRunStore, type MemoryAgentRunStore } from './run-store.js';

const PERSON = '0192f000-0000-7000-8000-000000000001';
const OTHER = '0192f000-0000-7000-8000-000000000002';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const ELSEWHERE = '0192f000-0000-7000-8000-0000000000a2';
const RUN = '0192f000-0000-7000-8000-0000000000c1';
const UNKNOWN = '0192f000-0000-7000-8000-0000000000c9';
const SOURCE = 'src-1';
const PLAN = 'plan.1';
const LIST = 'list.1';
const BOUNDS = { hops: 2, windowsDays: [90, 365] };

const key = (id: string): string => entityViewKey({ sourceId: SOURCE, entityType: 'Item', stableId: id });
const keys = (prefix: string, count: number): string[] => Array.from({ length: count }, (_, at) => key(`${prefix}-${String(at).padStart(3, '0')}`));

const entry = (stepId: string, stepKey: string | undefined, references: readonly string[], over: Partial<AgentRunEntry> = {}): AgentRunEntry => ({ stepId, ...(stepKey === undefined ? {} : { stepKey }), tool: 'a_tool', kind: 'read', outcome: 'ok', coverage: ['exact'], cost: { reads: 1, pages: 1, rows: references.length, timeMs: 3 }, references: [...references], ...over });

const SELECTED = keys('sel', 3);
const PATTERN_HITS = keys('pat', 4);
const GROUPED = keys('grp', 30);

function row(over: Partial<RunRow> = {}): RunRow {
  const summary: SummaryEntry[] = [
    { key: 'read-selection', producesLeads: false, state: 'done', count: { quality: 'exact', value: 3 } },
    { key: 'run-patterns', producesLeads: false, state: 'done', count: { quality: 'exact', value: 1 }, outcomes: [{ code: 'pattern-called', position: 0, stepId: 'step-2' }, { code: 'no-anchor-in-read', position: 1 }] },
    { key: 'rank-and-group', producesLeads: true, state: 'done', count: { quality: 'exact', value: 2 }, outcomes: [{ code: 'dropped-no-citable-element', count: { quality: 'exact', value: 4 } }] },
  ];
  return {
    id: RUN,
    userId: PERSON,
    investigationId: INVESTIGATION,
    sourceId: SOURCE,
    mask: false,
    policyVersion: 'p1',
    mappingVersion: 'm1',
    patternListVersion: LIST,
    planVersion: PLAN,
    hiddenTypes: { entityTypes: ['Hidden'], relationshipTypes: [] },
    state: 'finished',
    cause: undefined,
    closing: undefined,
    limits: DEFAULT_RUN_LIMITS,
    usage: { ...EMPTY_USAGE, reads: 7, steps: 3, completedCalls: 3 },
    released: true,
    startedAtMs: 1_000_000,
    deadlineAtMs: 1_060_000,
    endedAtMs: 1_010_000,
    expiresAtMs: 1_000_000 + 24 * 3_600_000,
    ownerId: 'owner-1',
    leaseUntilMs: 0,
    cancelRequested: false,
    waitStartedAtMs: undefined,
    waitExpiresAtMs: undefined,
    waitedMs: 0,
    waitDecision: undefined,
    wait: undefined,
    summary,
    entries: [entry('step-1', 'read-selection', SELECTED), entry('step-2', 'run-patterns', PATTERN_HITS, { kind: 'pattern', coverage: ['exact', 'lowerBound'], cost: { reads: 2, pages: 2, rows: 9, timeMs: 12 } }), entry('step-3', 'rank-and-group', GROUPED, { kind: 'analysis' })],
    leads: [
      { reason: 'repeated-structure', references: PATTERN_HITS, finding: { position: 0, partial: false, notDone: [], size: { quality: 'exact', value: 4 } } },
      { reason: 'shared-connection', references: GROUPED.slice(0, 20), finding: { partial: false, notDone: [], size: { quality: 'exact', value: 30 } } },
    ],
    recordCleared: false,
    closeLogged: true,
    expiryLogged: false,
    ...over,
  };
}

interface Reads {
  readonly calls: { readonly scope: unknown; readonly size: number }[];
}

/** A gate's read by references that returns every entity asked for except the hidden ones. */
function gateOf(hidden: ReadonlySet<string>, reads: Reads, failure?: Error, failsFrom = 1): NonNullable<ExtensionRequest['readElements']> {
  return async (scope, refs: ElementRefs) => {
    reads.calls.push({ scope, size: refs.entities.length + refs.edges.length + refs.aggregates.length + refs.derived.length });
    if (failure !== undefined && reads.calls.length >= failsFrom) throw failure;
    const nodes = refs.entities.filter((ref) => !hidden.has(entityViewKey(ref))).map((ref) => ({ ref }));
    return { nodes, edges: [], unresolved: 0, omitted: false, notRetrieved: { quality: 'exact', value: 0 }, uncounted: 0 } as unknown as SummaryReading;
  };
}

interface RigOptions {
  readonly scope?: Partial<{ policyVersion: string; mappingVersion: string; patternListVersion: string; sourceId: string; mask: boolean }>;
  readonly planVersion?: string;
  readonly hidden?: ReadonlySet<string>;
  readonly failure?: Error;
  /** The number of the first read that fails with `failure`; the first one when absent. */
  readonly failsFrom?: number;
  readonly patterns?: PackPatternList;
  readonly principalId?: string;
  readonly investigationId?: string;
  /** What the durable audit writer rejects with; absent, it takes every event. */
  readonly auditFailure?: Error;
  /** Whether the person may still read the source; they may when absent. */
  readonly readable?: boolean;
  /** Whether the person still holds the grant of the source; they do when absent. */
  readonly granted?: boolean;
  /** A type of the source is hidden from the person. */
  readonly typeHidden?: boolean;
  /** Whether the person may read the source without the mask; absent, the host cannot say. */
  readonly mayReveal?: boolean;
  /** The source was removed or re-pointed by the time of the check of stored copies. */
  readonly sourceChanged?: boolean;
  /** The queued audit writer rejects every event. */
  readonly queueFails?: boolean;
}

function rig(store: MemoryAgentRunStore, options: RigOptions = {}) {
  const reads: Reads = { calls: [] };
  const resolveScope = async (_request: unknown, _investigationId: string, boundMask: boolean): Promise<ScopeResolution> => ({ status: 'ok', scope: { sourceId: SOURCE, mask: boundMask, policyVersion: 'p1', mappingVersion: 'm1', patternListVersion: LIST, ...options.scope } });
  const delivered: AuditEvent[] = [];
  const durable = () => ({ record: async (event: AuditEvent) => (options.auditFailure === undefined ? void delivered.push(event) : Promise.reject(options.auditFailure)) });
  const queued: AuditEvent[] = [];
  const audit = { record: async (event: AuditEvent) => (options.queueFails === true ? Promise.reject(new Error('down')) : void queued.push(event)) };
  const checks: { readonly scope: unknown; readonly copies: readonly StoredElements[] }[] = [];
  // the host's check of stored copies: one answer for each copy, and a copy that names nothing is not one that passed
  const checkStored: NonNullable<ExtensionRequest['checkStored']> = async (scope, copies) => {
    checks.push({ scope, copies });
    if (options.failure !== undefined) throw options.failure;
    const gone = (copy: (typeof copies)[number]): boolean => copy.entities.length + copy.relationships.length === 0 || copy.entities.some((ref) => options.hidden?.has(entityViewKey(ref)) === true);
    return { restricted: true, sourceChanged: options.sourceChanged === true, copies: copies.map((copy) => (options.sourceChanged === true || gone(copy) ? 'unchecked' : 'checked')) };
  };
  const route = createAgentRunResultRoute({ durable, readRecord: createRunRecordReader({ store, resolveScope, planVersion: options.planVersion ?? PLAN }), bounds: BOUNDS });
  const investigationId = options.investigationId ?? INVESTIGATION;
  const request = {
    principalId: options.principalId ?? PERSON,
    params: { id: investigationId, runId: RUN },
    investigation: { id: investigationId, sourceId: SOURCE },
    readElements: gateOf(options.hidden ?? new Set(), reads, options.failure, options.failsFrom),
    checkStored,
    packPatterns: () => options.patterns ?? { version: LIST, patterns: [{ id: 'p0', label: 'First pattern', anchorType: 'Item', form: { kind: 'preset', template: 'shared-attribute', parameters: {} } }] },
    audit,
    principalRole: 'investigator',
    traceId: 'trace-1',
    sourceReadable: async () => options.readable !== false,
    sourceGranted: async () => options.granted !== false,
    hiddenTypes: () => (options.typeHidden === true ? { entityTypes: ['Hidden'], relationshipTypes: [], names: [], shown: { entityTypes: [], relationshipTypes: [], derivedRules: [] } } : undefined),
    ...(options.mayReveal === undefined ? {} : { mayReveal: async () => options.mayReveal === true }),
  } as unknown as ExtensionRequest;
  const call = async (runId = RUN): Promise<AgentRunResultResponse> => agentRunResultResponseSchema.parse(await route.handler({ ...request, params: { id: investigationId, runId } } as ExtensionRequest));
  return { route, reads, checks, delivered, queued, call };
}

const storeWith = (...rows: RunRow[]): MemoryAgentRunStore => {
  const store = createMemoryAgentRunStore(1_020_000);
  for (const each of rows) store.rows.set(each.id, each);
  return store;
};

const refusalOf = async (work: Promise<unknown>): Promise<Record<string, unknown>> => {
  const error = await work.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(ExtensionRefusal);
  return Object.fromEntries(Object.entries(error as ExtensionRefusal).filter(([name, value]) => value !== undefined && name !== 'name'));
};

/** Every number an answer shows, by where it is. */
function numbersOf(answer: AgentRunResultResponse): Map<string, number> {
  const found = new Map<string, number>();
  answer.leads.forEach((lead, at) => (lead.count.quality === 'unknown' ? undefined : found.set(`lead.${at}`, lead.count.value)));
  for (const step of answer.steps) {
    if (step.count !== undefined && step.count.quality !== 'unknown') found.set(`step.${step.key}`, step.count.value);
    step.outcomes.forEach((outcome, at) => (outcome.count === undefined || outcome.count.quality === 'unknown' ? undefined : found.set(`outcome.${step.key}.${at}`, outcome.count.value)));
  }
  return found;
}

describe('the result route (failure cases first)', () => {
  it('holds its reads to one decision, and sends and records nothing when access changes between two of them', async () => {
    const many = keys('many', MAX_READ_REFS + 1);
    const r = rig(storeWith(row({ entries: [entry('step-1', 'read-selection', many)] })), { failure: new ExtensionRefusal({ code: 'CONFLICT', reason: 'read-access-changed' }), failsFrom: 2 });
    expect(r.route.oneDecision).toBe(true);
    expect(await refusalOf(r.call())).toEqual({ code: 'CONFLICT', reason: 'read-access-changed' });
    expect(r.reads.calls).toHaveLength(2);
    expect(r.delivered).toEqual([]);
  });

  it.each([false, true])('answers the one NOT_FOUND with one denied event once the grant of the source is gone, reading nothing, the event writer failing: %s', async (queueFails) => {
    for (const over of [{}, { policyVersion: 'p2' }]) {
      const r = rig(storeWith(row()), { granted: false, readable: false, queueFails, scope: over });
      expect(await refusalOf(r.call())).toEqual({ code: 'NOT_FOUND' });
      expect(r.queued).toEqual(queueFails ? [] : [{ actorId: PERSON, actorRole: 'investigator', action: 'agent.run.result.read', result: 'denied', sourceId: SOURCE, investigationId: INVESTIGATION, resourceType: 'agent-run', resourceRef: RUN, traceId: 'trace-1' }]);
      expect(r.reads.calls).toEqual([]);
      expect(r.delivered).toEqual([]);
    }
  });

  it('sends no used figure, coverage or cost for a person a type is hidden from under the same access, and keeps the states, the outcomes and the leads', async () => {
    const full = await rig(storeWith(row())).call();
    const answer = await rig(storeWith(row()), { typeHidden: true }).call();
    expect(answer.usage).toEqual({ reads: { limit: DEFAULT_RUN_LIMITS.reads } });
    expect(answer.notRead).toBeUndefined();
    for (const step of answer.steps) {
      expect(step).not.toHaveProperty('count');
      expect(step).not.toHaveProperty('coverage');
      for (const outcome of step.outcomes) expect(outcome).not.toHaveProperty('count');
    }
    expect(answer.steps.map((step) => [step.key, step.state, step.outcomes.map((outcome) => outcome.code)])).toEqual(full.steps.map((step) => [step.key, step.state, step.outcomes.map((outcome) => outcome.code)]));
    expect(answer.patterns.map((pattern) => pattern.call)).toEqual(full.patterns.map((pattern) => (pattern.call === undefined ? undefined : { outcome: pattern.call.outcome })));
    expect(answer.leads.map((lead) => [lead.reason, lead.references])).toEqual(full.leads.map((lead) => [lead.reason, lead.references]));
    expect(full.usage.reads.used).toBe(7);
    expect(full.patterns.some((pattern) => pattern.call?.cost !== undefined)).toBe(true);
  });

  it('words and counts a lead from the elements shown alone, for a person a type is hidden from', async () => {
    const leadOver = (stored: readonly string[]): RunRow => row({ leads: [{ reason: 'repeated-structure', references: [...stored], finding: { position: 0, partial: false, notDone: [], size: { quality: 'exact', value: stored.length } } }] });
    const gone = PATTERN_HITS[3] as string;
    const short = await rig(storeWith(leadOver(PATTERN_HITS)), { typeHidden: true, hidden: new Set([gone]) }).call();
    const whole = await rig(storeWith(leadOver(PATTERN_HITS.slice(0, 3))), { typeHidden: true }).call();
    expect(short.leads).toEqual(whole.leads);
    expect(whole.leads[0]?.count).toEqual({ quality: 'lowerBound', value: 3 });
    expect(whole.leads[0]?.text).toBe(leadTextOf({ reason: 'repeated-structure', elements: 3, partial: false, exact: false }));
    expect((await rig(storeWith(leadOver(PATTERN_HITS.slice(0, 3)))).call()).leads[0]?.count).toEqual({ quality: 'exact', value: 3 });
  });

  it('checks every key of the result as one request with one deadline for a person a type is hidden from', async () => {
    const r = rig(storeWith(row()), { typeHidden: true });
    await r.call();
    expect(r.reads.calls).toEqual([]);
    const each = [...new Set([...SELECTED, ...PATTERN_HITS, ...GROUPED])];
    expect(r.checks).toEqual([{ scope: { investigationId: INVESTIGATION, sourceId: SOURCE, madeUnder: 'p1', rejectUnfinished: true, oneRecord: { mostCopies: DEFAULT_RUN_LIMITS.references } }, copies: each.map((named) => storedCopyOf(named, SOURCE)) }]);
  });

  it('answers why where that check could not finish, and delivers nothing', async () => {
    const failure = new ExtensionRefusal({ code: 'QUERY_TIMEOUT', timeoutMs: 1000 });
    const r = rig(storeWith(row()), { typeHidden: true, failure });
    await expect(r.call()).rejects.toBe(failure);
    expect(r.delivered).toEqual([]);
  });

  it('answers CONFLICT for a source removed or re-pointed by the time of that check, and delivers nothing', async () => {
    const r = rig(storeWith(row()), { typeHidden: true, sourceChanged: true });
    expect(await refusalOf(r.call())).toEqual({ code: 'CONFLICT', reason: 'record-no-longer-valid' });
    expect(r.delivered).toEqual([]);
  });

  it('sends no unread label for a run that reached a limit, to a person a type is hidden from', async () => {
    const stopped = (): RunRow => row({ state: 'limit-reached', cause: 'reads' });
    expect((await rig(storeWith(stopped())).call()).notRead).toBe('lowerBound');
    expect((await rig(storeWith(stopped()), { typeHidden: true }).call()).notRead).toBeUndefined();
  });

  it.each([false, true])('records one denied event for a result asked for after the source is lost, and answers the same with the event writer failing: %s', async (queueFails) => {
    const r = rig(storeWith(row()), { readable: false, queueFails, scope: { policyVersion: 'p2' } });
    expect(await refusalOf(r.call())).toEqual({ code: 'CONFLICT', reason: 'record-no-longer-valid' });
    expect(r.queued).toEqual(queueFails ? [] : [{ actorId: PERSON, actorRole: 'investigator', action: 'agent.run.result.read', result: 'denied', sourceId: SOURCE, investigationId: INVESTIGATION, resourceType: 'agent-run', resourceRef: RUN, traceId: 'trace-1' }]);
    expect(r.reads.calls).toEqual([]);
    const changed = rig(storeWith(row()), { scope: { policyVersion: 'p2' } });
    await refusalOf(changed.call());
    expect(changed.queued).toEqual([]);
  });

  it.each([false, true])('records one denied event for a result made with values that a person who lost the right to them is refused, with the event writer failing: %s', async (queueFails) => {
    const lost = rig(storeWith(row()), { mayReveal: false, queueFails, scope: { mask: true } });
    expect(await refusalOf(lost.call())).toEqual({ code: 'CONFLICT', reason: 'record-no-longer-valid' });
    expect(lost.queued).toEqual(queueFails ? [] : [expect.objectContaining({ action: 'agent.run.result.read', result: 'denied', sourceId: SOURCE, resourceRef: RUN })]);
    const holder = rig(storeWith(row()), { mayReveal: true, queueFails, scope: { mask: true } });
    await refusalOf(holder.call());
    expect(holder.queued).toEqual([]);
  });

  it('answers CONFLICT with the reason record-no-longer-valid, and reads nothing, for each binding that changed, the resolved mask among them', async () => {
    const changes: RigOptions[] = [{ scope: { policyVersion: 'p2' } }, { scope: { mappingVersion: 'm2' } }, { scope: { patternListVersion: 'list.2' } }, { scope: { sourceId: 'src-2' } }, { scope: { mask: true } }, { planVersion: 'plan.2' }];
    for (const change of changes) {
      const r = rig(storeWith(row()), change);
      expect(await refusalOf(r.call())).toEqual({ code: 'CONFLICT', reason: 'record-no-longer-valid' });
      expect(r.reads.calls).toEqual([]);
    }
  });

  it('answers the one identical NOT_FOUND for a run of another person, another investigation, an unknown run, an expired one and one with no result', async () => {
    const cases: [MemoryAgentRunStore, RigOptions, string?][] = [
      [storeWith(row()), { principalId: OTHER }],
      [storeWith(row()), { investigationId: ELSEWHERE }],
      [storeWith(row()), {}, UNKNOWN],
      [storeWith(row({ expiresAtMs: 1_015_000 })), {}],
      [storeWith(row({ state: 'cancelled', cause: 'cancelled-by-user' })), {}],
      [storeWith(row({ state: 'failed', cause: 'dispatch-error' })), {}],
      [storeWith(row({ state: 'limit-reached', cause: 'reads', usage: { ...EMPTY_USAGE, reads: 40 } })), {}],
      [storeWith(row({ recordCleared: true })), {}],
    ];
    for (const [store, options, runId] of cases) {
      const r = rig(store, options);
      expect(await refusalOf(r.call(runId))).toEqual({ code: 'NOT_FOUND' });
      expect(r.reads.calls).toEqual([]);
    }
    const closed = storeWith(row());
    closed.drop(RUN);
    expect(await refusalOf(rig(closed).call())).toEqual({ code: 'NOT_FOUND' });
  });

  it('passes the gate refusal on and returns nothing when the source or its audit is unavailable', async () => {
    const unavailable = new ExtensionRefusal({ code: 'SOURCE_UNAVAILABLE', reason: 'unreachable' });
    expect(await refusalOf(rig(storeWith(row()), { failure: unavailable }).call())).toEqual({ code: 'SOURCE_UNAVAILABLE', reason: 'unreachable' });
    expect(await refusalOf(rig(storeWith(row()), { failure: new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' }) }).call())).toEqual({ code: 'AUDIT_UNAVAILABLE' });
  });

  it('drops a lead whose every reference is withheld and ranks the rest again; a new subject when the first is withheld', async () => {
    const answer = await rig(storeWith(row()), { hidden: new Set([...PATTERN_HITS, GROUPED[0] ?? '']) }).call();
    expect(answer.leads.map((lead) => lead.reason)).toEqual(['shared-connection']);
    expect(answer.leads.map((lead) => [lead.rank, lead.reason, lead.subject])).toEqual([[1, 'shared-connection', GROUPED[1]]]);
    expect(answer.leads[0]?.references).toEqual(GROUPED.slice(1, 20));
  });

  it('never shows a count whose counted scope holds a withheld reference: the step and its outcomes are unknown, other steps keep their figure', async () => {
    const answer = await rig(storeWith(row()), { hidden: new Set([GROUPED[25] ?? '']) }).call();
    const step = (name: string) => answer.steps.find((each) => each.key === name);
    expect(step('rank-and-group')?.count).toEqual({ quality: 'unknown' });
    expect(step('read-selection')?.count).toEqual({ quality: 'exact', value: 3 });
    // the withheld reference is outside the lead's shown references, and the lead is whole
    expect(answer.leads[1]?.references).toEqual(GROUPED.slice(0, 20));
  });

  it('shows no stored count when an entry has no step key, as in a record written before it was kept', async () => {
    const old = row({ entries: row().entries.map(({ stepKey: _dropped, ...rest }) => rest) });
    const answer = await rig(storeWith(old)).call();
    expect(answer.steps.every((step) => step.count === undefined || step.count.quality === 'unknown')).toBe(true);
  });
});

describe('the result route', () => {
  it('reads every reference again through the gate in chunks of at most 100, for the run investigation and the mask it was bound to', async () => {
    const many = keys('wide', 230);
    const wide = row({ mask: true, entries: [entry('step-1', 'read-selection', many)], leads: [{ reason: 'connecting-path', references: many.slice(0, 5) }] });
    const r = rig(storeWith(wide));
    const answer = await r.call();
    expect(r.reads.calls.map((each) => each.size)).toEqual([100, 100, 30]);
    expect(r.reads.calls.every((each) => JSON.stringify(each.scope) === JSON.stringify({ sourceId: SOURCE, investigationId: INVESTIGATION, mask: true }))).toBe(true);
    expect(answer.leads).toHaveLength(1);
  });

  it('answers the leads ranked, each with its reason, sentence, label by position, partial flag, codes, its count (exact only when read and shown whole) and its subject', async () => {
    const answer = await rig(storeWith(row())).call();
    expect(answer.leads[0]).toEqual({ rank: 1, reason: 'repeated-structure', text: 'A pattern of the pack matched these elements: 4 elements.', position: 0, label: 'First pattern', partial: false, notDone: [], count: { quality: 'exact', value: 4 }, subject: PATTERN_HITS[0], references: PATTERN_HITS });
    expect(answer.planVersion).toBe(PLAN);
    expect(answer.bounds).toEqual(BOUNDS);
    expect(answer.usage).toEqual({ reads: { used: 7, limit: DEFAULT_RUN_LIMITS.reads } });
    expect(answer).not.toHaveProperty('notRead');
    expect(answer.partial).toBe(false);
  });

  it('counts a lead of any reason read whole, every element shown, exactly; the same lead partial, cut or with one element withheld as a lower bound', async () => {
    const pair = keys('pair', 2);
    const lead = (partial: boolean): AgentRunLead => ({ reason: 'shared-connection', references: pair, finding: { partial, notDone: [], size: { quality: 'exact', value: 2 } } });
    expect((await rig(storeWith(row({ leads: [lead(false)] }))).call()).leads[0]).toMatchObject({ count: { quality: 'exact', value: 2 }, text: 'These elements share a connection: 2 elements.' });
    expect((await rig(storeWith(row({ leads: [lead(true)] }))).call()).leads[0]?.count).toEqual({ quality: 'lowerBound', value: 2 });
    expect((await rig(storeWith(row({ leads: [lead(false)] })), { hidden: new Set(pair.slice(0, 1)) }).call()).leads[0]?.count).toEqual({ quality: 'lowerBound', value: 1 });
    expect((await rig(storeWith(row({ leads: [{ reason: 'shared-connection', references: pair }] }))).call()).leads[0]?.count).toEqual({ quality: 'lowerBound', value: 2 });
  });

  it('never shows exact coverage alone on a step that stopped at the budget or was cut: its coverage gains a lower bound, while its call count stays exact', async () => {
    for (const code of ['widening-stopped-at-budget', 'widening-cut'] as const) {
      const base = row();
      const stopped = row({
        summary: [...base.summary, { key: 'widen', producesLeads: false, state: 'partial', count: { quality: 'lowerBound', value: 3 }, outcomes: [{ code, ...(code === 'widening-cut' ? {} : { count: { quality: 'exact' as const, value: 4 } }) }] }],
        entries: [...base.entries, entry('step-4', 'widen', SELECTED, { kind: 'expand' as never })],
      });
      const widen = (await rig(storeWith(stopped)).call()).steps.find((step) => step.key === 'widen');
      expect(widen?.coverage).toEqual(['exact', 'lowerBound']);
      if (code === 'widening-stopped-at-budget') expect(widen?.outcomes).toEqual([{ code, count: { quality: 'exact', value: 4 } }]);
    }
    expect((await rig(storeWith(row())).call()).steps.find((step) => step.key === 'read-selection')?.coverage).toEqual(['exact']);
  });

  it('counts a cycle read whole, every element shown, exactly, and says so; a cycle cut, partial or not all shown, as a lower bound', async () => {
    const cycle = keys('cyc', 8);
    const lead = (over: Partial<NonNullable<AgentRunLead['finding']>> = {}): AgentRunLead => ({ reason: 'cycle', references: cycle, finding: { partial: false, notDone: [], size: { quality: 'exact', value: 8 }, ...over } });
    const whole = await rig(storeWith(row({ leads: [lead()] }))).call();
    expect(whole.leads[0]).toMatchObject({ reason: 'cycle', count: { quality: 'exact', value: 8 }, text: 'A cycle runs through these elements: 8 elements.' });
    for (const over of [{ partial: true }, { size: { quality: 'exact' as const, value: 9 } }, { size: { quality: 'lowerBound' as const, value: 8 } }]) {
      expect((await rig(storeWith(row({ leads: [lead(over)] }))).call()).leads[0]?.count).toEqual({ quality: 'lowerBound', value: 8 });
    }
    expect((await rig(storeWith(row({ leads: [lead()] })), { hidden: new Set(cycle.slice(0, 1)) }).call()).leads[0]?.count).toEqual({ quality: 'lowerBound', value: 7 });
    const loop = await rig(storeWith(row({ leads: [{ reason: 'self-loop', references: cycle.slice(0, 2), finding: { partial: false, notDone: [], size: { quality: 'exact', value: 2 } } }] }))).call();
    expect(loop.leads[0]).toMatchObject({ count: { quality: 'exact', value: 2 }, text: 'A relationship runs from this element back to itself, a cycle of length 1: 2 elements.' });
  });

  it('never shows the finding size or the capped reference count as exact: a finding of 30 with 20 references is a lower bound of 20', async () => {
    const answer = await rig(storeWith(row())).call();
    expect(answer.leads[1]?.count).toEqual({ quality: 'lowerBound', value: 20 });
    expect(JSON.stringify(answer.leads[1])).not.toContain('30');
    const fewer = await rig(storeWith(row()), { hidden: new Set(GROUPED.slice(0, 2)) }).call();
    expect(fewer.leads[1]?.count).toEqual({ quality: 'lowerBound', value: 18 });
  });

  it('gives no label where the application has no pattern list now, and a label from each pack list by position', async () => {
    const answer = await rig(storeWith(row()), { patterns: undefined as never }).call();
    expect(answer.leads[0]?.label).toBe('First pattern');
    const other: PackPatternList = { version: LIST, patterns: [{ id: 'q0', label: 'Another pack pattern', anchorType: 'Thing', form: { kind: 'preset', template: 'linked-entities', parameters: {} } }] };
    const relabelled = await rig(storeWith(row()), { patterns: other }).call();
    expect(relabelled.leads[0]?.label).toBe('Another pack pattern');
    expect(relabelled.patterns[0]?.label).toBe('Another pack pattern');
  });

  it('gives no label past the contract\'s length, on the lead or the pattern, and the answer still holds to its schema', async () => {
    const long: PackPatternList = { version: LIST, patterns: [{ id: 'q0', label: 'x'.repeat(AGENT_PATTERN_LABEL_MAX + 1), anchorType: 'Thing', form: { kind: 'preset', template: 'linked-entities', parameters: {} } }] };
    const answer = await rig(storeWith(row()), { patterns: long }).call();
    expect(agentRunResultResponseSchema.safeParse(answer).success).toBe(true);
    expect(answer.leads[0]).not.toHaveProperty('label');
    expect(answer.patterns[0]).not.toHaveProperty('label');
  });

  it('answers each pattern outcome by its position, a call with its entry outcome, coverage and cost', async () => {
    const answer = await rig(storeWith(row())).call();
    expect(answer.patterns).toEqual([
      { position: 0, label: 'First pattern', code: 'pattern-called', call: { outcome: 'ok', coverage: ['exact', 'lowerBound'], cost: { reads: 2, pages: 2, rows: 9, timeMs: 12 } } },
      { position: 1, code: 'no-anchor-in-read' },
    ]);
    expect(answer.steps.find((step) => step.key === 'run-patterns')?.coverage).toEqual(['exact', 'lowerBound']);
  });

  it('says the dropped findings and the leads not shown with no number', async () => {
    const cut = row({ summary: row().summary.map((each) => (each.producesLeads ? { ...each, outcomes: [...(each.outcomes ?? []), { code: 'leads-not-shown' as const, count: { quality: 'exact' as const, value: 50 } }] } : each)) });
    const answer = await rig(storeWith(cut)).call();
    expect(answer.leadsNotShown).toEqual({ quality: 'unknown' });
    expect(answer.steps.find((step) => step.producesLeads)?.outcomes).toEqual([
      { code: 'dropped-no-citable-element', count: { quality: 'unknown' } },
      { code: 'leads-not-shown', count: { quality: 'unknown' } },
    ]);
    expect(JSON.stringify(answer)).not.toContain('"value":50');
  });

  it('returns the leads of a retained limit-reached result labelled partial, with the status partial and notRead', async () => {
    const answer = await rig(storeWith(row({ state: 'limit-reached', cause: 'reads' }))).call();
    expect(answer.state).toBe('limit-reached');
    expect([answer.partial, answer.notRead]).toEqual([true, 'lowerBound']);
    expect(answer.leads.every((lead) => lead.partial)).toBe(true);
    expect(answer.leads[0]?.text).toContain('Not everything was read');
    const none = await rig(storeWith(row({ state: 'limit-reached', cause: 'reads', leads: [] }))).call();
    expect(none.leads).toEqual([]);
  });

  it('a masked reader gives no number that differs from the unmasked one by a hidden reference', async () => {
    const hidden = new Set([PATTERN_HITS[2] ?? '', GROUPED[4] ?? '', SELECTED[1] ?? '']);
    const open = numbersOf(await rig(storeWith(row())).call());
    const maskedAnswer = await rig(storeWith(row({ mask: true })), { hidden }).call();
    const masked = numbersOf(maskedAnswer);
    for (const [where, value] of masked) {
      // a lead's number is the count of the references it shows, which the viewer sees anyway
      if (where.startsWith('lead.')) expect(value).toBe(maskedAnswer.leads[Number(where.slice(5))]?.references.length);
      else expect(value).toBe(open.get(where));
    }
    expect(maskedAnswer.steps.map((step) => step.count)).toEqual([{ quality: 'unknown' }, { quality: 'unknown' }, { quality: 'unknown' }]);
  });
});

const BANNED = /\b(guilt|guilty|suspect|suspects|suspicious|suspicion|intent|intended|intends|intention|criminal|crime|culprit|fraudster|launder|laundering|wrongdoing|offender|perpetrator)\b/i;
const PACKS = fileURLToPath(new URL('../../../../domain-packs/', import.meta.url));

/** The names a pack gives its patterns, in its list's order, read from its mapping file. */
function patternNamesOf(pack: string): string[] {
  const text = readFileSync(`${PACKS}${pack}/neburyx.yaml`, 'utf8');
  const section = text.slice(text.indexOf('\n    patterns:'));
  return [...section.matchAll(/^ {8}name: "([^"]+)"$/gm)].map((match) => match[1] ?? '');
}

describe('the sentence of a lead', () => {
  it('never says a person or an entity is guilty, suspect or intended anything, over every template and a rendered lead of each pattern on two packs', () => {
    const sentences = AGENT_LEAD_REASONS.flatMap((reason) => [1, 7].flatMap((elements) => [false, true].flatMap((partial) => [false, true].map((exact) => leadTextOf({ reason, elements, partial, exact })))));
    for (const sentence of sentences) expect(sentence).not.toMatch(BANNED);
    for (const pack of ['banking-fraud', 'insurance-claims']) {
      const names = patternNamesOf(pack);
      expect(names.length).toBeGreaterThan(1);
      const leads = names.slice(0, 30).map((_, position) => ({ reason: 'repeated-structure' as const, references: [key(`${pack}-${position}`)], finding: { position, partial: position % 2 === 1, notDone: [], size: { quality: 'exact' as const, value: 1 } } }));
      const rendered = resultOf(row({ leads }), leads, new Set(leads.flatMap((lead) => lead.references)), names, BOUNDS);
      expect(rendered.leads.map((lead) => lead.label)).toEqual(names.slice(0, 30));
      for (const lead of rendered.leads) {
        expect(lead.text).not.toMatch(BANNED);
        // the label is the lead's own field and never part of its sentence
        expect(lead.text).not.toContain(lead.label ?? '');
      }
    }
    expect(BANNED.test('a suspect account')).toBe(true);
  });

  it('is fixed text: the count and the partial flag are the only parts that vary', () => {
    expect(leadTextOf({ reason: 'shared-connection', elements: 1, partial: false })).toBe('These elements share a connection: at least 1 element.');
    expect(leadTextOf({ reason: 'connecting-path', elements: 5, partial: true })).toBe('A connecting path joins these elements: at least 5 elements. Not everything was read, so there may be more.');
  });
});

describe('the event of a result that is read', () => {
  const bare = (): RunRow => row({ entries: [], leads: [] });

  it('is stored before the answer and names the run, the investigation and how many leads', async () => {
    const { call, delivered, reads } = rig(storeWith(row()));
    const answer = await call();
    expect(delivered).toEqual([expect.objectContaining({ actorId: PERSON, action: 'agent.run.result.read', result: 'success', sourceId: SOURCE, investigationId: INVESTIGATION, resourceType: 'agent-run', resourceRef: RUN, detail: { delivered: { items: answer.leads.length } } })]);
    expect(reads.calls.length).toBeGreaterThan(0);
  });

  it('refuses a result with no reference to read again, returning nothing, when the event cannot be stored', async () => {
    const { call, reads } = rig(storeWith(bare()), { auditFailure: new Error('the audit store is down') });
    expect(await refusalOf(call())).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(reads.calls).toEqual([]);
  });
});
