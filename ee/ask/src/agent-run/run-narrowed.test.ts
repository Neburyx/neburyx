import { ExtensionRefusal, type AuditEvent, type AuditSink, type ExtensionRequest, type HiddenTypes } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createAgentRunCancelRoute } from './cancel.js';
import { finishedRun, rig as checkedListRig, INVESTIGATION, LIST, PERSON, RUN, SOURCE, storeWith } from './checked-list-test-support.js';
import { createAgentRunContinuationRoute, createAgentRunDecisionRoute } from './continuation.js';
import { createAgentRuns, type AgentRunDeps, type RunPlan, type StartRequest } from './lifecycle.js';
import { DEFAULT_RUN_LIMITS, type RunRow } from './model.js';
import { createRunRecordReader } from './record.js';
import { createMemoryAgentRunStore } from './run-store.js';
import { rowEvidence } from './run-test-support.js';
import { createAgentRunStatusRoute } from './status.js';

interface Names {
  readonly entityTypes: readonly string[];
  readonly relationshipTypes: readonly string[];
}

const NOTHING: Names = { entityTypes: [], relationshipTypes: [] };

const rulesFailure = () => Object.assign(new Error('the rules could not be read'), { rulesFailure: 'unread' });

const hiddenNow = (names: Names): HiddenTypes | undefined =>
  names.entityTypes.length + names.relationshipTypes.length === 0 ? undefined : { ...names, names: [...names.entityTypes, ...names.relationshipTypes], shown: { entityTypes: ['Item'], relationshipTypes: [], derivedRules: [] } };

const VOCABULARIES: readonly Names[] = [
  { entityTypes: ['Vault'], relationshipTypes: [] },
  { entityTypes: ['Depot'], relationshipTypes: ['SHIPS_TO'] },
  { entityTypes: [], relationshipTypes: ['HOLDS'] },
];

/** The run as the reader started it: nothing kept for a row written before the hidden types were. */
const startedWith = (then: Names | undefined, over: Partial<RunRow> = {}): RunRow => {
  const { hiddenTypes: _, ...row } = finishedRun(over);
  return then === undefined ? row : { ...row, hiddenTypes: then };
};

const waiting = (then: Names | undefined): RunRow =>
  startedWith(then, {
    state: 'waiting',
    endedAtMs: undefined,
    expiresAtMs: undefined,
    leaseUntilMs: 2_000_000,
    waitStartedAtMs: 1_010_000,
    waitExpiresAtMs: 1_900_000,
    wait: { id: 'wait-1', stepKey: 'run-patterns', tool: 'pack_pattern_0', position: 0, maxReads: 2, readsLeft: 5 },
  });

function requestOf(now: Names, events: AuditEvent[] = []): ExtensionRequest {
  return {
    principalId: PERSON,
    principalRole: 'investigator',
    traceId: 'trace-1',
    params: { id: INVESTIGATION, runId: RUN },
    body: { waitId: 'wait-1', decision: 'confirm' },
    investigation: { id: INVESTIGATION, sourceId: SOURCE },
    policyMasks: async () => false,
    sourceGranted: async () => true,
    sourceReadable: async () => true,
    hiddenTypes: () => hiddenNow(now),
    checkStored: async (_scope: unknown, copies: readonly unknown[]) => ({ restricted: false, sourceChanged: false, copies: copies.map(() => 'checked' as const) }),
    audit: { record: async (event: AuditEvent) => void events.push(event) },
  } as unknown as ExtensionRequest;
}

const resolveScope = async () => ({ status: 'ok' as const, scope: { sourceId: SOURCE, mask: false, policyVersion: 'p1', mappingVersion: 'm1', patternListVersion: LIST } });

/** What each way of reading or deciding a run answers: `answered`, or the refusal's code and reason. */
async function answersOf(row: RunRow, now: Names) {
  const request = requestOf(now);
  const answerOf = async (work: Promise<unknown> | unknown): Promise<string> => {
    try {
      await work;
      return 'answered';
    } catch (error) {
      if (!(error instanceof ExtensionRefusal)) throw error;
      return [error.code, error.reason].filter((part) => part !== undefined).join(' ');
    }
  };
  const fresh = () => storeWith(row);
  const status = createAgentRunStatusRoute({ store: fresh(), currentBinding: () => ({ policyVersion: 'p1', mappingVersion: 'm1', mask: false }) });
  const list = checkedListRig(fresh(), { resolution: undefined });
  const listRequest = { ...list.request, hiddenTypes: () => hiddenNow(now), params: { id: INVESTIGATION, runId: RUN } } as ExtensionRequest;
  const record = await createRunRecordReader({ store: fresh(), resolveScope, planVersion: row.planVersion })(request, INVESTIGATION, RUN);
  return {
    status: await answerOf(status.handler(request)),
    checkedList: await answerOf(list.route.handler(listRequest)),
    record: record.ok ? 'answered' : record.code,
  };
}

async function waitingAnswersOf(row: RunRow, now: Names) {
  const events: AuditEvent[] = [];
  const request = requestOf(now, events);
  const answerOf = async (work: Promise<unknown> | unknown): Promise<string> => {
    try {
      await work;
      return 'answered';
    } catch (error) {
      if (!(error instanceof ExtensionRefusal)) throw error;
      return [error.code, error.reason].filter((part) => part !== undefined).join(' ');
    }
  };
  const lost: string[] = [];
  const durable = () => ({ record: async (event: AuditEvent) => void events.push(event) });
  const described = createAgentRunContinuationRoute({ store: storeWith(row), resolveScope });
  const decided = createAgentRunDecisionRoute({ store: storeWith(row), resolveScope, decide: async () => ({ won: true }), accessLost: async (runId) => lost.push(runId) > 0, durable });
  return {
    description: await answerOf(described.handler(request)),
    decision: await answerOf(decided.handler(request)),
    ended: lost,
    events,
  };
}

const ANSWERED = { status: 'answered', checkedList: 'answered', record: 'answered' };
const REFUSED = { status: 'NOT_FOUND', checkedList: 'NOT_FOUND', record: 'RECORD_NO_LONGER_VALID' };

describe.each(VOCABULARIES)('a run read by a person who may no longer see $entityTypes $relationshipTypes', (restriction) => {
  it('is refused on every route where the run started with more in view', async () => {
    expect(await answersOf(startedWith(NOTHING), restriction)).toMatchObject(REFUSED);
  });

  it('is refused where the row was written before what was hidden was kept', async () => {
    expect(await answersOf(startedWith(undefined), restriction)).toMatchObject(REFUSED);
  });

  it('is answered where the run started under the same restriction, or under a wider one', async () => {
    expect(await answersOf(startedWith(restriction), restriction)).toMatchObject(ANSWERED);
    expect(await answersOf(startedWith({ entityTypes: [...restriction.entityTypes, 'Cage'], relationshipTypes: restriction.relationshipTypes }), restriction)).toMatchObject(ANSWERED);
  });

  it('gives no description of a waiting step, takes no decision, ends the run and records the refusal with no type named', async () => {
    const { events, ...answers } = await waitingAnswersOf(waiting(NOTHING), restriction);
    expect(answers).toEqual({ description: 'CONTINUATION_UNAVAILABLE', decision: 'CONTINUATION_UNAVAILABLE', ended: [RUN] });
    expect(events.map((event) => [event.result, event.detail])).toEqual([['denied', { run: { phase: 'decision-refused', runId: RUN, cause: 'binding' } }]]);
    for (const name of [...restriction.entityTypes, ...restriction.relationshipTypes]) expect(JSON.stringify(events)).not.toContain(name);
  });

  it('describes and decides a waiting step started under the same restriction', async () => {
    expect(await waitingAnswersOf(waiting(restriction), restriction)).toMatchObject({ description: 'answered', decision: 'answered', ended: [] });
  });
});

/** What Cancel answers, and the runs it asked to have stopped. */
async function cancelOf(row: RunRow, now: Names, unreadable = false) {
  const asked: string[] = [];
  const route = createAgentRunCancelRoute({ store: storeWith(row), cancel: async (runId) => (asked.push(runId), 'cancelling') });
  const request = { ...requestOf(now), ...(unreadable ? { hiddenTypesNow: () => Promise.reject(new Error('the policy cannot be asked')) } : {}) } as ExtensionRequest;
  const answer = await Promise.resolve(route.handler(request)).then(
    (body) => (body as { outcome: string }).outcome,
    (error: unknown) => (error instanceof ExtensionRefusal ? error.code : Promise.reject(error)),
  );
  return { answer, asked };
}

describe.each(VOCABULARIES)('a cancel by a person who may no longer see $entityTypes $relationshipTypes', (restriction) => {
  it('does not tell how an ended run ended', async () => {
    expect((await cancelOf(startedWith(NOTHING), restriction)).answer).toBe('NOT_FOUND');
    expect((await cancelOf(startedWith(restriction), restriction)).answer).toBe('already-ended');
  });

  it('still stops a running run, as it does when the policy cannot be asked', async () => {
    const live = startedWith(NOTHING, { state: 'running', endedAtMs: undefined, expiresAtMs: undefined, leaseUntilMs: 2_000_000 });
    expect(await cancelOf(live, restriction)).toEqual({ answer: 'cancelling', asked: [RUN] });
    expect(await cancelOf(live, restriction, true)).toEqual({ answer: 'cancelling', asked: [RUN] });
  });
});

describe('a cancel while the type rules cannot be checked', () => {
  const route = (row: RunRow) => {
    const asked: string[] = [];
    const made = createAgentRunCancelRoute({ store: storeWith(row), cancel: async (runId) => (asked.push(runId), 'cancelling') });
    const request = { ...requestOf(NOTHING), hiddenTypesNow: () => Promise.reject(rulesFailure()) } as ExtensionRequest;
    return { answer: Promise.resolve(made.handler(request)), asked };
  };

  it('answers an ended run with that failure, and never as a run that is not there', async () => {
    await expect(route(startedWith(NOTHING)).answer).rejects.toMatchObject({ rulesFailure: 'unread' });
  });

  it('still stops a running run', async () => {
    const live = route(startedWith(NOTHING, { state: 'running', endedAtMs: undefined, expiresAtMs: undefined, leaseUntilMs: 2_000_000 }));
    await expect(live.answer).resolves.toMatchObject({ outcome: 'cancelling' });
    expect(live.asked).toEqual([RUN]);
  });
});

describe('a waiting run whose hidden types cannot be read', () => {
  it('records a failed check and no denial, and the run is not ended', async () => {
    const events: AuditEvent[] = [];
    const lost: string[] = [];
    const request = { ...requestOf(NOTHING, events), hiddenTypesNow: () => Promise.reject(new Error('the policy cannot be asked')) } as ExtensionRequest;
    const durable = () => ({ record: async (event: AuditEvent) => void events.push(event) });
    const decided = createAgentRunDecisionRoute({ store: storeWith(waiting(NOTHING)), resolveScope, decide: async () => ({ won: true }), accessLost: async (runId) => lost.push(runId) > 0, durable });
    await expect(Promise.resolve(decided.handler(request))).rejects.toBeInstanceOf(ExtensionRefusal);
    expect(events.map((event) => event.result)).toEqual(['failed']);
    expect(lost).toEqual([]);
  });
});

describe('a run read by a person from whom nothing is hidden', () => {
  it.each([
    ['started with nothing hidden', NOTHING],
    ['written before what was hidden was kept', undefined],
    ['started under a restriction since lifted', VOCABULARIES[0]],
  ])('is answered as before, %s', async (_name, then) => {
    expect(await answersOf(startedWith(then), NOTHING)).toMatchObject(ANSWERED);
    expect(await waitingAnswersOf(waiting(then), NOTHING)).toMatchObject({ description: 'answered', decision: 'answered' });
  });
});

/** A run started by a person whose hidden types are `held.names` at whatever moment they are asked. */
function working(start: Names) {
  const held: { names: Names; unreadable: boolean; fault?: Error } = { names: start, unreadable: false };
  const store = createMemoryAgentRunStore();
  const events: AuditEvent[] = [];
  const sink = { record: async (event: AuditEvent) => void events.push(event) } as AuditSink;
  const deps: AgentRunDeps = {
    store,
    runEvents: rowEvidence(store),
    durable: () => sink,
    queue: (event) => void events.push(event),
    resolveScope,
    createDispatch: () => ({
      run: async () => ({ text: 'ok', stepId: 'step-1', outcome: 'ok', entry: { tool: 'a_tool', kind: 'read' as const, coverage: ['exact' as const], cost: { reads: 1, pages: 1, rows: 3, timeMs: 1 }, references: ['ref-1'] } }),
      counts: () => ({ steps: 1, rows: 3, reads: 1, reached: undefined }),
      takeFailedStep: () => undefined,
    }),
    limits: DEFAULT_RUN_LIMITS,
    ownerId: 'owner-1',
  };
  const request = {
    principalId: PERSON,
    principalRole: 'investigator',
    traceId: 'trace-1',
    signText: (text: string) => text,
    hiddenTypes: () => hiddenNow(start),
    hiddenTypesNow: async () => {
      if (held.unreadable) throw held.fault ?? new Error('the policy cannot be asked');
      return hiddenNow(held.names);
    },
  } as unknown as StartRequest;
  const run = async (during: () => void = () => undefined) => {
    const plan: RunPlan = async (handle) => {
      await handle.step('look', { callId: 'c1', name: 'invented_tool', args: {} });
      during();
      return 'finished';
    };
    const started = await createAgentRuns(deps).start({ request, investigationId: INVESTIGATION, descriptor: { version: 'plan.1', steps: [{ key: 'look', producesLeads: false }] }, plan });
    if (!started.ok) return { refused: started.code, row: undefined };
    await started.settled;
    return { refused: undefined, row: store.rows.get(started.runId) };
  };
  return { held, store, events, run };
}

describe.each(VOCABULARIES)('a run of a person who stops seeing $entityTypes $relationshipTypes while it works', (restriction) => {
  it('keeps at its start what was hidden then, empty lists where nothing was, and names no type in an event', async () => {
    const restricted = working(restriction);
    expect((await restricted.run()).row?.hiddenTypes).toEqual(restriction);
    expect((await working(NOTHING).run()).row?.hiddenTypes).toEqual(NOTHING);
    for (const name of [...restriction.entityTypes, ...restriction.relationshipTypes]) expect(JSON.stringify(restricted.events)).not.toContain(name);
  });

  it('ends for lost access and keeps no record', async () => {
    const r = working(NOTHING);
    const { row } = await r.run(() => {
      r.held.names = restriction;
    });
    expect(row).toMatchObject({ state: 'cancelled', cause: 'access-lost', recordCleared: true, entries: [] });
  });

  it('is narrowed for a type hidden after its plan was made and before its row was written', async () => {
    const r = working(NOTHING);
    r.held.names = restriction;
    const { row } = await r.run();
    expect(row).toMatchObject({ hiddenTypes: NOTHING, state: 'cancelled', cause: 'access-lost' });
  });

  it('finishes where the restriction it started under is lifted', async () => {
    const r = working(restriction);
    const { row } = await r.run(() => {
      r.held.names = NOTHING;
    });
    expect(row).toMatchObject({ state: 'finished', recordCleared: false });
  });
});

describe('a run whose hidden types cannot be read', () => {
  it('starts nothing', async () => {
    const r = working(NOTHING);
    r.held.unreadable = true;
    expect((await r.run()).refused).toBe('NOT_AVAILABLE');
    expect(r.store.rows.size).toBe(0);
  });

  it('ends as unchecked when they cannot be read while it works', async () => {
    const r = working(NOTHING);
    const { row } = await r.run(() => {
      r.held.unreadable = true;
    });
    expect(row).toMatchObject({ state: 'failed', cause: 'access-unchecked', recordCleared: true });
  });
});

describe('a run whose type rules cannot be checked', () => {
  it('starts nothing, records a failed start and passes the failure on', async () => {
    const r = working(NOTHING);
    Object.assign(r.held, { unreadable: true, fault: rulesFailure() });
    await expect(r.run()).rejects.toMatchObject({ rulesFailure: 'unread' });
    expect(r.events.map((event) => [event.result, event.detail])).toEqual([['failed', { run: { phase: 'refused', reason: 'not-available' } }]]);
    expect(r.store.rows.size).toBe(0);
  });

  it('ends as a source that cannot be served while it works, not as access that was not checked', async () => {
    const r = working(NOTHING);
    const { row } = await r.run(() => {
      Object.assign(r.held, { unreadable: true, fault: rulesFailure() });
    });
    expect(row).toMatchObject({ state: 'failed', cause: 'dispatch-error', recordCleared: true });
  });
});

describe('a start whose selection leaves nothing to plan', () => {
  const scoped = async (resolve: AgentRunDeps['resolveScope'], notHad?: 'refused') => {
    const events: AuditEvent[] = [];
    const runs = createAgentRuns({ store: createMemoryAgentRunStore(), queue: (event: AuditEvent) => void events.push(event), resolveScope: resolve, limits: DEFAULT_RUN_LIMITS, ownerId: 'owner-1' } as unknown as AgentRunDeps);
    const refused = await runs.refuseUnplanned({ principalId: PERSON, principalRole: 'investigator', traceId: 'trace-1' } as StartRequest, INVESTIGATION, notHad);
    return { refused, events: events.map((event) => [event.action, event.result, event.detail]) };
  };
  const event = (result: string) => [['agent.run.refused', result, { run: { phase: 'refused', reason: 'not-available' } }]];

  it('is refused and recorded as a start is where the source may not be read, cannot be served or cannot be asked about', async () => {
    const refusal = { ok: false, code: 'NOT_AVAILABLE' };
    expect(await scoped(async () => ({ status: 'not-available' }))).toEqual({ refused: refusal, events: event('denied') });
    expect(await scoped(async () => ({ status: 'unavailable' }))).toEqual({ refused: refusal, events: event('refused') });
    expect(await scoped(async () => ({ status: 'not-available', fault: true }))).toEqual({ refused: refusal, events: event('failed') });
  });

  it('records a source that cannot be served where the person may read it and no type of it came into view, and nothing where one did', async () => {
    expect(await scoped(resolveScope, 'refused')).toEqual({ refused: undefined, events: event('refused') });
    expect(await scoped(resolveScope)).toEqual({ refused: undefined, events: [] });
  });

  it.each(['unread', 'unrecorded'])('records a failed start whose scope could not be asked for, the rules being %s, and passes the failure on', async (rulesFailure) => {
    const events: AuditEvent[] = [];
    const failure = Object.assign(new Error('the rules'), { rulesFailure });
    const runs = createAgentRuns({ store: createMemoryAgentRunStore(), queue: (event: AuditEvent) => void events.push(event), resolveScope: () => Promise.reject(failure), limits: DEFAULT_RUN_LIMITS, ownerId: 'owner-1' } as unknown as AgentRunDeps);
    await expect(runs.refuseUnplanned({ principalId: PERSON, principalRole: 'investigator', traceId: 'trace-1' } as StartRequest, INVESTIGATION, undefined)).rejects.toBe(failure);
    expect(events.map((each) => each.result)).toEqual(['failed']);
  });
});
