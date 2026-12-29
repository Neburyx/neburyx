import { randomUUID } from 'node:crypto';
import { communityDecision, assistantThreadListResponseSchema, assistantThreadResponseSchema, type ElementRef } from '@neburyx/contracts';
import { createEnterpriseExtension, createMemoryAssistantThreadStore } from '@neburyx/ee-ask';
import { describe, expect, it } from 'vitest';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditEvent, Seams } from '../seams/seams.js';
import { plainNode } from '../testing/entity-fixtures.js';
import { startSearchApp, widget } from '../testing/search-app.js';

const UNDER = 'investigator.g1.s0.m0';
const widgetRef = (stableId: string): ElementRef => ({ sourceId: 'demo', entityType: 'widget', stableId });

/** A signed-in person for whom `gadget` is hidden once the case says so, under one version. */
async function started() {
  const held = { hidden: true, down: false, unreadable: false, auditRefused: false, changedAfter: Number.POSITIVE_INFINITY, decisions: 0 };
  const policy: Seams['policy'] = {
    authorizeSource: () => Promise.resolve({ allowed: true }),
    decidePerson: () => Promise.resolve({ ...communityDecision(), sensitiveGrant: false, policyVersion: 'investigator.g1' }),
    decideSource: () => {
      held.decisions += 1;
      const masked = held.decisions > held.changedAfter;
      return Promise.resolve({ ...communityDecision(), sensitiveGrant: false, maskSensitive: masked, restrictedEntityTypes: held.hidden ? ['gadget'] : [], policyVersion: masked ? 'investigator.g1.s0.m1' : UNDER });
    },
  };
  const threads = createMemoryAssistantThreadStore();
  const events: AuditEvent[] = [];
  const audit = {
    record: async (event: AuditEvent) => {
      if (held.auditRefused && event.action === 'graph.read_refs') throw new Error('the audit is down');
      events.push(event);
    },
  };
  const extension = createEnterpriseExtension({ assistantThreadStore: () => threads });
  extension.attachAudit?.(audit);
  extension.attachDurableAudit?.(audit);
  extension.openStores?.({ databaseUrl: 'postgres://app@db.example.test:5432/neburyx', poolSize: 1, connectionTimeoutMs: 100, statementTimeoutMs: 100, queryTimeoutMs: 100, newId: () => randomUUID(), onConnectionError: () => undefined });
  const element = (entityType: string, stableId: string) => (held.unreadable && entityType === 'widget' ? plainNode(['Other'], { widgetId: stableId }, `4:s:${stableId}`) : undefined);
  const rig = await startSearchApp({ rows: [widget(1)], held: ['widget/W-001'], element, policy, declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'gadget']), relationshipTypes: new Set<string>(), ruleDigestOf: () => '0123456789abcdef' }), appOptions: { extension, previewOn: true, seams: { ...communitySeams(), audit, readAudit: audit, policy } } });
  const opened = await rig.app.inject({ method: 'POST', url: '/v1/investigations', payload: JSON.stringify({ sourceId: 'demo', entity: widgetRef('W-001') }), headers: { 'content-type': 'application/json' } });
  expect(opened.statusCode).toBeLessThan(300);
  const investigationId = opened.json<{ investigation: { id: string } }>().investigation.id;
  const person = await rig.store.localPrincipal();
  const append = async (refs: readonly ElementRef[], text: string) => {
    const turn = { id: randomUUID(), investigationId, userId: person.id, at: new Date('2026-12-01T10:00:00Z'), route: 'view' as const, outcome: 'answered' as const, questionHash: 'a'.repeat(64), entities: [], citationRefs: [...refs], steps: 1, question: 'What is here?', maskOn: false, policyVersion: held.hidden ? `${UNDER}.r0123456789abcdef` : UNDER, answer: { blocks: [{ kind: 'sentences' as const, items: [{ form: 'frozen' as const, text, cites: [...refs] }] }], given: [...refs] } };
    expect(await threads.append(turn, await threads.epoch(investigationId, person.id))).toBe('stored');
  };
  const read = () => rig.app.inject({ url: `/v1/assistant/investigations/${investigationId}/thread` });
  const execute = rig.executor.execute.bind(rig.executor);
  rig.executor.execute = (call) => (held.down && call.templateId.startsWith('entity-load') ? Promise.resolve({ status: 'unavailable', reason: 'unreachable' }) : execute(call));
  events.length = 0;
  rig.executor.calls.length = 0;
  held.decisions = 0;
  const reads = () => rig.executor.calls.filter((call) => call.templateId === 'entity-load-many' || call.templateId === 'entity-load').length;
  return { ...rig, held, append, read, reads, events };
}

describe('a stored answer of a person something is hidden from, through the real mount and gate', () => {
  it('is drawn when its elements read again, and not when one no longer does or is of a hidden type', async () => {
    const rig = await started();
    await rig.append([widgetRef('W-001')], 'The widget is listed.');
    await rig.append([widgetRef('W-404')], 'The missing widget is listed.');
    await rig.append([{ sourceId: 'demo', entityType: 'gadget', stableId: 'GDT-001' }], 'The gadget is listed.');
    const answer = await rig.read();
    expect(answer.statusCode).toBe(200);
    const [drawn, gone, hidden] = assistantThreadResponseSchema.parse(answer.json()).turns;
    expect(drawn?.answer).toBeDefined();
    expect([gone?.unchecked, hidden?.unchecked]).toEqual([true, true]);
    expect([gone?.answer, hidden?.answer, gone?.retry, hidden?.retry]).toEqual([undefined, undefined, undefined, undefined]);
    expect(answer.body).not.toMatch(/missing widget|gadget is listed|GDT-001|W-404/);
    expect(rig.events.filter((event) => event.action === 'graph.read_refs' && event.result === 'success')).toHaveLength(1);
    await rig.app.close();
  });

  it('lists a chat by the plain title once a type is hidden from the person, and by the made one before', async () => {
    const rig = await started();
    rig.held.hidden = false;
    await rig.append([widgetRef('W-001')], 'The widget is listed.');
    const titles = async () => {
      const answer = await rig.app.inject({ url: '/v1/assistant/threads' });
      expect(answer.statusCode, answer.body).toBe(200);
      return assistantThreadListResponseSchema.parse(answer.json()).items.map((item) => item.title);
    };
    const made = await titles();
    expect(made).toHaveLength(1);
    expect(made).not.toEqual(['Investigation']);
    rig.held.hidden = true;
    expect(await titles()).toEqual(['Investigation']);
    await rig.app.close();
  });

  it('is read from the source only where a type is hidden', async () => {
    const rig = await started();
    rig.held.hidden = false;
    await rig.append([widgetRef('W-404')], 'The missing widget is listed.');
    const [drawn] = assistantThreadResponseSchema.parse((await rig.read()).json()).turns;
    expect(drawn?.answer).toBeDefined();
    expect(rig.reads()).toBe(0);
    await rig.app.close();
  });

  const turnsOf = (body: unknown) => assistantThreadResponseSchema.parse(body).turns;

  it('offers to try again, on the newest turn, where the source cannot be reached', async () => {
    const rig = await started();
    await rig.append([widgetRef('W-001')], 'The widget is listed.');
    await rig.append([widgetRef('W-001')], 'The widget is still listed.');
    rig.held.down = true;
    const answer = await rig.read();
    expect(answer.statusCode).toBe(200);
    expect(turnsOf(answer.json()).map((turn) => [turn.unchecked, turn.retry, turn.answer])).toEqual([[true, undefined, undefined], [true, true, undefined]]);
    await rig.app.close();
  });

  it('keeps an unchecked turn, with nothing to try again, where a record of the source cannot be read', async () => {
    const rig = await started();
    await rig.append([widgetRef('W-001')], 'The widget is listed.');
    rig.held.unreadable = true;
    const answer = await rig.read();
    expect(answer.statusCode).toBe(200);
    expect(turnsOf(answer.json()).map((turn) => [turn.unchecked, turn.retry])).toEqual([[true, undefined]]);
    await rig.app.close();
  });

  it('is CONFLICT where the access changes while the thread is checked', async () => {
    const rig = await started();
    await rig.append([widgetRef('W-001')], 'The widget is listed.');
    rig.held.changedAfter = 4;
    const answer = await rig.read();
    expect(answer.json()).toMatchObject({ error: { code: 'CONFLICT', details: { reason: 'read-access-changed' } } });
    expect(answer.body).not.toContain('is listed');
    await rig.app.close();
  });

  it('is AUDIT_UNAVAILABLE, with nothing of the thread, where the read of the elements cannot be audited', async () => {
    const rig = await started();
    await rig.append([widgetRef('W-001')], 'The widget is listed.');
    rig.held.auditRefused = true;
    const answer = await rig.read();
    expect(answer.statusCode).toBe(503);
    expect(answer.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    expect(answer.body).not.toContain('is listed');
    await rig.app.close();
  });

  it.each([
    ['re-pointed', { sourceIdentityHash: 'another-database' }],
    ['removed', { sourceId: 'gone' }],
  ])('sends nothing stored of a source since %s, and reads nothing', async (_name, change) => {
    const rig = await started();
    await rig.append([widgetRef('W-001')], 'The widget is listed.');
    Object.assign(rig.store.investigations[0] as object, change);
    const answer = await rig.read();
    expect(answer.statusCode).toBe(200);
    expect(turnsOf(answer.json()).map((turn) => [turn.unchecked, turn.retry, turn.answer])).toEqual([[true, undefined, undefined]]);
    expect(rig.executor.calls).toEqual([]);
    await rig.app.close();
  });
});
