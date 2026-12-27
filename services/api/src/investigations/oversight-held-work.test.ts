import { randomUUID } from 'node:crypto';
import { entityViewKey, openInvestigationResponseSchema, type CaseSummarizer } from '@neburyx/contracts';
import { createScreeningRoute, createScreeningStore, createSummaryRoute } from '@neburyx/ee-ask';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuditSink, Principal } from '../seams/seams.js';
import { el, startExportRig } from '../testing/export-rig.js';

const person = (id: string, role: Principal['role']): Principal => ({ id, displayName: 'Synthetic person', role, grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] });
const OWNER = person('0192f000-0000-7000-8000-0000000000e1', 'investigator');
const ADMINISTRATOR = person('0192f000-0000-7000-8000-0000000000e2', 'administrator');
const UNKNOWN = '0192f000-0000-7000-8000-0000000000ff';

const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

/** The application with summaries offered and one screening held for the owner of one investigation. */
async function held() {
  let asking = OWNER;
  const screenings = createScreeningStore();
  const durable: AuditSink = { record: () => Promise.resolve() };
  const summarize = vi.fn<CaseSummarizer['summarize']>(() => Promise.resolve({ status: 'timeLimit', calls: 1 }));
  const rig = await startExportRig({
    policy: createRolePolicy(),
    principals: { resolve: () => Promise.resolve(asking) },
    caseSummarizer: { maxElements: 10, availability: () => ({ available: true }), summarize },
    extension: { name: 'held-work', routeGroups: [{ routes: [createScreeningRoute({ store: () => screenings, durable: () => durable }), createSummaryRoute()] }] },
  });
  closing.push(rig.stop);
  const opened = await rig.app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', entity: el('widget', 'W-1') } });
  const { investigation } = openInvestigationResponseSchema.parse(opened.json());
  const summary = (id: string) => rig.app.inject({ method: 'POST', url: '/v1/summary', payload: { investigationId: id, sourceId: 'demo', entities: [el('widget', 'W-1')], edges: [], aggregates: [], derived: [] }, headers: { 'idempotency-key': `held-work-${randomUUID()}` } });
  expect((await summary(investigation.id)).statusCode).toBe(200);
  // a screening is held under the version of the decision it ran under, which the owner's summary was just given
  const policyVersion = summarize.mock.calls[0]?.[0].policyVersion;
  if (policyVersion === undefined) throw new Error('the decision has a version');
  const none = { quality: 'exact' as const, value: 0, scope: 'elements' };
  const screeningId = screenings.put(
    { userId: OWNER.id, investigationId: investigation.id, sourceId: 'demo', mask: true, policyVersion },
    { lists: [], elements: [{ key: entityViewKey(el('widget', 'W-1')), entityType: 'widget', state: 'screened', notCompared: [], matches: [], matchedCount: 0 }], coverage: { screened: none, partlyScreened: none, matched: none, skipped: none, skippedByReason: {}, notReached: none, matches: none, matchCap: 10, matchesNotShown: none, comparisons: { spent: 1, budget: 1000 }, complete: true } },
  );
  const screening = (id: string) => rig.app.inject({ method: 'GET', url: `/v1/investigations/${id}/screenings/${screeningId}?mask=true` });
  return { id: investigation.id, calls: rig.executor.calls, summarize, screening, summary, as: (next: Principal) => void (asking = next) };
}

const answerOf = (response: { readonly statusCode: number; readonly body: string }) => ({ status: response.statusCode, body: response.body.replace(/"traceId":"[^"]*"/, '"traceId":"-"') });

describe('a screening and a case summary of another person’s investigation', () => {
  it('are answered to an Administrator as for an ID that does not exist, with nothing read from the source and no model asked', async () => {
    const rig = await held();
    expect((await rig.screening(rig.id)).statusCode).toBe(200);
    expect(rig.summarize).toHaveBeenCalledTimes(1);

    const reads = rig.calls.length;
    rig.as(ADMINISTRATOR);
    for (const operation of [rig.screening, rig.summary]) {
      const theirs = answerOf(await operation(rig.id));
      expect(theirs.status).toBe(404);
      expect(theirs).toEqual(answerOf(await operation(UNKNOWN)));
    }
    expect(rig.calls.length).toBe(reads);
    expect(rig.summarize).toHaveBeenCalledTimes(1);
  });
});
