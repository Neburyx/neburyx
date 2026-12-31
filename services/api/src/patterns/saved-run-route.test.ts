import { patternListResponseSchema, savedPatternRunResponseSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import type { AuditEvent } from '../seams/seams.js';
import { linkedRow } from '../testing/linked-entities-fixtures.js';
import { oneStepRow } from '../testing/pattern-fixtures.js';
import { parseMapping } from '../mapping/load.js';
import { DERIVED_RULE } from '../testing/derived-fixtures.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { changingPolicy, restrictingPolicy } from '../testing/hidden-types-fixtures.js';
import { maskingPolicy } from '../testing/masking-policy.js';
import { codeOf, DEFINITION, OTHER_IDENTITY, PATTERN_ENTITIES, PATTERN_RELATIONSHIPS, patternApp, SHARED_PRESET, type PatternApp } from '../testing/saved-pattern-rig.js';

const KEY = 'a-key-of-sixteen-characters';
const ANCHOR = { entityType: 'maker', stableId: 'W-1' };

const answerRows = (call: ExecuteCall): Promise<ExecuteOutcome> =>
  Promise.resolve({
    status: 'rows',
    rows:
      call.templateId === 'pattern'
        ? [oneStepRow('W-1', 'W-2')]
        : call.templateId === 'linked-entities'
          ? [linkedRow({ anchor: 'W-1', match: 'W-2' })]
          : call.templateId === 'pattern-count'
            ? [{ matches: 1, bounded: false, stopListed: false, supernodes: 0 }]
            : call.templateId === 'linked-entities-count'
              ? [{ matches: 1, frontierBounded: false, supernodeSkipped: false }]
              : [],
  });

const started = (options: Parameters<typeof patternApp>[0] = {}) => patternApp({ answer: answerRows, ...options });
const post = (context: PatternApp, id: string, body: unknown, key: string | null = KEY, url?: string) =>
  context.app.inject({ method: 'POST', url: url ?? `/v1/patterns/${id}/run`, payload: body as object, headers: key === null ? {} : { 'idempotency-key': key } });
const reads = (context: PatternApp) => context.executor.calls.filter((call) => call.templateId === 'pattern' || call.templateId === 'linked-entities');

async function saved(context: PatternApp, body: Record<string, unknown> = { kind: 'definition', definition: DEFINITION }): Promise<string> {
  const response = await context.app.inject({ method: 'POST', url: '/v1/patterns', payload: { sourceId: 'demo', name: 'A pattern', ...body }, headers: { 'content-type': 'application/json' } });
  expect(response.statusCode).toBe(201);
  return (response.json() as { id: string }).id;
}
const lastRun = async (context: PatternApp, id: string) => (await context.store.readPattern(id, (await context.store.localPrincipal()).id))?.lastRunAt;

describe('what a saved run says of its source to a signed-in person', () => {
  it.each([['a definition', { kind: 'definition', definition: DEFINITION }], ['a saved preset run', { kind: 'preset-run', presetId: 'linked-makers', params: { maxHops: 1 } }]])('is both texts and that it may be kept, on the answer of %s', async (_, body) => {
    const context = await started({ grantsVersion: () => 1 });
    const response = await post(context, await saved(context, body), { anchor: ANCHOR });
    const tag = expect.stringMatching(/^[A-Za-z0-9_-]{43}$/);
    expect([response.statusCode, response.json()]).toMatchObject([200, { allowanceTag: tag, sourceTag: tag, reusable: true }]);
    await context.app.close();
  });
});

describe('a saved run whose access changes between the checks made before it reads', () => {
  const definition = { kind: 'definition', definition: DEFINITION };
  const preset = { kind: 'preset-run', presetId: 'linked-makers', params: { maxHops: 1 } };
  const changed = async (body: Record<string, unknown>, after: Parameters<typeof changingPolicy>[0]) => {
    // the route asks once for what its idempotency key is bound to, then the saved run asks; the change comes before the run's own check
    const { policy, arm } = changingPolicy(after, 2);
    const declaredTypesOf = () => ({ entityTypes: new Set(PATTERN_ENTITIES.map((row) => row.type)), relationshipTypes: new Set(PATTERN_RELATIONSHIPS.map((row) => row.type)) });
    const context = await started({ policy, declaredTypesOf });
    const id = await saved(context, body);
    arm();
    return { context, response: await post(context, id, { anchor: ANCHOR }), id };
  };

  it.each([
    ['a definition', definition, { relationshipTypes: ['LINKS'] }],
    ['a saved preset run', preset, { entityTypes: ['maker'] }],
    ['a definition a change of another type would leave as it is', definition, { entityTypes: ['tool'] }],
  ])('answers %s as a conflict to try again, reading nothing, never as not valid or not there', async (_, body, after) => {
    const { context, response, id } = await changed(body, after);
    expect([response.statusCode, response.json()]).toMatchObject([409, { error: { code: 'CONFLICT', retryable: true, details: { reason: 'read-access-changed' } } }]);
    expect(context.executor.calls).toEqual([]);
    expect(await lastRun(context, id)).toBeNull();
    // the retry answers under the new access
    expect(codeOf(await post(context, id, { anchor: ANCHOR }, 'the-retry-of-that-run'))).not.toBe('CONFLICT');
    await context.app.close();
  });

  it.each([['a definition', definition], ['a saved preset run', preset]])('answers %s as not there, with one denied event, when access to the source ends between them', async (_, body) => {
    const { context, response } = await changed(body, 'ended');
    expect([response.statusCode, codeOf(response)]).toEqual([404, 'NOT_FOUND']);
    expect(context.audit.events.filter((event) => event.result === 'denied')).toHaveLength(1);
    expect(context.executor.calls).toEqual([]);
    await context.app.close();
  });
});

describe('POST /v1/patterns/{id}/run', () => {
  it('runs a saved definition and answers what the run route answers, with the path of each match, and records the time of the run', async () => {
    const context = await started();
    const id = await saved(context);
    expect(await lastRun(context, id)).toBeNull();
    const response = await post(context, id, { anchor: ANCHOR });
    expect(response.statusCode).toBe(200);
    const body = savedPatternRunResponseSchema.parse(response.json());
    if (body.status !== 'ok' || !('matches' in body)) throw new Error('not a pattern answer');
    expect(body.matches.map((entry) => entry.match.stableId)).toEqual(['W-2']);
    expect(await lastRun(context, id)).not.toBeNull();
    const direct = await context.app.inject({ method: 'POST', url: '/v1/patterns/run', payload: { sourceId: 'demo', definition: DEFINITION, anchor: ANCHOR }, headers: { 'idempotency-key': 'a-direct-key-of-sixteen' } });
    expect(direct.json()).toEqual(response.json());
    await context.app.close();
  });

  it('runs a saved run of a preset and answers what the template route answers', async () => {
    const context = await started();
    const id = await saved(context, { kind: 'preset-run', presetId: 'linked-makers', params: { maxHops: 1 } });
    const response = await post(context, id, { anchor: ANCHOR });
    expect(response.statusCode).toBe(200);
    const direct = await context.app.inject({ method: 'POST', url: '/v1/templates/linked-makers/run', payload: { sourceId: 'demo', params: { ref: ANCHOR, maxHops: 1 } }, headers: { 'idempotency-key': 'a-template-key-of-sixteen' } });
    expect(response.json()).toEqual(direct.json());
    await context.app.close();
  });

  it('runs from the entity the pattern holds when the request gives none', async () => {
    const context = await started();
    const id = await saved(context, { kind: 'definition', definition: DEFINITION, anchor: { entityType: 'maker', stableId: 'H-5' } });
    expect((await post(context, id, {})).statusCode).toBe(200);
    expect(reads(context)[0]?.parameters['stableId']).toBe('H-5');
    await context.app.close();
  });

  it.each([
    ['an unknown key', { anchor: ANCHOR, extra: 1 }],
    ['a source', { sourceId: 'demo' }],
    ['a definition', { definition: DEFINITION }],
    ['a limit below one', { limit: 0 }],
    ['no entity at all for a pattern that holds none', {}],
    ['an entity of another type than the pattern starts at', { anchor: { entityType: 'tool', stableId: 'T-1' } }],
  ])('refuses %s with INVALID_REQUEST and reads nothing', async (_name, body) => {
    const context = await started();
    const id = await saved(context);
    const response = await post(context, id, body);
    expect({ status: response.statusCode, code: codeOf(response) }).toEqual({ status: 400, code: 'INVALID_REQUEST' });
    expect(reads(context)).toHaveLength(0);
    await context.app.close();
  });

  it.each([['no key', null], ['a key that is too short', 'short'], ['a key with a character that is not allowed', 'a key with spaces in it!']])('is refused with INVALID_REQUEST for %s', async (_name, key) => {
    const context = await started();
    const id = await saved(context);
    expect(codeOf(await post(context, id, { anchor: ANCHOR }, key))).toBe('INVALID_REQUEST');
    expect(codeOf(await post(context, id, { anchor: ANCHOR }, KEY, `/v1/patterns/${id}/run?x=1`))).toBe('INVALID_REQUEST');
    expect(reads(context)).toHaveLength(0);
    await context.app.close();
  });

  it('answers NOT_FOUND for an id that is not a uuid, an unknown or deleted pattern, a mapping preset’s id and another person’s private pattern', async () => {
    const context = await started();
    const id = await saved(context);
    const other = await started({ sharing: context.store, identity: OTHER_IDENTITY });
    for (const [where, target] of [[context, 'nothing'], [context, '0192f000-0000-7000-8000-0000000000ff'], [context, 'linked-makers'], [other, id]] as const) {
      const response = await post(where, target, { anchor: ANCHOR });
      expect({ status: response.statusCode, code: codeOf(response) }).toEqual({ status: 404, code: 'NOT_FOUND' });
    }
    const principal = (await context.store.localPrincipal());
    await context.store.deletePattern({ id, ownerId: principal.id, expectedVersion: 1, retentionDays: async () => 30 }, { principal, traceId: 't', audit: context.audit.sink });
    expect(codeOf(await post(context, id, { anchor: ANCHOR }, 'another-key-of-sixteen-chars'))).toBe('NOT_FOUND');
    expect(reads(context)).toHaveLength(0);
    await context.app.close();
    await other.app.close();
  });

  it('runs a shared pattern for another person and records no run for it', async () => {
    const context = await started();
    const id = await saved(context);
    const principal = (await context.store.localPrincipal());
    const held = await context.store.readPattern(id, principal.id);
    if (held === undefined) throw new Error('no row');
    (context.store as unknown as { patternRows: unknown[] }).patternRows.splice(0, 1, { ...held, visibility: 'shared' });
    const other = await started({ sharing: context.store, identity: OTHER_IDENTITY });
    const response = await post(other, id, { anchor: ANCHOR });
    expect(response.statusCode).toBe(200);
    expect(await lastRun(context, id)).toBeNull();
    await context.app.close();
    await other.app.close();
  });
});

describe('a saved run after the mapping changed', () => {
  const lost = parseMapping(fileOf(baseSource({ id: 'demo', entities: PATTERN_ENTITIES, relationships: PATTERN_RELATIONSHIPS.filter((row) => row.type !== 'LINKS'), derived: [DERIVED_RULE], patterns: [SHARED_PRESET] })), 'neburyx.yaml');

  it('answers that the pattern is unavailable, with the reason, reads nothing from the source and records no run', async () => {
    const before = await started();
    const id = await saved(before);
    const after = await started({ sharing: before.store, mapping: lost });
    const response = await post(after, id, { anchor: ANCHOR });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'unavailable', reasons: [{ code: 'unknown-relationship-type', path: ['steps', 0, 'relationshipTypes', 0] }] });
    expect(after.executor.calls.filter((call) => call.templateId !== 'schema-indexes')).toEqual([]);
    expect(await lastRun(before, id)).toBeNull();
    await before.app.close();
    await after.app.close();
  });
});

/** Typed by the author into the condition, and distinctive enough that no id or name can hold it. */
const DEGREE_VALUE = 'degree-value-canary';

describe('a saved run by a person a type is hidden from, with a condition on a precomputed degree', () => {
  const degreed = PATTERN_ENTITIES.map((entity) => (entity.type === 'maker' ? { ...entity, degree: [{ type: 'LINKS', direction: 'out', property: 'tier' }] } : entity));
  const mapping = parseMapping(fileOf(baseSource({ id: 'demo', entities: degreed, relationships: PATTERN_RELATIONSHIPS, derived: [DERIVED_RULE], patterns: [SHARED_PRESET] })), 'neburyx.yaml');
  const declaredTypesOf = () => ({ entityTypes: new Set(['maker', 'tool', 'shop', 'handle']), relationshipTypes: new Set(PATTERN_RELATIONSHIPS.map((row) => row.type)) });
  const definition = { ...DEFINITION, steps: [{ ...DEFINITION.steps[0], conditions: [{ on: 'neighbor', property: 'tier', op: 'eq', value: { kind: 'text', value: DEGREE_VALUE } }] }] };

  it('answers unavailable for an unknown property, reads nothing and leaves the stored pattern as it is', async () => {
    const before = await started({ mapping });
    const id = await saved(before, { kind: 'definition', definition });
    const owner = (await before.store.localPrincipal()).id;
    const stored = await before.store.readPattern(id, owner);
    const after = await started({ sharing: before.store, mapping, declaredTypesOf, policy: restrictingPolicy({ [owner]: { entityTypes: ['handle'] } }) });
    const response = await post(after, id, { anchor: ANCHOR });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({ status: 'unavailable', reasons: [{ code: 'unknown-property', path: ['steps', 0, 'conditions', 0, 'property'] }] });
    expect(after.executor.calls).toEqual([]);
    expect(await before.store.readPattern(id, owner)).toEqual(stored);
    const direct = await after.app.inject({ method: 'POST', url: '/v1/patterns/run', headers: { 'idempotency-key': 'a-direct-run-over-a-degree' }, payload: { sourceId: 'demo', definition, anchor: ANCHOR } });
    expect([direct.statusCode, codeOf(direct)]).toEqual([400, 'INVALID_REQUEST']);
    expect(after.executor.calls).toEqual([]);
    expect((await post(before, id, { anchor: ANCHOR }, 'another-key-of-the-free-run')).json()).toMatchObject({ status: 'ok' });
    await before.app.close();
    await after.app.close();
  });

  it('replays to that person that the pattern is unavailable, which names nothing to read again', async () => {
    const before = await started({ mapping });
    const id = await saved(before, { kind: 'definition', definition });
    const owner = (await before.store.localPrincipal()).id;
    const after = await started({ sharing: before.store, mapping, declaredTypesOf, policy: restrictingPolicy({ [owner]: { entityTypes: ['handle'] } }) });
    const first = await post(after, id, { anchor: ANCHOR });
    const repeat = await post(after, id, { anchor: ANCHOR });
    expect(repeat.statusCode, repeat.body).toBe(200);
    expect(repeat.headers['idempotent-replay']).toBe('true');
    expect(repeat.json()).toEqual(first.json());
    expect(after.executor.calls).toEqual([]);
    await before.app.close();
    await after.app.close();
  });

  it('keeps the pattern’s property and value from that person: their own is listed withheld, and another’s shared one is not listed, renamed or copied', async () => {
    const whole = await started({ mapping });
    const own = await saved(whole, { kind: 'definition', name: 'Their own', definition });
    const author = await started({ sharing: whole.store, mapping, identity: OTHER_IDENTITY });
    const theirs = await saved(author, { kind: 'definition', name: 'Shared', definition });
    const shared = await author.app.inject({ method: 'PUT', url: `/v1/patterns/${theirs}`, payload: { expectedVersion: 1, visibility: 'shared' } });
    expect(shared.statusCode, shared.body).toBe(200);
    const owner = (await whole.store.localPrincipal()).id;
    const reads: AuditEvent[] = [];
    const narrowed = await started({ sharing: whole.store, mapping, declaredTypesOf, policy: restrictingPolicy({ [owner]: { entityTypes: ['handle'] } }), readAudit: { record: (event) => Promise.resolve(void reads.push(event)) } });
    const ask = (method: 'GET' | 'PUT' | 'POST', url: string, payload?: object) => narrowed.app.inject({ method, url, ...(payload === undefined ? {} : { payload }) });

    const listed = await ask('GET', '/v1/patterns?sourceId=demo&limit=1');
    expect(patternListResponseSchema.parse(listed.json())).toMatchObject({ items: [{ id: own, kind: 'withheld' }], nextCursor: null });
    expect(reads.map((event) => event.detail)).toEqual([{ delivered: { items: 1 } }]);
    const answers = [
      await ask('PUT', `/v1/patterns/${own}`, { expectedVersion: 1, name: 'Renamed' }),
      await ask('POST', `/v1/patterns/${own}/copy`),
      await ask('POST', `/v1/patterns/${theirs}/copy`),
      await ask('PUT', `/v1/patterns/${theirs}`, { expectedVersion: 2, name: 'Mine now' }),
    ];
    expect(answers.map(codeOf)).toEqual(['NOT_FOUND', 'NOT_FOUND', 'NOT_FOUND', 'NOT_FOUND']);
    for (const response of [listed, ...answers]) {
      expect(response.body).not.toContain('"tier"');
      expect(response.body).not.toContain(DEGREE_VALUE);
    }
    // the value is there to be found: the author is answered it
    const [answered] = patternListResponseSchema.parse((await author.app.inject({ url: '/v1/patterns?sourceId=demo' })).json()).items;
    expect(answered).toMatchObject({ id: theirs, definition: { steps: [{ conditions: [{ property: 'tier', value: { value: DEGREE_VALUE } }] }] } });
    await Promise.all([whole, author, narrowed].map((context) => context.app.close()));
  });
});

describe('the heavy-operation stop of a pattern run by a person a type is hidden from', () => {
  const declaredTypesOf = () => ({ entityTypes: new Set(['maker', 'tool', 'shop', 'handle']), relationshipTypes: new Set(PATTERN_RELATIONSHIPS.map((row) => row.type)) });

  async function probed(matches: number) {
    const answer = (call: ExecuteCall): Promise<ExecuteOutcome> => (call.templateId === 'pattern-count' ? Promise.resolve({ status: 'rows', rows: [{ matches, bounded: false, stopListed: false, supernodes: 0 }] }) : answerRows(call));
    const free = await started({ answer });
    const id = await saved(free, { kind: 'definition', definition: DEFINITION });
    const owner = (await free.store.localPrincipal()).id;
    const restricted = await started({ answer, sharing: free.store, declaredTypesOf, policy: restrictingPolicy({ [owner]: { entityTypes: ['handle'] } }) });
    const response = await post(restricted, id, { anchor: ANCHOR });
    const statements = restricted.executor.calls.filter((call) => call.templateId.startsWith('pattern'));
    await Promise.all([free.app.close(), restricted.app.close()]);
    // the estimate and the run are written from the restricted view, not only refused by the service before them
    for (const { cypher } of statements) expect(cypher).toContain(':`Handle`');
    return { answer: savedPatternRunResponseSchema.parse(response.json()), reads: statements.map((call) => call.templateId) };
  }

  it('runs at the threshold of permitted matches and stops at one more', async () => {
    const at = await probed(500);
    expect([at.answer.status, at.reads]).toEqual(['ok', ['pattern-count', 'pattern']]);
    const over = await probed(501);
    expect(over.answer).toMatchObject({ status: 'heavy', estimate: { value: 500, quality: 'lowerBound' } });
    expect(over.reads).toEqual(['pattern-count']);
  });
});

describe('an idempotent saved run', () => {
  it('answers the first answer again for the same key and body, with the replay header, reads once and records one run', async () => {
    const context = await started();
    const id = await saved(context);
    const first = await post(context, id, { anchor: ANCHOR });
    const recorded = await lastRun(context, id);
    const second = await post(context, id, { anchor: ANCHOR });
    expect(first.headers['idempotent-replay']).toBeUndefined();
    expect(second.headers['idempotent-replay']).toBe('true');
    expect(second.json()).toEqual(first.json());
    expect(reads(context)).toHaveLength(1);
    expect(await lastRun(context, id)).toBe(recorded);
    await context.app.close();
  });

  it('answers CONFLICT for the same key with another body', async () => {
    const context = await started();
    const id = await saved(context);
    await post(context, id, { anchor: ANCHOR });
    expect(codeOf(await post(context, id, { anchor: ANCHOR, limit: 5 }))).toBe('CONFLICT');
    await context.app.close();
  });

  it('stores a refusal and answers it again with the replay header', async () => {
    const context = await started();
    const id = await saved(context);
    const first = await post(context, id, {});
    const second = await post(context, id, {});
    expect(first.statusCode).toBe(400);
    expect(second.headers['idempotent-replay']).toBe('true');
    expect(second.json()).toEqual(first.json());
    await context.app.close();
  });

  it('does not keep a first call that ended in a server error, so a retry runs again', async () => {
    let calls = 0;
    const context = await started({ answer: (call) => (call.templateId === 'pattern-count' && ++calls === 1 ? Promise.resolve({ status: 'unavailable', reason: 'unreachable' }) : answerRows(call)) });
    const id = await saved(context);
    expect((await post(context, id, { anchor: ANCHOR })).statusCode).toBeGreaterThanOrEqual(500);
    expect((await post(context, id, { anchor: ANCHOR })).statusCode).toBe(200);
    await context.app.close();
  });

  it('answers NOT_FOUND for a replay after the pattern was made private again, NOT_FOUND after its source left the mapping, and CONFLICT after the policy changed', async () => {
    const context = await started();
    const id = await saved(context);
    const principal = (await context.store.localPrincipal());
    const held = await context.store.readPattern(id, principal.id);
    if (held === undefined) throw new Error('no row');
    const rows = (context.store as unknown as { patternRows: unknown[] }).patternRows;
    rows.splice(0, 1, { ...held, visibility: 'shared' });
    const other = await started({ sharing: context.store, identity: OTHER_IDENTITY });
    expect((await post(other, id, { anchor: ANCHOR })).statusCode).toBe(200);
    rows.splice(0, 1, { ...held, visibility: 'private' });
    const replay = await post(other, id, { anchor: ANCHOR });
    expect({ status: replay.statusCode, code: codeOf(replay) }).toEqual({ status: 404, code: 'NOT_FOUND' });
    await context.app.close();
    await other.app.close();
    const gone = await started();
    const goneId = await saved(gone);
    expect((await post(gone, goneId, { anchor: ANCHOR })).statusCode).toBe(200);
    const elsewhere = parseMapping(fileOf(baseSource({ id: 'elsewhere', entities: PATTERN_ENTITIES, relationships: PATTERN_RELATIONSHIPS, derived: [DERIVED_RULE], patterns: [SHARED_PRESET] })), 'neburyx.yaml');
    const after = await started({ sharing: gone.store, mapping: elsewhere });
    const denied = await post(after, goneId, { anchor: ANCHOR });
    expect({ status: denied.statusCode, code: codeOf(denied) }).toEqual({ status: 404, code: 'NOT_FOUND' });
    await gone.app.close();
    await after.app.close();
    let version = 1;
    const changed = await started({ grantsVersion: () => version });
    const changedId = await saved(changed);
    expect((await post(changed, changedId, { anchor: ANCHOR })).statusCode).toBe(200);
    version = 2;
    expect(codeOf(await post(changed, changedId, { anchor: ANCHOR }))).toBe('CONFLICT');
    await changed.app.close();
  });
});

describe('a repeated run after its source was re-pointed', () => {
  const repointed = parseMapping(fileOf(baseSource({ id: 'demo', database: 'elsewhere', entities: PATTERN_ENTITIES, relationships: PATTERN_RELATIONSHIPS, derived: [DERIVED_RULE], patterns: [SHARED_PRESET] })), 'neburyx.yaml');

  it('is CONFLICT for a saved run and for a run of a definition, and neither is answered from the other database\'s stored run', async () => {
    const before = await started();
    const id = await saved(before);
    const direct = { sourceId: 'demo', definition: DEFINITION, anchor: ANCHOR };
    const run = (context: PatternApp) => context.app.inject({ method: 'POST', url: '/v1/patterns/run', headers: { 'idempotency-key': 'a-direct-run-before-the-re-point' }, payload: direct });
    expect((await post(before, id, { anchor: ANCHOR })).statusCode).toBe(200);
    expect((await run(before)).statusCode).toBe(200);
    const after = await started({ sharing: before.store, mapping: repointed });
    for (const response of [await post(after, id, { anchor: ANCHOR }), await run(after)]) {
      expect([response.statusCode, codeOf(response)], response.body).toEqual([409, 'CONFLICT']);
      expect(response.headers['idempotent-replay']).toBeUndefined();
    }
    await before.app.close();
    await after.app.close();
  });
});

describe('a repeated saved run by a person a type is hidden from', () => {
  it('is CONFLICT where the stored answer states a count, and reads no second run', async () => {
    const free = await started();
    const owner = (await free.store.localPrincipal()).id;
    const declaredTypesOf = () => ({ entityTypes: new Set(PATTERN_ENTITIES.map((row) => row.type)), relationshipTypes: new Set(PATTERN_RELATIONSHIPS.map((row) => row.type)) });
    const context = await started({ sharing: free.store, declaredTypesOf, policy: restrictingPolicy({ [owner]: { entityTypes: ['shop'] } }) });
    const id = await saved(context);
    const first = await post(context, id, { anchor: ANCHOR });
    expect(first.json(), first.body).toMatchObject({ status: 'ok', count: { value: expect.any(Number) } });
    const repeat = await post(context, id, { anchor: ANCHOR });
    expect([repeat.statusCode, codeOf(repeat)], repeat.body).toEqual([409, 'CONFLICT']);
    expect(reads(context)).toHaveLength(1);
    await free.app.close();
    await context.app.close();
  });
});

describe('a saved run replayed once the masking policy holds for the person', () => {
  it('never hands back the answer stored without it, and reads nothing for the refusal', async () => {
    const floor = { on: false };
    const context = await started({ policy: maskingPolicy(() => floor.on) });
    const id = await saved(context);
    const asked = { anchor: ANCHOR, mask: true };
    expect((await post(context, id, asked)).statusCode).toBe(200);
    expect((await post(context, id, asked)).headers['idempotent-replay']).toBe('true');
    floor.on = true;
    const again = await post(context, id, asked);
    expect({ status: again.statusCode, code: codeOf(again), replayed: again.headers['idempotent-replay'] }).toEqual({ status: 409, code: 'CONFLICT', replayed: undefined });
    expect(reads(context)).toHaveLength(1);
    await context.app.close();
  });
});
