import { agentCheckedListResponseSchema, type AgentCheckedListResponse } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { runEventsOf, type RunEvents, type RunStepEvent } from './audit-reader.js';
import { PERSON, OTHER, PLAN, call, finishedRun, rig, states, step, storeWith } from './checked-list-test-support.js';
import type { RunRow } from './model.js';

const event = (stepId: string, tool: string, outcome: string, codes?: string[]): RunStepEvent => ({ stepId, tool, outcome, ...(codes === undefined ? {} : { codes }) });
const closed = (steps: number, refusedSteps = 0, state = 'cancelled'): NonNullable<RunEvents['closed']> => ({ state, cause: undefined, steps, refusedSteps, unconfirmedSteps: 0 });

/** A run Cancel stopped while it widened: the selection read, the widening stopped, the pack's two patterns and the analyses never reached. Its record was cleared; its shell keeps the summary and the patterns considered. */
function cancelledRun(over: Partial<RunRow> = {}): RunRow {
  return finishedRun({
    state: 'cancelled',
    cause: 'cancelled-by-user',
    recordCleared: true,
    planVersion: '',
    entries: [],
    leads: [],
    patternsConsidered: 2,
    summary: [
      step('read-selection', 'done'),
      step('widen', 'stopped'),
      step('run-patterns', 'not run'),
      step('find-cycles', 'not run'),
      step('rank-and-group', 'not run', undefined, true),
      step('flow-summary', 'not run'),
      step('shared-identifiers', 'not run', [{ code: 'not-mapped' }]),
    ],
    ...over,
  });
}

const CANCELLED: RunEvents = { started: { planVersion: PLAN }, duplicateSteps: 0, closed: closed(2), steps: [event('s1', 'get_elements', 'ok'), event('s2', 'expand', 'cancelled')] };

const listOf = async (row: RunRow, events: RunEvents | 'fails' | 'none', options: Parameters<typeof rig>[1] = {}): Promise<AgentCheckedListResponse> => rig(storeWith(row), { ...options, events }).list();

describe('the list of a run whose record was not kept comes from its audit events alone', () => {
  it('maps each step event to its check, the plan\'s other checks to not run with the plan\'s reason or not reached, and shows no figure but the fixed ones', async () => {
    const answer = await listOf(cancelledRun(), CANCELLED);
    expect(answer.source).toBe('audit');
    expect(answer.incomplete).toBeUndefined();
    expect(states(answer)).toEqual({
      'read-selection': 'completed',
      widen: 'not-run/stopped',
      'run-patterns:0': 'not-run/not-reached',
      'run-patterns:1': 'not-run/not-reached',
      'find-cycles': 'not-run/not-reached',
      'rank-and-group': 'not-run/not-reached',
      'flow-summary': 'not-run/not-reached',
      'shared-identifiers': 'not-run/not-mapped',
    });
    expect(answer.items.flatMap((item) => item.figures)).toEqual([]);
    expect(agentCheckedListResponseSchema.safeParse({ ...answer, items: answer.items.map((item, at) => (at === 0 ? { ...item, figures: [{ kind: 'read', unit: 'entities', count: { quality: 'exact', value: 1 } }] } : item)) }).success).toBe(false);
  });

  it('shows a failed step with its code, an unmapped tool as not run, and marks a run whose step event could not be written incomplete, never guessing that step failed', async () => {
    const failed = cancelledRun({ state: 'failed', cause: 'dispatch-error', summary: [step('read-selection', 'done'), step('widen', 'failed'), step('shared-identifiers', 'not run', [{ code: 'not-mapped' }])] });
    const answer = await listOf(failed, { started: { planVersion: PLAN }, duplicateSteps: 0, closed: closed(2, 0, 'failed'), steps: [event('s1', 'get_elements', 'ok'), event('s2', 'expand', 'failed', ['unexpected-error'])] });
    expect(answer.items.find((item) => item.checkId === 'widen')).toMatchObject({ state: 'failed', failure: 'unexpected-error', figures: [] });
    expect(states(answer)['shared-identifiers']).toBe('not-run/not-mapped');
    const audit = cancelledRun({ state: 'failed', cause: 'audit', summary: [step('read-selection', 'done'), step('find-cycles', 'failed')] });
    const unwritten = await listOf(audit, { started: { planVersion: PLAN }, duplicateSteps: 0, closed: closed(1, 0, 'failed'), steps: [event('s1', 'get_elements', 'ok')] });
    expect(unwritten.incomplete).toBe(true);
    expect(states(unwritten)['find-cycles']).toBe('not-run/not-recorded');
  });

  it('keeps a check whose every call was stopped not run, and one with an ok call and a stopped call partial', async () => {
    const row = cancelledRun({ summary: [step('widen', 'partial')] });
    const stopped = await listOf(row, { ...CANCELLED, closed: closed(2), steps: [event('w1', 'expand', 'cancelled'), event('w2', 'expand', 'deadline')] });
    expect(states(stopped)).toEqual({ widen: 'not-run/stopped' });
    const mixed = await listOf(row, { ...CANCELLED, closed: closed(2), steps: [event('w1', 'expand', 'ok'), event('w2', 'expand', 'cancelled')] });
    expect(mixed.items[0]).toMatchObject({ state: 'partial', notDone: ['call-stopped'] });
    const toolPartial = await listOf(row, { ...CANCELLED, closed: closed(1), steps: [event('w1', 'expand', 'partial', ['deadline'])] });
    expect(toolPartial.items[0]).toMatchObject({ state: 'partial', notDone: ['deadline'] });
  });

  it('marks the list incomplete when the closing event is missing or its step counts differ from the events, and guesses no missing step', async () => {
    const noClose = await listOf(cancelledRun(), { ...CANCELLED, closed: undefined });
    expect(noClose.incomplete).toBe(true);
    const differ = await listOf(cancelledRun(), { ...CANCELLED, closed: closed(3) });
    expect(differ.incomplete).toBe(true);
    expect(states(differ)).toEqual(states(await listOf(cancelledRun(), CANCELLED)));
  });

  it('answers the one not found for a removed shell, another person\'s run and a closed investigation, and reads no event for them', async () => {
    const gone = rig(storeWith(), { events: CANCELLED });
    expect(await gone.refusal()).toEqual({ code: 'NOT_FOUND', reason: undefined });
    const theirs = rig(storeWith(cancelledRun({ userId: OTHER })), { events: CANCELLED, principalId: PERSON });
    expect(await theirs.refusal()).toEqual({ code: 'NOT_FOUND', reason: undefined });
    const closedScope = rig(storeWith(cancelledRun()), { events: CANCELLED, resolution: 'closed' });
    expect(await closedScope.refusal()).toEqual({ code: 'NOT_FOUND', reason: undefined });
    expect([...gone.eventReads, ...theirs.eventReads, ...closedScope.eventReads]).toEqual([]);
  });

  it('derives each check from its tool\'s name, and lists no unreached pattern for a run from before the count was kept', async () => {
    const tools: RunStepEvent[] = [event('a', 'get_elements', 'ok'), event('b', 'expand', 'ok'), event('c', 'pack_pattern_1', 'ok'), event('d', 'find_cycles', 'ok'), event('e', 'rank_and_group', 'ok'), event('f', 'flow_summary', 'ok'), event('g', 'shared_identifiers', 'ok'), event('h', 'some_other_tool', 'ok')];
    const keys = ['read-selection', 'widen', 'run-patterns', 'find-cycles', 'rank-and-group', 'flow-summary', 'shared-identifiers'];
    const row = cancelledRun({ summary: keys.map((key) => step(key, 'done', undefined, key === 'rank-and-group')) });
    const answer = await listOf(row, { started: { planVersion: PLAN }, duplicateSteps: 0, closed: closed(8), steps: tools });
    expect(states(answer)).toEqual({ 'read-selection': 'completed', widen: 'completed', 'run-patterns:0': 'not-run/not-reached', 'run-patterns:1': 'completed', 'find-cycles': 'completed', 'rank-and-group': 'completed', 'flow-summary': 'completed', 'shared-identifiers': 'completed' });
    const { patternsConsidered: _considered, ...before } = row;
    const old = await listOf(before as RunRow, { started: { planVersion: PLAN }, duplicateSteps: 0, closed: closed(8), steps: tools });
    expect(old.items.map((item) => item.checkId).filter((id) => id.startsWith('run-patterns'))).toEqual(['run-patterns:1']);
  });

  it('reads the run\'s own events once, bounded by its steps ceiling, the refused steps it counted, its start and closing events and one more', async () => {
    const row = cancelledRun();
    const { list, eventReads } = rig(storeWith(row), { events: CANCELLED });
    await list();
    expect(eventReads).toEqual([{ runId: row.id, max: row.limits.steps + row.usage.refusedSteps + 3 }]);
  });

  it('reads every event of a run at its steps ceiling with refused steps besides, and its closing event keeps the list whole', async () => {
    const row = cancelledRun({ usage: { ...cancelledRun().usage, steps: cancelledRun().limits.steps, refusedSteps: 4 } });
    const { list, eventReads } = rig(storeWith(row), { events: { ...CANCELLED, closed: closed(1, 1), steps: [event('s1', 'get_elements', 'ok'), event('s2', 'expand', 'over-ceiling')] } });
    const answer = await list();
    expect(eventReads[0]?.max).toBe(row.limits.steps + 4 + 3);
    expect(answer.incomplete).toBeUndefined();
  });

  it('marks the list incomplete when a step repeats, a step was left unconfirmed, the run ended by a restart or a known tool\'s event cannot be read as a call', async () => {
    for (const events of [
      { ...CANCELLED, duplicateSteps: 1 },
      { ...CANCELLED, closed: { ...closed(2), unconfirmedSteps: 1 } },
      { ...CANCELLED, closed: { ...closed(2), cause: 'restart' } },
      { ...CANCELLED, steps: [event('s1', 'get_elements', 'ok'), event('s2', 'expand', 'not-an-outcome')] },
    ] satisfies RunEvents[]) expect((await listOf(cancelledRun(), events)).incomplete).toBe(true);
    expect((await listOf(cancelledRun(), CANCELLED)).incomplete).toBeUndefined();
  });

  it('labels a cleared record with the plan its start event names, says the plan changed only when the server runs another, and answers the stable audit code with no start event', async () => {
    const same = await listOf(cancelledRun(), CANCELLED);
    expect(same.planVersion).toBe(PLAN);
    expect(same.planChanged).toBeUndefined();
    const moved = await listOf(cancelledRun(), CANCELLED, { planVersion: 'plan.2' });
    expect(moved).toMatchObject({ planVersion: PLAN, planChanged: true });
    expect(await rig(storeWith(cancelledRun()), { events: { ...CANCELLED, started: undefined } }).refusal()).toEqual({ code: 'AUDIT_UNAVAILABLE', reason: undefined });
  });

  it('answers the one stable error and no list when the audit cannot be read', async () => {
    expect(await rig(storeWith(cancelledRun()), { events: 'fails' }).refusal()).toEqual({ code: 'AUDIT_UNAVAILABLE', reason: undefined });
    expect(await rig(storeWith(cancelledRun()), { events: 'none' }).refusal()).toEqual({ code: 'AUDIT_UNAVAILABLE', reason: undefined });
  });

  it('builds the same list under a stale binding, with no sign of the change and no gate read, and marks a changed plan from the start event', async () => {
    const current = await listOf(cancelledRun(), CANCELLED);
    const { list, reads } = rig(storeWith(cancelledRun()), { events: CANCELLED, scope: { policyVersion: 'p2', mask: true } });
    expect(await list()).toEqual(current);
    expect(reads.gate).toBe(0);
    const changed = await listOf(cancelledRun(), CANCELLED, { planVersion: 'plan.2' });
    expect(changed).toEqual({ ...current, planChanged: true });
    expect(changed.planVersion).toBe(PLAN);
  });
});

describe('a list read from the audit events under other access or a hidden type', () => {
  it.each([
    ['another access', { scope: { policyVersion: 'p2' } }],
    ['a hidden type', { restricted: true }],
  ])('shows the fixed figures alone, with no read: %s', async (_label, options) => {
    const row = cancelledRun({ summary: [step('run-patterns', 'not run', [{ code: 'over-plan-limit', count: { quality: 'exact', value: 4 } }]), step('widen', 'stopped')] });
    const { list, reads, checks } = rig(storeWith(row), { events: CANCELLED, ...options });
    expect((await list()).items.flatMap((item) => item.figures)).toEqual([{ kind: 'fixed', unit: 'patterns', count: { quality: 'exact', value: 4 } }]);
    expect([reads.gate, checks.length]).toEqual([0, 0]);
  });
});

describe('a run that reached a limit after a completed step is listed from its record as a partial result', () => {
  it('names the limit, keeps the partial work visible, and calls no check completed that did not complete', async () => {
    const row = finishedRun({
      state: 'limit-reached',
      cause: 'reads',
      patternsConsidered: 1,
      usage: { ...finishedRun().usage, completedCalls: 1 },
      summary: [step('read-selection', 'done'), step('widen', 'partial'), step('run-patterns', 'not run'), step('find-cycles', 'not run'), step('rank-and-group', 'not run', undefined, true)],
      entries: [call('s1', 'read-selection'), call('w1', 'widen'), call('w2', 'widen', 'cancelled'), call('x1', 'find-cycles', 'deadline', { kind: 'analysis' })],
    });
    const answer = await rig(storeWith(row)).list();
    expect(answer).toMatchObject({ resultKind: 'partial', limit: 'reads' });
    expect(answer.source).toBeUndefined();
    expect(states(answer)).toEqual({ 'read-selection': 'completed', widen: 'partial', 'run-patterns:0': 'not-run/not-reached', 'find-cycles': 'not-run/stopped', 'rank-and-group': 'not-run/not-reached' });
    expect(answer.items.find((item) => item.checkId === 'widen')?.notDone).toContain('call-stopped');
  });
});

describe('the run events reader', () => {
  const started = { action: 'agent.run.started', detail: { run: { phase: 'started', runId: '0192f000-0000-7000-8000-0000000000c1', planVersion: PLAN, limits: { reads: 1, timeMs: 1, steps: 1, rows: 1, references: 1 }, versions: { policy: 'p1', mapping: 'm1', mask: false } } } };
  const stepRow = (stepId: string, outcome = 'ok') => ({ action: 'assistant.step', detail: { step: { stepId, dispatchId: 'd1', tool: 'expand', kind: 'read', outcome, cost: { reads: 1, pages: 1, rows: 2, timeMs: 3 } } } });

  it('keeps the start\'s plan version and each step\'s tool, kind, outcome and codes once, and nothing else of the event', () => {
    const events = runEventsOf('0192f000-0000-7000-8000-0000000000c1', [started, stepRow('s1'), stepRow('s1', 'failed'), stepRow('s2', 'cancelled')]);
    expect(events).toEqual({ started: { planVersion: PLAN }, duplicateSteps: 1, closed: undefined, steps: [{ stepId: 's1', tool: 'expand', kind: 'read', outcome: 'ok' }, { stepId: 's2', tool: 'expand', kind: 'read', outcome: 'cancelled' }] });
  });

  it('refuses a malformed event rather than skipping it', () => {
    expect(() => runEventsOf('0192f000-0000-7000-8000-0000000000c1', [{ action: 'assistant.step', detail: { step: { stepId: 's1' } } }])).toThrow();
  });
});
