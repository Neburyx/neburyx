import {
  ExtensionRefusal,
  MAX_READ_REFS,
  savedCheckedListParamsSchema,
  savedCheckedListQuerySchema,
  savedCheckedListResponseSchema,
  type ElementRefs,
  type ExtensionRequest,
  type SavedCheckedListDocument,
  type SavedCheckedListResponse,
  type SummaryReading,
} from '@neburyx/contracts';
import { viewKeysOf } from '@neburyx/ee-assistant-agent';
import { describe, expect, it } from 'vitest';
import { createEnterpriseExtension } from '../index.js';
import { INVESTIGATION, PERSON, SOURCE, key } from './checked-list-test-support.js';
import { createShowSavedListRoute } from './saved-list.js';
import type { SavedListStore } from './saved-list-store.js';
import { CURRENT_PLAN, SEEDED_VALUE, saveRig, savedDocument, showRig } from './save-route-test-support.js';

const figuresOf = (answer: SavedCheckedListResponse, checkId: string) => answer.list.items.find((item) => item.checkId === checkId)?.figures;
const statesOf = (answer: SavedCheckedListResponse) => answer.list.items.map((item) => [item.checkId, item.state, item.reason]);

describe('showing a saved checked list to its saver', () => {
  it.each([false, true])('answers the one NOT_FOUND with one denied event once the grant of the source is gone, reading nothing, with the event writer failing: %s', async (queueFails) => {
    const document = await savedDocument();
    for (const over of [{}, { policyVersion: 'p2' }, { stored: undefined }]) {
      const lost = showRig({ stored: { document, saverName: 'One' }, granted: false, readable: false, queueFails, ...over });
      expect({ ...((await lost.thrown()) as ExtensionRefusal) }).toEqual({ ...(await showRig({ stored: undefined }).thrown()) as ExtensionRefusal });
      expect([lost.reads.calls, lost.checks.length, lost.delivered.length]).toEqual([0, 0, 0]);
      expect(lost.queued).toEqual(queueFails ? [] : [{ actorId: PERSON, actorRole: 'investigator', action: 'checked-list.read', result: 'denied', sourceId: SOURCE, investigationId: INVESTIGATION, resourceType: 'checked-list', traceId: 'trace-1' }]);
    }
  });

  it.each(['removed', 'repointed'])('shows the fixed figures alone of a list whose source is %s, with no read and no denied event, to a person who holds its grant', async (sourceState) => {
    const document = await savedDocument();
    const rig = showRig({ stored: { document, saverName: 'One' }, readable: false, sourceChanged: true, unreadable: Object.assign(new Error('changed'), { code: 'CONFLICT', details: { reason: 'source-changed', sourceState } }) });
    const list = (await rig.show()).list;
    expect(statesOf({ list } as SavedCheckedListResponse).length).toBeGreaterThan(0);
    expect(list.items.flatMap((item) => item.figures).filter((figure) => figure.kind !== 'fixed')).toEqual([]);
    expect([rig.reads.calls, rig.checks.length, rig.queued]).toEqual([0, 0, []]);
    expect(rig.delivered).toHaveLength(1);
  });

  it('shows the fixed figures alone, with no read, of a list whose source changes after it was found as it was', async () => {
    const rig = showRig({ stored: { document: await savedDocument(), saverName: 'One' }, sourceChanged: true });
    expect((await rig.show()).list.items.flatMap((item) => item.figures).filter((figure) => figure.kind !== 'fixed')).toEqual([]);
    expect([rig.reads.calls, rig.queued]).toEqual([0, []]);
  });

  it('records, with no sign-in, a stale list of a source that can no longer be read as denied', async () => {
    const rig = showRig({ stored: { document: await savedDocument(), saverName: 'One' }, policyVersion: 'none', readable: false });
    await rig.show();
    expect(rig.queued.map((event) => [event.action, event.result])).toEqual([['checked-list.read', 'denied']]);
    expect(rig.delivered).toHaveLength(1);
  });

  it('writes one denied event when the unmasked list of a lost source is not shown to a person the policy masks', async () => {
    const document = await savedDocument();
    expect(document.bindings.mask).toBe(false);
    const lost = showRig({ stored: { document, saverName: 'One' }, readable: false, policyMasks: true });
    expect(((await lost.thrown()) as ExtensionRefusal).code).toBe('NOT_FOUND');
    expect(lost.queued).toEqual([expect.objectContaining({ action: 'checked-list.read', result: 'denied', sourceId: SOURCE, resourceType: 'checked-list' })]);
    const holder = showRig({ stored: { document, saverName: 'One' }, policyMasks: true, mayReveal: true });
    expect(((await holder.thrown()) as ExtensionRefusal).code).toBe('NOT_FOUND');
    expect(holder.queued).toEqual([]);
  });

  it('writes one denied event when a person who lost the right to values is refused the list made with them', async () => {
    const document = await savedDocument();
    const lost = showRig({ stored: { document, saverName: 'One' }, policyMasks: true, mayReveal: false });
    expect(((await lost.thrown()) as ExtensionRefusal).code).toBe('NOT_FOUND');
    expect(lost.queued).toEqual([expect.objectContaining({ action: 'checked-list.read', result: 'denied', sourceId: SOURCE, resourceType: 'checked-list' })]);
    const unwritten = showRig({ stored: { document, saverName: 'One' }, policyMasks: true, mayReveal: false, queueFails: true });
    expect(((await unwritten.thrown()) as ExtensionRefusal).code).toBe('NOT_FOUND');
    expect(unwritten.queued).toEqual([]);
  });

  it('writes no event for a list that is still shown when the source check throws', async () => {
    const document = await savedDocument();
    const rig = showRig({ stored: { document, saverName: 'One' }, readable: 'unknown', policyVersion: 'p2' });
    expect(statesOf(await rig.show()).length).toBeGreaterThan(0);
    expect(rig.queued).toEqual([]);
  });

  it("OnlyTheSaverAndIdenticalNotFound: answers the saver's list, and one identical not found when they saved none or the investigation is lost", async () => {
    const document = await savedDocument();
    const rig = showRig({ stored: { document, saverName: 'One' } });
    const answer = await rig.show();
    expect(answer.list.runId).toBe(document.runId);
    const none = showRig({ stored: undefined });
    const lost = showRig({ stored: { document, saverName: 'One' }, unreadable: Object.assign(new Error('not found'), { code: 'NOT_FOUND' }) });
    const answers = [await none.thrown(), await lost.thrown(), await rig.thrown('0192f000-0000-7000-8000-000000000009')];
    for (const each of answers) {
      expect(each).toBeInstanceOf(ExtensionRefusal);
      expect({ ...(each as ExtensionRefusal) }).toEqual({ ...(answers[0] as ExtensionRefusal) });
    }
    expect((answers[0] as ExtensionRefusal).code).toBe('NOT_FOUND');
    expect(none.reads.calls + lost.reads.calls).toBe(0);
    const outage = new Error('connection lost');
    expect(await showRig({ stored: { document, saverName: 'One' }, unreadable: outage }).thrown()).toBe(outage);
  });

  it("AuditFailureShowsNothing: the gate's refusal is the answer, with no part of the list; any other failure is the one stable unavailable answer", async () => {
    const document = await savedDocument();
    const refusal = new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
    expect(await showRig({ stored: { document, saverName: 'One' }, failure: refusal }).thrown()).toBe(refusal);
    const other = (await showRig({ stored: { document, saverName: 'One' }, failure: new Error('socket closed') }).thrown()) as ExtensionRefusal;
    expect([other.code, other.reason]).toEqual(['SOURCE_UNAVAILABLE', 'unreachable']);
  });

  it('UsesTheCheckedListChecksFromTheDocument: keeps every stored check and figure while all is readable, recounts a read figure and withholds the others of a check with a reference withheld', async () => {
    const document = await savedDocument();
    const whole = await showRig({ stored: { document, saverName: 'One' } }).show();
    expect(whole.list.items).toEqual(document.items.map((item) => item.check));
    const withheld = await showRig({ stored: { document, saverName: 'One' }, hidden: new Set([key('step-2')]) }).show();
    expect(statesOf(withheld)).toEqual(statesOf(whole));
    expect(figuresOf(withheld, 'widen')).toEqual([{ kind: 'read', unit: 'entities', count: { quality: 'exact', value: 1 } }]);
    expect(figuresOf(withheld, 'read-selection')).toEqual(figuresOf(whole, 'read-selection'));
  });

  it('ChangedBindingKeepsStatesAndFixedFigures: a changed policy or mapping keeps states, reasons and fixed figures only, with no read and nothing that says so', async () => {
    const document = await savedDocument();
    const whole = await showRig({ stored: { document, saverName: 'One' } }).show();
    for (const change of [{ policyVersion: 'p2' }, { mappingVersion: 'm2' }]) {
      const rig = showRig({ stored: { document, saverName: 'One' }, ...change });
      const stale = await rig.show();
      expect(statesOf(stale)).toEqual(statesOf(whole));
      for (const item of stale.list.items) for (const figure of item.figures) expect(figure.kind).toBe('fixed');
      expect(rig.reads.calls).toBe(0);
      expect(Object.keys(stale.list).sort()).toEqual(Object.keys(whole.list).sort());
    }
  });

  it('MaskChangeRecomputesNotStale: the mask the reader asks for now is the one the references are read under, and is never a binding', async () => {
    const document = await savedDocument();
    const masked = showRig({ stored: { document, saverName: 'One' }, query: { mask: 'true' } });
    const answer = await masked.show();
    expect(masked.reads.masks.every((mask) => mask)).toBe(true);
    expect(masked.reads.calls).toBeGreaterThan(0);
    expect(answer.list.items).toEqual(document.items.map((item) => item.check));
    const unasked = showRig({ stored: { document, saverName: 'One' } });
    await unasked.show();
    expect(unasked.reads.masks.every((mask) => mask === document.bindings.mask)).toBe(true);
  });

  it('SourceChangedMakesNoGateRead: a source re-pointed or removed shows the stale list with no read of the gate', async () => {
    const document = await savedDocument();
    for (const sourceState of ['repointed', 'removed']) {
      const rig = showRig({ stored: { document, saverName: 'One' }, unreadable: Object.assign(new Error('changed'), { code: 'CONFLICT', details: { reason: 'source-changed', sourceState } }) });
      const answer = await rig.show();
      expect(rig.reads.calls).toBe(0);
      for (const item of answer.list.items) for (const figure of item.figures) expect(figure.kind).toBe('fixed');
    }
  });

  it('PlanChangedStillShown: a list made under another plan is still shown with its stored checks and says the plan changed', async () => {
    const document = await savedDocument();
    const answer = await showRig({ stored: { document, saverName: 'One' }, planVersion: 'plan.2' }).show();
    expect(answer.list.planChanged).toBe(true);
    expect(answer.list.planVersion).toBe(document.bindings.planVersion);
    expect(answer.list.items.map((item) => item.checkId)).toEqual(document.items.map((item) => item.check.checkId));
    expect((await showRig({ stored: { document, saverName: 'One' } }).show()).list.planChanged).toBeUndefined();
  });

  it("IndependentOfTheRecord: the list is shown from the stored document alone, with no run store, after the run's record is gone", async () => {
    const saved = saveRig();
    await saved.save();
    const document = saved.rows.get(PERSON)?.document;
    if (document === undefined) throw new Error('the fixture run was not saved');
    saved.state.bindings = undefined;
    const answer = await showRig({ stored: { document, saverName: 'One' } }).show();
    expect(answer.list.items).toEqual(document.items.map((item) => item.check));
  });

  it("OnlyTheSaversOwnList and ListIsValueFree: answers the list's time, the saver's name and the run's short ID, takes no list ID, and holds no value", async () => {
    const document = await savedDocument();
    const answer = await showRig({ stored: { document, saverName: 'One' } }).show();
    expect(Object.keys(answer).sort()).toEqual(['list', 'runShortId', 'savedAt', 'saverName']);
    expect(answer).toMatchObject({ savedAt: document.savedAt, saverName: 'One', runShortId: document.runShortId });
    expect(JSON.stringify(answer)).not.toContain(document.listId);
    expect(savedCheckedListParamsSchema.safeParse({ id: INVESTIGATION, listId: document.listId }).success).toBe(false);
    expect(savedCheckedListQuerySchema.safeParse({ listId: document.listId }).success).toBe(false);
  });

  it('BoundedReadsNoValues: reads at most one chunk of the gate per MAX_READ_REFS references, charges no run, and answers no value the gate returned', async () => {
    const document = await savedDocument();
    const references = Array.from({ length: MAX_READ_REFS * 2 + 7 }, (_, index) => key(`many-${index}`));
    const many: SavedCheckedListDocument = {
      ...document,
      references,
      items: [
        {
          check: {
            checkId: 'read-selection',
            version: { plan: CURRENT_PLAN },
            state: 'completed',
            figures: [{ kind: 'read', unit: 'entities', count: { quality: 'exact', value: references.length } }],
          },
          refs: references.map((_, index) => index),
        },
      ],
    };
    const rig = showRig({ stored: { document: many, saverName: 'One' } });
    const answer = await rig.show();
    expect(rig.reads.calls).toBe(3);
    expect(rig.reads.keys).toBe(references.length);
    expect(JSON.stringify(answer)).not.toContain(SEEDED_VALUE);
    expect(JSON.stringify(await showRig({ stored: { document, saverName: 'One' } }).show())).not.toContain(SEEDED_VALUE);
  });

  it("is mounted with the extension's stores, the agent off, not configured or on", async () => {
    const extension = createEnterpriseExtension({
      savedListStore: () => ({
        transaction: async () => undefined as never,
        readInvestigation: async () => undefined,
        readShown: async () => undefined,
        hasShown: async () => false,
        close: async () => undefined,
      }),
    });
    const before = extension.routeGroups.flatMap((group) => group.routes).some((route) => route.url === '/v1/investigations/:id/checked-list');
    const stores = extension.openStores?.({
      databaseUrl: 'postgres://app@db.example.test:5432/neburyx',
      poolSize: 1,
      connectionTimeoutMs: 100,
      statementTimeoutMs: 100,
      queryTimeoutMs: 100,
      newId: () => 'id',
      onConnectionError: () => undefined,
    });
    const after = extension.routeGroups.flatMap((group) => group.routes).filter((route) => route.url === '/v1/investigations/:id/checked-list');
    expect([before, after.map((route) => [route.method, route.permission])]).toEqual([false, [['GET', 'principal']]]);
    expect(extension.agentState().status).toBe('off');
    await stores?.close();
  });

  it('says whether the investigation has a saved list to show from its stores, and cannot tell before they are open or when they fail', async () => {
    const asked: string[] = [];
    const extension = createEnterpriseExtension({
      savedListStore: () => ({
        transaction: async () => undefined as never,
        readInvestigation: async () => undefined,
        readShown: async () => {
          throw new Error('a list is never read to say it is there');
        },
        hasShown: async (investigationId) => {
          asked.push(investigationId);
          if (investigationId === 'broken') throw new Error('down');
          return investigationId === INVESTIGATION;
        },
        close: async () => undefined,
      }),
    });
    const before = await extension.hasSavedCheckedList?.(INVESTIGATION);
    const stores = extension.openStores?.({
      databaseUrl: 'postgres://app@db.example.test:5432/neburyx',
      poolSize: 1,
      connectionTimeoutMs: 100,
      statementTimeoutMs: 100,
      queryTimeoutMs: 100,
      newId: () => 'id',
      onConnectionError: () => undefined,
    });
    const answers = [await extension.hasSavedCheckedList?.(INVESTIGATION), await extension.hasSavedCheckedList?.('another')];
    await expect(extension.hasSavedCheckedList?.('broken')).rejects.toThrow('down');
    expect([before, ...answers]).toEqual([undefined, true, false]);
    expect(asked).toEqual([INVESTIGATION, 'another', 'broken']);
    await stores?.close();
  });
});
