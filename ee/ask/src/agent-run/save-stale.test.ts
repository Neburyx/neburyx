import type { ExtensionRefusal } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import { key } from './checked-list-test-support.js';
import { saveRig, type SaveRigOptions } from './save-route-test-support.js';

/** A refusal as the client sees it: its code and its fields, and nothing else of the error. */
const answerOf = (refusal: ExtensionRefusal): Record<string, unknown> => ({ ...refusal, message: undefined, stack: undefined });

describe('a save whose list is no longer what the saver saw', () => {
  it('StaleAnswersAreIdentical: each binding, a reference no longer readable and a change made under the lock give one identical answer that names none of them', async () => {
    const causes: SaveRigOptions[] = [{ scope: { policyVersion: 'p2' } }, { scope: { mask: true } }, { scope: { mappingVersion: 'm2' } }, { scope: { patternListVersion: 'list.2' } }, { planVersion: 'plan.2' }, { hidden: new Set([key('step-1')]) }, { hidden: new Set([key('step-4')]) }];
    const rigs = causes.map((options) => saveRig(options));
    const answers = await Promise.all(rigs.map(async (rig) => answerOf(await rig.refusal())));
    const underLock = saveRig();
    underLock.state.bindings = { ...underLock.row, mappingVersion: 'm2' };
    answers.push(answerOf(await underLock.refusal()));
    for (const answer of answers) expect(answer).toEqual(answers[0]);
    expect(answers[0]).toMatchObject({ code: 'CONFLICT', reason: 'record-no-longer-valid' });
    expect(Object.entries(answers[0] ?? {}).filter(([, value]) => value !== undefined).map(([name]) => name).sort()).toEqual(['code', 'name', 'reason']);
    for (const rig of [...rigs, underLock]) {
      expect(rig.rows.size).toBe(0);
      expect(rig.queued.map((event) => [event.result, event.detail])).toEqual([['denied', { savedList: { phase: 'refused', reason: 'record-no-longer-valid' } }]]);
    }
  });

  it('refuses a version change before any read of the gate, and an unreadable reference before the transaction', async () => {
    const changed = saveRig({ scope: { policyVersion: 'p2' } });
    await changed.refusal();
    expect(changed.reads.keys).toBe(0);
    const hidden = saveRig({ hidden: new Set([key('step-2')]) });
    await hidden.refusal();
    expect(hidden.reads.keys).toBeGreaterThan(0);
    expect(hidden.log).not.toContain('begin');
  });

  it('answers the same conflict when the queued writer rejects the denied event, which it tries once and reports lost', async () => {
    const rig = saveRig({ scope: { policyVersion: 'p2' } });
    const record = vi.fn(() => Promise.reject(new Error('the queue is down')));
    const failed = vi.fn();
    Object.assign(rig.request.audit, { record, failed });
    expect(answerOf(await rig.refusal())).toEqual(answerOf(await saveRig({ scope: { policyVersion: 'p2' } }).refusal()));
    await vi.waitFor(() => expect(failed).toHaveBeenCalledOnce());
    expect(record).toHaveBeenCalledOnce();
    expect(failed.mock.calls[0]).toEqual(record.mock.calls[0]);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ result: 'denied' }));
    expect(rig.rows.size).toBe(0);
  });
});
