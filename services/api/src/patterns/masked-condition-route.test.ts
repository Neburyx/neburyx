import { patternPreviewResponseSchema, patternRunResponseSchema, patternValidateResponseSchema, savedPatternRunResponseSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { parseMapping } from '../mapping/load.js';
import type { AuditEvent, PolicyProvider } from '../seams/seams.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { LINKED_PRESET } from '../testing/linked-entities-fixtures.js';
import { memoryStoreWith } from '../testing/app-store.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { maskingPolicy, revealingPolicy } from '../testing/masking-policy.js';
import { oneStepRow } from '../testing/pattern-fixtures.js';
import { codeOf, jsonHeaders, OTHER_IDENTITY, PATTERN_ENTITIES, PATTERN_RELATIONSHIPS, patternApp, SHARED_PRESET, type PatternAppOptions } from '../testing/saved-pattern-rig.js';

/** A typed value of a condition on the personal property, which no answer, log or event may hold. */
const CANARY = '+1-555-0142-canary';
const text = (value: string) => ({ kind: 'text' as const, value });
const onPhone = (condition: Record<string, unknown>) => ({ on: 'neighbor', property: 'phoneNum', ...condition });
const step = (conditions: readonly unknown[]) => ({ relationshipTypes: ['LINKS'], direction: 'out', arrivesAt: 'maker', conditions });
const definitionOf = (...conditions: readonly unknown[]) => ({ anchorType: 'maker', steps: [step(conditions)] });
const PHONE_DEFINITION = definitionOf(onPhone({ op: 'eq', value: text(CANARY) }));
const definitionOfType = (arrivesAt: string, condition: unknown) => ({ anchorType: 'maker', steps: [{ ...step([condition]), arrivesAt }] });

const masked = (at: number, stepIndex = 0) => ({ path: ['steps', stepIndex, 'conditions', at, 'property'], code: 'personal-data-masked', property: 'maker.phoneNum' });

/** A person who may read `demo`, and holds the sensitive-properties grant on the named source alone. */
const signedIn = (role: 'investigator' | 'viewer', sensitiveOn?: 'demo' | 'second') =>
  ({
    principal: { ...LOCAL_PRINCIPAL, role, grantsVersion: 1, grants: ['demo', 'second'].map((sourceId) => ({ sourceId, viewSensitive: sourceId === sensitiveOn })) },
    edition: 'community',
    identityMode: 'none',
  }) as const;

async function started(options: PatternAppOptions) {
  const logLines: string[] = [];
  const events: AuditEvent[] = [];
  const context = await patternApp({ logLines, readAudit: { record: (event) => Promise.resolve(void events.push(event)) }, ...options });
  return { ...context, logLines, events };
}
type Started = Awaited<ReturnType<typeof started>>;

const ROUTES = [
  ['validate', patternValidateResponseSchema],
  ['preview', patternPreviewResponseSchema],
] as const;

const send = (context: Started, route: string, body: Record<string, unknown>) => context.app.inject({ method: 'POST', url: `/v1/patterns/${route}`, headers: jsonHeaders, payload: JSON.stringify({ sourceId: 'demo', ...body }) });

/** Everything the application wrote or answered besides the source, to look for the canary in. */
const written = (context: Started): string => JSON.stringify([context.logLines, context.events, context.audit.events]);

const MASKS = [undefined, false, true] as const;

/** An answer without what it says of the person's access, which only a preview for a signed-in person carries. */
const untagged = (answer: object): unknown => Object.fromEntries(Object.entries(answer).filter(([key]) => !['allowanceTag', 'sourceTag', 'reusable'].includes(key)));

describe.each(ROUTES)('POST /v1/patterns/%s with a condition on a masked property', (route, schema) => {
  it.each([
    ['an Investigator without the grant', signedIn('investigator')],
    ['a Viewer without the grant', signedIn('viewer')],
    ['a grant holder of another source', signedIn('investigator', 'second')],
  ])('names the property to %s whatever mask the request says, and reads nothing', async (_name, identity) => {
    const context = await started({ identity, policy: revealingPolicy() });
    for (const mask of MASKS) {
      const response = await send(context, route, { definition: PHONE_DEFINITION, ...(mask === undefined ? {} : { mask }) });
      expect(response.statusCode, response.body).toBe(200);
      expect(untagged(schema.parse(response.json()))).toEqual({ status: 'invalid', problems: [masked(0)] });
      expect(response.body).not.toContain(CANARY);
    }
    expect(context.executor.calls).toEqual([]);
    expect(written(context)).not.toContain(CANARY);
    await context.app.close();
  });

  it('names it to a grant holder who does not ask for values, and answers as before after the recorded reveal of one who does', async () => {
    const context = await started({ identity: signedIn('investigator', 'demo'), policy: revealingPolicy() });
    for (const mask of [undefined, true] as const) {
      const response = await send(context, route, { definition: PHONE_DEFINITION, ...(mask === undefined ? {} : { mask }) });
      expect(untagged(schema.parse(response.json()))).toEqual({ status: 'invalid', problems: [masked(0)] });
    }
    expect(context.events.filter((event) => event.action === 'sensitive.access')).toEqual([]);
    const revealed = await send(context, route, { definition: PHONE_DEFINITION, mask: false });
    expect(schema.parse(revealed.json()).status).toBe('ok');
    expect(context.events.map((event) => [event.action, event.result])).toContainEqual(['sensitive.access', 'success']);
    expect(written(context)).not.toContain(CANARY);
    await context.app.close();
  });

  it.each([
    ['one equal to a value', { op: 'eq', value: text(CANARY) }],
    ['one of a list', { op: 'in', values: [text(CANARY)] }],
    ['one between two values', { op: 'between', from: text(CANARY), to: text(CANARY) }],
  ])('names it for %s', async (_name, condition) => {
    const context = await started({ identity: signedIn('investigator'), policy: maskingPolicy() });
    const response = await send(context, route, { definition: definitionOf(onPhone(condition)) });
    const answer = schema.parse(response.json());
    expect(answer.status === 'invalid' && answer.problems).toContainEqual(masked(0));
    expect(response.body).not.toContain(CANARY);
    expect(written(context)).not.toContain(CANARY);
    await context.app.close();
  });

  it('lists each such condition, and reports one the mapping does not follow as that problem alone', async () => {
    const context = await started({ identity: signedIn('investigator'), policy: maskingPolicy() });
    const unknown = { on: 'neighbor', property: 'nothing', op: 'eq', value: text('x') };
    const tier = { on: 'neighbor', property: 'tier', op: 'eq', value: text('gold') };
    const definition = { anchorType: 'maker', steps: [step([tier, onPhone({ op: 'eq', value: text(CANARY) }), unknown]), step([onPhone({ op: 'eq', value: text(CANARY) })])] };
    const response = await send(context, route, { definition });
    expect(untagged(schema.parse(response.json()))).toEqual({ status: 'invalid', problems: [masked(1), { path: ['steps', 0, 'conditions', 2, 'property'], code: 'unknown-property' }, masked(0, 1)] });
    await context.app.close();
  });

  it('reports a personal property that is no longer filterable as the mapping’s problem, beside another that is named as masked', async () => {
    const context = await started({ identity: signedIn('investigator'), policy: maskingPolicy(), mapping: markedMapping(['phoneNum']) });
    const tier = { on: 'neighbor', property: 'tier', op: 'eq', value: text(CANARY) };
    const response = await send(context, route, { definition: definitionOf(tier, onPhone({ op: 'eq', value: text(CANARY) })) });
    expect(untagged(schema.parse(response.json()))).toEqual({ status: 'invalid', problems: [{ path: ['steps', 0, 'conditions', 0, 'property'], code: 'not-filterable' }, masked(1)] });
    expect(response.body).not.toContain(CANARY);
    await context.app.close();
  });

  it('names nothing for a source the person may not read, a malformed definition or a policy that cannot answer', async () => {
    const unreadable = await started({ identity: signedIn('investigator'), deny: true });
    const hidden = await send(unreadable, route, { definition: PHONE_DEFINITION });
    expect(codeOf(hidden)).toBe('NOT_FOUND');
    expect(hidden.body).not.toContain('phoneNum');
    await unreadable.app.close();

    const context = await started({ identity: signedIn('investigator'), policy: maskingPolicy() });
    const malformed = await send(context, route, { definition: definitionOf(onPhone({ op: 'eq' })) });
    expect(malformed.body).not.toContain('maker.phoneNum');
    await context.app.close();

    const failing: PolicyProvider = { ...maskingPolicy(), decidePerson: () => Promise.reject(new Error('down')) };
    const broken = await started({ identity: signedIn('investigator'), policy: failing });
    const failed = await send(broken, route, { definition: PHONE_DEFINITION, mask: false });
    expect(failed.statusCode).toBeGreaterThanOrEqual(500);
    expect(failed.body).not.toContain('phoneNum');
    await broken.app.close();
  });

  it('in the no sign-in mode names it only when the request asks for masking', async () => {
    const context = await started({});
    expect(schema.parse((await send(context, route, { definition: PHONE_DEFINITION, mask: true })).json())).toEqual({ status: 'invalid', problems: [masked(0)] });
    for (const mask of [undefined, false] as const) {
      expect(schema.parse((await send(context, route, { definition: PHONE_DEFINITION, ...(mask === undefined ? {} : { mask }) })).json()).status).toBe('ok');
    }
    await context.app.close();
  });
});

describe('the masking the policy puts on the source alone, at a validation and a preview', () => {
  it.each(ROUTES)('judges POST /v1/patterns/%s, which names a condition on a masked property whatever mask the request says', async (route, schema) => {
    const context = await started({ identity: signedIn('investigator'), policy: maskingPolicy(() => false, () => true) });
    for (const mask of MASKS) {
      const response = await send(context, route, { definition: PHONE_DEFINITION, ...(mask === undefined ? {} : { mask }) });
      expect(untagged(schema.parse(response.json()))).toEqual({ status: 'invalid', problems: [masked(0)] });
    }
    expect(context.executor.calls).toEqual([]);
    expect(written(context)).not.toContain(CANARY);
    await context.app.close();
  });
});

/** The mapping after `tier` was marked as personal data, which it was not when a pattern with a condition on it was saved. */
const markedMapping = (filterable: readonly string[] = ['tier', 'phoneNum']) =>
  parseMapping(
    fileOf(baseSource({ id: 'demo', entities: PATTERN_ENTITIES.map((entity) => (entity.type === 'maker' ? { ...entity, filterable, pii: [...(entity.pii ?? []), { property: 'tier', class: 'text' }] } : entity)), relationships: PATTERN_RELATIONSHIPS, patterns: [LINKED_PRESET, SHARED_PRESET] })),
    'neburyx.yaml',
  );
const MARKED = markedMapping();

const TIER_DEFINITION = definitionOf({ on: 'neighbor', property: 'tier', op: 'eq', value: text(CANARY) });
const ANCHOR = { entityType: 'maker', stableId: 'W-1' };
const answerRows = (call: ExecuteCall): Promise<ExecuteOutcome> =>
  Promise.resolve({ status: 'rows', rows: call.templateId === 'pattern' ? [oneStepRow('W-1', 'W-2')] : call.templateId === 'pattern-count' ? [{ matches: 1, bounded: false, stopListed: false, supernodes: 0 }] : [] });
/** The results of the recorded reveals. */
const reveals = (context: Started) => context.events.filter((event) => event.action === 'sensitive.access').map((event) => event.result);
/** Every read made of the source: none may be made for a refused run. */
const reads = (context: Started) => context.executor.calls;

const refusal = (property: string) => ({ code: 'INVALID_REQUEST', details: { reason: 'pattern-masked-condition', property } });
const errorBody = z.object({ error: z.object({ code: z.string(), details: z.record(z.string(), z.unknown()).optional() }).optional() });
const errorOf = (response: { json(): unknown }) => errorBody.parse(response.json()).error;

let keys = 0;
const run = (context: Started, url: string, body: Record<string, unknown>) => {
  keys += 1;
  return context.app.inject({ method: 'POST', url, headers: { ...jsonHeaders, 'idempotency-key': `a-run-key-of-sixteen-${keys}` }, payload: JSON.stringify(body) });
};
const runDefinition = (context: Started, definition: unknown, over: Record<string, unknown> = {}) => run(context, '/v1/patterns/run', { sourceId: 'demo', definition, anchor: ANCHOR, ...over });
const runSaved = (context: Started, id: string, over: Record<string, unknown> = {}) => run(context, `/v1/patterns/${id}/run`, { anchor: ANCHOR, ...over });

/** A store holding a pattern on `tier`, saved and if asked shared while the property was not personal. */
async function savedWhileOpen(shared: boolean) {
  const store = memoryStoreWith({});
  const before = await patternApp({ sharing: store });
  const saved = await before.app.inject({ method: 'POST', url: '/v1/patterns', headers: jsonHeaders, payload: JSON.stringify({ sourceId: 'demo', kind: 'definition', name: 'Tiered', definition: TIER_DEFINITION }) });
  expect(saved.statusCode, saved.body).toBe(201);
  const { id } = saved.json<{ id: string }>();
  if (shared) expect((await before.app.inject({ method: 'PUT', url: `/v1/patterns/${id}`, headers: jsonHeaders, payload: JSON.stringify({ expectedVersion: 1, visibility: 'shared' }) })).statusCode).toBe(200);
  await before.app.close();
  return { store, id };
}

describe('POST /v1/patterns/run with a condition on a masked property', () => {
  it.each([
    ['a first run', {}],
    ['a continued run', { continue: true }],
    ['a further page', { cursor: 'a-cursor' }],
    ['a request that asks for values', { mask: false }],
  ])('refuses %s with the property, before any read', async (_name, over) => {
    const context = await started({ identity: signedIn('investigator'), policy: maskingPolicy(), answer: answerRows });
    const response = await runDefinition(context, PHONE_DEFINITION, over);
    expect(response.statusCode, response.body).toBe(400);
    expect(errorOf(response)).toMatchObject(refusal('maker.phoneNum'));
    expect(reads(context)).toEqual([]);
    expect(response.body).not.toContain(CANARY);
    expect(written(context)).not.toContain(CANARY);
    await context.app.close();
  });

  it('names the property of the first step that holds one, where several properties are masked', async () => {
    const context = await started({ identity: signedIn('investigator'), mapping: MARKED, policy: maskingPolicy(), answer: answerRows });
    const tier = { on: 'neighbor', property: 'tier', op: 'eq', value: text(CANARY) };
    const phone = onPhone({ op: 'eq', value: text(CANARY) });
    for (const [first, second, named] of [[tier, phone, 'maker.tier'], [phone, tier, 'maker.phoneNum']] as const) {
      const response = await runDefinition(context, { anchorType: 'maker', steps: [step([first]), step([second])] });
      expect(errorOf(response)).toMatchObject(refusal(named));
    }
    expect(reads(context)).toEqual([]);
    await context.app.close();
  });

  it('names no property beside more steps than the source allows', async () => {
    const context = await started({ identity: signedIn('investigator'), policy: maskingPolicy(), answer: answerRows, mapping: parseMapping(fileOf(baseSource({ id: 'demo', entities: PATTERN_ENTITIES, relationships: PATTERN_RELATIONSHIPS, budgets: { max_hops: 1 } })), 'neburyx.yaml') });
    const response = await runDefinition(context, { anchorType: 'maker', steps: [step([onPhone({ op: 'eq', value: text(CANARY) })]), step([])] });
    expect(errorOf(response)).toMatchObject({ code: 'INVALID_REQUEST' });
    expect(errorOf(response)?.details).toBeUndefined();
    expect(reads(context)).toEqual([]);
    await context.app.close();
  });

  it('names the property where the policy masks the source alone, and reads nothing', async () => {
    const context = await started({ identity: signedIn('investigator'), policy: maskingPolicy(() => false, () => true) });
    for (const mask of MASKS) {
      const response = await runDefinition(context, PHONE_DEFINITION, mask === undefined ? {} : { mask });
      expect(errorOf(response)).toEqual(refusal('maker.phoneNum'));
    }
    expect(reads(context)).toEqual([]);
    await context.app.close();
  });

  // the policy is asked about the source by the repeat guard, then by the run to plan from, then by the gate for each read
  it.each([
    ['begins', PHONE_DEFINITION, (question: number) => question > 2],
    ['ends', definitionOf(), (question: number) => question <= 2],
  ])('refuses the run as changed, with no read, when masking of the source %s after it is planned', async (_name, definition, maskedAt) => {
    let asked = 0;
    const context = await started({ identity: signedIn('investigator'), policy: maskingPolicy(() => false, () => maskedAt((asked += 1))), answer: answerRows });
    const response = await runDefinition(context, definition);
    expect(response.statusCode, response.body).toBe(409);
    expect(errorOf(response)).toMatchObject({ code: 'CONFLICT', details: { reason: 'read-access-changed' } });
    expect(reads(context)).toEqual([]);
    expect(written(context)).not.toContain(CANARY);
    await context.app.close();
  });

  // with no sign-in the policy version stays one value, so the masking itself has to be compared: asked by the repeat guard, the run that plans, then the gate
  it.each([
    ['before the estimate', 2, []],
    ['between the estimate and the run', 3, ['pattern-count']],
  ])('refuses the run as changed where masking of the source begins %s, under one policy version', async (_when, unmaskedQuestions, readBefore) => {
    let asked = 0;
    const context = await started({ policy: maskingPolicy(() => false, () => (asked += 1) > unmaskedQuestions), answer: answerRows });
    const response = await runDefinition(context, PHONE_DEFINITION);
    expect(response.statusCode, response.body).toBe(409);
    expect(errorOf(response)).toMatchObject({ code: 'CONFLICT', details: { reason: 'read-access-changed' } });
    expect(context.executor.calls.map((call) => call.templateId).filter((id) => id.startsWith('pattern'))).toEqual(readBefore);
    expect(written(context)).not.toContain(CANARY);
    await context.app.close();
  });

  it('refuses a grant holder who does not ask for values, and runs for one who does', async () => {
    const context = await started({ identity: signedIn('investigator', 'demo'), policy: revealingPolicy(), answer: answerRows });
    for (const over of [{}, { mask: true }]) expect(errorOf(await runDefinition(context, PHONE_DEFINITION, over))).toMatchObject(refusal('maker.phoneNum'));
    expect(reads(context)).toEqual([]);
    const revealed = await runDefinition(context, PHONE_DEFINITION, { mask: false });
    expect(revealed.statusCode, revealed.body).toBe(200);
    expect(patternRunResponseSchema.parse(revealed.json()).status).toBe('ok');
    expect(JSON.stringify(reads(context).map((call) => call.parameters))).toContain(CANARY);
    expect(reveals(context)).toContain('success');
    expect(written(context)).not.toContain(CANARY);
    await context.app.close();
  });

  it('runs in the no sign-in mode unless the request asks for masking', async () => {
    const context = await started({ answer: answerRows });
    expect(errorOf(await runDefinition(context, PHONE_DEFINITION, { mask: true }))).toMatchObject(refusal('maker.phoneNum'));
    expect((await runDefinition(context, PHONE_DEFINITION)).statusCode).toBe(200);
    await context.app.close();
  });

  it.each([
    ['a property the mapping does not name', definitionOf(onPhone({ op: 'eq', value: text(CANARY) }), { on: 'neighbor', property: 'nothing', op: 'eq', value: text('x') })],
    ['a type the mapping does not name', { anchorType: 'maker', steps: [step([onPhone({ op: 'eq', value: text(CANARY) })]), { relationshipTypes: ['NOPE'], direction: 'out', arrivesAt: 'maker' }] }],
  ])('names no property beside %s', async (_name, definition) => {
    const context = await started({ identity: signedIn('investigator'), policy: maskingPolicy(), answer: answerRows });
    const response = await runDefinition(context, definition);
    expect(errorOf(response)).toMatchObject({ code: 'INVALID_REQUEST' });
    expect(errorOf(response)?.details).toBeUndefined();
    expect(reads(context)).toEqual([]);
    await context.app.close();
  });
});

describe('POST /v1/patterns/{id}/run of a pattern whose condition is now on a masked property', () => {
  it.each([
    ['its creator', false, undefined],
    ['another person, for a shared one', true, OTHER_IDENTITY],
  ])('is refused for %s with the property, also continued, and reads nothing', async (_name, shared, identity) => {
    const { store, id } = await savedWhileOpen(shared);
    const context = await started({ sharing: store, mapping: MARKED, policy: maskingPolicy(), answer: answerRows, ...(identity === undefined ? {} : { identity }) });
    for (const over of [{}, { continue: true }, { cursor: 'a-cursor' }, { mask: true }, { mask: false }]) {
      const response = await runSaved(context, id, over);
      expect(response.statusCode, response.body).toBe(400);
      expect(errorOf(response)).toMatchObject(refusal('maker.tier'));
      expect(response.body).not.toContain(CANARY);
    }
    expect(reads(context)).toEqual([]);
    expect(written(context)).not.toContain(CANARY);
    await context.app.close();
  });

  it('runs for a grant holder who asks for values, and not for one who does not', async () => {
    const { store, id } = await savedWhileOpen(false);
    const context = await started({ sharing: store, mapping: MARKED, policy: revealingPolicy(), identity: signedIn('investigator', 'demo'), answer: answerRows });
    for (const over of [{}, { mask: true }]) expect(errorOf(await runSaved(context, id, over))).toMatchObject(refusal('maker.tier'));
    expect(reads(context)).toEqual([]);
    expect(reveals(context)).toEqual([]);
    const revealed = await runSaved(context, id, { mask: false });
    expect(revealed.statusCode, revealed.body).toBe(200);
    expect(savedPatternRunResponseSchema.parse(revealed.json()).status).toBe('ok');
    expect(reveals(context)).toContain('success');
    expect(JSON.stringify(reads(context).map((call) => call.parameters))).toContain(CANARY);
    expect(written(context)).not.toContain(CANARY);
    await context.app.close();
  });

  it('is run as before when the person is not masked', async () => {
    const { store, id } = await savedWhileOpen(false);
    const context = await started({ sharing: store, mapping: MARKED, answer: answerRows });
    expect((await runSaved(context, id)).statusCode).toBe(200);
    await context.app.close();
  });

  it('is answered as unavailable, with no property, when the mapping also stopped following it', async () => {
    const { store, id } = await savedWhileOpen(false);
    const gone = markedMapping(['phoneNum']);
    const context = await started({ sharing: store, mapping: gone, policy: maskingPolicy(), answer: answerRows });
    const response = await runSaved(context, id);
    expect(response.statusCode, response.body).toBe(200);
    expect(savedPatternRunResponseSchema.parse(response.json()).status).toBe('unavailable');
    expect(response.body).not.toContain('maker.tier');
    expect(reads(context)).toEqual([]);
    await context.app.close();
  });
});

describe('a write of a pattern with a condition on personal data', () => {
  const personal = (property: string) => ({ code: 'INVALID_REQUEST', details: { reason: 'pattern-personal-condition', property } });
  type Context = Awaited<ReturnType<typeof started>>;
  const write = (context: Context, method: 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown, headers: Record<string, string> = {}) =>
    context.app.inject({ method, url, headers: { ...(body === undefined ? {} : jsonHeaders), ...headers }, ...(body === undefined ? {} : { payload: JSON.stringify(body) }) });
  const save = (context: Context, definition: unknown) => write(context, 'POST', '/v1/patterns', { sourceId: 'demo', kind: 'definition', name: 'Written', definition });
  const successes = (context: Context) => context.audit.events.filter((event) => event.action.startsWith('pattern.') && event.result === 'success');

  it('refuses a save with the property, for a person who is not masked too, and writes nothing', async () => {
    const context = await started({});
    const response = await save(context, PHONE_DEFINITION);
    expect(errorOf(response)).toMatchObject(personal('maker.phoneNum'));
    expect([context.store.patternRows, successes(context)]).toEqual([[], []]);
    expect(response.body).not.toContain(CANARY);
    expect(written(context)).not.toContain(CANARY);
    await context.app.close();
  });

  it('names nothing beside a property the mapping does not follow', async () => {
    const context = await started({});
    const response = await save(context, definitionOf(onPhone({ op: 'eq', value: text(CANARY) }), { on: 'neighbor', property: 'nothing', op: 'eq', value: text('x') }));
    expect(errorOf(response)).toMatchObject({ code: 'INVALID_REQUEST' });
    expect(errorOf(response)?.details).toBeUndefined();
    await context.app.close();
  });

  it('refuses a new definition with the property and leaves the stored one as it was', async () => {
    const context = await started({});
    const { id } = (await save(context, definitionOf())).json<{ id: string }>();
    const before = [structuredClone(context.store.patternRows), successes(context).length];
    const response = await write(context, 'PUT', `/v1/patterns/${id}`, { expectedVersion: 1, definition: PHONE_DEFINITION });
    expect(errorOf(response)).toMatchObject(personal('maker.phoneNum'));
    expect([context.store.patternRows, successes(context).length]).toEqual(before);
    expect(written(context)).not.toContain(CANARY);
    await context.app.close();
  });

  it.each([
    ['sharing', 'PUT' as const, '', { expectedVersion: 1, visibility: 'shared' }],
    ['copying', 'POST' as const, '/copy', undefined],
  ])('refuses %s a stored pattern with the property, and writes nothing', async (_name, method, path, body) => {
    const { store, id } = await savedWhileOpen(false);
    const context = await started({ sharing: store, mapping: MARKED });
    const before = structuredClone(store.patternRows);
    const response = await write(context, method, `/v1/patterns/${id}${path}`, body);
    expect(errorOf(response)).toMatchObject(personal('maker.tier'));
    expect([store.patternRows, successes(context)]).toEqual([before, []]);
    expect(response.body).not.toContain(CANARY);
    expect(written(context)).not.toContain(CANARY);
    await context.app.close();
  });

  it('names the property of the original as the store judged it when it copied, not as it was first read', async () => {
    const { store, id } = await savedWhileOpen(false);
    const [row] = store.patternRows;
    if (row === undefined) throw new Error('no row');
    const firstRead = { ...row, definition: definitionOf() };
    const context = await started({ sharing: { ...store, readRunnablePattern: () => Promise.resolve(firstRead) }, mapping: MARKED });
    expect(errorOf(await write(context, 'POST', `/v1/patterns/${id}/copy`))).toMatchObject(personal('maker.tier'));
    await context.app.close();
  });

  it.each([
    ['saving', 'POST' as const, () => '/v1/patterns', { sourceId: 'demo', kind: 'definition', name: 'Written', definition: TIER_DEFINITION }],
    ['changing its definition', 'PUT' as const, (id: string) => `/v1/patterns/${id}`, { expectedVersion: 1, definition: TIER_DEFINITION }],
    ['sharing', 'PUT' as const, (id: string) => `/v1/patterns/${id}`, { expectedVersion: 1, visibility: 'shared' }],
    ['copying', 'POST' as const, (id: string) => `/v1/patterns/${id}/copy`, undefined],
  ])('refuses %s to a signed-in person the policy masks, with the property, and writes nothing', async (_name, method, url, body) => {
    const { store, id } = await savedWhileOpen(false);
    const context = await started({ sharing: store, mapping: MARKED, identity: signedIn('investigator'), policy: maskingPolicy() });
    const before = structuredClone(store.patternRows);
    const response = await write(context, method, url(id), body);
    expect(errorOf(response)).toMatchObject(personal('maker.tier'));
    expect([store.patternRows, successes(context)]).toEqual([before, []]);
    expect(response.body).not.toContain(CANARY);
    expect(written(context)).not.toContain(CANARY);
    await context.app.close();
  });

  it('shows a person the policy masks no stored value in the answer to a copy, also for a type the mapping no longer names', async () => {
    const { store, id } = await savedWhileOpen(true);
    const [row] = store.patternRows;
    if (row === undefined) throw new Error('no row');
    store.patternRows.splice(0, 1, { ...row, definition: definitionOfType('gone', { on: 'neighbor', property: 'tier', op: 'eq', value: text(CANARY) }) });
    const context = await started({ sharing: store, mapping: MARKED, identity: signedIn('investigator'), policy: maskingPolicy() });
    const response = await write(context, 'POST', `/v1/patterns/${id}/copy`);
    expect(response.statusCode, response.body).toBe(201);
    expect(response.body, 'the answer to the copy').not.toContain(CANARY);
    await context.app.close();
  });

  it.each([
    ['copying', 'POST' as const, '/copy', undefined],
    ['sharing', 'PUT' as const, '', { expectedVersion: 1, visibility: 'shared' }],
  ])('refuses %s a definition that no longer reads with no property to name', async (_name, method, path, body) => {
    const { store, id } = await savedWhileOpen(false);
    const [row] = store.patternRows;
    if (row === undefined) throw new Error('no row');
    store.patternRows.splice(0, 1, { ...row, definition: {} });
    const context = await started({ sharing: store, mapping: MARKED });
    const response = await write(context, method, `/v1/patterns/${id}${path}`, body);
    expect(errorOf(response)?.details).toEqual({ reason: 'pattern-personal-condition' });
    await context.app.close();
  });

  it('still lets the creator rename it, take the condition out and delete it', async () => {
    const { store, id } = await savedWhileOpen(false);
    const context = await started({ sharing: store, mapping: MARKED });
    expect((await write(context, 'PUT', `/v1/patterns/${id}`, { expectedVersion: 1, name: 'Renamed' })).statusCode).toBe(200);
    expect((await write(context, 'PUT', `/v1/patterns/${id}`, { expectedVersion: 2, definition: definitionOf() })).statusCode).toBe(200);
    expect((await write(context, 'DELETE', `/v1/patterns/${id}`, undefined, { 'if-match': '"3"' })).statusCode).toBe(200);
    await context.app.close();
  });
});
