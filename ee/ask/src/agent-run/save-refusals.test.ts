import { ExtensionRefusal, type AuditEvent } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { ELSEWHERE, OTHER, UNKNOWN, finishedRun } from './checked-list-test-support.js';
import { CHECKED_LIST_SAVE_REFUSED_ACTION } from './saved-list.js';
import { saveRig } from './save-route-test-support.js';

/** A refusal as the client sees it: its code and its fields, and nothing else of the error. */
const answerOf = (refusal: ExtensionRefusal): Record<string, unknown> => ({ ...refusal, message: undefined, stack: undefined });

const reasonsOf = (queued: readonly AuditEvent[]): unknown[] => queued.map((event) => event.detail);

describe('what refuses a save: a read-only or missing investigation, a run that cannot be saved', () => {
  it('ClosedAndArchivedAreReadOnly: answers CONFLICT investigation-read-only, stores nothing and queues the reason', async () => {
    for (const status of ['closed', 'archived'] as const) {
      const rig = saveRig({ investigation: { status, sourceIdentity: 'identity-1' } });
      const refused = await rig.refusal();
      expect([refused.code, refused.reason]).toEqual(['CONFLICT', 'investigation-read-only']);
      expect(rig.rows.size).toBe(0);
      expect(rig.log).not.toContain('begin');
      expect(rig.reads.keys).toBe(0);
      expect(reasonsOf(rig.queued)).toEqual([{ savedList: { phase: 'refused', reason: 'investigation-read-only' } }]);
    }
  });

  it("SourceChangedMakesNoGateRead: passes the host's source-changed refusal on as it came, with no read of the gate and nothing stored", async () => {
    for (const sourceState of ['repointed', 'removed']) {
      const hostRefusal = Object.assign(new Error('source changed'), { code: 'CONFLICT', details: { reason: 'source-changed', sourceState } });
      const rig = saveRig({ unreadable: hostRefusal });
      expect(await rig.thrown()).toBe(hostRefusal);
      expect(rig.log).not.toContain('gate-read');
      expect(rig.reads.keys).toBe(0);
      expect(rig.rows.size).toBe(0);
      expect(reasonsOf(rig.queued)).toEqual([{ savedList: { phase: 'refused', reason: 'source-changed' } }]);
      expect(rig.queued[0]?.result).toBe('denied');
    }
  });

  it("NotFoundIsIdentical: a deleted, another person's and an unknown investigation answer the one same not found", async () => {
    // the store answers the same undefined for the three: it reads the person's own investigation that is not deleted
    const missing = saveRig({ investigation: undefined });
    missing.state.investigation = undefined;
    const lost = saveRig({ unreadable: Object.assign(new Error('not found'), { code: 'NOT_FOUND' }) });
    const answers = [answerOf(await missing.refusal()), answerOf(await lost.refusal())];
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0]).toMatchObject({ code: 'NOT_FOUND' });
    expect(missing.rows.size + lost.rows.size).toBe(0);
  });

  it('a failure of the investigation check that is not a refusal is thrown as it came, with nothing stored and no refusal queued', async () => {
    const outage = new Error('connection lost');
    const rig = saveRig({ unreadable: outage });
    expect(await rig.thrown()).toBe(outage);
    expect(rig.rows.size).toBe(0);
    expect(rig.queued).toEqual([]);
  });

  it("RunWithoutRecordIsNotFound: another person's run, one on another investigation, an unknown, expired or record-less run answer one identical not found", async () => {
    const usage = finishedRun().usage;
    const rigs = [
      saveRig({ row: finishedRun({ userId: OTHER }) }),
      saveRig({ row: finishedRun({ investigationId: ELSEWHERE }) }),
      saveRig({ runId: UNKNOWN }),
      saveRig({ row: finishedRun({ expiresAtMs: 1_010_000 }) }),
      saveRig({ row: finishedRun({ state: 'cancelled', cause: 'cancelled-by-user' }) }),
      saveRig({ row: finishedRun({ state: 'failed', cause: 'dispatch-error' }) }),
      saveRig({ row: finishedRun({ state: 'limit-reached', cause: 'reads', usage: { ...usage, completedCalls: 0 } }) }),
      saveRig({ row: finishedRun({ recordCleared: true }) }),
    ];
    const answers = await Promise.all(rigs.map(async (rig) => answerOf(await rig.refusal())));
    for (const answer of answers) expect(answer).toEqual(answers[0]);
    expect(answers[0]).toMatchObject({ code: 'NOT_FOUND' });
    for (const rig of rigs) {
      expect(rig.rows.size).toBe(0);
      expect(rig.reads.keys).toBe(0);
    }
  });

  it('RunStillGoing: a running or waiting run answers CONFLICT run-not-ended and stores nothing', async () => {
    for (const state of ['running', 'waiting'] as const) {
      const rig = saveRig({ row: finishedRun({ state, endedAtMs: undefined, expiresAtMs: undefined, leaseUntilMs: 2_000_000 }) });
      const refused = await rig.refusal();
      expect([refused.code, refused.reason]).toEqual(['CONFLICT', 'run-not-ended']);
      expect(rig.rows.size).toBe(0);
      expect(rig.reads.keys).toBe(0);
    }
    const others = saveRig({ row: finishedRun({ state: 'running', userId: OTHER, endedAtMs: undefined, expiresAtMs: undefined, leaseUntilMs: 2_000_000 }) });
    expect((await others.refusal()).code).toBe('NOT_FOUND');
  });

  it('RefusalsLeakNothing: each refusal is a stable code with no value, count, reference or title, and one queued event with its reason only', async () => {
    const rigs = [
      saveRig({ investigation: { status: 'closed', sourceIdentity: 'identity-1' } }),
      saveRig({ row: finishedRun({ userId: OTHER }) }),
      saveRig({ row: finishedRun({ state: 'waiting', endedAtMs: undefined, expiresAtMs: undefined, leaseUntilMs: 2_000_000 }) }),
    ];
    for (const rig of rigs) {
      const refused = await rig.refusal();
      const fields = Object.entries(answerOf(refused)).filter(([, value]) => value !== undefined);
      for (const [name] of fields) expect(['code', 'reason', 'name'], name).toContain(name);
      expect(rig.queued).toHaveLength(1);
      const event = rig.queued[0];
      expect(event).toMatchObject({ action: CHECKED_LIST_SAVE_REFUSED_ACTION, result: 'refused' });
      expect(Object.keys(event?.detail ?? {})).toEqual(['savedList']);
      expect(Object.keys((event?.detail as { savedList: object }).savedList).sort()).toEqual(['phase', 'reason']);
      expect(event?.resourceRef).toBeUndefined();
    }
  });
});
