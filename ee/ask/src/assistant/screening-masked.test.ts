import { rmSync } from 'node:fs';
import { entityViewKey, screeningResponseSchema, type ProfileExtension } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import type { PolicyProvider } from '../../../../services/api/src/seams/seams.js';
import { exportWebRoot, startExportRig } from '../../../../services/api/src/testing/export-rig.js';
import { grantedOn, maskingPolicy, revealingPolicy } from '../../../../services/api/src/testing/masking-policy.js';
import type { ScreeningRun } from './screen-list.js';
import { createScreeningRoute } from './screening-route.js';
import { createScreeningStore } from './screening-store.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const PERSON = '0192f000-0000-7000-8000-000000000009';
const RULE = '0123456789abcdef';
const W1 = entityViewKey({ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' });
const count = (value: number) => ({ quality: 'exact' as const, value, scope: 'elements' });

/** A finished screening of one widget by its owner's name, with one match. */
const RUN: ScreeningRun = {
  lists: [{ listId: 'list-one', version: 'v1', provenance: { source: 'An invented list' }, sha256: 'c'.repeat(64), loadedAt: '2026-12-01T00:00:00.000Z', entryCount: { quality: 'exact', value: 1, scope: 'entries in the list' } }],
  elements: [{ key: W1, entityType: 'widget', state: 'screened', notCompared: [], matches: [{ listId: 'list-one', version: 'v1', provenance: { source: 'An invented list' }, entryId: 'e-1', term: { kind: 'name', property: 'ownerName' }, matcher: { id: 'm', version: '1' }, score: 0.9, reasons: [{ code: 'exact-name' }], explanation: 'The names agree.' }], matchedCount: 1 }],
  coverage: { screened: count(1), partlyScreened: count(0), matched: count(1), skipped: count(0), skippedByReason: {}, notReached: count(0), matches: { quality: 'exact', value: 1, scope: 'matches' }, matchCap: 10, matchesNotShown: { quality: 'exact', value: 0, scope: 'matches' }, comparisons: { spent: 1, budget: 100 }, complete: true },
};

/** The real application with the screening route alone, holding one screening made before the request. */
async function readScreening(policy: PolicyProvider, query: string, held: Readonly<Record<string, unknown>> = {}, madeMasked = false, types?: readonly string[]) {
  const store = createScreeningStore();
  const extension: ProfileExtension = { name: 'screening', routeGroups: [{ routes: [createScreeningRoute({ store: () => store, durable: () => ({ record: () => Promise.resolve() }) })] }] };
  const rig = await startExportRig({ extension, policy, principal: () => ({ id: PERSON, ...held }), widgetMapping: { screening: { names: ['ownerName'] } }, ...(types === undefined ? {} : { declaredTypesOf: () => ({ entityTypes: new Set(types), relationshipTypes: new Set<string>(), ruleDigestOf: () => RULE }) }) });
  const investigation = await rig.open();
  const decision = await policy.decideSource?.({ principal: { id: PERSON, role: 'investigator', displayName: 'A person', ...held }, sourceId: 'demo' });
  // as the application writes it for a signed-in person something is hidden from
  const ruled = held['grantsVersion'] !== undefined && types !== undefined ? `.r${RULE}` : '';
  const policyVersion = decision?.allowed === true ? `${decision.policyVersion}${ruled}` : undefined;
  const id = store.put({ userId: PERSON, investigationId: investigation.id, sourceId: 'demo', mask: madeMasked, ...(policyVersion === undefined ? {} : { policyVersion }) }, RUN);
  const response = await rig.app.inject({ url: `/v1/investigations/${investigation.id}/screenings/${id}${query}` });
  await rig.stop();
  if (response.statusCode === 404) return 'not-found';
  expect(response.statusCode, response.body).toBe(200);
  return screeningResponseSchema.parse(response.json()).elements.map((element) => [element.state, element.skipReason, element.matches.length]);
}

describe('a screening read by a person the policy masks', () => {
  it.each(['', '?mask=false', '?mask=true'])('shows no match on a name the person may not see (query "%s")', async (query) => {
    expect(await readScreening(maskingPolicy(), query)).toEqual([['skipped', 'masked', 0]]);
  });

  it('shows the match with the floor off, so this can fail', async () => {
    expect(await readScreening(maskingPolicy(() => false), '?mask=false')).toEqual([['screened', undefined, 1]]);
  });
});

describe('a screening read by a person the policy masks, from whom a type is hidden', () => {
  const hiding = (policy: PolicyProvider): PolicyProvider => ({
    ...policy,
    decideSource: async (request) => {
      const decision = await policy.decideSource?.(request);
      return decision?.allowed === true ? { ...decision, restrictedEntityTypes: ['gadget'] } : { allowed: false, reason: 'no-grant' };
    },
  });

  const TYPES = ['widget', 'gadget'];

  it('shows no match on a name the person may not see', async () => {
    expect(await readScreening(hiding(maskingPolicy()), '', {}, false, TYPES)).toEqual([['skipped', 'masked', 0]]);
  });

  it('shows the match with the floor off, so this can fail', async () => {
    expect(await readScreening(hiding(maskingPolicy(() => false)), '?mask=false', {}, false, TYPES)).toEqual([['screened', undefined, 1]]);
  });

  it('shows a holder of the grant the match only for an explicit request', async () => {
    for (const [query, expected] of [['?mask=false', ['screened', undefined, 1]], ['', ['skipped', 'masked', 0]], ['?mask=true', ['skipped', 'masked', 0]]] as const) {
      expect(await readScreening(hiding(revealingPolicy()), query, grantedOn(true), query !== '?mask=false', TYPES), query).toEqual([expected]);
    }
  });
});

describe('a screening read by a person who may reveal on its source', () => {
  const masked = [['', true], ['?mask=true', true], ['?mask=false', false]] as const;

  it('shows the match only for an explicit request of a holder of the grant', async () => {
    expect(await readScreening(revealingPolicy(), '?mask=false', grantedOn(true))).toEqual([['screened', undefined, 1]]);
    for (const [query, holds] of masked) expect(await readScreening(revealingPolicy(), query, grantedOn(holds), true), query).toEqual([['skipped', 'masked', 0]]);
  });

  it('answers as an expired one a screening made with values, to a request that may not have them', async () => {
    for (const [query, holds] of masked) expect(await readScreening(revealingPolicy(), query, grantedOn(holds)), query).toBe('not-found');
  });
});
