import { ExtensionRefusal, type SavedCheckedListResponse } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { INVESTIGATION, OTHER, PERSON, key } from './checked-list-test-support.js';
import { CURRENT_PLAN, SEEDED_VALUE, SHOWN_LIST_ID, savedDocument, showRig, type ShowOptions } from './save-route-test-support.js';

const NOT_FOUND = Object.assign(new Error('not found'), { code: 'NOT_FOUND' });
const REPOINTED = Object.assign(new Error('changed'), { code: 'CONFLICT', details: { reason: 'source-changed', sourceState: 'repointed' } });
const nonFixed = (answer: SavedCheckedListResponse) => answer.list.items.flatMap((item) => item.figures.filter((figure) => figure.kind !== 'fixed'));
const notFound = async (options: ShowOptions, principalId?: string) => {
  const rig = showRig(options);
  const answer = await rig.thrown(principalId);
  expect(answer).toBeInstanceOf(ExtensionRefusal);
  expect((answer as ExtensionRefusal).code).toBe('NOT_FOUND');
  return { answer: { ...(answer as ExtensionRefusal) }, reads: rig.reads.calls };
};

describe('who may request a saved list, and what each reader is answered', () => {
  it('answers one identical not found to a reader the host does not bind the investigation for, to an investigation lost or with no list, before any read', async () => {
    const document = await savedDocument();
    const answers = [
      await notFound({ stored: { document, saverName: 'One' } }, OTHER),
      await notFound({ stored: { document, saverName: 'One' }, unreadable: NOT_FOUND }),
      await notFound({ stored: undefined }),
    ];
    for (const each of answers) expect([each.answer, each.reads]).toEqual([answers[0]?.answer, 0]);
  });

  it("answers the saver their list whole and another reader of the investigation as `other`: the reader's list is never a figure or a reason larger", async () => {
    const document = await savedDocument();
    const saver = await showRig({ stored: { document, saverName: 'One' } }).show();
    const other = await showRig({ stored: { document: { ...document, savedBy: OTHER }, saverName: 'Two' } }).show();
    expect(saver.list.items).toEqual(document.items.map((item) => item.check));
    expect(other.list.items.every((item) => item.reason === undefined)).toBe(true);
    expect(other.list.items.length).toBeLessThanOrEqual(saver.list.items.length);
    expect(other.saverName).toBe('Two');
  });
});

describe("a saved list's bindings and lifecycle, on every display", () => {
  it('compares the policy and mapping versions on every display, the saver included, and never the mask it was saved under', async () => {
    const document = await savedDocument();
    const masked = await showRig({ stored: { document: { ...document, bindings: { ...document.bindings, mask: true } }, saverName: 'One' } }).show();
    expect(nonFixed(masked).length).toBeGreaterThan(0);
    for (const change of [{ policyVersion: 'p2' }, { mappingVersion: 'm2' }]) {
      const rig = showRig({ stored: { document, saverName: 'One' }, ...change });
      expect(nonFixed(await rig.show())).toEqual([]);
      expect(rig.reads.calls).toBe(0);
    }
  });

  it('withholds every non-fixed figure for the saver and another reader alike after a policy or mapping change, drops no check for it and does not say so', async () => {
    const document = await savedDocument();
    for (const change of [{ policyVersion: 'p2' }, { mappingVersion: 'm2' }]) {
      const saver = await showRig({ stored: { document, saverName: 'One' }, ...change }).show();
      const other = await showRig({ stored: { document: { ...document, savedBy: OTHER }, saverName: 'Two' }, ...change }).show();
      expect(saver.list.items.map((item) => item.checkId)).toEqual(document.items.map((item) => item.check.checkId));
      expect([nonFixed(saver), nonFixed(other)]).toEqual([[], []]);
      expect(JSON.stringify(saver)).not.toMatch(/stale|policy|mapping/);
    }
  });

  it('shows a list of another plan version with its own version and the plan-changed flag, never not found', async () => {
    const answer = await showRig({ stored: { document: await savedDocument(), saverName: 'One' }, planVersion: 'plan.2' }).show();
    expect([answer.list.planVersion, answer.list.planChanged]).toEqual([CURRENT_PLAN, true]);
  });

  it('recounts under the mask the reader asks for now and is not stale', async () => {
    const document = await savedDocument();
    const rig = showRig({ stored: { document, saverName: 'One' }, query: { mask: 'true' }, hidden: new Set([key('step-2')]) });
    const answer = await rig.show();
    expect(rig.reads.masks).toEqual(rig.reads.masks.map(() => true));
    expect(nonFixed(answer).length).toBeGreaterThan(0);
  });

  it('shows a list whose source was re-pointed as a changed binding, with no read of the gate', async () => {
    const rig = showRig({ stored: { document: await savedDocument(), saverName: 'One' }, unreadable: REPOINTED });
    expect(nonFixed(await rig.show())).toEqual([]);
    expect(rig.reads.calls).toBe(0);
  });

  it('answers the same not found when access is lost while the references are read, after one read and with no part of the list', async () => {
    const document = await savedDocument();
    const before = await notFound({ stored: undefined });
    const during = await notFound({ stored: { document, saverName: 'One' }, failure: NOT_FOUND });
    expect([during.answer, during.reads]).toEqual([before.answer, 1]);
  });

  it('answers no value after any of these changes', async () => {
    const document = await savedDocument();
    for (const options of [{}, { policyVersion: 'p2' }, { query: { mask: 'true' } }, { unreadable: REPOINTED }, { planVersion: 'plan.2' }] satisfies Partial<ShowOptions>[])
      expect(JSON.stringify(await showRig({ stored: { document, saverName: 'One' }, ...options }).show())).not.toContain(SEEDED_VALUE);
  });
});

describe('the event of a saved list that is read', () => {
  it('is stored before the answer and names the list, the investigation and how many checks', async () => {
    const rig = showRig({ stored: { document: await savedDocument(), saverName: 'One' } });
    const answer = await rig.show();
    expect(rig.delivered).toEqual([expect.objectContaining({ actorId: PERSON, action: 'checked-list.read', result: 'success', investigationId: INVESTIGATION, resourceType: 'checked-list', resourceRef: SHOWN_LIST_ID, detail: { delivered: { items: answer.list.items.length } } })]);
  });

  it('refuses a list shown from the stored document alone, with nothing of it, when the event cannot be stored', async () => {
    const document = await savedDocument();
    const rig = showRig({ stored: { document, saverName: 'One' }, policyVersion: 'p2', auditFailure: new Error('the audit store is down') });
    expect(await rig.thrown()).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(rig.reads.calls).toBe(0);
  });
});

describe('a saved list whose source the policy cannot decide on', () => {
  it('is a fault: no changed binding is answered and no lost access is recorded', async () => {
    const rig = showRig({ stored: { document: await savedDocument(), saverName: 'One' }, policyFault: true });

    expect(await rig.thrown()).toMatchObject({ code: 'INTERNAL_ERROR' });
    expect([rig.queued, rig.delivered, rig.reads.calls]).toEqual([[], [], 0]);
  });
});
