import { REVEAL_MARKER_HEADER } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { parseMapping } from '../mapping/load.js';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditEvent, PolicyProvider } from '../seams/seams.js';
import { LINKED_PRESET } from '../testing/linked-entities-fixtures.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { grantedOn, maskingPolicy, revealingPolicy } from '../testing/masking-policy.js';
import { codeOf, jsonHeaders, PATTERN_ENTITIES, PATTERN_RELATIONSHIPS, patternApp, SHARED_PRESET } from '../testing/saved-pattern-rig.js';
import { memoryStoreWith } from '../testing/app-store.js';

const TYPED = ['typed-one', 'typed-two', 'typed-three', 'typed-four', 'typed-five'];
const text = (value: string | undefined) => ({ kind: 'text' as const, value: value ?? '' });
const condition = { on: 'neighbor' as const, property: 'tier' };
const DEFINITION = {
  anchorType: 'maker',
  steps: [{ relationshipTypes: ['LINKS'], direction: 'out', arrivesAt: 'maker', conditions: [{ ...condition, op: 'eq', value: text(TYPED[0]) }, { ...condition, op: 'in', values: [text(TYPED[1]), text(TYPED[2])] }, { ...condition, op: 'between', from: text(TYPED[3]), to: text(TYPED[4]) }] }],
};

/** The mapping after `tier` was marked as personal data, which it was not when the pattern was saved. */
const MARKED = parseMapping(
  fileOf(baseSource({ id: 'demo', entities: PATTERN_ENTITIES.map((entity) => (entity.type === 'maker' ? { ...entity, pii: [...(entity.pii ?? []), { property: 'tier', class: 'text' }] } : entity)), relationships: PATTERN_RELATIONSHIPS, patterns: [LINKED_PRESET, SHARED_PRESET] })),
  'neburyx.yaml',
);

/** A pattern its owner saved while `tier` was not personal, then the application that reads it under the mapping that marks it. */
async function savedBeforeMarked(policy: PolicyProvider) {
  const store = memoryStoreWith({});
  const before = await patternApp({ sharing: store });
  const saved = await before.app.inject({ method: 'POST', url: '/v1/patterns', headers: jsonHeaders, payload: JSON.stringify({ sourceId: 'demo', kind: 'definition', name: 'Tiered', definition: DEFINITION }) });
  expect(saved.statusCode, saved.body).toBe(201);
  const { id } = saved.json<{ id: string }>();
  await before.app.close();
  return { id, ...(await patternApp({ sharing: store, mapping: MARKED, policy })) };
}

const shownOf = (body: string): readonly string[] => TYPED.filter((value) => body.includes(value));

describe('a pattern saved before its condition was marked personal, for a person the policy masks', () => {
  it('is listed for its owner with no value they typed', async () => {
    const { app, id } = await savedBeforeMarked(maskingPolicy());
    const listed = await app.inject({ url: '/v1/patterns?sourceId=demo' });
    expect(listed.statusCode, listed.body).toBe(200);
    expect(listed.json<{ items: { id: string }[] }>().items.map((item) => item.id)).toEqual([id]);
    expect(shownOf(listed.body)).toEqual([]);
    await app.close();
  });

  it('is renamed with no value in the answer', async () => {
    const { app, id } = await savedBeforeMarked(maskingPolicy());
    const renamed = await app.inject({ method: 'PUT', url: `/v1/patterns/${id}`, headers: jsonHeaders, payload: JSON.stringify({ expectedVersion: 1, name: 'Renamed' }) });
    expect(renamed.statusCode, renamed.body).toBe(200);
    expect(shownOf(renamed.body)).toEqual([]);
    await app.close();
  });

  it('is not changed at all when the policy cannot say whether to mask', async () => {
    const { app, id, store } = await savedBeforeMarked({ ...communitySeams().policy, decidePerson: () => Promise.reject(new Error('down')) });
    const before = await store.readPattern(id, LOCAL_PRINCIPAL.id);
    const renamed = await app.inject({ method: 'PUT', url: `/v1/patterns/${id}`, headers: jsonHeaders, payload: JSON.stringify({ expectedVersion: 1, name: 'Renamed' }) });
    expect(renamed.statusCode).toBeGreaterThanOrEqual(500);
    expect(await store.readPattern(id, LOCAL_PRINCIPAL.id)).toEqual(before);
    await app.close();
  });

  it('is not run, reads nothing and names no value', async () => {
    const { app, id, executor } = await savedBeforeMarked(maskingPolicy());
    const run = await app.inject({ method: 'POST', url: `/v1/patterns/${id}/run`, headers: { ...jsonHeaders, 'idempotency-key': 'a-key-of-sixteen-characters' }, payload: JSON.stringify({ anchor: { entityType: 'maker', stableId: 'M-1' }, mask: false }) });
    expect(run.statusCode, run.body).toBe(400);
    expect(codeOf(run)).toBe('INVALID_REQUEST');
    expect(shownOf(run.body)).toEqual([]);
    expect(executor.calls).toEqual([]);
    await app.close();
  });

  it('keeps what was stored, which a person the policy does not mask is still shown', async () => {
    const { app } = await savedBeforeMarked(communitySeams().policy);
    const listed = await app.inject({ url: '/v1/patterns?sourceId=demo' });
    expect(shownOf(listed.body)).toEqual(TYPED);
    await app.close();
  });
});

describe('a pattern saved before its condition was marked personal, for a person who has just revealed on the source', () => {
  it('is listed and changed with no value they typed, and neither is a reveal', async () => {
    const reads: AuditEvent[] = [];
    const store = memoryStoreWith({});
    const before = await patternApp({ sharing: store });
    const saved = await before.app.inject({ method: 'POST', url: '/v1/patterns', headers: jsonHeaders, payload: JSON.stringify({ sourceId: 'demo', kind: 'definition', name: 'Tiered', definition: DEFINITION }) });
    const { id } = saved.json<{ id: string }>();
    await before.app.close();
    const holder = { principal: { ...LOCAL_PRINCIPAL, ...grantedOn(true) }, edition: 'community', identityMode: 'none' } as const;
    const { app } = await patternApp({ sharing: store, mapping: MARKED, policy: revealingPolicy(), identity: holder, readAudit: { record: (event) => Promise.resolve(void reads.push(event)) } });

    const revealed = await app.inject({ method: 'POST', url: '/v1/patterns/validate', headers: jsonHeaders, payload: JSON.stringify({ sourceId: 'demo', definition: DEFINITION, mask: false }) });
    expect(revealed.statusCode, revealed.body).toBe(200);
    expect(reads.map((event) => [event.action, event.result])).toEqual([['sensitive.access', 'success']]);
    reads.length = 0;

    const headers = { ...jsonHeaders, [REVEAL_MARKER_HEADER]: '6f1c3a52-9d2e-4a58-9a57-0f4a1c2b3d4e' };
    const listed = await app.inject({ url: '/v1/patterns?sourceId=demo', headers });
    const renamed = await app.inject({ method: 'PUT', url: `/v1/patterns/${id}`, headers, payload: JSON.stringify({ expectedVersion: 1, name: 'Renamed' }) });
    expect([listed.statusCode, renamed.statusCode], renamed.body).toEqual([200, 200]);
    expect(listed.json<{ items: { id: string }[] }>().items.map((item) => item.id)).toEqual([id]);
    expect([shownOf(listed.body), shownOf(renamed.body), reads]).toEqual([[], [], []]);
    await app.close();
  });
});
