import { createEnterpriseExtension } from '@neburyx/ee-ask';
import { communityDecision, type AskClassification, type AskClassifier } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditEvent, Seams } from '../seams/seams.js';
import { makeAskFolder, removeAskFolders } from '../testing/ask-folder.js';
import { startSearchApp, widget } from '../testing/search-app.js';
import { versionedPolicy } from '../testing/versioned-policy.js';

afterAll(removeAskFolders);

const INTENTS = { widgetById: { parameters: ['id'], template: 'entity', settings: { ref: { entityType: 'widget', stableId: '$id' } } }, widgetDegree: { parameters: ['id'], template: 'degree-preview', settings: { ref: { entityType: 'widget', stableId: '$id' } } } };
const post = (app: Awaited<ReturnType<typeof startSearchApp>>['app'], url: string, payload: unknown) => app.inject({ method: 'POST', url, payload: JSON.stringify(payload), headers: { 'content-type': 'application/json' } });

async function started(classification: AskClassification, options: { readonly previewOn?: boolean; readonly sourceIds?: readonly string[]; readonly features?: { ask?: boolean; summary?: boolean }; /** Runs while the model classifies. */ readonly classifying?: () => void; readonly policy?: NonNullable<Parameters<typeof startSearchApp>[0]>['policy']; readonly element?: NonNullable<Parameters<typeof startSearchApp>[0]>['element']; readonly declaredTypesOf?: NonNullable<Parameters<typeof startSearchApp>[0]>['declaredTypesOf'] } = {}) {
  const extension = createEnterpriseExtension(options.features === undefined ? {} : { features: options.features });
  const folder = makeAskFolder(['demo'], INTENTS);
  const configured = await extension.configure?.({ preview: true }, { NEBURYX_ASK_API_KEY: 'not-a-real-key', NEBURYX_ASK_MAPPING_FOLDER: folder }, { sourceIds: options.sourceIds ?? ['demo'] });
  expect(configured?.ok).toBe(true);
  const events: AuditEvent[] = [];
  const asked: unknown[] = [];
  extension.attachDurableAudit?.({ record: async (event: AuditEvent) => void events.push(event) });
  const classifier: AskClassifier = { availability: () => ({ available: true }), classify: async (input) => (asked.push(input), options.classifying?.(), classification) };
  const seams = { ...communitySeams(), audit: { record: async (event: AuditEvent) => void events.push(event) }, readAudit: { record: async (event: AuditEvent) => void events.push(event) }, askClassifier: classifier };
  const rig = await startSearchApp({ rows: [widget(1)], ...(options.element === undefined ? {} : { element: options.element }), ...(options.policy === undefined ? {} : { policy: options.policy }), ...(options.declaredTypesOf === undefined ? {} : { declaredTypesOf: options.declaredTypesOf }), appOptions: { extension, previewOn: options.previewOn ?? true, seams: { ...seams, ...(options.policy === undefined ? {} : { policy: options.policy }) } } });
  return { ...rig, extension, events, asked };
}

describe('a question through the real mount of the enterprise extension', () => {
  it('runs once through the gate as the caller, and answers with the entity, one event and the intent', async () => {
    const { app, executor, events, asked } = await started({ ok: true, intent: 'widgetById', entities: { id: 'W-001' } });
    const answer = await post(app, '/v1/ask', { sourceId: 'demo', question: 'Show widget W-001' });
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toMatchObject({ answered: { intent: 'widgetById', entities: { id: 'W-001' }, outcome: 'complete', result: { templateId: 'entity' } } });
    expect(asked).toHaveLength(1);
    expect(executor.calls.filter((call) => call.templateId === 'entity-load')).toHaveLength(1);
    const questionEvents = events.filter((event) => event.action === 'ask.question');
    expect(questionEvents).toHaveLength(1);
    expect(JSON.stringify(questionEvents)).not.toMatch(/W-001|Show widget/);
    await app.close();
  });

  it('refuses a question when Ask is off with ai-off and one refusal event, reading no body and making no model call, while the summary route is not refused for that reason', async () => {
    const { app, events, asked } = await started({ ok: true, intent: 'widgetById', entities: { id: 'W-001' } }, { features: { ask: false } });
    const answer = await post(app, '/v1/ask', { notAField: 'SENTINEL-VALUE' });
    expect([answer.statusCode, answer.json().error.code, answer.json().error.details]).toEqual([403, 'ACCESS_DENIED', { reason: 'ai-off' }]);
    expect(asked).toEqual([]);
    expect(events.map((event) => event.action)).toEqual(['ai.route_refused']);
    const continued = await post(app, '/v1/ask/continue', {});
    expect(continued.json().error.details).toEqual({ reason: 'ai-off' });
    const summary = await post(app, '/v1/summary', {});
    expect(summary.json().error.details).not.toEqual({ reason: 'ai-off' });
    await app.close();
  });

  it('refuses a source the person may not read as not found, before the classifier is asked', async () => {
    const { app, asked } = await started({ ok: true, intent: 'widgetById', entities: { id: 'W-001' } });
    const answer = await post(app, '/v1/ask', { sourceId: 'nowhere', question: 'Show widget W-001' });
    expect(answer.statusCode).toBe(404);
    expect(asked).toEqual([]);
    await app.close();
  });

  it('answers a refusal of the classifier as a 200 with the cause, and the Community cause as the unsupported refusal', async () => {
    const refused = await started({ ok: false, cause: 'no-intent' });
    expect((await post(refused.app, '/v1/ask', { sourceId: 'demo', question: 'What is the weather?' })).json()).toMatchObject({ refused: { cause: 'no-intent' } });
    await refused.app.close();
    const unavailable = await started({ ok: false, cause: 'unavailable' });
    const answer = await post(unavailable.app, '/v1/ask', { sourceId: 'demo', question: 'anything' });
    expect([answer.statusCode, answer.json().error.code, answer.json().error.details]).toEqual([422, 'ASK_UNSUPPORTED', { reason: 'not-in-this-edition' }]);
    await unavailable.app.close();
  });

  it('answers a body that is not valid as an invalid request, and an unknown field too', async () => {
    const { app } = await started({ ok: false, cause: 'no-intent' });
    for (const payload of [{ sourceId: 'demo', question: '' }, { sourceId: 'demo', question: 'q', extra: 1 }, { question: 'q' }]) expect((await post(app, '/v1/ask', payload)).statusCode, JSON.stringify(payload)).toBe(400);
    await app.close();
  });

  it('refuses the continue of a token that was not issued, with the reason continue-invalid', async () => {
    const { app } = await started({ ok: false, cause: 'no-intent' });
    const answer = await post(app, '/v1/ask/continue', { sourceId: 'demo', intent: 'widgetById', entities: { id: 'W-001' }, continueToken: `${Date.now() + 1000}.${'c'.repeat(64)}.${'a'.repeat(64)}` });
    expect([answer.statusCode, answer.json().error.code, answer.json().error.details]).toEqual([400, 'INVALID_REQUEST', { reason: 'continue-invalid' }]);
    await app.close();
  });

  it('refuses both routes with the preview off, as the other routes of the group', async () => {
    const { app } = await started({ ok: false, cause: 'no-intent' }, { previewOn: false });
    for (const url of ['/v1/ask', '/v1/ask/continue']) {
      const answer = await post(app, url, { sourceId: 'demo', question: 'q', intent: 'x', entities: {}, continueToken: `1.${'a'.repeat(64)}` });
      expect([answer.statusCode, answer.json().error.code]).toEqual([403, 'ACCESS_DENIED']);
    }
    await app.close();
  });
});

describe('a question whose access changes while it runs', () => {
  const QUESTION = { sourceId: 'demo', question: 'Show widget W-001' };
  const CLASSIFIED: AskClassification = { ok: true, intent: 'widgetById', entities: { id: 'W-001' } };
  /** A person whose grants counter and whose grant on the source a case moves. */
  function person() {
    const held = { counter: 1, allowed: true };
    return { held, policy: versionedPolicy(() => held.counter, () => held.allowed) };
  }
  const closing = (events: readonly AuditEvent[]) => events.filter((event) => event.action === 'ask.question').map((event) => [event.result, event.detail !== undefined && 'askRun' in event.detail ? event.detail.askRun?.cause : undefined]);
  const reads = (calls: readonly { readonly templateId: string }[]) => calls.map((call) => call.templateId).filter((id) => id === 'entity-load' || id === 'entity-load-many');

  it('is answered, and reads as before, while nothing changes', async () => {
    const { policy } = person();
    const { app, events } = await started(CLASSIFIED, { policy });
    expect((await post(app, '/v1/ask', QUESTION)).statusCode).toBe(200);
    expect(closing(events)).toEqual([['success', undefined]]);
    await app.close();
  });

  it.each([
    ['before the value written for it is looked up', 'classifying', []],
    ['between the lookup and the read that answers it', 'element', ['entity-load-many']],
  ] as const)('is CONFLICT read-access-changed, with nothing of the result, when access changes %s', async (_name, when, read) => {
    const { held, policy } = person();
    const change = () => void (held.counter = 2);
    const { app, events, executor } = await started(CLASSIFIED, { policy, ...(when === 'classifying' ? { classifying: change } : { element: () => (change(), undefined) }) });
    const answer = await post(app, '/v1/ask', QUESTION);
    expect([answer.statusCode, answer.json().error.code, answer.json().error.details, answer.json().error.retryable]).toEqual([409, 'CONFLICT', { reason: 'read-access-changed' }, true]);
    expect(answer.body).not.toContain('W-001');
    expect(reads(executor.calls)).toEqual(read);
    expect(closing(events)).toEqual([['refused', 'read-access-changed']]);
    await app.close();
  });

  it.each([
    ['before the lookup', 'classifying', 'ask.question', [['denied', undefined], ['failed', 'not-found']]],
    ['while the value is still being looked up', 'element', 'entity.degree_preview', [['failed', 'not-found']]],
  ] as const)('is refused as a source the person may not read, never as nothing found, when the grant ends %s', async (_name, when, refusedAs, closed) => {
    const { held, policy } = person();
    const end = () => void (held.allowed = false);
    const { app, events } = await started(CLASSIFIED, { policy, ...(when === 'classifying' ? { classifying: end } : { element: () => (end(), undefined) }) });
    const answer = await post(app, '/v1/ask', QUESTION);
    expect([answer.statusCode, answer.json().error.code]).toEqual([404, 'NOT_FOUND']);
    expect(events.filter((event) => event.result === 'denied').map((event) => event.action)).toEqual([refusedAs]);
    expect(closing(events)).toEqual(closed);
    await app.close();
  });

  /** A person whose decision hides a type, or masks values, from the moment a case says, with or without a new version. */
  function narrowing() {
    const held = { hidden: false, masked: false };
    const policy: Seams['policy'] = {
      authorizeSource: () => Promise.resolve({ allowed: true }),
      decidePerson: () => Promise.resolve({ ...communityDecision(), sensitiveGrant: false, policyVersion: 'investigator.g1' }),
      decideSource: () => Promise.resolve({ ...communityDecision(), sensitiveGrant: false, maskSensitive: held.masked, restrictedEntityTypes: held.hidden ? ['widget'] : [], policyVersion: `investigator.g1.s0.m${held.masked ? 1 : 0}` }),
    };
    return { held, policy };
  }
  const declaredTypesOf = () => ({ entityTypes: new Set(['widget', 'gadget']), relationshipTypes: new Set<string>(), ruleDigestOf: () => '0123456789abcdef' });
  const refusedAsChanged = (answer: { statusCode: number; json(): { error: { code: string; details: unknown } } }) => expect([answer.statusCode, answer.json().error.code, answer.json().error.details]).toEqual([409, 'CONFLICT', { reason: 'read-access-changed' }]);

  it.each([
    ['its type is hidden under the same version', 'hidden', 'widgetById'],
    ['the masking of values changes', 'masked', 'widgetById'],
    ['its type is hidden before its count is previewed', 'hidden', 'widgetDegree'],
  ] as const)('is CONFLICT read-access-changed, never nothing found, when %s', async (_name, change, intent) => {
    const { held, policy } = narrowing();
    const { app, events, executor } = await started({ ok: true, intent, entities: { id: 'W-001' } }, { policy, declaredTypesOf, element: () => (((held[change] = true)), undefined) });
    refusedAsChanged(await post(app, '/v1/ask', QUESTION));
    expect(reads(executor.calls)).toEqual(['entity-load-many']);
    expect(closing(events)).toEqual([['refused', 'read-access-changed']]);
    await app.close();
  });

  it('refuses a count it holds from an earlier question, when access changes after the value was looked up', async () => {
    const { held, policy } = person();
    let changing = false;
    const { app, events, executor } = await started({ ok: true, intent: 'widgetDegree', entities: { id: 'W-001' } }, { policy, element: () => (changing && (held.counter = 2), undefined) });
    expect((await post(app, '/v1/ask', QUESTION)).statusCode).toBe(200);
    const readsBefore = executor.calls.length;
    changing = true;
    refusedAsChanged(await post(app, '/v1/ask', QUESTION));
    // only the lookup read the source: the held count was never served under the new access
    expect(executor.calls.slice(readsBefore).map((call) => call.templateId).filter((id) => id !== 'schema-indexes')).toEqual(['entity-load-many']);
    expect(closing(events)).toEqual([['success', undefined], ['refused', 'read-access-changed']]);
    await app.close();
  });
});
