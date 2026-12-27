import { createHmac } from 'node:crypto';
import { auditDetailSchema, ExtensionRefusal, MAX_READ_REFS, savedCheckedListDocumentSchema, saveCheckedListRequestSchema, type ElementRefs, type ExtensionRequest } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { checkedListOf } from './checked-list.js';
import { INVESTIGATION, OTHER, PERSON, RUN, SOURCE, call, finishedRun, key, step } from './checked-list-test-support.js';
import type { RunRow } from './model.js';
import { CHECKED_LIST_SAVE_ACTION, CHECKED_LIST_SAVE_REFUSED_ACTION } from './saved-list.js';
import { LIST_ID, SAVED_AT, saveRig } from './save-route-test-support.js';

describe('saving a run\'s checked list', () => {
  it('BodyCarriesOnlyTheRunId: refuses a body with anything but the run\'s identifier, so the client never supplies the content', () => {
    expect(saveCheckedListRequestSchema.safeParse({ runId: RUN }).success).toBe(true);
    for (const extra of [{ document: {} }, { list: [] }, { items: [] }, { figures: [] }, { references: [key('a')] }, { unknown: 1 }]) expect(saveCheckedListRequestSchema.safeParse({ runId: RUN, ...extra }).success, Object.keys(extra)[0]).toBe(false);
    expect(saveCheckedListRequestSchema.safeParse({}).success).toBe(false);
    const { route } = saveRig();
    expect(route.requestSchema).toBe(saveCheckedListRequestSchema);
  });

  it('AuditFailureStoresNothing: a durable writer that fails or is absent stores no list and answers AUDIT_UNAVAILABLE', async () => {
    for (const durable of ['fails', 'none'] as const) {
      const { refusal, rows, log } = saveRig({ durable });
      const refused = await refusal();
      expect(refused.code).toBe('AUDIT_UNAVAILABLE');
      expect(refused.reason).toBeUndefined();
      expect(rows.size).toBe(0);
      expect(log).toContain('rollback');
      expect(log).not.toContain('commit');
    }
  });

  it('OneTransactionRowAndEvent: the event is written with the store\'s own transaction, after the row', async () => {
    const { save, writer, transactionAudit, log, rows } = saveRig();
    await save();
    expect(writer.events).toHaveLength(1);
    expect(writer.events[0]?.transaction).toBe(transactionAudit);
    expect(log.indexOf('replace')).toBeLessThan(log.indexOf('audit'));
    expect(log.indexOf('audit')).toBeLessThan(log.indexOf('commit'));
    expect(rows.size).toBe(1);
  });

  it('SavesFinishedFoundNothingAndPartialRuns: answers 201 with the list\'s identifier, its time and the run\'s short identifier only', async () => {
    const limited = finishedRun({ state: 'limit-reached', cause: 'reads', usage: { ...finishedRun().usage, completedCalls: 2 } });
    const nothing = finishedRun({ state: 'found-nothing', summary: [step('read-selection', 'done')], entries: [call('step-1', 'read-selection')] });
    for (const row of [finishedRun(), nothing, limited]) {
      const { route, save, rows } = saveRig({ row });
      expect(route.successStatus).toBe(201);
      const answer = await save();
      expect(answer).toEqual({ listId: LIST_ID, savedAt: SAVED_AT.toISOString(), runShortId: RUN.slice(0, 8) });
      expect(rows.get(PERSON)?.document.runState, row.state).toBe(row.state);
    }
  });

  it('BuiltAtTheClickOrStale: stores what the builder gives at the click, and refuses a list whose policy or mask changed, or one of whose references the person may no longer read', async () => {
    const { save, rows, row } = saveRig();
    await save();
    const document = rows.get(PERSON)?.document;
    expect(document?.items.map((item) => item.check)).toEqual(checkedListOf(row, []).items);
    for (const scope of [{ policyVersion: 'p2' }, { mask: true }]) {
      const changed = saveRig({ scope });
      const refused = await changed.refusal();
      expect([refused.code, refused.reason]).toEqual(['CONFLICT', 'record-no-longer-valid']);
      expect(changed.rows.size).toBe(0);
      expect(changed.log).not.toContain('begin');
    }
    const unreadable = saveRig({ hidden: new Set([key('step-2')]) });
    const refused = await unreadable.refusal();
    expect([refused.code, refused.reason]).toEqual(['CONFLICT', 'record-no-longer-valid']);
    expect(unreadable.rows.size).toBe(0);
    expect(unreadable.log).not.toContain('begin');
  });

  it('AuditEventShapeNoValue: the saved event names the identifiers, the versions and the counts by state, and no reference or label', async () => {
    const { save, writer } = saveRig();
    await save();
    const event = writer.events[0]?.event;
    expect(event).toMatchObject({ action: CHECKED_LIST_SAVE_ACTION, result: 'success', actorId: PERSON, sourceId: SOURCE, investigationId: INVESTIGATION, traceId: 'trace-1' });
    expect(event?.detail).toEqual({ savedList: { phase: 'saved', listId: LIST_ID, runId: RUN, versions: { policy: 'p1', mask: false, mapping: createHmac('sha256', 'a-test-key').update(JSON.stringify(['audit-mapping-version', 1, 'm1'])).digest('hex'), plan: 'plan.1' }, checks: { completed: 3, partial: 1, failed: 1, 'not-run': 2 } } });
    expect(auditDetailSchema.safeParse(event?.detail).success).toBe(true);
    const text = JSON.stringify(event);
    for (const stepId of ['step-1', 'step-2', 'step-3']) expect(text).not.toContain(key(stepId));
    expect(text).not.toContain('identity-1');
  });

  it('ReauthorizationUsesTheSharedHelper: the record\'s references are read through the gate once each, under the run\'s mask', async () => {
    const { save, reads, row } = saveRig();
    await save();
    const distinct = new Set(row.entries.flatMap((entry) => entry.references));
    expect(reads.keys).toBe(distinct.size);
  });

  it('OrderAndNoReadUnderLock: the record and its references are read before the transaction, and no gate read runs while the investigation is held', async () => {
    const { save, log, reads } = saveRig();
    await save();
    expect(log.indexOf('investigation-readable')).toBeLessThan(log.indexOf('gate-read'));
    expect(log.lastIndexOf('gate-read')).toBeLessThan(log.indexOf('begin'));
    expect(log.indexOf('begin')).toBeLessThan(log.indexOf('hold'));
    expect(reads.underLock).toBe(0);
  });

  it('StoredRowHoldsTheSpecifiedFieldsAndBindings: the document carries the run\'s bindings at the click, each check and its references, and nothing else', async () => {
    const { save, rows, row } = saveRig();
    await save();
    const stored = rows.get(PERSON);
    expect(stored?.investigationId).toBe(INVESTIGATION);
    const document = savedCheckedListDocumentSchema.parse(stored?.document);
    expect(document).toMatchObject({ listId: LIST_ID, savedBy: PERSON, savedAt: SAVED_AT.toISOString(), runId: RUN, runShortId: RUN.slice(0, 8), sourceId: SOURCE, runState: 'finished' });
    expect(document.bindings).toEqual({ policyVersion: row.policyVersion, mask: row.mask, mappingVersion: row.mappingVersion, planVersion: row.planVersion, sourceIdentity: 'identity-1' , patternListVersion: row.patternListVersion });
    expect(new Set(document.references).size).toBe(document.references.length);
    const widen = document.items.find((item) => item.check.checkId === 'widen');
    expect(widen?.refs.map((index) => document.references[index])).toEqual([key('step-2'), key('step-3')]);
    expect(Object.keys(document).sort()).toEqual(['bindings', 'items', 'listId', 'references', 'runId', 'runShortId', 'runState', 'savedAt', 'savedBy', 'sourceId']);
  });

  it('re-reads the investigation, its source and the run\'s bindings under the lock, and refuses a change made while the references were read', async () => {
    const changes: ((state: ReturnType<typeof saveRig>['state'], row: RunRow) => void)[] = [
      (state) => void (state.held = { status: 'open', sourceIdentity: 'identity-2' }),
      (state, row) => void (state.bindings = { ...row, policyVersion: 'p2' }),
      (state) => void (state.bindings = undefined),
    ];
    for (const change of changes) {
      const rig = saveRig();
      change(rig.state, rig.row);
      const refused = await rig.refusal();
      expect([refused.code, refused.reason]).toEqual(['CONFLICT', 'record-no-longer-valid']);
      expect(rig.rows.size).toBe(0);
      expect(rig.log).toContain('rollback');
    }
    const closed = saveRig();
    closed.state.held = { status: 'closed', sourceIdentity: 'identity-1' };
    const refused = await closed.refusal();
    expect([refused.code, refused.reason]).toEqual(['CONFLICT', 'investigation-read-only']);
    const deleted = saveRig();
    deleted.state.held = undefined;
    expect((await deleted.refusal()).code).toBe('NOT_FOUND');
  });

  it('queues one refused event with its reason, and stores nothing, for a refusal before the transaction', async () => {
    const { refusal, queued, rows } = saveRig({ principalId: OTHER });
    const refused = await refusal();
    expect(refused.code).toBe('NOT_FOUND');
    expect(rows.size).toBe(0);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ action: CHECKED_LIST_SAVE_REFUSED_ACTION, result: 'refused', detail: { savedList: { phase: 'refused', reason: 'not-found' } } });
  });
});

describe('what a save asks of the access the person has now', () => {
  it('is NOT_FOUND with one denied event once the grant of the source is gone, before anything is looked for', async () => {
    const lost = saveRig({ granted: false });
    const refused = await lost.refusal();
    expect([refused.code, refused.reason]).toEqual(['NOT_FOUND', undefined]);
    expect(lost.queued.map((event) => [event.action, event.result, event.sourceId, event.investigationId, event.detail])).toEqual([[CHECKED_LIST_SAVE_REFUSED_ACTION, 'denied', SOURCE, INVESTIGATION, { savedList: { phase: 'refused', reason: 'not-found' } }]]);
    expect([lost.log, lost.reads.keys, lost.rows.size]).toEqual([[], 0, 0]);
  });

  it('saves nothing and reads nothing from the replacement of a re-pointed or removed source, with the one event of its refusal', async () => {
    for (const sourceState of ['repointed', 'removed']) {
      const changed = saveRig({ sourceChanged: true, unreadable: Object.assign(new Error('changed'), { code: 'CONFLICT', details: { reason: 'source-changed', sourceState } }) });
      await changed.thrown();
      expect([changed.reads.keys, changed.rows.size, changed.queued.map((event) => event.result)]).toEqual([0, 0, ['denied']]);
    }
  });

  it('saves nothing where the source changes between the check of the investigation and the reads of the references', async () => {
    const changed = saveRig({ sourceChanged: true });
    const refused = await changed.refusal();
    expect([refused.code, refused.reason]).toEqual(['CONFLICT', 'record-no-longer-valid']);
    expect([changed.reads.keys, changed.rows.size]).toEqual([0, 0]);
  });

  it('answers CONFLICT read-access-changed and saves nothing where the access changes between two reads of the keys', async () => {
    const references = Array.from({ length: MAX_READ_REFS + 1 }, (_, at) => key(`many-${at}`));
    const rig = saveRig({ row: finishedRun({ summary: [step('read-selection', 'done')], entries: [call('step-1', 'read-selection', 'ok', { references })] }) });
    const read = rig.request.readElements;
    const changed = new ExtensionRefusal({ code: 'CONFLICT', reason: 'read-access-changed' });
    let chunks = 0;
    Object.assign(rig.request, {
      readElements: async (...args: Parameters<NonNullable<typeof read>>) => {
        chunks += 1;
        if (chunks > 1) throw changed;
        return read?.(...args);
      },
    });
    expect(await rig.thrown()).toBe(changed);
    expect([chunks, rig.rows.size, rig.writer.events.length]).toEqual([2, 0, 0]);
    expect(rig.log).not.toContain('begin');
    expect(rig.route.oneDecision).toBe(true);
  });

  it.each([
    ['the source is unavailable', 'SOURCE_UNAVAILABLE'],
    ['the check runs out of time', 'QUERY_TIMEOUT'],
    ['the read cannot be audited', 'AUDIT_UNAVAILABLE'],
  ])('refuses with that answer and stores nothing where %s', async (_label, code) => {
    const failure = Object.assign(new Error('refused'), { code });
    const rig = saveRig({ restricted: true, checkFailure: failure });
    expect(await rig.thrown()).toBe(failure);
    expect([rig.rows.size, rig.writer.events.length]).toEqual([0, 0]);
    expect(rig.log).not.toContain('begin');
  });

  it('refuses a list with a reference that does not come back to a person from whom a type is hidden', async () => {
    const rig = saveRig({ restricted: true, hidden: new Set([key('step-2')]) });
    const refused = await rig.refusal();
    expect([refused.code, refused.reason]).toEqual(['CONFLICT', 'record-no-longer-valid']);
    expect(rig.rows.size).toBe(0);
    await saveRig({ restricted: true }).save();
  });
});
