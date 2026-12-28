import { ExtensionRefusal } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import { key, PACK_A } from './checked-list-test-support.js';
import { saveRig, savedDocument, showRig, type SaveRigOptions } from './save-route-test-support.js';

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

describe('a saved list read by a person from whom a type is hidden', () => {
  it('shows no source, finding or work figure where every reference is read, and keeps its states, read and fixed figures, and no limit as the cause of a stop', async () => {
    const document = await savedDocument({ patterns: PACK_A });
    const whole = await showRig({ stored: { document, saverName: 'One' } }).show();
    // a reader whose own patterns are the run's, so that its pattern checks are listed to them
    const restricted = showRig({ stored: { document, saverName: 'One' }, restricted: true, patterns: PACK_A });
    const { list } = await restricted.show();
    expect(list.items.map((item) => [item.checkId, item.state, item.reason])).toEqual(whole.list.items.map((item) => [item.checkId, item.state, item.reason === 'over-limit' ? undefined : item.reason]));
    expect(list.items.map((item) => item.figures)).toEqual(whole.list.items.map((item) => item.figures.filter((figure) => figure.kind === 'read' || figure.kind === 'fixed')));
    expect(whole.list.items.some((item) => item.figures.some((figure) => figure.kind === 'work'))).toBe(true);
    expect([restricted.checks.length, restricted.reads.calls]).toEqual([1, 0]);
  });

  it('counts a read figure again from the references that come back', async () => {
    const document = await savedDocument();
    const { list } = await showRig({ stored: { document, saverName: 'One' }, restricted: true, hidden: new Set([key('step-2')]) }).show();
    expect(list.items.find((item) => item.checkId === 'widen')?.figures).toEqual([{ kind: 'read', unit: 'entities', count: { quality: 'exact', value: 1 } }]);
  });

  it('shows only the fixed figures, with no read, of one made under other access', async () => {
    const document = await savedDocument();
    const changed = showRig({ stored: { document, saverName: 'One' }, restricted: true, policyVersion: 'p2' });
    expect((await changed.show()).list.items.flatMap((item) => item.figures).filter((figure) => figure.kind !== 'fixed')).toEqual([]);
    expect([changed.checks.length, changed.reads.calls]).toEqual([0, 0]);
    expect(changed.queued).toEqual([]);
  });

  it('is refused, never shown as made under other access, where access changes as its bindings are checked', async () => {
    const changed = new ExtensionRefusal({ code: 'CONFLICT', reason: 'read-access-changed' });
    const rig = showRig({ stored: { document: await savedDocument(), saverName: 'One' }, versionFailure: changed });
    expect(await rig.thrown()).toBe(changed);
    expect([rig.delivered, rig.reads.calls]).toEqual([[], 0]);
  });

  it.each([
    ['the source is unavailable', 'SOURCE_UNAVAILABLE'],
    ['the check runs out of time', 'QUERY_TIMEOUT'],
    ['the read cannot be audited', 'AUDIT_UNAVAILABLE'],
    ['access changed between the reads', 'CONFLICT'],
  ])('is refused with the host\'s own answer, nothing delivered and the list kept, where %s', async (_label, code) => {
    const failure = Object.assign(new Error('refused'), { code });
    const document = await savedDocument();
    const before = structuredClone(document);
    const rig = showRig({ stored: { document, saverName: 'One' }, restricted: true, checkFailure: failure });
    expect(await rig.thrown()).toBe(failure);
    expect([rig.delivered, document]).toEqual([[], before]);
    expect(rig.route.oneDecision).toBe(true);
  });
});
