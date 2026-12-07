import { checkAgentSettings, DEFAULT_HEAVY_STEP_PERCENT, HEAVY_STEP_PERCENT_VARIABLE } from '@neburyx/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAgentRuns, type PendingCall, type RunHandle, type RunPlan, type WaitAnswer } from '../agent-run/lifecycle.js';
import { DEFAULT_RUN_LIMITS, HEARTBEAT_MS, LEASE_MS, type RunRow } from '../agent-run/model.js';
import { createMemoryAgentRunStore } from '../agent-run/run-store.js';
import { readRunSettings } from '../agent-run/settings.js';
import { ANALYSES, HEAVY_READS, heavyRig, KEYS_PER_PAGE, PATTERN_READS, preset, SELECTED, SELECTED_ID, selection } from '../testing/heavy-rig.js';
import { isHeavy, lookForMePlan, packPatternToolName, PLAN_CONSTANTS } from './plan.js';

/** A plan that hands its run's handle to the test and waits for the test to finish with it. */
function handedPlan(): { readonly plan: RunPlan; readonly handle: Promise<RunHandle>; readonly finish: () => void } {
  let give: (run: RunHandle) => void = () => undefined;
  let finish: () => void = () => undefined;
  const handle = new Promise<RunHandle>((resolve) => (give = resolve));
  const done = new Promise<void>((resolve) => (finish = resolve));
  return {
    plan: async (run) => {
      give(run);
      await done;
      return 'finished';
    },
    handle,
    finish,
  };
}

const call = (callId: string) => ({ callId, name: packPatternToolName(0), args: { entity: { entityType: 'Alpha', stableId: SELECTED_ID } } });
const pending = (fits = true, withCall = true): PendingCall => ({ ...(withCall ? { call: call('pattern-0-0') } : {}), tag: { position: 0 }, fits: () => fits, description: { reads: packPatternToolName(0), maxReads: PATTERN_READS } });

afterEach(() => {
  vi.useRealTimers();
});

describe('a heavy call of the plan waits for the investigator (failure cases first)', () => {
  it('makes no read of a call whose declared reads are over the share: a pre-call wait, described by the step, the tool and the maximum, with no value', async () => {
    const r = await heavyRig({ limits: { reads: HEAVY_READS } });
    const described = await r.waiting();
    expect(r.gate).toEqual(['get_elements']);
    expect(r.row().state).toBe('waiting');
    expect(r.stepOf('run-patterns')?.state).toBe('waiting');
    expect(described).toEqual({ waitId: r.row().wait?.id, key: 'run-patterns', reads: packPatternToolName(0), maxReads: PATTERN_READS });
    expect(JSON.stringify(described)).not.toContain(SELECTED_ID);
    expect(JSON.stringify(described)).not.toContain('Zr582047391626');
    expect(await r.agent.cancel(r.runId)).toBe('cancelled');
    await r.settled;
  });

  it('never waits for a call whose cost no bound states: cost-unknown with its position, no read, nothing charged', async () => {
    const r = await heavyRig({ heavyStepPercent: 1, boundOf: () => undefined });
    await r.settled;
    expect(r.patternCalls()).toEqual([]);
    expect(r.row().state).not.toBe('waiting');
    expect(r.stepOf('run-patterns')?.outcomes).toEqual([{ code: 'cost-unknown', position: 0 }]);
    // the selection read and the four analyses, nothing for the pattern
    expect(r.reads()).toBe(1 + ANALYSES.length);
    expect(r.row().usage.reads).toBe(1 + ANALYSES.length);
  });

  it('waits on the same key after a probe that answered heavy: the probe charged once, no further read until the decision', async () => {
    const r = await heavyRig({ probeWaits: () => true });
    const described = await r.waiting();
    expect(described).toEqual({ waitId: r.row().wait?.id, key: 'run-patterns', reads: packPatternToolName(0), maxReads: PATTERN_READS });
    expect(r.patternCalls()).toHaveLength(1);
    expect(r.row().usage.reads).toBe(1 + PATTERN_READS);
    expect(r.row().entries.map((entry) => entry.outcome)).toEqual(['ok', 'waited']);
    expect(r.stepOf('run-patterns')?.state).toBe('waiting');
    expect((await r.agent.decide(r.runId, r.row().wait?.id ?? 'none', 'decline')).won).toBe(true);
    await r.settled;
  });

  it('declines: the call not run, declined and named so in the record, never as checked, no read, and the plan goes on to its analyses', async () => {
    const r = await heavyRig({ limits: { reads: HEAVY_READS } });
    await r.waiting();
    expect((await r.agent.decide(r.runId, r.row().wait?.id ?? 'none', 'decline')).won).toBe(true);
    await r.settled;
    expect(r.patternCalls()).toEqual([]);
    expect(r.stepOf('run-patterns')).toMatchObject({ state: 'not run', reason: 'declined', outcomes: [{ code: 'declined', position: 0 }] });
    expect(r.gate.filter((name) => ANALYSES.includes(name))).toEqual(ANALYSES);
    // nothing was measured as found: the run may say found nothing, and the record names the call not run with its code (.9)
    expect(r.row().state).toBe('found-nothing');
  });

  it('lapses at the heartbeat once the window has passed: not run, confirmation-expired, the probe\'s continuation discarded with no read', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    const r = await heavyRig({ probeWaits: () => true, waitExpiryMs: 5_000 });
    await r.waiting();
    r.store.advance(5_001);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    await r.settled;
    expect(r.stepOf('run-patterns')).toMatchObject({ state: 'not run', reason: 'confirmation-expired', outcomes: [{ code: 'pattern-called', position: 0 }, { code: 'confirmation-expired', position: 0 }] });
    expect(r.resumes.map((each) => each.decision)).toEqual(['skip']);
    expect(r.patternCalls()).toHaveLength(1);
    expect(r.row().state).toBe('found-nothing');
  });

  it('keeps an expired or declined decision in the record after a later pattern call under the same key succeeds', async () => {
    for (const decision of ['lapse', 'decline'] as const) {
      // the first pattern declares more than the share of what is left, the second less
      const r = await heavyRig({ patterns: [preset('p0'), preset('p1')], boundOf: (position) => ({ reads: position === 0 ? 12 : 1, keysPerPage: KEYS_PER_PAGE }), waitExpiryMs: 5_000 });
      await r.waiting();
      if (decision === 'lapse') {
        r.store.advance(5_001);
        expect(await r.agent.lapse(r.runId)).toBe(true);
      } else expect((await r.agent.decide(r.runId, r.row().wait?.id ?? 'none', 'decline')).won).toBe(true);
      await r.settled;
      expect(r.patternCalls()).toEqual([packPatternToolName(1)]);
      const step = r.stepOf('run-patterns');
      expect(step?.state).toBe('done');
      expect(step?.outcomes?.map((outcome) => [outcome.code, outcome.position])).toEqual([[decision === 'lapse' ? 'confirmation-expired' : 'declined', 0], ['pattern-called', 1]]);
    }
  });

  it('shows the waiting step stopped, releases no lead and makes no further gate call when the run is cancelled, restarted or taken over while it waits', async () => {
    for (const end of ['cancel', 'restart', 'takeover'] as const) {
      const store = createMemoryAgentRunStore();
      const r = await heavyRig({ limits: { reads: HEAVY_READS } }, store);
      await r.waiting();
      if (end === 'cancel') expect(await r.agent.cancel(r.runId)).toBe('cancelled');
      else if (end === 'restart') await r.agent.shutdown();
      else {
        store.advance(LEASE_MS + 1);
        const other = createAgentRuns({ ...r.deps, ownerId: 'owner-2' });
        expect(await other.reap()).toBe(1);
      }
      if (end !== 'takeover') await r.settled;
      expect(r.row().state).toBe(end === 'cancel' ? 'cancelled' : 'failed');
      expect(r.stepOf('run-patterns')?.state).toBe('stopped');
      expect(r.row().leads).toEqual([]);
      expect(r.gate).toEqual(['get_elements']);
    }
  });
});

describe('the heavy share', () => {
  it('is strictly more than the share of the reads left, in whole numbers, around the boundary', () => {
    const table: readonly [reads: number, left: number, percent: number, heavy: boolean][] = [
      [4, 16, 25, false],
      [4, 15, 25, true],
      [1, 4, 25, false],
      [1, 3, 25, true],
      [10, 10, 100, false],
      [11, 10, 100, true],
      [1, 100, 1, false],
      [2, 100, 1, true],
      [0, 0, 1, false],
    ];
    for (const [reads, left, percent, heavy] of table) expect([reads, left, percent, isHeavy(reads, left, percent)]).toEqual([reads, left, percent, heavy]);
  });

  it('never makes the selection read or a widening read wait, and a call at or below the share runs as before', async () => {
    const widen = { neighbourTypes: ['Beta'], relationshipTypes: ['LINKS'], timedRelationshipTypes: [], ends: [{ type: 'LINKS', from: 'Alpha', to: 'Beta' }], mappedEnds: [{ type: 'LINKS', from: 'Alpha', to: 'Beta' }], today: '2026-03-31' };
    const r = await heavyRig({ heavyStepPercent: 100, plan: lookForMePlan(selection, [preset('p0')], PLAN_CONSTANTS, widen, undefined, 1) });
    // under a share of 1 every call would be heavy: the selection read and the expansion run, the pattern waits
    await r.waiting();
    expect(r.gate).toEqual(['get_elements', 'expand']);
    expect(await r.agent.cancel(r.runId)).toBe('cancelled');
    await r.settled;
    const atShare = await heavyRig({ limits: { reads: HEAVY_READS }, heavyStepPercent: 100 });
    await atShare.settled;
    expect(atShare.patternCalls()).toEqual([packPatternToolName(0)]);
    expect(atShare.row().state).not.toBe('waiting');
  });
});

describe('a confirmed heavy call', () => {
  it('runs a pre-call wait once within the reads left less the reserve: one call under the key, done, and the analyses and the lead call still run', async () => {
    const r = await heavyRig({ limits: { reads: HEAVY_READS + ANALYSES.length }, heavyStepPercent: 20 });
    await r.waiting();
    expect((await r.agent.decide(r.runId, r.row().wait?.id ?? 'none', 'confirm')).won).toBe(true);
    await r.settled;
    expect(r.patternCalls()).toEqual([packPatternToolName(0)]);
    expect(r.stepOf('run-patterns')).toMatchObject({ state: 'done', outcomes: [{ code: 'pattern-called', position: 0 }] });
    expect(r.gate.filter((name) => ANALYSES.includes(name))).toEqual(ANALYSES);
    expect(r.row().entries.filter((entry) => entry.stepKey === 'run-patterns')).toHaveLength(1);
  });

  it('changes nothing on a second confirm of the same wait', async () => {
    const r = await heavyRig({ limits: { reads: HEAVY_READS } });
    await r.waiting();
    expect((await r.agent.decide(r.runId, r.row().wait?.id ?? 'none', 'confirm')).won).toBe(true);
    expect((await r.agent.decide(r.runId, r.row().wait?.id ?? 'none', 'confirm')).won).toBe(false);
    await r.settled;
    expect(r.patternCalls()).toEqual([packPatternToolName(0)]);
  });

  it('runs a post-probe continuation once, never the probe again: the probe and the resumed call each charged once and each with one entry, the gate\'s unknown label kept', async () => {
    const r = await heavyRig({ probeWaits: () => true, resumedCoverage: ['unknown'] });
    await r.waiting();
    expect((await r.agent.decide(r.runId, r.row().wait?.id ?? 'none', 'confirm')).won).toBe(true);
    await r.settled;
    expect(r.resumes.map((each) => each.decision)).toEqual(['confirm']);
    expect(r.patternCalls()).toEqual([packPatternToolName(0), packPatternToolName(0)]);
    const entries = r.row().entries.filter((entry) => entry.stepKey === 'run-patterns');
    expect(entries.map((entry) => [entry.outcome, entry.cost.reads])).toEqual([['waited', PATTERN_READS], ['ok', PATTERN_READS]]);
    expect(r.row().usage.reads).toBe(1 + 2 * PATTERN_READS + ANALYSES.length);
    expect(r.stepOf('run-patterns')).toMatchObject({ state: 'done', count: { quality: 'unknown' } });
  });

  it('does not run a confirmed call that no longer fits: not run, over-allowance, the continuation discarded, and the run goes on to its analyses', async () => {
    // the probe leaves fewer reads than the call and the reserve need
    const r = await heavyRig({ probeWaits: () => true, limits: { reads: 1 + 2 * PATTERN_READS + PLAN_CONSTANTS.readsReserve - 1 } });
    await r.waiting();
    expect((await r.agent.decide(r.runId, r.row().wait?.id ?? 'none', 'confirm')).won).toBe(true);
    await r.settled;
    expect(r.resumes.map((each) => each.decision)).toEqual(['skip']);
    expect(r.patternCalls()).toHaveLength(1);
    expect(r.stepOf('run-patterns')).toMatchObject({ state: 'not run', reason: 'over-allowance', outcomes: [{ code: 'pattern-called', position: 0 }, { code: 'over-allowance', position: 0 }] });
    expect(r.gate.filter((name) => ANALYSES.includes(name))).toEqual(ANALYSES);
    expect(r.row().state).toBe('found-nothing');
  });
});

describe('RunHandle.wait (failure cases first)', () => {
  it('refuses an undeclared key, a post-probe wait with nothing held and a run that has stopped', async () => {
    const hand = handedPlan();
    const r = await heavyRig({ plan: hand.plan });
    const run = await hand.handle;
    expect(await run.wait('not-a-step', pending())).toEqual({ ok: false, code: 'undeclared-key' });
    expect(await run.wait('run-patterns', pending(true, false))).toEqual({ ok: false, code: 'invalid-wait' });
    expect(await r.agent.cancel(r.runId)).toBe('cancelled');
    expect(await run.wait('run-patterns', pending())).toEqual({ ok: false, code: 'run-stopped' });
    hand.finish();
    await r.settled;
  });

  it('records a new pending call with no prior call, and the expiry leaves it not run, confirmation-expired', async () => {
    const hand = handedPlan();
    const r = await heavyRig({ plan: hand.plan, waitExpiryMs: 5_000 });
    const run = await hand.handle;
    const waited = run.wait('run-patterns', pending());
    await vi.waitFor(() => expect(r.row().state).toBe('waiting'));
    expect(r.stepOf('run-patterns')?.state).toBe('waiting');
    r.store.advance(5_001);
    expect(await r.agent.lapse(r.runId)).toBe(true);
    expect(await waited).toEqual({ ok: true, decision: 'confirmation-expired' });
    expect(r.stepOf('run-patterns')).toMatchObject({ state: 'not run', reason: 'confirmation-expired' });
    expect(r.patternCalls()).toEqual([]);
    hand.finish();
    await r.settled;
  });

  it('records a new pending call beside a call that succeeded, keeps the success, and a confirm fills the pending call: one more call, never two', async () => {
    const hand = handedPlan();
    const r = await heavyRig({ plan: hand.plan });
    const run = await hand.handle;
    const first = await run.step('run-patterns', call('pattern-0-0'), { position: 0 });
    expect(first.ok).toBe(true);
    const waited = run.wait('run-patterns', { ...pending(), call: call('pattern-0-1') });
    await vi.waitFor(() => expect(r.row().state).toBe('waiting'));
    expect(r.stepOf('run-patterns')?.state).toBe('waiting');
    expect((await r.agent.decide(r.runId, r.row().wait?.id ?? 'none', 'confirm')).won).toBe(true);
    const answer: WaitAnswer = await waited;
    expect(answer).toMatchObject({ ok: true, decision: 'confirm', answer: { ok: true, outcome: 'ok' } });
    expect(r.patternCalls()).toHaveLength(2);
    expect(r.row().entries.filter((entry) => entry.stepKey === 'run-patterns')).toHaveLength(2);
    expect(r.stepOf('run-patterns')).toMatchObject({ state: 'done' });
    hand.finish();
    await r.settled;
  });

  it('declines a pending call: not run, declined, no read', async () => {
    const hand = handedPlan();
    const r = await heavyRig({ plan: hand.plan });
    const run = await hand.handle;
    const waited = run.wait('run-patterns', pending());
    await vi.waitFor(() => expect(r.row().state).toBe('waiting'));
    expect((await r.agent.decide(r.runId, r.row().wait?.id ?? 'none', 'decline')).won).toBe(true);
    expect(await waited).toEqual({ ok: true, decision: 'declined' });
    expect(r.stepOf('run-patterns')).toMatchObject({ state: 'not run', reason: 'declined' });
    expect(r.patternCalls()).toEqual([]);
    hand.finish();
    await r.settled;
  });

  it('ends the wait with the run on Cancel: the run cancelled, the pending call stopped', async () => {
    const hand = handedPlan();
    const r = await heavyRig({ plan: hand.plan });
    const run = await hand.handle;
    const waited = run.wait('run-patterns', pending());
    await vi.waitFor(() => expect(r.row().state).toBe('waiting'));
    expect(await r.agent.cancel(r.runId)).toBe('cancelled');
    expect(await waited).toEqual({ ok: false, code: 'run-stopped' });
    hand.finish();
    await r.settled;
    expect(r.row().state).toBe('cancelled');
    expect(r.stepOf('run-patterns')?.state).toBe('stopped');
    expect(r.patternCalls()).toEqual([]);
  });

  it('discards a held continuation and stops the pending call when a confirmed call never reaches the dispatch, so no continuation is left and no call stays waiting', async () => {
    const hand = handedPlan();
    const r = await heavyRig({ plan: hand.plan, probeWaits: () => true });
    const run = await hand.handle;
    expect(await run.step('run-patterns', call('pattern-0-0'), { position: 0 })).toMatchObject({ ok: true, outcome: 'waited' });
    // a position past the run's patterns is refused by the step, after the confirm and before the continuation runs
    const waited = run.wait('run-patterns', { tag: { position: 5 }, fits: () => true, description: { reads: packPatternToolName(0), maxReads: PATTERN_READS } });
    await vi.waitFor(() => expect(r.row().state).toBe('waiting'));
    expect((await r.agent.decide(r.runId, r.row().wait?.id ?? 'none', 'confirm')).won).toBe(true);
    expect(await waited).toEqual({ ok: true, decision: 'confirm', answer: { ok: false, code: 'invalid-outcome' } });
    expect(r.resumes.map((each) => each.decision)).toEqual(['skip']);
    expect(r.patternCalls()).toHaveLength(1);
    expect(r.stepOf('run-patterns')?.state).toBe('stopped');
    hand.finish();
    await r.settled;
  });

  it('notes the pattern by its position when a probe answered heavy with no continuation held, and goes on, never skipping it silently', async () => {
    const r = await heavyRig({ probeWaits: () => true, nothingHeld: true });
    await r.settled;
    expect(r.stepOf('run-patterns')?.outcomes).toContainEqual({ code: 'wait-not-held', position: 0 });
    expect(r.gate.filter((name) => ANALYSES.includes(name))).toEqual(ANALYSES);
  });

  it('sets a confirmed call that does not fit to not run, over-allowance, with no call made and none added', async () => {
    const hand = handedPlan();
    const r = await heavyRig({ plan: hand.plan });
    const run = await hand.handle;
    const waited = run.wait('run-patterns', pending(false));
    await vi.waitFor(() => expect(r.row().state).toBe('waiting'));
    expect((await r.agent.decide(r.runId, r.row().wait?.id ?? 'none', 'confirm')).won).toBe(true);
    expect(await waited).toEqual({ ok: true, decision: 'over-allowance' });
    expect(r.stepOf('run-patterns')).toMatchObject({ state: 'not run', reason: 'over-allowance' });
    expect(r.patternCalls()).toEqual([]);
    hand.finish();
    await r.settled;
  });
});

describe('the heavy share setting', () => {
  it('is refused when it is not a whole number from 1 to 100, naming the key and never the value, whatever the agent switch says', () => {
    for (const value of ['0', '101', '2.5', '-1', 'Kq739184265137']) {
      for (const agent of [{}, { NEBURYX_AGENT_ENABLED: 'on' }, { NEBURYX_AGENT_ENABLED: 'off' }]) {
        const checked = checkAgentSettings({ ...agent, [HEAVY_STEP_PERCENT_VARIABLE]: value });
        expect(checked).toEqual({ ok: false, problems: [`${HEAVY_STEP_PERCENT_VARIABLE} must be a whole number from 1 to 100`] });
        const read = readRunSettings({ ...agent, [HEAVY_STEP_PERCENT_VARIABLE]: value });
        expect(read).toEqual({ ok: false, problems: [`${HEAVY_STEP_PERCENT_VARIABLE} must be a whole number from 1 to 100`] });
      }
    }
  });

  it('is 25 when unset, and the plan reads it from the configured settings', () => {
    expect(DEFAULT_HEAVY_STEP_PERCENT).toBe(25);
    const read = readRunSettings({});
    expect(read.ok && read.settings.heavyStepPercent).toBe(25);
    const set = readRunSettings({ [HEAVY_STEP_PERCENT_VARIABLE]: '40' });
    expect(set.ok && set.settings.heavyStepPercent).toBe(40);
  });
});

describe('the wait of a heavy call, on the run\'s row', () => {
  it('keeps which wait it is, value-free, with a tool of the run\'s dispatch and the reads left, and gives each heavy pattern under the same key its own wait', async () => {
    const r = await heavyRig({ patterns: [preset('p0'), preset('p1')], boundOf: () => ({ reads: 12, keysPerPage: KEYS_PER_PAGE }) });
    const described = await r.waiting();
    const first = r.row().wait;
    expect(first).toEqual({ id: described?.waitId, stepKey: 'run-patterns', tool: packPatternToolName(0), position: 0, maxReads: described?.maxReads, readsLeft: r.row().limits.reads - r.row().usage.reads });
    const serialised = JSON.stringify(r.row().wait);
    for (const value of [SELECTED_ID, SELECTED, 'Zr582047391626', 'Alpha', 'Gamma', 'LINKS']) expect(serialised).not.toContain(value);
    expect((await r.agent.decide(r.runId, first?.id ?? 'none', 'decline')).won).toBe(true);
    await vi.waitFor(() => expect(r.row().wait?.position).toBe(1));
    const second = r.row().wait;
    expect(second).toMatchObject({ stepKey: 'run-patterns', tool: packPatternToolName(1), position: 1 });
    expect(second?.id).not.toBe(first?.id);
    expect(await r.agent.decide(r.runId, first?.id ?? 'none', 'confirm')).toEqual({ won: false, reason: 'other-wait' });
    expect((await r.agent.decide(r.runId, second?.id ?? 'none', 'decline')).won).toBe(true);
    await r.settled;
    expect(r.row().wait).toBeUndefined();
  });

  it('loses a decision written after the expiry and before the owner\'s next heartbeat, on the owner or another copy, keeps no decision, and the heartbeat lapses the wait', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    const r = await heavyRig({ limits: { reads: HEAVY_READS }, waitExpiryMs: 5_000 });
    await r.waiting();
    const waitId = r.row().wait?.id ?? 'none';
    r.store.advance(5_000);
    expect(await r.agent.decide(r.runId, waitId, 'confirm')).toEqual({ won: false, reason: 'lapsed' });
    expect(await createAgentRuns(r.deps).decide(r.runId, waitId, 'confirm')).toEqual({ won: false, reason: 'lapsed' });
    expect(r.row()).toMatchObject({ state: 'waiting', waitDecision: undefined });
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    await r.settled;
    expect(r.stepOf('run-patterns')).toMatchObject({ state: 'not run', reason: 'confirmation-expired' });
    expect(r.patternCalls()).toEqual([]);
    expect(r.row().wait).toBeUndefined();
  });
});
