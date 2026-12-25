import { AGENT_CHECK_NOT_RUN_REASONS, AGENT_STEP_OUTCOME_CODES, ASSISTANT_STEP_OUTCOMES, ExtensionRefusal, agentCheckedListResponseSchema, type AgentRunEntry, type ExtensionRequest } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { CHECK_OF_CODE, checkStateOf, checkedListOf } from './checked-list.js';
import { PERSON, OTHER, INVESTIGATION, ELSEWHERE, RUN, UNKNOWN, PLAN, LIST, SOURCE, call, step, finishedRun, PACK_A, PACK_B, storeWith, rig, states } from './checked-list-test-support.js';
import { stepStateOf } from './model.js';
import { AGENT_PLAN_DESCRIPTOR } from '../agent/plan.js';

describe('the checked list of a run for a person the policy masks', () => {
  it('is NOT_FOUND for a run made without the mask, and given for one made with it', async () => {
    const unmasked = rig(storeWith(finishedRun()), { policyMasks: true });
    expect((await unmasked.refusal()).code).toBe('NOT_FOUND');
    const masked = rig(storeWith(finishedRun({ mask: true })), { policyMasks: true, scope: { mask: true } });
    expect((await masked.list()).items.length).toBeGreaterThan(0);
  });
});

describe('the checked list keeps the four states apart and says why a check did not run', () => {
  it('refuses another person\'s run, one on another investigation, an unknown, expired or unreleased run with the one identical not found', async () => {
    const expired = finishedRun({ expiresAtMs: 1_010_000 });
    const answers = [
      await rig(storeWith(finishedRun()), { principalId: OTHER }).refusal(),
      await rig(storeWith(finishedRun()), { investigationId: ELSEWHERE }).refusal(),
      await rig(storeWith(finishedRun())).refusal(UNKNOWN),
      await rig(storeWith(expired)).refusal(),
      await rig(storeWith(finishedRun({ released: false }))).refusal(),
    ];
    for (const answer of answers) expect(answer).toEqual({ code: 'NOT_FOUND', reason: undefined });
  });

  it('refuses a lost investigation with the same not found', async () => {
    const { route } = rig(storeWith(finishedRun()));
    const error = await route.handler({ principalId: PERSON, params: { id: INVESTIGATION, runId: RUN } } as unknown as ExtensionRequest).catch((caught: unknown) => caught);
    expect((error as ExtensionRefusal).code).toBe('NOT_FOUND');
  });

  it('answers one stable code and no list for a run still running or waiting', async () => {
    for (const state of ['running', 'waiting'] as const) {
      const answer = await rig(storeWith(finishedRun({ state, endedAtMs: undefined, expiresAtMs: undefined, leaseUntilMs: 2_000_000 }))).refusal();
      expect(answer).toEqual({ code: 'CONFLICT', reason: 'run-not-ended' });
    }
  });

  it('maps every outcome code of the plan through one table, and a step outcome of a call never completes a check unless it is ok', () => {
    for (const code of AGENT_STEP_OUTCOME_CODES) expect(CHECK_OF_CODE[code], code).toBeDefined();
    for (const outcome of ASSISTANT_STEP_OUTCOMES) {
      const state = checkStateOf([call('s', 'widen', outcome)], [], 'not-recorded');
      expect(state.state === 'completed', outcome).toBe(stepStateOf(outcome, false) === 'done');
      if (outcome !== 'ok') expect(state.state, outcome).not.toBe('completed');
    }
    expect(checkStateOf([call('s', 'widen', 'ok')], ['widening-cut'], 'not-mapped').state).toBe('partial');
  });

  it('lets the plan\'s code decide over a pattern call the gate refused to compile', () => {
    const run = finishedRun({ summary: [step('run-patterns', 'refused', [{ code: 'pattern-called', position: 0, stepId: 'step-4' }, { code: 'invalid-definition', position: 0 }])], entries: [call('step-4', 'run-patterns', 'invalid-arguments', { kind: 'pattern' })] });
    expect(states(checkedListOf(run, undefined))).toEqual({ 'run-patterns:0': 'not-run/invalid-definition' });
  });

  it('never shows a skipped or unsupported step as completed', () => {
    for (const code of AGENT_STEP_OUTCOME_CODES) {
      const answer = checkedListOf(finishedRun({ summary: [step('flow-summary', 'not run', [{ code }])], entries: [] }), undefined);
      for (const item of answer.items) expect(item.state, code).not.toBe('completed');
    }
  });

  it('gives a check that ran in several calls one state by one rule', () => {
    const at = (outcome: AgentRunEntry['outcome'], index: number): AgentRunEntry => call(`c-${index}`, 'widen', outcome);
    expect(checkStateOf([at('ok', 0), at('ok', 1), at('failed', 2)], [], 'not-mapped')).toEqual({ state: 'partial' });
    expect(checkStateOf([at('ok', 0), at('ok', 1)], [], 'not-mapped')).toEqual({ state: 'completed' });
    expect(checkStateOf([at('failed', 0), at('cancelled', 1), at('denied', 2)], [], 'not-mapped')).toEqual({ state: 'failed' });
    expect(checkStateOf([at('deadline', 0), at('denied', 1)], [], 'not-mapped')).toEqual({ state: 'not-run', reason: 'stopped' });
    expect(checkStateOf([at('over-ceiling', 0), at('denied', 1)], [], 'not-mapped')).toEqual({ state: 'not-run', reason: 'over-limit' });
    expect(checkStateOf([at('invalid-arguments', 0)], [], 'not-mapped')).toEqual({ state: 'not-run', reason: 'refused' });
    expect(checkStateOf([at('partial', 0)], [], 'not-mapped')).toEqual({ state: 'partial' });
    expect(checkStateOf([], ['declined'], 'not-recorded')).toEqual({ state: 'not-run', reason: 'declined' });
    expect(checkStateOf([at('ok', 0)], ['declined'], 'not-recorded')).toEqual({ state: 'partial' });
  });

  it('shows the fixture run\'s five checks in five different expected states, in the plan\'s order, with nothing read and nothing stored', async () => {
    const store = storeWith(finishedRun());
    const before = JSON.stringify([...store.rows.values()]);
    const { list, reads } = rig(store);
    const answer = await list();
    expect(answer.items.map((item) => item.checkId)).toEqual(['read-selection', 'widen', 'run-patterns:0', 'find-cycles', 'rank-and-group', 'flow-summary', 'shared-identifiers']);
    expect(states(answer)).toEqual({ 'read-selection': 'completed', widen: 'partial', 'run-patterns:0': 'completed', 'find-cycles': 'failed', 'rank-and-group': 'completed', 'flow-summary': 'not-run/over-limit', 'shared-identifiers': 'not-run/not-mapped' });
    expect(answer.items.find((item) => item.checkId === 'shared-identifiers')?.reasonClass).toBe('plan');
    expect(answer.items.find((item) => item.checkId === 'flow-summary')?.reasonClass).toBe('execution');
    expect(reads.model).toBe(0);
    expect(JSON.stringify([...store.rows.values()])).toBe(before);
  });

  it('gives each recorded reason its not-run reason, the patterns past the limit one item of the plan, and a check with nothing recorded no completed state', () => {
    const run = finishedRun({
      summary: [
        step('read-selection', 'done'),
        step('widen', 'not run'),
        step('run-patterns', 'done', [
          { code: 'no-anchor-parameter', position: 0 },
          { code: 'invalid-definition', position: 1 },
          { code: 'cost-unknown', position: 2 },
          { code: 'no-anchor-in-read', position: 3 },
          { code: 'declined', position: 4 },
          { code: 'confirmation-expired', position: 5 },
          { code: 'over-allowance', position: 6 },
          { code: 'over-plan-limit', count: { quality: 'exact', value: 3 } },
        ]),
        step('find-cycles', 'not run'),
      ],
      entries: [call('step-1', 'read-selection')],
    });
    expect(states(checkedListOf(run, undefined))).toEqual({
      'read-selection': 'completed',
      widen: 'not-run/not-mapped',
      'run-patterns:0': 'not-run/no-anchor-parameter',
      'run-patterns:1': 'not-run/invalid-definition',
      'run-patterns:2': 'not-run/not-offered',
      'run-patterns:3': 'not-run/no-anchor-found',
      'run-patterns:4': 'not-run/declined',
      'run-patterns:5': 'not-run/confirmation-expired',
      'run-patterns:6': 'not-run/over-limit',
      'run-patterns:past-limit': 'not-run/over-limit',
      'find-cycles': 'not-run/not-recorded',
    });
    const past = checkedListOf(run, undefined).items.find((item) => item.checkId === 'run-patterns:past-limit');
    expect(past?.reasonClass).toBe('plan');
  });

  it('says why the widening made no call', () => {
    expect(states(checkedListOf(finishedRun({ summary: [step('widen', 'not run', [{ code: 'nothing-to-widen-along' }])], entries: [] }), undefined))).toEqual({ widen: 'not-run/not-mapped' });
    expect(states(checkedListOf(finishedRun({ summary: [step('widen', 'not run', [{ code: 'no-entity-to-widen-from' }])], entries: [] }), undefined))).toEqual({ widen: 'not-run/no-anchor-found' });
    expect(states(checkedListOf(finishedRun({ summary: [step('widen', 'not run', [{ code: 'widening-stopped-at-budget', count: { quality: 'exact', value: 0 } }])], entries: [] }), undefined))).toEqual({ widen: 'not-run/over-limit' });
  });

  it('says the flow summary read all dates up to the run\'s day for the plan version the server runs, on its item alone, and nothing for an earlier version or a list read from the audit', () => {
    const summary = [step('read-selection', 'done'), step('flow-summary', 'done')];
    const entries = [call('step-1', 'read-selection'), call('step-2', 'flow-summary')];
    const current = checkedListOf(finishedRun({ planVersion: AGENT_PLAN_DESCRIPTOR.version, summary, entries }), undefined);
    expect(current.items.map((item) => [item.checkId, item.flowWindow])).toEqual([['read-selection', undefined], ['flow-summary', 'all-dates']]);
    expect(agentCheckedListResponseSchema.safeParse(current).success).toBe(true);
    const notRun = checkedListOf(finishedRun({ planVersion: AGENT_PLAN_DESCRIPTOR.version, summary: [step('flow-summary', 'not run', [{ code: 'over-allowance' }])], entries: [] }), undefined);
    expect(notRun.items[0]?.state).toBe('not-run');
    expect(notRun.items[0]).not.toHaveProperty('flowWindow');
    const failed = checkedListOf(finishedRun({ planVersion: AGENT_PLAN_DESCRIPTOR.version, summary, entries: [call('step-1', 'read-selection'), call('step-2', 'flow-summary', 'failed', { kind: 'analysis' })] }), undefined);
    expect(failed.items[1]?.state).toBe('failed');
    expect(failed.items[1]).not.toHaveProperty('flowWindow');
    const earlier = checkedListOf(finishedRun({ planVersion: PLAN, summary, entries }), undefined);
    expect(earlier.items.every((item) => !('flowWindow' in item))).toBe(true);
    const fromAudit = checkedListOf(finishedRun({ state: 'cancelled', planVersion: AGENT_PLAN_DESCRIPTOR.version, summary, entries: [] }), undefined, { audit: { incomplete: false } });
    expect(fromAudit.items.every((item) => !('flowWindow' in item))).toBe(true);
  });

  it('keeps a run that found nothing and a check that did not run as two facts, never one', () => {
    const run = finishedRun({ state: 'found-nothing', summary: [step('read-selection', 'done'), step('run-patterns', 'done', [{ code: 'declined', position: 0 }])], entries: [call('step-1', 'read-selection')] });
    const answer = checkedListOf(run, undefined);
    expect(answer.runState).toBe('found-nothing');
    const notRun = answer.items.filter((item) => item.state === 'not-run');
    expect(notRun).toHaveLength(1);
    for (const item of notRun) expect(AGENT_CHECK_NOT_RUN_REASONS).toContain(item.reason);
  });

  it('carries each check\'s ID and version, the pack\'s label only while its list is the run\'s, on two packs\' shapes', async () => {
    for (const pack of [PACK_A, PACK_B]) {
      const answer = await rig(storeWith(finishedRun()), { patterns: pack }).list();
      const pattern = answer.items.find((item) => item.checkId === 'run-patterns:0');
      expect(pattern?.label).toBe(pack.patterns[0]?.label);
      expect(pattern?.version).toEqual({ plan: PLAN, patternList: LIST });
      expect(answer.items.find((item) => item.checkId === 'widen')).toMatchObject({ checkId: 'widen', version: { plan: PLAN }, state: 'partial' });
      for (const item of answer.items) if (!item.checkId.startsWith('run-patterns:')) expect(item.label).toBeUndefined();
    }
    const stale = await rig(storeWith(finishedRun()), { patterns: { ...PACK_A, version: 'list.2' } }).list();
    expect(stale.items.find((item) => item.checkId === 'run-patterns:0')?.label).toBeUndefined();
  });

  it('answers every list in the contract\'s shape', async () => {
    const answer = await rig(storeWith(finishedRun())).list();
    expect(agentCheckedListResponseSchema.safeParse(answer).success).toBe(true);
    expect(agentCheckedListResponseSchema.safeParse({ ...answer, items: [{ ...answer.items[0], state: 'not-run' }] }).success).toBe(false);
    expect(agentCheckedListResponseSchema.safeParse({ ...answer, items: [{ ...answer.items[0], label: 'A label' }] }).success).toBe(false);
  });
});

describe('the event of a checked list that is read', () => {
  it.each([false, true])('is one denied event for a list asked for after the source is lost, the same answer with the event writer failing: %s', async (queueFails) => {
    const lost = rig(storeWith(finishedRun()), { granted: false, readable: false, queueFails, resolution: 'not-available' });
    expect(await lost.refusal()).toEqual({ code: 'NOT_FOUND', reason: undefined });
    expect([lost.reads.gate, lost.checks.length]).toEqual([0, 0]);
    const masked = rig(storeWith(finishedRun()), { readable: false, queueFails, policyMasks: true });
    expect(await masked.refusal()).toEqual({ code: 'NOT_FOUND', reason: undefined });
    const event = { actorId: PERSON, actorRole: 'investigator', action: 'checked-list.read', result: 'denied', sourceId: SOURCE, investigationId: INVESTIGATION, resourceType: 'agent-run', resourceRef: RUN, traceId: 'trace-1' };
    expect([lost.queued, masked.queued]).toEqual(queueFails ? [[], []] : [[event], [event]]);
    expect([...lost.delivered, ...masked.delivered]).toEqual([]);
  });

  it('is one failed event for a refused list when the source check throws, since that is a fault and no decision about the person', async () => {
    const r = rig(storeWith(finishedRun()), { readable: 'unknown', resolution: 'not-available' });
    await r.refusal();
    expect(r.queued).toEqual([expect.objectContaining({ action: 'checked-list.read', result: 'failed', resourceRef: RUN })]);
  });

  it('is one failed event when the check of the right to values throws, and the refusal stands with the event writer failing', async () => {
    const r = rig(storeWith(finishedRun()), { policyMasks: true, mayReveal: 'unknown' });
    await r.refusal();
    expect(r.queued).toEqual([expect.objectContaining({ action: 'checked-list.read', result: 'failed', resourceRef: RUN })]);
    const unwritten = rig(storeWith(finishedRun()), { policyMasks: true, mayReveal: false, queueFails: true });
    expect(await unwritten.refusal()).toEqual({ code: 'NOT_FOUND', reason: undefined });
    expect(unwritten.queued).toEqual([]);
  });

  it('is one denied event for a list made with values that a person who lost the right to them is refused, and none while they hold it', async () => {
    const lost = rig(storeWith(finishedRun()), { policyMasks: true, mayReveal: false });
    expect(await lost.refusal()).toEqual({ code: 'NOT_FOUND', reason: undefined });
    expect(lost.queued).toEqual([expect.objectContaining({ action: 'checked-list.read', result: 'denied', sourceId: SOURCE, resourceRef: RUN })]);
    const holder = rig(storeWith(finishedRun()), { policyMasks: true, mayReveal: true });
    expect(await holder.refusal()).toEqual({ code: 'NOT_FOUND', reason: undefined });
    expect(holder.queued).toEqual([]);
  });

  it('writes no denied event for a list of another person or an unknown run, with the source lost or not', async () => {
    const unknown = rig(storeWith(finishedRun()), { readable: false });
    await unknown.refusal(UNKNOWN);
    const theirs = rig(storeWith(finishedRun()), { readable: false, principalId: OTHER });
    await theirs.refusal();
    expect([unknown.queued, theirs.queued]).toEqual([[], []]);
  });

  it('is stored before the answer and names the run, the investigation and how many checks, for a kept record and for one read from the audit', async () => {
    for (const each of [finishedRun(), finishedRun({ recordCleared: true, planVersion: PLAN })]) {
      const { list, delivered } = rig(storeWith(each));
      const answer = await list();
      expect(delivered).toEqual([expect.objectContaining({ actorId: PERSON, action: 'checked-list.read', result: 'success', investigationId: INVESTIGATION, resourceType: 'agent-run', resourceRef: RUN, detail: { delivered: { items: answer.items.length } } })]);
    }
  });

  it('refuses a list whose record was not kept, with no gate read, when the event cannot be stored', async () => {
    const { refusal, reads } = rig(storeWith(finishedRun({ recordCleared: true, planVersion: PLAN })), { auditFailure: new Error('the audit store is down') });
    expect(await refusal()).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(reads.gate).toBe(0);
  });
});
