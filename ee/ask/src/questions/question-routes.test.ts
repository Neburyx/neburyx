import { createHmac } from 'node:crypto';
import { UNAVAILABLE_SUMMARIZER } from '../testing/case-summarizer.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ASK_REFUSAL_SENTENCES, ExtensionRefusal, type AskClassification, type AskPatternOffer, type AskFolder, type AskRun, type AskRunResult, type AuditEvent, type AuditSink, type ExtensionRefusalFields, type ExtensionRequest, type ExtensionRoute } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { AuditUnavailableError } from '@neburyx/ee-ai-runtime';
import { createRefusalRecorder } from '../audit-refusal.js';
import { overPermittedFolder } from '../assistant/permitted-folder.js';
import { loadAskFolder } from '../folder/load.js';
import { makeAskFolder, removeAskFolders, hiddenBeside } from '../testing/ask-folder.js';
import { bookkeepingCauses, createAskContinueRoute, createAskQuestionRoute, type QuestionRouteOptions } from './question-routes.js';
import type { RunRecord, RunStore } from './run-store.js';

afterAll(removeAskFolders);

const SOURCE = 'demo';
const NOW = 1_800_000_000_000;
const QUESTION = 'Which accounts share a shape with SENTINEL-QUESTION?';
const sign = (text: string): string => createHmac('sha256', 'a-test-key').update(text).digest('hex');

const node = (stableId: string) => ({ ref: { sourceId: SOURCE, entityType: 'widget', stableId }, display: { title: `Account ${stableId}`, type: 'widget' }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } });
const okResult = (): AskRunResult =>
  ({ templateId: 'shared-attribute', result: { status: 'ok', templateId: 'shared-attribute', templateVersion: '1', count: { quality: 'exact', value: 1, scope: 'test' }, matchIds: [node('A-2').ref], nodes: [node('A-1'), node('A-2')], edges: [], notices: [], warnings: [] } }) as AskRunResult;
const heavyResult = (): AskRunResult =>
  ({ templateId: 'shared-attribute', result: { status: 'heavy', templateId: 'shared-attribute', templateVersion: '1', estimate: { quality: 'lowerBound', value: 1000, scope: 'test' }, threshold: 1000, continueLimit: 25, notices: [], warnings: [] } }) as AskRunResult;

interface Rig {
  readonly route: ExtensionRoute;
  readonly continueRoute: ExtensionRoute;
  readonly events: AuditEvent[];
  readonly rows: Omit<RunRecord, 'id'>[];
  readonly runs: { asked: unknown; options: unknown; mask: boolean }[];
  /** The reads of a source's elements that looked a written value up, as `type/id`, one list for each read. */
  readonly lookups: string[][];
  readonly classified: unknown[];
  readonly signals: AbortSignal[];
  readonly logs: { fields: unknown; message: string }[];
  /** The refusal rows the durable writer refused. */
  readonly lost: AuditEvent[];
  readonly durable: AuditSink;
  /** What the durable writer does now; a test moves it between calls. */
  readonly control: { durable: 'fails' | 'none' | undefined; hold: Promise<void> | undefined };
  request(body: unknown, over?: Partial<ExtensionRequest>): ExtensionRequest;
}

async function rig(options: { patterns?: readonly AskPatternOffer[]; intents?: unknown; classify?: () => Promise<AskClassification>; run?: (continuing: boolean) => AskRun; sink?: 'fails'; /** Only the durable writer rejects; the queue and the gate's events are stored. */ durable?: 'fails' | 'none'; /** The durable writer holds each acknowledgement until this promise settles. */ hold?: Promise<void>; readable?: boolean; source?: readonly string[]; sourceOmits?: boolean; types?: readonly string[]; keyed?: readonly string[]; lookups?: boolean; /** The folder is handed to the routes whole, as if nothing cut it to the person's view. */ whole?: boolean } = {}): Promise<Rig> {
  const folder: AskFolder | undefined = await loadAskFolder({ folder: makeAskFolder([SOURCE], options.intents), sourceIds: [SOURCE] }).then((loaded) => (loaded.ok ? loaded.folder : undefined));
  const events: AuditEvent[] = [];
  const rows: Omit<RunRecord, 'id'>[] = [];
  const runs: Rig['runs'] = [];
  const lookups: Rig['lookups'] = [];
  const classified: unknown[] = [];
  const signals: AbortSignal[] = [];
  const logs: Rig['logs'] = [];
  /** The rows without their ids, which the route draws at random and the store keeps for a retry. */
  const runStore: RunStore = {
    record: async ({ id, ...row }) => {
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
      rows.push(row);
    },
  };
  const lost: AuditEvent[] = [];
  const queue: AuditSink = { record: async (event) => (options.sink === 'fails' ? Promise.reject(new Error('down')) : void events.push(event)) };
  const control: Rig['control'] = { durable: options.durable, hold: options.hold };
  const durable: AuditSink = {
    record: async (event) => {
      if (options.sink === 'fails' || control.durable === 'fails') {
        if (event.detail === undefined) lost.push(event);
        throw new Error('down');
      }
      if (control.hold !== undefined) await control.hold;
      events.push(event);
    },
  };
  const logger = { warn: (fields: unknown, message: string) => void logs.push({ fields, message }), info: (fields: unknown, message: string) => void logs.push({ fields, message }) };
  const routeOptions: QuestionRouteOptions = {
    durable: () => (control.durable === 'none' ? undefined : durable),
    refusals: createRefusalRecorder({ durable: () => (control.durable === 'none' ? undefined : durable), logger: () => logger }),
    folder: () => folder,
    runs: () => runStore,
    logger: () => ({ warn: (fields, message) => void logs.push({ fields, message }), info: (fields, message) => void logs.push({ fields, message }) }),
    now: () => NOW,
  };
  const request = (body: unknown, over: Partial<ExtensionRequest> = {}): ExtensionRequest => ({
    principalId: 'p-1',
    principalRole: 'investigator',
    previewOn: true,
    traceId: 'tr-1',
    audit: queue,
    askClassifier: {
      availability: () => ({ available: true }),
      classify: async (input, signal) => {
        classified.push(input);
        signals.push(signal);
        return options.classify === undefined ? { ok: true, intent: 'shared', entities: { id: 'A-1' } } : options.classify();
      },
    },
    caseSummarizer: UNAVAILABLE_SUMMARIZER, signal: new AbortController().signal,
    signText: sign,
    policyVersion: () => Promise.resolve('none'),
    sourceIdentity: () => 'source-identity',
    askSourceReadable: async () => {
      if (options.readable === false) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
    },
    ...(options.patterns === undefined
      ? {}
      : {
          askPatterns: async () => ({ offers: options.patterns ?? [], cut: false }),
          askPatternFind: async (_sourceId: string, id: string) => options.patterns?.find((offer) => offer.id === id),
        }),
    // a source that holds the elements `source` names (every one asked for when it is absent) and the entity types `types` names
    ...(options.lookups === false
      ? {}
      : {
          readSourceElements: async (scope: { mask: boolean }, refs: { entities: readonly { sourceId: string; entityType: string; stableId: string }[] }) => {
            lookups.push(refs.entities.map((ref) => `${ref.entityType}/${ref.stableId}`));
            const held = (ref: { entityType: string; stableId: string }): boolean => options.source === undefined || options.source.includes(`${ref.entityType}/${ref.stableId}`);
            return { nodes: refs.entities.filter(held).map((ref) => ({ ref, display: { title: `${ref.entityType} ${ref.stableId}`, type: ref.entityType }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } })), edges: [], unresolved: refs.entities.filter((ref) => !held(ref)).length, omitted: options.sourceOmits === true, notRetrieved: { value: 0, quality: 'exact', scope: 'coverage' }, uncounted: 0, mask: scope.mask } as never;
          },
        }),
    ...(options.types === undefined ? {} : { typeDescriptions: () => ({ entityTypes: (options.types ?? []).map((type) => ({ type, label: type, displayName: type, ...(options.keyed?.includes(type) === true ? { keyed: true } : {}) })), relationshipTypes: [] }) }),
    askRunner: (scope) => ({
      run: async (asked, runOptions) => {
        runs.push({ asked, options: runOptions, mask: scope.mask });
        return options.run === undefined ? { status: 'ok', result: okResult() } : options.run(runOptions?.continue === true);
      },
    }),
    body,
    ...over,
  });
  const over = (create: typeof createAskQuestionRoute): ExtensionRoute => (options.whole === true ? create(routeOptions) : overPermittedFolder(() => folder, (cut) => create({ ...routeOptions, folder: cut })));
  return { route: over(createAskQuestionRoute), continueRoute: over(createAskContinueRoute), events, rows, runs, lookups, classified, signals, logs, lost, durable, control, request };
}

const ASK = { sourceId: SOURCE, question: QUESTION };
const detailOf = (event: AuditEvent | undefined): Record<string, unknown> => (event?.detail !== undefined && 'askRun' in event.detail ? { ...event.detail.askRun } : {});
const refusalOf = async (promise: Promise<unknown>): Promise<ExtensionRefusalFields | undefined> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ExtensionRefusal) return { ...error } as unknown as ExtensionRefusalFields;
    throw error;
  }
  return undefined;
};

describe('a question of a template intent', () => {
  it('is classified, bound to the template and run once through the gate, and answered with its summary, one event and one row', async () => {
    const { route, request, events, rows, runs, classified } = await rig();
    const answer = (await route.handler(request(ASK))) as { answered: Record<string, unknown> };
    expect(runs).toEqual([{ asked: { templateId: 'shared-attribute', params: { ref: { entityType: 'widget', stableId: 'A-1' }, attributeType: 'shape', via: 'USES_SHAPE' } }, options: undefined, mask: false }]);
    expect(answer.answered).toMatchObject({ intent: 'shared', entities: { id: 'A-1' }, outcome: 'complete', result: { templateId: 'shared-attribute' } });
    expect(answer.answered['summary']).toBeDefined();
    expect(answer.answered['continueToken']).toBeUndefined();
    expect(classified).toEqual([{ sourceId: SOURCE, question: QUESTION, actorId: 'p-1', actorRole: 'investigator', traceId: 'tr-1', beforeRetry: expect.any(Function) }]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ action: 'ask.question', result: 'success', sourceId: SOURCE, actorId: 'p-1', resourceType: 'ask-intent', resourceRef: 'shared', traceId: 'tr-1' });
    expect(detailOf(events[0])).toMatchObject({ intent: 'shared', kind: 'template', outcome: 'complete', templateId: 'shared-attribute', rowCount: 2 });
    expect(detailOf(events[0])['paramsHash']).toMatch(/^[0-9a-f]{64}$/);
    expect(rows).toEqual([{ actorId: 'p-1', intent: 'shared', outcome: 'complete', rowCount: 2, elapsedMs: 0 }]);
    expect([detailOf(events[0])['patternId'], detailOf(events[0])['patternVersion']]).toEqual([undefined, undefined]);
  });

  it('refuses, before the runner and with one event, a value that does not fit the template, as invalid-inputs', async () => {
    const intents = { find: { parameters: ['q'], template: 'search', settings: { entityTypes: ['widget'], text: '$q' } } };
    const { route, request, runs, events, rows } = await rig({ intents, classify: async () => ({ ok: true, intent: 'find', entities: { q: 'x'.repeat(250) } }) });
    expect(await route.handler(request(ASK))).toEqual({ refused: expect.objectContaining({ cause: 'invalid-inputs', intent: 'find' }) });
    expect(runs).toEqual([]);
    expect(events).toHaveLength(1);
    expect(detailOf(events[0])).toMatchObject({ outcome: 'refused', cause: 'invalid-inputs' });
    expect(rows).toEqual([]);
  });

  it('answers with the label of the folder intent when it has one, and with none otherwise', async () => {
    const shared = { parameters: ['id'], template: 'shared-attribute', settings: { ref: { entityType: 'widget', stableId: '$id' }, attributeType: 'shape', via: 'USES_SHAPE' } };
    const labelled = await rig({ intents: { shared: { label: 'Accounts at the same bank', ...shared } }, classify: async () => ({ ok: true, intent: 'shared', entities: { id: 'A-1' } }) });
    expect(await labelled.route.handler(labelled.request(ASK))).toMatchObject({ answered: { intent: 'shared', label: 'Accounts at the same bank' } });
    const plain = await rig({ intents: { shared }, classify: async () => ({ ok: true, intent: 'shared', entities: { id: 'A-1' } }) });
    expect(await plain.route.handler(plain.request(ASK))).not.toHaveProperty('answered.label');
  });

  it('passes the mask of the request to the run', async () => {
    const { route, request, runs } = await rig();
    await route.handler(request({ ...ASK, mask: true }));
    expect(runs[0]?.mask).toBe(true);
  });

  it('writes events that hold no entity value, no question and no sentence', async () => {
    const { route, request, events } = await rig();
    await route.handler(request(ASK));
    expect(JSON.stringify(events)).not.toMatch(/A-1|A-2|SENTINEL|Which accounts|share a shape/);
  });

  it('has a parameter hash that differs for other values and does not hold them', async () => {
    const first = await rig();
    await first.route.handler(first.request(ASK));
    const second = await rig({ classify: async () => ({ ok: true, intent: 'shared', entities: { id: 'A-9' } }) });
    await second.route.handler(second.request(ASK));
    expect(detailOf(first.events[0])['paramsHash']).not.toBe(detailOf(second.events[0])['paramsHash']);
  });
});

describe("a question whose entities are not the intent's parameters", () => {
  it.each([
    ['missing', {}, 'missing-inputs', { parameters: ['id'], found: [], missing: ['id'] }],
    ['extra', { id: 'A-1', more: 'x' }, 'extra-inputs', { parameters: ['id'], found: ['id'], missing: [] }],
  ])('runs nothing and says which (%s)', async (_name, entities, cause, names) => {
    const { route, request, events, rows, runs } = await rig({ classify: async () => ({ ok: true, intent: 'shared', entities }) });
    const answer = await route.handler(request(ASK));
    expect(answer).toEqual({ refused: expect.objectContaining({ cause, intent: 'shared', ...names }) });
    expect(runs).toEqual([]);
    expect(rows).toEqual([]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ result: 'refused' });
    expect(detailOf(events[0])).toMatchObject({ intent: 'shared', outcome: 'refused', cause });
    expect(JSON.stringify([answer, events])).not.toContain('more');
  });
});

describe('a question the classifier refuses', () => {
  it.each(['no-intent', 'unknown-intent', 'bad-reply', 'model-declined', 'model-failed', 'no-ask-for-source'] as const)('answers the cause %s with its fixed sentence, one event and no run', async (cause) => {
    const { route, request, events, rows, runs } = await rig({ classify: async () => ({ ok: false, cause }) });
    const answer = (await route.handler(request(ASK))) as { refused: { cause: string; sentence: string } };
    expect(answer.refused.cause).toBe(cause);
    expect(answer.refused.sentence.length).toBeGreaterThan(5);
    expect(runs).toEqual([]);
    expect(rows).toEqual([]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ action: 'ask.question', result: 'refused' });
    expect(detailOf(events[0])).toMatchObject({ outcome: 'refused', cause });
  });

  it('is the unsupported refusal for the Community cause, with no event', async () => {
    const { route, request, events } = await rig({ classify: async () => ({ ok: false, cause: 'unavailable' }) });
    expect(await refusalOf(route.handler(request(ASK)))).toMatchObject({ code: 'ASK_UNSUPPORTED', reason: 'not-in-this-edition' });
    expect(events).toEqual([]);
  });

  it('is the audit-unavailable refusal when the classifier cannot write its event', async () => {
    const { route, request } = await rig({ classify: async () => Promise.reject(new AuditUnavailableError()) });
    expect(await refusalOf(route.handler(request(ASK)))).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  });
});

describe('a run the gate refuses', () => {
  it('is a failed run: recorded, audited and given back as the gate gives it', async () => {
    const { route, request, events, rows } = await rig({ run: () => ({ status: 'refused', refusal: { code: 'SOURCE_BUSY' } }) });
    expect(await refusalOf(route.handler(request(ASK)))).toMatchObject({ code: 'SOURCE_BUSY' });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ result: 'failed' });
    expect(detailOf(events[0])).toMatchObject({ outcome: 'failed', cause: 'source-busy' });
    expect(rows).toEqual([{ actorId: 'p-1', intent: 'shared', outcome: 'failed', rowCount: 0, elapsedMs: 0 }]);
  });

  it('answers an anchor that is not there as nothing found: audited as refused and with no row', async () => {
    const { route, request, events, rows } = await rig({ run: () => ({ status: 'refused', refusal: { code: 'NOT_FOUND' } }) });
    expect(await route.handler(request(ASK))).toEqual({ refused: expect.objectContaining({ cause: 'nothing-found', intent: 'shared' }) });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ result: 'refused' });
    expect(rows).toEqual([]);
  });
});

describe('the one access of a question', () => {
  it('is declared by both routes, so the application holds one decision for every read of them', async () => {
    const { route, continueRoute } = await rig();
    expect([route.oneDecision, continueRoute.oneDecision]).toEqual([true, true]);
  });

  const CHANGED: AskRun = { status: 'refused', refusal: { code: 'CONFLICT', reason: 'read-access-changed' } };
  const audited = (events: readonly AuditEvent[]) => events.map((event) => [event.result, detailOf(event)['outcome'], detailOf(event)['cause']]);

  it('audits a run refused for changed access as refused with its cause, and keeps its row as one the gate failed', async () => {
    const { route, request, events, rows } = await rig({ run: () => CHANGED });
    expect(await refusalOf(route.handler(request(ASK)))).toMatchObject({ code: 'CONFLICT', reason: 'read-access-changed' });
    expect(audited(events)).toEqual([['refused', 'refused', 'read-access-changed']]);
    expect(rows).toEqual([expect.objectContaining({ outcome: 'failed', rowCount: 0 })]);
  });

  it('audits a continued run refused for changed access the same way', async () => {
    const { route, continueRoute, request, events, rows } = await rig({ run: (continuing) => (continuing ? CHANGED : { status: 'ok', result: heavyResult() }) });
    const { answered } = (await route.handler(request(ASK))) as { answered: { continueToken: string; entities: Record<string, string> } };
    events.length = 0;
    expect(await refusalOf(continueRoute.handler(request({ sourceId: SOURCE, intent: 'shared', entities: answered.entities, continueToken: answered.continueToken })))).toMatchObject({ code: 'CONFLICT', reason: 'read-access-changed' });
    expect(audited(events)).toEqual([['refused', 'refused', 'read-access-changed']]);
    expect(rows).toEqual([expect.objectContaining({ outcome: 'failed', rowCount: 0 })]);
  });

  it('audits a lookup refused for changed access the same way, and lets the error go on as it was', async () => {
    const { route, request, events, rows, runs } = await rig({ types: ['widget'] });
    const changed = Object.assign(new Error('changed'), { code: 'CONFLICT', details: { reason: 'read-access-changed' } });
    await expect(route.handler(request(ASK, { readSourceElements: () => Promise.reject(changed) }))).rejects.toBe(changed);
    expect(events.map((event) => [event.result, detailOf(event)['cause']])).toEqual([['refused', 'read-access-changed']]);
    expect(rows).toEqual([expect.objectContaining({ outcome: 'failed' })]);
    expect(runs).toEqual([]);
  });

  const changedError = () => Object.assign(new Error('changed'), { code: 'CONFLICT', details: { reason: 'read-access-changed' } });

  it('audits as refused a question whose saved patterns cannot be listed under the access it started with, and classifies nothing', async () => {
    const { route, request, events, rows, classified } = await rig({ patterns: [] });
    const changed = changedError();
    await expect(route.handler(request(ASK, { askPatterns: () => Promise.reject(changed) }))).rejects.toBe(changed);
    expect(audited(events)).toEqual([['refused', 'refused', 'read-access-changed']]);
    expect([rows, classified]).toEqual([[], []]);
  });

  it('audits as refused a Continue whose source check finds the access changed, and runs nothing', async () => {
    const { route, continueRoute, request, events, runs } = await rig({ run: () => ({ status: 'ok', result: heavyResult() }) });
    const { answered } = (await route.handler(request(ASK))) as { answered: { continueToken: string; entities: Record<string, string> } };
    events.length = 0;
    const before = runs.length;
    const changed = changedError();
    await expect(continueRoute.handler(request({ sourceId: SOURCE, intent: 'shared', entities: answered.entities, continueToken: answered.continueToken }, { askSourceReadable: () => Promise.reject(changed) }))).rejects.toBe(changed);
    expect(events.map((event) => [event.action, event.result, detailOf(event)['cause']])).toEqual([['ask.continue', 'refused', 'read-access-changed']]);
    expect(runs).toHaveLength(before);
  });

  it('records a run as failed, and lets the failure go on, when whether the person may still read cannot be told', async () => {
    const { route, request, events, rows } = await rig({ run: () => ({ status: 'refused', refusal: { code: 'NOT_FOUND' } }) });
    const failure = new Error('the policy is down');
    await expect(route.handler(request(ASK, { sourceReadable: () => Promise.reject(failure) }))).rejects.toBe(failure);
    expect(events.map((event) => [event.result, detailOf(event)['cause']])).toEqual([['failed', 'internal-error']]);
    expect(rows).toEqual([expect.objectContaining({ outcome: 'failed' })]);
  });

  it('answers NOT_FOUND of a source the person can no longer read as that, not as nothing found', async () => {
    const { route, request, events } = await rig({ run: () => ({ status: 'refused', refusal: { code: 'NOT_FOUND' } }) });
    expect(await refusalOf(route.handler(request(ASK, { sourceReadable: async () => false })))).toMatchObject({ code: 'NOT_FOUND' });
    expect(events.map((event) => [event.result, detailOf(event)['cause']])).toEqual([['failed', 'not-found']]);
  });
});

describe('what comes before a question is classified', () => {
  it('gives the classifier what is hidden from the person on the source, so that no text of the operator that names it is sent', async () => {
    const hidden = hiddenBeside({ entityTypes: ['gizmo'], relationshipTypes: [], names: ['gizmo'] });
    const { route, request, classified } = await rig();
    await route.handler(request(ASK, { hiddenTypes: (sourceId) => (sourceId === SOURCE ? hidden : undefined) }));
    expect(classified).toEqual([expect.objectContaining({ hidden })]);
  });

  it('refuses a source the person may not read before the classifier is asked', async () => {
    const { route, request, classified, events } = await rig({ readable: false });
    const refused = await refusalOf(route.handler(request(ASK)));
    expect((refused as { code?: string } | undefined)?.code).toBe('NOT_FOUND');
    expect(classified).toEqual([]);
    expect(events).toEqual([]);
  });

  it.each(['askRunner', 'signText', 'askSourceReadable'] as const)('is the unsupported refusal when the application gives no %s', async (name) => {
    const { route, request } = await rig();
    expect(await refusalOf(route.handler(request(ASK, { [name]: undefined })))).toMatchObject({ code: 'ASK_UNSUPPORTED' });
  });

  it('withholds the answer when its event cannot be written, and writes no run record', async () => {
    const { route, request, rows } = await rig({ sink: 'fails' });
    expect(await refusalOf(route.handler(request(ASK)))).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(rows).toHaveLength(0);
  });

  it('hands the abort signal of the request to the classifier', async () => {
    const { route, request, signals } = await rig();
    const controller = new AbortController();
    await route.handler(request(ASK, { caseSummarizer: UNAVAILABLE_SUMMARIZER, signal: controller.signal }));
    expect(signals).toEqual([controller.signal]);
  });
});

const fileQueryResult = (): AskRunResult =>
  ({ templateId: 'file-query', result: { status: 'ok', intent: 'byId', count: { quality: 'exact', value: 2, scope: 'rows' }, nodes: [node('A-1'), node('A-2')], edges: [], notices: [], warnings: [] } }) as AskRunResult;

describe('a file-query intent', () => {
  const ask = { classify: async (): Promise<AskClassification> => ({ ok: true, intent: 'byId', entities: { id: 'A-1' } }) };

  it('runs the query of the folder through the runner with the entities as its values, and answers with its summary, one event with the query hash and one row', async () => {
    const { route, request, runs, events, rows } = await rig({ ...ask, run: () => ({ status: 'ok', result: fileQueryResult() }) });
    const answer = (await route.handler(request(ASK))) as { answered: Record<string, unknown> };
    expect(runs).toEqual([{ asked: { fileQuery: { intent: 'byId', values: { id: 'A-1' } } }, options: undefined, mask: false }]);
    expect(answer.answered).toMatchObject({ intent: 'byId', entities: { id: 'A-1' }, outcome: 'complete', result: { templateId: 'file-query' } });
    expect(answer.answered['summary']).toBeDefined();
    expect(events).toHaveLength(1);
    expect(detailOf(events[0])).toMatchObject({ intent: 'byId', kind: 'query', outcome: 'complete', rowCount: 2 });
    expect(detailOf(events[0])['querySha256']).toMatch(/^[0-9a-f]{64}$/);
    expect(detailOf(events[0])['templateId']).toBeUndefined();
    expect(JSON.stringify(events)).not.toMatch(/A-1|A-2|SENTINEL/);
    expect(rows).toEqual([{ actorId: 'p-1', intent: 'byId', outcome: 'complete', rowCount: 2, elapsedMs: 0 }]);
  });

  it('answers nothing found, audited as refused with no row, when the query returned no node and no relationship', async () => {
    const empty = { templateId: 'file-query', result: { status: 'ok', intent: 'byId', count: { quality: 'exact', value: 0, scope: 'rows' }, nodes: [], edges: [], notices: [], warnings: [] } } as AskRunResult;
    const { route, request, events, rows } = await rig({ ...ask, run: () => ({ status: 'ok', result: empty }) });
    expect(await route.handler(request(ASK))).toEqual({ refused: expect.objectContaining({ cause: 'nothing-found', intent: 'byId' }) });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ result: 'refused' });
    expect(detailOf(events[0])).toMatchObject({ kind: 'query', outcome: 'refused', cause: 'nothing-found', rowCount: 0 });
    expect(rows).toEqual([]);
  });

  it('is partial when the read was cut', async () => {
    const cut = { templateId: 'file-query', result: { ...(fileQueryResult() as { result: object }).result, count: { quality: 'lowerBound', value: 50, scope: 'rows' }, notices: [{ code: 'readBounded' }] } } as AskRunResult;
    const { route, request, events } = await rig({ ...ask, run: () => ({ status: 'ok', result: cut }) });
    const answer = (await route.handler(request(ASK))) as { answered: { outcome: string; continueToken?: string } };
    expect(answer).toMatchObject({ answered: { outcome: 'partial' } });
    // a read cut at its bound is partial and complete in itself: only a heavy stop carries a token to continue with
    expect(answer.answered.continueToken).toBeUndefined();
    expect(events[0]).toMatchObject({ result: 'partial' });
  });

  it('refuses missing or extra entities before the runner, as for a template', async () => {
    const { route, request, runs } = await rig({ classify: async () => ({ ok: true, intent: 'byId', entities: { id: 'A-1', more: 'x' } }) });
    const answer = await route.handler(request(ASK));
    expect(answer).toEqual({ refused: expect.objectContaining({ cause: 'extra-inputs', intent: 'byId', found: ['id'] }) });
    expect(JSON.stringify(answer)).not.toContain('more');
    expect(runs).toEqual([]);
  });

  it.each(['file-query-text', 'file-query-intent', 'file-query-values', 'file-query-result', 'file-query-masked', 'file-query-restricted'] as const)('gives back the refusal of the gate rule that refused the query (%s), and records it as refused with that reason; the row of the run, which knows no refusal, is failed', async (reason) => {
    const { route, request, events, rows } = await rig({ ...ask, run: () => ({ status: 'refused', refusal: { code: 'INVALID_REQUEST', reason } }) });
    expect(await refusalOf(route.handler(request(ASK)))).toMatchObject({ code: 'INVALID_REQUEST', reason });
    expect(events[0]).toMatchObject({ result: 'refused' });
    expect(detailOf(events[0])).toMatchObject({ kind: 'query', outcome: 'refused', cause: reason });
    expect(rows).toEqual([{ actorId: 'p-1', intent: 'byId', outcome: 'failed', rowCount: 0, elapsedMs: 0 }]);
  });

  it.each([
    ['parameters the service refuses', { code: 'INVALID_REQUEST' as const, reason: 'invalid-request' }, 'invalid-request'],
    ['a refusal of another code', { code: 'QUERY_TIMEOUT' as const }, 'query-timeout'],
  ])('records %s as failed, as before', async (_name, refusalFields, cause) => {
    const { route, request, events } = await rig({ ...ask, run: () => ({ status: 'refused', refusal: refusalFields as never }) });
    await refusalOf(route.handler(request(ASK)));
    expect(events[0]).toMatchObject({ result: 'failed' });
    expect(detailOf(events[0])).toMatchObject({ outcome: 'failed', cause });
  });
});

describe('a run that fails without being refused by the gate', () => {
  const failing = (code?: string) => (): never => {
    throw code === undefined ? new Error('SENTINEL-DRIVER-TEXT') : Object.assign(new Error('SENTINEL-DRIVER-TEXT'), { code });
  };

  it.each([
    ['an error with a code of the product', 'INTERNAL_ERROR', 'internal-error'],
    ['a timeout', 'QUERY_TIMEOUT', 'query-timeout'],
    ['an error with no code', undefined, 'internal-error'],
    ['an error with a code the product does not know', 'DRIVER_FAILURE', 'internal-error'],
  ])('writes the question\'s event as failed with the cause, and the row as failed, then fails the call with the same error: %s', async (_name, code, cause) => {
    const rigged = await rig({ run: failing(code) });
    const error = await rigged.route.handler(rigged.request(ASK)).then(() => undefined, (thrown: unknown) => thrown);
    expect((error as Error).message).toBe('SENTINEL-DRIVER-TEXT');
    expect(rigged.events).toHaveLength(1);
    expect(rigged.events[0]).toMatchObject({ action: 'ask.question', result: 'failed', sourceId: SOURCE });
    expect(detailOf(rigged.events[0])).toMatchObject({ intent: 'shared', kind: 'template', outcome: 'failed', cause, templateId: 'shared-attribute' });
    expect(detailOf(rigged.events[0])['paramsHash']).toMatch(/^[0-9a-f]{64}$/);
    expect(rigged.rows).toEqual([{ actorId: 'p-1', intent: 'shared', outcome: 'failed', rowCount: 0, elapsedMs: 0 }]);
    expect(JSON.stringify([rigged.events, rigged.rows])).not.toMatch(/SENTINEL-DRIVER-TEXT|A-1/);
  });

  it('records a failed file query the same way, with the hash of its query and no value', async () => {
    const rigged = await rig({ classify: async () => ({ ok: true, intent: 'byId', entities: { id: 'SECRET-ID' } }), run: failing('INTERNAL_ERROR') });
    await expect(rigged.route.handler(rigged.request(ASK))).rejects.toThrow('SENTINEL-DRIVER-TEXT');
    expect(detailOf(rigged.events[0])).toMatchObject({ kind: 'query', outcome: 'failed', cause: 'internal-error' });
    expect(detailOf(rigged.events[0])['querySha256']).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify([rigged.events, rigged.rows])).not.toContain('SECRET-ID');
  });

  it('gives the audit failure in place of the failure of the run when the event cannot be written either, with nothing of the run', async () => {
    const rigged = await rig({ sink: 'fails', run: failing('INTERNAL_ERROR') });
    const refused = await refusalOf(rigged.route.handler(rigged.request(ASK)));
    expect(refused).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(JSON.stringify(refused)).not.toContain('SENTINEL-DRIVER-TEXT');
  });

  const restricted = (): AskRun => ({ status: 'refused', refusal: { code: 'INVALID_REQUEST', reason: 'file-query-restricted' } });

  it('keeps the refusal of a restricted person\'s query file when the event of the question cannot be written, and records the loss', async () => {
    const rigged = await rig({ classify: async () => ({ ok: true, intent: 'byId', entities: { id: 'A-1' } }), run: restricted, durable: 'fails' });
    expect(await refusalOf(rigged.route.handler(rigged.request(ASK)))).toMatchObject({ code: 'INVALID_REQUEST', reason: 'file-query-restricted' });
    expect(rigged.lost).not.toEqual([]);
  });

  it('keeps that refusal for a continued run too', async () => {
    const rigged = await rig({ run: (continuing) => (continuing ? restricted() : { status: 'ok', result: heavyResult() }) });
    const first = (await rigged.route.handler(rigged.request(ASK))) as { answered: { continueToken: string } };
    rigged.control.durable = 'fails';
    const body = { sourceId: SOURCE, intent: 'shared', entities: { id: 'A-1' }, continueToken: first.answered.continueToken };
    expect(await refusalOf(rigged.continueRoute.handler(rigged.request(body)))).toMatchObject({ code: 'INVALID_REQUEST', reason: 'file-query-restricted' });
  });

  it('records a failed continue as ask.continue', async () => {
    const heavy = await rig({ run: (continuing) => (continuing ? failing('INTERNAL_ERROR')() : { status: 'ok', result: heavyResult() }) });
    const first = (await heavy.route.handler(heavy.request(ASK))) as { answered: { continueToken: string } };
    const body = { sourceId: SOURCE, intent: 'shared', entities: { id: 'A-1' }, continueToken: first.answered.continueToken };
    await expect(heavy.continueRoute.handler(heavy.request(body))).rejects.toThrow('SENTINEL-DRIVER-TEXT');
    expect(heavy.events.map((event) => [event.action, event.result])).toEqual([['ask.question', 'partial'], ['ask.continue', 'failed']]);
    expect(heavy.rows).toEqual([{ actorId: 'p-1', intent: 'shared', outcome: 'failed', rowCount: 0, elapsedMs: 0 }]);
  });
});

describe('a result that stops as heavy, and Continue', () => {
  async function heavyAnswer() {
    const rigged = await rig({ run: (continuing) => ({ status: 'ok', result: continuing ? okResult() : heavyResult() }) });
    const first = (await rigged.route.handler(rigged.request(ASK))) as { answered: { continueToken: string; summary?: unknown; outcome: string } };
    return { rigged, first };
  }
  const continueBody = (token: string, over: Record<string, unknown> = {}) => ({ sourceId: SOURCE, intent: 'shared', entities: { id: 'A-1' }, continueToken: token, ...over });

  it('stops with a token and no summary, partial, and writes an event but no row', async () => {
    const { rigged, first } = await heavyAnswer();
    expect(first.answered.outcome).toBe('partial');
    expect(first.answered.continueToken).toMatch(/^[0-9]{13}\.[0-9a-f]{64}\.[0-9a-f]{64}$/);
    expect(first.answered.summary).toBeUndefined();
    expect(rigged.events).toHaveLength(1);
    expect(rigged.events[0]).toMatchObject({ result: 'partial' });
    expect(rigged.rows).toEqual([]);
  });

  it('is continued by the token, with no classification, the page summarized, its own event and its row, and the token may be used again', async () => {
    const { rigged, first } = await heavyAnswer();
    const classifiedBefore = rigged.classified.length;
    for (let round = 0; round < 2; round += 1) {
      const answer = (await rigged.continueRoute.handler(rigged.request(continueBody(first.answered.continueToken)))) as { answered: { outcome: string; summary?: unknown } };
      expect(answer.answered.outcome).toBe('complete');
      expect(answer.answered.summary).toBeDefined();
    }
    expect(rigged.classified.length).toBe(classifiedBefore);
    expect(rigged.runs.map((run) => run.options)).toEqual([undefined, { continue: true }, { continue: true }]);
    expect(rigged.events.map((event) => event.action)).toEqual(['ask.question', 'ask.continue', 'ask.continue']);
    expect(rigged.rows).toHaveLength(2);
  });

  it.each([
    ['another intent', { intent: 'byId' }],
    ['other entities', { entities: { id: 'A-2' } }],
    ['another source', { sourceId: 'other' }],
    ['the other mask', { mask: true }],
    ['an intent not in the folder', { intent: 'gone' }],
  ])('refuses a token used with %s, runs nothing and writes an event with the refusal', async (_name, over) => {
    const { rigged, first } = await heavyAnswer();
    const eventsBefore = rigged.events.length;
    const runsBefore = rigged.runs.length;
    expect(await refusalOf(rigged.continueRoute.handler(rigged.request(continueBody(first.answered.continueToken, over))))).toMatchObject({ code: 'INVALID_REQUEST', reason: 'continue-invalid' });
    expect(rigged.runs.length).toBe(runsBefore);
    expect(rigged.events.length).toBe(eventsBefore + 1);
    expect(rigged.events.at(-1)).toMatchObject({ action: 'ask.continue', result: 'refused' });
  });

  it('refuses a token after the definition of its intent changed, and writes an event with no source', async () => {
    const { rigged, first } = await heavyAnswer();
    const changed = makeAskFolder([SOURCE]);
    writeFileSync(join(changed, SOURCE, 'intents.json'), JSON.stringify({ shared: { parameters: ['id'], template: 'shared-attribute', settings: { ref: { entityType: 'widget', stableId: '$id' }, attributeType: 'shape', via: 'USES_SHAPE', limit: 5 } } }));
    const reloaded = await loadAskFolder({ folder: changed, sourceIds: [SOURCE] }).then((loaded) => (loaded.ok ? loaded.folder : undefined));
    expect(reloaded?.intent(SOURCE, 'shared')).toBeDefined();
    const other = createAskContinueRoute({ folder: () => reloaded, runs: () => undefined, logger: () => undefined, durable: () => rigged.durable, now: () => NOW });
    expect(await refusalOf(other.handler(rigged.request(continueBody(first.answered.continueToken))))).toMatchObject({ reason: 'continue-invalid' });
    expect(rigged.events.at(-1)).toMatchObject({ action: 'ask.continue', result: 'refused' });
    expect(rigged.events.at(-1)?.sourceId).toBeUndefined();
  });

  it.each([
    ['another role', { policyVersion: () => Promise.resolve('viewer.g1.s0.m0') }],
    ['another grant of sensitive values', { policyVersion: () => Promise.resolve('investigator.g1.s1.m0') }],
    ['another masking by the policy', { policyVersion: () => Promise.resolve('investigator.g1.s0.m1') }],
    ['a removed source', { sourceIdentity: () => '' }],
    ['a re-pointed source', { sourceIdentity: () => 'another-identity' }],
  ])('refuses a token issued before %s, runs nothing and writes an event with the refusal', async (_name, access) => {
    const { rigged, first } = await heavyAnswer();
    const runsBefore = rigged.runs.length;
    expect(await refusalOf(rigged.continueRoute.handler(rigged.request(continueBody(first.answered.continueToken), access)))).toMatchObject({ code: 'INVALID_REQUEST', reason: 'continue-invalid' });
    expect(rigged.runs).toHaveLength(runsBefore);
    expect(rigged.events.at(-1)).toMatchObject({ action: 'ask.continue', result: 'refused' });
  });

  it('reads nothing of the mapping for a token that is not the person’s own', async () => {
    const { rigged, first } = await heavyAnswer();
    let reads = 0;
    const late = createAskContinueRoute({ folder: () => void (reads += 1), runs: () => undefined, logger: () => undefined, durable: () => rigged.durable, now: () => NOW });
    const token = first.answered.continueToken;
    const forged = `${token.slice(0, -1)}${token.endsWith('0') ? '1' : '0'}`;
    expect(await refusalOf(late.handler(rigged.request(continueBody(forged))))).toMatchObject({ code: 'INVALID_REQUEST', reason: 'continue-invalid' });
    expect(reads).toBe(0);
    // the person's own token is what has the mapping read
    await refusalOf(late.handler(rigged.request(continueBody(token))));
    expect(reads).toBe(1);
  });

  it.each([
    ['under the access the token was issued under', 'investigator.g1.s0.m0'],
    ['once only the count of their grants moved', 'investigator.g2.s0.m0'],
  ])('continues %s', async (_name, now) => {
    const rigged = await rig({ run: (continuing) => ({ status: 'ok', result: continuing ? okResult() : heavyResult() }) });
    const signedIn = { policyVersion: () => Promise.resolve('investigator.g1.s0.m0') };
    const first = (await rigged.route.handler(rigged.request(ASK, signedIn))) as { answered: { continueToken: string } };
    await expect(rigged.continueRoute.handler(rigged.request(continueBody(first.answered.continueToken), { policyVersion: () => Promise.resolve(now) }))).resolves.toMatchObject({ answered: { outcome: 'complete' } });
  });

  it.each([
    ['a source that is configured', SOURCE],
    ['one that is not', 'other'],
  ])('refuses a person who no longer holds the source as for any read of it, for %s, and runs nothing', async (_name, sourceId) => {
    const { rigged, first } = await heavyAnswer();
    const runsBefore = rigged.runs.length;
    const lost = { sourceGranted: async () => false, askSourceReadable: async () => Promise.reject(new ExtensionRefusal({ code: 'NOT_FOUND' })) };
    expect(await refusalOf(rigged.continueRoute.handler(rigged.request(continueBody(first.answered.continueToken, { sourceId }), lost)))).toMatchObject({ code: 'NOT_FOUND' });
    expect(rigged.runs).toHaveLength(runsBefore);
  });

  it('runs nothing when the access cannot be decided', async () => {
    const { rigged, first } = await heavyAnswer();
    const runsBefore = rigged.runs.length;
    await expect(rigged.continueRoute.handler(rigged.request(continueBody(first.answered.continueToken), { policyVersion: () => Promise.reject(new Error('no decision')) }))).rejects.toThrow('no decision');
    expect(rigged.runs).toHaveLength(runsBefore);
  });

  it('refuses a token of another person and an expired one', async () => {
    const { rigged, first } = await heavyAnswer();
    expect(await refusalOf(rigged.continueRoute.handler(rigged.request(continueBody(first.answered.continueToken), { principalId: 'p-2' })))).toMatchObject({ reason: 'continue-invalid' });
    const late = createAskContinueRoute({ folder: () => undefined, runs: () => undefined, logger: () => undefined, durable: () => rigged.durable, now: () => NOW + 16 * 60 * 1000 });
    expect(await refusalOf(late.handler(rigged.request(continueBody(first.answered.continueToken))))).toMatchObject({ reason: 'continue-invalid' });
  });

  it('refuses before anything when the application gives no signing capability, and a source the person may not read after the token', async () => {
    const { rigged, first } = await heavyAnswer();
    expect(await refusalOf(rigged.continueRoute.handler(rigged.request(continueBody(first.answered.continueToken), { signText: undefined })))).toMatchObject({ code: 'ASK_UNSUPPORTED' });
    const closed = await rig({ readable: false });
    expect(await refusalOf(closed.continueRoute.handler(closed.request(continueBody(first.answered.continueToken))))).toMatchObject({ code: 'NOT_FOUND' });
  });
});

const PATTERN_HELD = '0195a000-0000-7000-8000-000000000001';
const PATTERN_ASKED = '0195a000-0000-7000-8000-000000000002';
const offerOf = (id: string, startingEntity: 'held' | 'asked', name: string, version = 3): AskPatternOffer => ({
  id,
  version,
  name,
  projection: { kind: 'definition', anchorType: 'widget', startingEntity, steps: [{ relationshipTypes: ['link_a'], direction: 'out', arrivesAt: 'gadget', conditions: [], windowed: false }] },
});
const HELD = offerOf(PATTERN_HELD, 'held', 'SECRET-HELD-NAME');
const ASKED = offerOf(PATTERN_ASKED, 'asked', 'SECRET-ASKED-NAME', 2);
const savedResult = (): AskRunResult => ({ templateId: 'saved-pattern', result: (okResult() as { result: unknown }).result }) as AskRunResult;
const savedHeavy = (): AskRunResult => ({ templateId: 'saved-pattern', result: (heavyResult() as { result: unknown }).result }) as AskRunResult;
const asks = (entities: Record<string, string>) => ({ classify: async (): Promise<AskClassification> => ({ ok: true, intent: 'saved-pattern', entities }) });
const everything = (value: unknown): string => JSON.stringify(value);
const SECRETS = /SECRET-HELD-NAME|SECRET-ASKED-NAME|SECRET-ANCHOR/;
/** Nothing the person typed or named (a label, an anchor) is in an event, a row, a log line or a refusal. */
const expectNoLeak = (rigged: { events: unknown; rows: unknown; logs: unknown }, ...more: unknown[]): void => void expect(everything([rigged.events, rigged.rows, rigged.logs, ...more])).not.toMatch(SECRETS);

describe('a question that names a saved pattern', () => {
  const patterns = [HELD, ASKED];

  it('shows the classifier the catalog of the caller’s patterns, with names and descriptions and no id or version', async () => {
    const { route, request, classified } = await rig({ patterns, ...asks({ pattern: 'pat_1' }) });
    await route.handler(request(ASK));
    const catalog = (classified[0] as { patternCatalog?: string }).patternCatalog ?? '';
    expect(catalog).toContain('SECRET-HELD-NAME');
    expect(catalog).toContain('SECRET-ASKED-NAME');
    expect(catalog).not.toMatch(/0195a000|version/i);
  });

  it('runs a held pattern with its id and version through the runner, and answers with the pattern’s id, its label and the summary', async () => {
    const { route, request, runs, events, rows } = await rig({ patterns: [HELD], ...asks({ pattern: 'pat_1' }), run: () => ({ status: 'ok', result: savedResult() }) });
    const answer = (await route.handler(request(ASK))) as { answered: Record<string, unknown> };
    expect(runs).toEqual([{ asked: { templateId: 'saved-pattern', params: { patternId: PATTERN_HELD, patternVersion: 3 } }, options: undefined, mask: false }]);
    expect(answer.answered).toMatchObject({ intent: 'saved-pattern', entities: { pattern: PATTERN_HELD }, outcome: 'complete', patternName: 'SECRET-HELD-NAME', result: { templateId: 'saved-pattern' } });
    expect(answer.answered['summary']).toBeDefined();
    expect(events).toHaveLength(1);
    expect(detailOf(events[0])).toMatchObject({ intent: 'saved-pattern', kind: 'template', outcome: 'complete', templateId: 'saved-pattern', patternId: PATTERN_HELD, patternVersion: 3, rowCount: 2 });
    expect(detailOf(events[0])['paramsHash']).toMatch(/^[0-9a-f]{64}$/);
    expect(rows).toEqual([{ actorId: 'p-1', intent: 'saved-pattern', outcome: 'complete', rowCount: 2, elapsedMs: 0 }]);
  });

  it('runs an asked pattern with the anchor as a reference of the type the pattern starts at, never a type from the reply', async () => {
    const { route, request, runs } = await rig({ patterns: [ASKED], ...asks({ pattern: 'pat_1', anchor: 'SECRET-ANCHOR' }), run: () => ({ status: 'ok', result: savedResult() }) });
    await route.handler(request(ASK));
    expect(runs[0]?.asked).toEqual({ templateId: 'saved-pattern', params: { patternId: PATTERN_ASKED, patternVersion: 2, ref: { entityType: 'widget', stableId: 'SECRET-ANCHOR' } } });
  });

  it('keeps the typed name and the anchor out of every event, row and log line', async () => {
    const rigged = await rig({ patterns: [ASKED], ...asks({ pattern: 'pat_1', anchor: 'SECRET-ANCHOR' }), run: () => ({ status: 'ok', result: savedResult() }) });
    await rigged.route.handler(rigged.request(ASK));
    expectNoLeak(rigged);
  });

  it.each([
    ['a key that is not in the catalog', { pattern: 'pat_9' }, 'nothing-found'],
    ['an id instead of a key', { pattern: PATTERN_HELD }, 'nothing-found'],
    ['no pattern', { anchor: 'x' }, 'missing-inputs'],
    ['an anchor for a held pattern', { pattern: 'pat_1', anchor: 'SECRET-ANCHOR' }, 'extra-inputs'],
  ])('refuses %s before the runner, with one event and no row', async (_name, entities, cause) => {
    const rigged = await rig({ patterns: [HELD], ...asks(entities) });
    const { route, request, runs, events, rows } = rigged;
    const answer = await route.handler(request(ASK));
    expect(answer).toEqual({ refused: expect.objectContaining({ cause }) });
    expectNoLeak(rigged, answer);
    expect(runs).toEqual([]);
    expect(events).toHaveLength(1);
    expect(detailOf(events[0])).toMatchObject({ outcome: 'refused', cause });
    expect(detailOf(events[0])['patternName']).toBeUndefined();
    if (cause === 'nothing-found') expect([detailOf(events[0])['patternId'], detailOf(events[0])['patternVersion']]).toEqual([undefined, undefined]);
    expect(rows).toEqual([]);
  });

  it('asks for the anchor of an asked pattern, naming the inputs', async () => {
    const rigged = await rig({ patterns: [ASKED], ...asks({ pattern: 'pat_1' }) });
    const answer = await rigged.route.handler(rigged.request(ASK));
    expect(answer).toEqual({ refused: expect.objectContaining({ cause: 'missing-inputs', parameters: ['pattern', 'anchor'], missing: ['anchor'] }) });
    expectNoLeak(rigged, answer);
  });

  it('is an unknown intent when the application lists no patterns, and the classifier is shown no catalog', async () => {
    const { route, request, classified } = await rig({ ...asks({ pattern: 'pat_1' }) });
    expect(await route.handler(request(ASK))).toEqual({ refused: expect.objectContaining({ cause: 'unknown-intent' }) });
    expect((classified[0] as { patternCatalog?: string }).patternCatalog).toBeUndefined();
  });

  it('fails as the application’s error, with no model call and no event, when the patterns cannot be listed', async () => {
    const { route, request, classified, events } = await rig({ patterns: [HELD], ...asks({ pattern: 'pat_1' }) });
    const failing = request(ASK, { askPatterns: async () => Promise.reject(new ExtensionRefusal({ code: 'NOT_FOUND' })) });
    expect(await refusalOf(route.handler(failing))).toMatchObject({ code: 'NOT_FOUND' });
    expect(classified).toEqual([]);
    expect(events).toEqual([]);
  });

  it('answers nothing found, with no row, when the pattern is gone by the time it runs, and records a failed run for a conflict', async () => {
    const gone = await rig({ patterns: [HELD], ...asks({ pattern: 'pat_1' }), run: () => ({ status: 'refused', refusal: { code: 'NOT_FOUND' } }) });
    expect(await gone.route.handler(gone.request(ASK))).toEqual({ refused: expect.objectContaining({ cause: 'nothing-found' }) });
    expect(gone.rows).toEqual([]);
    const changed = await rig({ patterns: [HELD], ...asks({ pattern: 'pat_1' }), run: () => ({ status: 'refused', refusal: { code: 'CONFLICT', reason: 'pattern-changed' } }) });
    expect(await refusalOf(changed.route.handler(changed.request(ASK)))).toMatchObject({ code: 'CONFLICT', reason: 'pattern-changed' });
    expect(changed.rows).toEqual([{ actorId: 'p-1', intent: 'saved-pattern', outcome: 'failed', rowCount: 0, elapsedMs: 0 }]);
    expect(detailOf(changed.events[0])).toMatchObject({ outcome: 'failed', cause: 'conflict', patternId: PATTERN_HELD, patternVersion: 3 });
    expectNoLeak(changed);
    expectNoLeak(gone);
  });

  describe('that stops as heavy', () => {
    const continueBody = (token: string, over: Record<string, unknown> = {}) => ({ sourceId: SOURCE, intent: 'saved-pattern', entities: { pattern: PATTERN_HELD }, continueToken: token, ...over });
    async function stopped(offers: readonly AskPatternOffer[] = [HELD], entities: Record<string, string> = { pattern: 'pat_1' }) {
      const rigged = await rig({ patterns: offers, ...asks(entities), run: (continuing) => ({ status: 'ok', result: continuing ? savedResult() : savedHeavy() }) });
      const first = (await rigged.route.handler(rigged.request(ASK))) as { answered: { continueToken: string; entities: unknown; patternName: string; summary?: unknown } };
      return { rigged, first };
    }

    it('answers the stop with a token, no summary and no row, and Continue runs the pattern for a page without a model call, naming it', async () => {
      const { rigged, first } = await stopped();
      expect(first.answered.continueToken).toMatch(/^[0-9]{13}\.[0-9a-f]{64}\.[0-9a-f]{64}$/);
      expect(first.answered.summary).toBeUndefined();
      expect(rigged.rows).toEqual([]);
      const classifiedBefore = rigged.classified.length;
      const page = (await rigged.continueRoute.handler(rigged.request(continueBody(first.answered.continueToken)))) as { answered: Record<string, unknown> };
      expect(page.answered).toMatchObject({ outcome: 'complete', patternName: 'SECRET-HELD-NAME', entities: { pattern: PATTERN_HELD } });
      expect(rigged.runs.map((run) => run.options)).toEqual([undefined, { continue: true }]);
      expect(rigged.classified.length).toBe(classifiedBefore);
      expect(rigged.events.map((event) => event.action)).toEqual(['ask.question', 'ask.continue']);
      expect(everything(rigged.events)).not.toContain('SECRET-HELD-NAME');
    });

    it('continues an asked pattern with the anchor as a reference of the type the pattern starts at, and names the anchor in the entities of the page', async () => {
      const { rigged, first } = await stopped([ASKED], { pattern: 'pat_1', anchor: 'SECRET-ANCHOR' });
      const body = continueBody(first.answered.continueToken, { entities: { pattern: PATTERN_ASKED, anchor: 'SECRET-ANCHOR' } });
      const page = (await rigged.continueRoute.handler(rigged.request(body))) as { answered: Record<string, unknown> };
      expect(page.answered).toMatchObject({ outcome: 'complete', patternName: 'SECRET-ASKED-NAME', entities: { pattern: PATTERN_ASKED, anchor: 'SECRET-ANCHOR' } });
      expect(rigged.runs[1]).toMatchObject({ asked: { templateId: 'saved-pattern', params: { patternId: PATTERN_ASKED, patternVersion: 2, ref: { entityType: 'widget', stableId: 'SECRET-ANCHOR' } } }, options: { continue: true } });
      expectNoLeak(rigged);
    });

    it('refuses the token after the pattern was edited, and a pattern that is gone or an id that is not one, with an event that names no source', async () => {
      const { rigged, first } = await stopped();
      const token = first.answered.continueToken;
      const edited = { ...HELD, version: 4 };
      const cases: [string, Partial<ExtensionRequest>, Record<string, unknown>?][] = [
        ['edited', { askPatternFind: async () => edited }],
        ['gone', { askPatternFind: async () => undefined }],
        ['not an id', {}, { entities: { pattern: 'pat_1' } }],
      ];
      for (const [name, over, body] of cases) {
        expect(await refusalOf(rigged.continueRoute.handler(rigged.request(continueBody(token, body), over))), name).toMatchObject({ code: 'INVALID_REQUEST', reason: 'continue-invalid' });
        expect(rigged.events.at(-1), name).toMatchObject({ action: 'ask.continue', result: 'refused' });
        expect(rigged.events.at(-1)?.sourceId, name).toBeUndefined();
      }
      expect(rigged.runs).toHaveLength(1);
      let finds = 0;
      const counting = { askPatternFind: async (_sourceId: string, id: string) => ((finds += 1), id === PATTERN_HELD ? HELD : undefined) };
      const forged = `${token.slice(0, -1)}${token.endsWith('0') ? '1' : '0'}`;
      // a token that is not the person's own for this request reads no saved pattern: forged, sent under the other mask, or by someone whose access differs
      for (const [body, over] of [[continueBody(forged), {}], [continueBody(token, { mask: true }), {}], [continueBody(token), { principalId: 'p-2' }], [continueBody(token), { policyVersion: () => Promise.resolve('changed') }], [continueBody(token), { sourceIdentity: () => 'another' }], [continueBody(forged), { askPatternFind: async () => undefined }]] as const) {
        expect(await refusalOf(rigged.continueRoute.handler(rigged.request(body, { ...counting, ...over })))).toMatchObject({ reason: 'continue-invalid' });
      }
      expect(finds).toBe(0);
      expect(await refusalOf(rigged.continueRoute.handler(rigged.request(continueBody(token, { entities: { pattern: 'pat_1' } }), counting)))).toMatchObject({ reason: 'continue-invalid' });
      expect(finds).toBe(0);
      expectNoLeak(rigged);
      expect(await refusalOf(rigged.continueRoute.handler(rigged.request(continueBody(token), { askPatternFind: undefined })))).toMatchObject({ code: 'ASK_UNSUPPORTED' });
    });

    it.each([
      // a refusal of access is recorded by the look that refused, and a lost record of it cannot be recorded again
      ['a lost grant', Object.assign(new Error('refused'), { code: 'NOT_FOUND' }), 0],
      ['an event that could not be written', Object.assign(new Error('unrecorded'), { code: 'AUDIT_UNAVAILABLE' }), 0],
      ['a check that could not be made', Object.assign(new Error('fault'), { code: 'INTERNAL_ERROR' }), 0],
      ['a store that is down', new Error('down'), 0],
      ['a change of the person’s access', new ExtensionRefusal({ code: 'CONFLICT', reason: 'read-access-changed' }), 1],
    ])('passes on %s met while the pattern is looked for, and never calls the item expired', async (_name, failure, events) => {
      const { rigged, first } = await stopped();
      const before = rigged.events.length;
      const failing = { askPatternFind: async () => Promise.reject(failure) };
      await expect(rigged.continueRoute.handler(rigged.request(continueBody(first.answered.continueToken), failing))).rejects.toBe(failure);
      expect(rigged.events.slice(before)).toEqual(events === 0 ? [] : [expect.objectContaining({ action: 'ask.continue', result: 'refused' })]);
      expect(rigged.runs).toHaveLength(1);
      expectNoLeak(rigged);
    });
  });
});

describe('a question of a path intent', () => {
  const INTENTS = { between: { parameters: ['first', 'second'], template: 'shortest-paths', settings: { ends: [{ entityType: 'widget', stableId: '$first' }, { entityType: 'widget', stableId: '$second' }], relTypes: ['link_a'], maxHops: 3, limit: 5 } } };
  const ENTITIES = { first: 'A-1', second: 'A-2' };
  const ASKED = { intents: INTENTS, classify: async (): Promise<AskClassification> => ({ ok: true, intent: 'between', entities: ENTITIES }) };
  const step = { from: node('A-1').ref, to: node('A-2').ref, relationshipType: 'link_a', evidenceRefs: [] };
  const found = (over: Record<string, unknown> = {}): AskRunResult => ({ templateId: 'shortest-paths', result: { status: 'ok', paths: [{ hops: 1, steps: [step] }], nodes: [node('A-1'), node('A-2')], edges: [], capReached: false, partial: false, elapsedMs: 1, warnings: [], ...over } as Extract<AskRunResult, { templateId: 'shortest-paths' }>['result'] });
  const heavy = (): AskRunResult => ({ templateId: 'shortest-paths', result: { status: 'heavy', estimate: { quality: 'lowerBound', value: 500, scope: 'paths:estimate' }, threshold: 500, continueLimit: 5, warnings: [] } });
  const continueBody = (token: string, over: Record<string, unknown> = {}) => ({ sourceId: SOURCE, intent: 'between', entities: ENTITIES, continueToken: token, ...over });

  it('runs the template with the two ends bound as text and the types, hops and cap of the intent, and writes an event and a row with the number of entities', async () => {
    const { route, request, runs, events, rows } = await rig({ ...ASKED, run: () => ({ status: 'ok', result: found() }) });
    const answer = (await route.handler(request(ASK))) as { answered: Record<string, unknown> };
    expect(runs[0]?.asked).toEqual({ templateId: 'shortest-paths', params: { ends: [{ entityType: 'widget', stableId: 'A-1' }, { entityType: 'widget', stableId: 'A-2' }], relTypes: ['link_a'], maxHops: 3, limit: 5 } });
    expect(answer.answered).toMatchObject({ intent: 'between', outcome: 'complete', result: { templateId: 'shortest-paths' } });
    expect(detailOf(events[0])).toMatchObject({ templateId: 'shortest-paths', outcome: 'complete', rowCount: 2 });
    expect(rows).toEqual([{ actorId: 'p-1', intent: 'between', outcome: 'complete', rowCount: 2, elapsedMs: 0 }]);
  });

  it('answers nothing-found for two entities with no path between them, with an event of the cause and a row count of 0, and no row of a run', async () => {
    const { route, request, events, rows } = await rig({ ...ASKED, run: () => ({ status: 'ok', result: found({ paths: [], nodes: [] }) }) });
    expect(await route.handler(request(ASK))).toMatchObject({ refused: { cause: 'nothing-found', intent: 'between' } });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ action: 'ask.question', result: 'refused' });
    expect(detailOf(events[0])).toMatchObject({ outcome: 'refused', cause: 'nothing-found', rowCount: 0, templateId: 'shortest-paths' });
    expect(rows).toEqual([]);
  });

  it('stops as heavy with a token, partial and no summary, and writes an event but no row', async () => {
    const { route, request, events, rows } = await rig({ ...ASKED, run: () => ({ status: 'ok', result: heavy() }) });
    const answer = (await route.handler(request(ASK))) as { answered: { outcome: string; continueToken?: string; summary?: unknown; result: { result: { status: string; continueLimit: number } } } };
    expect(answer.answered).toMatchObject({ outcome: 'partial', result: { templateId: 'shortest-paths', result: { status: 'heavy', continueLimit: 5 } } });
    expect(answer.answered.continueToken).toMatch(/^[0-9]{13}\.[0-9a-f]{64}\.[0-9a-f]{64}$/);
    expect(answer.answered.summary).toBeUndefined();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ result: 'partial' });
    expect(detailOf(events[0])).toMatchObject({ rowCount: 0, templateId: 'shortest-paths' });
    expect(rows).toEqual([]);
  });

  it('is continued by the token with no model call, as a continue of the runner, with its own event and row', async () => {
    const rigged = await rig({ ...ASKED, run: (continuing) => ({ status: 'ok', result: continuing ? found() : heavy() }) });
    const first = (await rigged.route.handler(rigged.request(ASK))) as { answered: { continueToken: string } };
    const classifiedBefore = rigged.classified.length;
    const answer = (await rigged.continueRoute.handler(rigged.request(continueBody(first.answered.continueToken)))) as { answered: { outcome: string; result: { templateId: string } } };
    expect(answer.answered).toMatchObject({ outcome: 'complete', result: { templateId: 'shortest-paths' } });
    expect(rigged.classified.length).toBe(classifiedBefore);
    expect(rigged.runs.map((run) => run.options)).toEqual([undefined, { continue: true }]);
    expect(rigged.events.map((event) => event.action)).toEqual(['ask.question', 'ask.continue']);
    expect(detailOf(rigged.events[1])).toMatchObject({ templateId: 'shortest-paths', rowCount: 2 });
    expect(rigged.rows).toHaveLength(1);
  });

  it.each([
    ['other entities', { entities: { first: 'A-1', second: 'A-3' } }],
    ['another intent', { intent: 'gone' }],
    ['another source', { sourceId: 'other' }],
    ['the other mask', { mask: true }],
  ])('refuses the token used with %s, runs nothing and writes an event with the refusal', async (_name, over) => {
    const rigged = await rig({ ...ASKED, run: () => ({ status: 'ok', result: heavy() }) });
    const first = (await rigged.route.handler(rigged.request(ASK))) as { answered: { continueToken: string } };
    const runsBefore = rigged.runs.length;
    expect(await refusalOf(rigged.continueRoute.handler(rigged.request(continueBody(first.answered.continueToken, over))))).toMatchObject({ code: 'INVALID_REQUEST', reason: 'continue-invalid' });
    expect(rigged.runs.length).toBe(runsBefore);
    expect(rigged.events.at(-1)).toMatchObject({ action: 'ask.continue', result: 'refused' });
  });

  it('refuses the token after the cap or the hops of the path intent changed', async () => {
    const rigged = await rig({ ...ASKED, run: () => ({ status: 'ok', result: heavy() }) });
    const first = (await rigged.route.handler(rigged.request(ASK))) as { answered: { continueToken: string } };
    const changed = makeAskFolder([SOURCE], { between: { ...INTENTS.between, settings: { ...INTENTS.between.settings, limit: 25 } } });
    const reloaded = await loadAskFolder({ folder: changed, sourceIds: [SOURCE] }).then((loaded) => (loaded.ok ? loaded.folder : undefined));
    expect(reloaded?.intent(SOURCE, 'between')).toBeDefined();
    const other = createAskContinueRoute({ folder: () => reloaded, runs: () => undefined, logger: () => undefined, durable: () => rigged.durable, now: () => NOW });
    expect(await refusalOf(other.handler(rigged.request(continueBody(first.answered.continueToken))))).toMatchObject({ reason: 'continue-invalid' });
    expect(rigged.events.at(-1)).toMatchObject({ action: 'ask.continue', result: 'refused' });
  });

  it.each([
    ['a search that timed out and kept paths', { partial: true, retained: 1, requested: 5 }],
    ['an answer that reached the cap', { capReached: true }],
  ])('answers %s as partial, with the paths listed and a row of the run', async (_name, over) => {
    const { route, request, events, rows } = await rig({ ...ASKED, run: () => ({ status: 'ok', result: found(over) }) });
    const answer = (await route.handler(request(ASK))) as { answered: { outcome: string; result: { result: { paths: unknown[] } } } };
    expect(answer.answered.outcome).toBe('partial');
    expect(answer.answered.result.result.paths).toHaveLength(1);
    expect(events[0]).toMatchObject({ result: 'partial' });
    expect(rows).toEqual([{ actorId: 'p-1', intent: 'between', outcome: 'partial', rowCount: 2, elapsedMs: 0 }]);
  });

  it('fails a search that timed out with no path as QUERY_TIMEOUT: a failed event and a failed row, and nothing listed', async () => {
    const { route, request, events, rows } = await rig({ ...ASKED, run: () => ({ status: 'refused', refusal: { code: 'QUERY_TIMEOUT', timeoutMs: 5000 } }) });
    expect(await refusalOf(route.handler(request(ASK)))).toMatchObject({ code: 'QUERY_TIMEOUT', timeoutMs: 5000 });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ result: 'failed' });
    expect(detailOf(events[0])).toMatchObject({ outcome: 'failed', cause: 'query-timeout' });
    expect(rows).toEqual([{ actorId: 'p-1', intent: 'between', outcome: 'failed', rowCount: 0, elapsedMs: 0 }]);
  });
});

/** A value the person writes for a role that needs a type is looked up through the gate before the intent runs. */
describe('a written value on Ask', () => {
  const NO_ANCHOR = { run: (): AskRun => ({ status: 'refused', refusal: { code: 'NOT_FOUND' } }) };
  const TYPES = ['widget', 'gadget'];
  const classifying = (id: string) => ({ classify: async (): Promise<AskClassification> => ({ ok: true, intent: 'shared', entities: { id } }) });

  it.each([
    ['another mapped type', 'K-1', ['gadget/K-1'], false, 'other-type', 'gadget K-1 is a gadget; this question needs a widget. Nothing was run.'],
    ['an id that exists as nothing', 'NOBODY', [], false, 'not-found', 'There is no widget with that id. Nothing was run.'],
    ['an id the read left something out for', 'NOBODY', [], true, 'hidden', 'That value does not give a widget this question can use. Nothing was run.'],
  ])('answers a value of %s with the fixed refusal, runs nothing, reads the needed type and then the other mapped types, and writes one refused event and no row', async (_name, value, source, omits, kind, sentence) => {
    const { route, request, runs, lookups, events, rows } = await rig({ ...classifying(value), source, sourceOmits: omits, types: TYPES, ...NO_ANCHOR });
    expect(await route.handler(request(ASK))).toEqual({ refused: expect.objectContaining({ cause: 'value-not-fit', intent: 'shared', sentence, valueNotFit: expect.objectContaining({ kind, needed: 'widget' }) }) });
    expect(runs).toHaveLength(0);
    expect(lookups).toEqual([[`widget/${value}`], [`gadget/${value}`]]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ result: 'refused' });
    expect(detailOf(events[0])).toMatchObject({ intent: 'shared', outcome: 'refused', cause: 'value-not-fit' });
    expect(JSON.stringify(events)).not.toContain(value);
    expect(rows).toEqual([]);
  });

  it('runs the intent as before for a value that is an element of the type its role needs', async () => {
    const { route, request, runs, lookups } = await rig({ ...classifying('A-1'), source: ['widget/A-1'], types: TYPES });
    expect(await route.handler(request(ASK))).toMatchObject({ answered: { intent: 'shared', entities: { id: 'A-1' } } });
    expect(runs).toHaveLength(1);
    expect(lookups).toHaveLength(1);
  });

  it('looks nothing up for a value whose role needs a type the person does not see', async () => {
    const hiddenTypes = () => hiddenBeside({ entityTypes: ['widget'], relationshipTypes: [], names: ['widget'] });
    const { route, request, lookups } = await rig({ ...classifying('K-1'), source: ['gadget/K-1'], types: TYPES, whole: true, ...NO_ANCHOR });
    await route.handler(request(ASK, { hiddenTypes }));
    expect(lookups).toEqual([]);
  });

  it('looks a file query intent up for nothing: no entity type is known for its values', async () => {
    const { route, request, runs, lookups } = await rig({ classify: async () => ({ ok: true, intent: 'byId', entities: { id: 'K-1' } }), source: [], types: TYPES });
    await route.handler(request(ASK));
    expect(runs).toHaveLength(1);
    expect(lookups).toEqual([]);
  });

  it('shows the refusal of no kind and runs the intent unchecked when the check is removed (the canary of the tests above)', async () => {
    const { route, request, runs } = await rig({ ...classifying('K-1'), source: ['gadget/K-1'], types: TYPES, lookups: false, ...NO_ANCHOR });
    expect(await route.handler(request(ASK))).toEqual({ refused: expect.objectContaining({ cause: 'nothing-found' }) });
    expect(runs).toHaveLength(1);
  });

  it('is asked of the gate masked as the question is and ends as any read does when it fails', async () => {
    const masked = await rig({ ...classifying('K-1'), source: ['gadget/K-1'], types: TYPES });
    await masked.route.handler(masked.request({ ...ASK, mask: true }));
    expect(masked.lookups).toHaveLength(2);
    const failing = await rig({ ...classifying('K-1'), types: TYPES });
    await expect(failing.route.handler(failing.request(ASK, { readSourceElements: () => Promise.reject(new ExtensionRefusal({ code: 'SOURCE_BUSY' } as never)) }))).rejects.toBeInstanceOf(ExtensionRefusal);
    expect(failing.runs).toHaveLength(0);
  });

  it('records a lookup that fails as a failed question: one event with the outcome failed and the cause of the error, and a failed row, never the value', async () => {
    const failing = await rig({ ...classifying('K-1'), types: TYPES });
    await expect(failing.route.handler(failing.request(ASK, { readSourceElements: () => Promise.reject(new ExtensionRefusal({ code: 'SOURCE_BUSY' } as never)) }))).rejects.toBeInstanceOf(ExtensionRefusal);
    expect(failing.events.map((event) => [event.action, event.result])).toEqual([['ask.question', 'failed']]);
    expect(detailOf(failing.events[0])).toMatchObject({ intent: 'shared', outcome: 'failed', cause: 'source-busy' });
    expect(failing.rows).toEqual([{ actorId: 'p-1', intent: 'shared', outcome: 'failed', rowCount: 0, elapsedMs: 0 }]);
    expect(JSON.stringify(failing.events)).not.toContain('K-1');
  });

  it('says there is no element, not that the read left something out, on a mapping with a keyed type: only the types a typed value can stand for are looked up', async () => {
    const mapped = await rig({ ...classifying('NOBODY'), source: [], types: ['widget', 'gadget', 'phone'], keyed: ['phone'] });
    expect(await mapped.route.handler(mapped.request(ASK))).toEqual({ refused: expect.objectContaining({ cause: 'value-not-fit', valueNotFit: expect.objectContaining({ kind: 'not-found' }) }) });
    expect(mapped.lookups).toEqual([['widget/NOBODY'], ['gadget/NOBODY']]);
  });

  it('looks the anchor of an asked saved pattern up against the type the pattern starts at', async () => {
    const other = await rig({ patterns: [ASKED], ...asks({ pattern: 'pat_1', anchor: 'K-1' }), source: ['gadget/K-1'], types: TYPES, ...NO_ANCHOR });
    expect(await other.route.handler(other.request(ASK))).toEqual({ refused: expect.objectContaining({ cause: 'value-not-fit', valueNotFit: expect.objectContaining({ kind: 'other-type', needed: 'widget', found: 'gadget' }) }) });
    expect(other.runs).toHaveLength(0);
    const right = await rig({ patterns: [ASKED], ...asks({ pattern: 'pat_1', anchor: 'A-1' }), source: ['widget/A-1'], types: TYPES, run: () => ({ status: 'ok', result: savedResult() }) });
    await right.route.handler(right.request(ASK));
    expect(right.runs[0]?.asked).toEqual({ templateId: 'saved-pattern', params: { patternId: PATTERN_ASKED, patternVersion: 2, ref: { entityType: 'widget', stableId: 'A-1' } } });
  });

  it('does not look a Continue up again: it repeats a run that resolved', async () => {
    const heavy = await rig({ source: ['widget/A-1'], types: TYPES, run: (continuing) => ({ status: 'ok', result: continuing ? okResult() : heavyResult() }) });
    const first = (await heavy.route.handler(heavy.request(ASK))) as { answered: { continueToken: string } };
    expect(heavy.lookups).toHaveLength(1);
    await heavy.continueRoute.handler(heavy.request({ sourceId: SOURCE, intent: 'shared', entities: { id: 'A-1' }, continueToken: first.answered.continueToken }));
    expect(heavy.lookups).toHaveLength(1);
  });
});

describe('an answer released only after its event is stored', () => {
  const settled = async <T>(promise: Promise<T>): Promise<'pending' | 'settled'> => {
    let state: 'pending' | 'settled' = 'pending';
    void promise.then(
      () => (state = 'settled'),
      () => (state = 'settled'),
    );
    for (let step = 0; step < 20; step += 1) await new Promise((resolve) => setImmediate(resolve));
    return state;
  };
  const heavyThenOk = (continuing: boolean): AskRun => ({ status: 'ok', result: continuing ? okResult() : heavyResult() });
  const continueOf = async (rigged: Rig) => {
    const first = (await rigged.route.handler(rigged.request(ASK))) as { answered: { continueToken: string } };
    return { sourceId: SOURCE, intent: 'shared', entities: { id: 'A-1' }, continueToken: first.answered.continueToken };
  };

  it('returns no byte of the answer of a question while its event is unacknowledged, and the answer once it is', async () => {
    let release: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => void (release = resolve));
    const { route, request, events } = await rig({ hold });
    const answered = route.handler(request(ASK));
    expect(await settled(answered)).toBe('pending');
    expect(events).toHaveLength(0);
    release();
    expect(await answered).toHaveProperty('answered');
    expect(events).toMatchObject([{ action: 'ask.question', result: 'success' }]);
  });

  it('returns no byte of the answer of a continue while its event is unacknowledged, and the answer once it is', async () => {
    const rigged = await rig({ run: heavyThenOk });
    const body = await continueOf(rigged);
    let release: () => void = () => undefined;
    rigged.control.hold = new Promise<void>((resolve) => void (release = resolve));
    const continued = rigged.continueRoute.handler(rigged.request(body));
    expect(await settled(continued)).toBe('pending');
    expect(rigged.events.map((event) => event.action)).toEqual(['ask.question']);
    release();
    expect(await continued).toHaveProperty('answered');
    expect(rigged.events.map((event) => event.action)).toEqual(['ask.question', 'ask.continue']);
  });

  it.each([
    ['a complete answer', {}],
    ['a heavy stop', { run: heavyThenOk }],
    ['nothing found by the gate', { run: (): AskRun => ({ status: 'refused', refusal: { code: 'NOT_FOUND' } }) }],
    ['a refusal of the gate', { run: (): AskRun => ({ status: 'refused', refusal: { code: 'QUERY_BUDGET_EXCEEDED' } }) }],
    ['a run that fails', { run: (): AskRun => { throw new Error('SENTINEL-DRIVER-TEXT'); } }],
  ])('refuses %s with AUDIT_UNAVAILABLE and gives no answer when only the delivery event is rejected', async (_name, over) => {
    const rigged = await rig({ durable: 'fails', ...over });
    const refused = await refusalOf(rigged.route.handler(rigged.request(ASK)));
    expect(refused).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(JSON.stringify(refused)).not.toMatch(/SENTINEL|A-1|A-2/);
    expect(rigged.rows).toHaveLength(0);
  });

  it('refuses a value that is not an element as AUDIT_UNAVAILABLE, since it states what a read of the source found', async () => {
    const rigged = await rig({ durable: 'fails', source: [], types: ['widget', 'gadget'] });
    expect(await refusalOf(rigged.route.handler(rigged.request(ASK)))).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(rigged.runs).toHaveLength(0);
  });

  it('refuses the answer of a continue as AUDIT_UNAVAILABLE when only its event is rejected', async () => {
    const rigged = await rig({ run: heavyThenOk });
    const body = await continueOf(rigged);
    rigged.control.durable = 'fails';
    const refused = await refusalOf(rigged.continueRoute.handler(rigged.request(body)));
    expect(refused).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(JSON.stringify(refused)).not.toMatch(/A-1|A-2/);
  });

  it.each([
    ['a question', false],
    ['a continue', true],
  ])('refuses the answer of %s when no durable writer is attached', async (_name, continuing) => {
    const rigged = await rig({ run: heavyThenOk });
    const body = await continueOf(rigged);
    rigged.control.durable = 'none';
    const refused = await refusalOf(continuing ? rigged.continueRoute.handler(rigged.request(body)) : rigged.route.handler(rigged.request(ASK)));
    expect(refused).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  });
});

describe('the refusals that are bookkeeping and the answers that are not', () => {
  const sentenceOf = (cause: keyof typeof ASK_REFUSAL_SENTENCES): string => ASK_REFUSAL_SENTENCES[cause];

  it('lists, cause by cause, the refusals made before any source read as the only ones released with the writer down', () => {
    expect([...bookkeepingCauses()].sort()).toEqual(['bad-reply', 'extra-inputs', 'invalid-inputs', 'missing-inputs', 'model-declined', 'model-failed', 'no-ask-for-source', 'no-intent', 'unavailable', 'unknown-intent']);
  });

  const lostOnce = (rigged: Rig, attempted = true): void => {
    expect(rigged.lost).toEqual(attempted ? [{ actorId: 'p-1', actorRole: 'investigator', action: 'ask.question', result: 'refused', sourceId: SOURCE, traceId: 'tr-1' }] : []);
    expect(rigged.logs.filter((line) => (line.fields as { event?: string }).event === 'ai.audit_refused')).toHaveLength(1);
  };

  it.each(['no-intent', 'unknown-intent', 'bad-reply', 'model-declined', 'model-failed', 'invalid-inputs'] as const)('gives the %s refusal of the classifier with only its cause and its sentence when its event cannot be stored, and attempts one refusal row and logs the loss once', async (cause) => {
    const rigged = await rig({ durable: 'fails', classify: async () => ({ ok: false, cause }) });
    const answer = await rigged.route.handler(rigged.request(ASK));
    expect(answer).toStrictEqual({ refused: { cause, sentence: sentenceOf(cause) } });
    lostOnce(rigged);
  });

  it('gives a source with no Ask as the standing refusal only', async () => {
    const rigged = await rig({ durable: 'fails' });
    const answer = await rigged.route.handler(rigged.request({ sourceId: 'elsewhere', question: QUESTION }));
    expect(answer).toStrictEqual({ refused: { cause: 'no-ask-for-source', sentence: sentenceOf('no-ask-for-source') } });
    expect(rigged.lost).toMatchObject([{ action: 'ask.question', sourceId: 'elsewhere' }]);
  });

  it.each([
    ['an intent the folder does not have', { ok: true, intent: 'nonexistent', entities: { id: 'A-1' } }, 'unknown-intent'],
    ['no entity for the parameter', { ok: true, intent: 'shared', entities: {} }, 'missing-inputs'],
    ['an entity the intent does not take', { ok: true, intent: 'shared', entities: { id: 'A-1', more: 'x' } }, 'extra-inputs'],
  ] as const)('gives %s without the intent, the parameters or the names the person wrote', async (_name, classification, cause) => {
    const rigged = await rig({ durable: 'fails', classify: async () => classification });
    const answer = await rigged.route.handler(rigged.request(ASK));
    expect(answer).toStrictEqual({ refused: { cause, sentence: sentenceOf(cause) } });
    expect(rigged.runs).toHaveLength(0);
    lostOnce(rigged);
  });

  it('gives the bookkeeping refusal with the same fields when no durable writer is attached', async () => {
    const rigged = await rig({ durable: 'none', classify: async () => ({ ok: false, cause: 'no-intent' }) });
    expect(await rigged.route.handler(rigged.request(ASK))).toStrictEqual({ refused: { cause: 'no-intent', sentence: sentenceOf('no-intent') } });
    lostOnce(rigged, false);
  });

  it('keeps every field of the refusal while its event is stored', async () => {
    const rigged = await rig({ classify: async () => ({ ok: true, intent: 'shared', entities: {} }) });
    expect(await rigged.route.handler(rigged.request(ASK))).toEqual({ refused: expect.objectContaining({ cause: 'missing-inputs', intent: 'shared', missing: ['id'] }) });
    expect(rigged.lost).toEqual([]);
  });

  it('still refuses a token that does not fit as an invalid request when its event cannot be stored, and counts the loss', async () => {
    const rigged = await rig({ run: (continuing) => ({ status: 'ok', result: continuing ? okResult() : heavyResult() }) });
    const first = (await rigged.route.handler(rigged.request(ASK))) as { answered: { continueToken: string } };
    rigged.control.durable = 'fails';
    const refused = await refusalOf(rigged.continueRoute.handler(rigged.request({ sourceId: SOURCE, intent: 'shared', entities: { id: 'A-9' }, continueToken: first.answered.continueToken })));
    expect(refused).toMatchObject({ code: 'INVALID_REQUEST', reason: 'continue-invalid' });
    expect(rigged.lost).toMatchObject([{ action: 'ask.continue', result: 'refused' }]);
  });

  it.each([
    ['nothing found by the run', { run: (): AskRun => ({ status: 'refused', refusal: { code: 'NOT_FOUND' } }) }],
    ['a value that is not an element', { source: [], types: ['widget', 'gadget'] }],
    ['a pattern that is not in the catalog', { patterns: [HELD], ...asks({ pattern: 'pat_9' }) }],
  ])('withholds %s with AUDIT_UNAVAILABLE, since it states the outcome of a read', async (_name, over) => {
    const rigged = await rig({ durable: 'fails', ...over });
    const refused = await refusalOf(rigged.route.handler(rigged.request(ASK)));
    expect(refused).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(rigged.lost).toMatchObject([{ action: 'ask.question', result: 'refused' }]);
  });

  it('records the lost closing event of an answered question once, and withholds the answer', async () => {
    const rigged = await rig({ durable: 'fails' });
    const refused = await refusalOf(rigged.route.handler(rigged.request(ASK)));
    expect(refused).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(rigged.lost).toMatchObject([{ action: 'ask.question', result: 'refused' }]);
    expect(rigged.logs.filter((line) => (line.fields as { event?: string }).event === 'ai.audit_refused')).toHaveLength(1);
  });

  it('records the lost closing event of a continue once, and withholds the answer', async () => {
    const rigged = await rig({ run: (continuing) => ({ status: 'ok', result: continuing ? okResult() : heavyResult() }) });
    const first = (await rigged.route.handler(rigged.request(ASK))) as { answered: { continueToken: string } };
    rigged.control.durable = 'fails';
    const refused = await refusalOf(rigged.continueRoute.handler(rigged.request({ sourceId: SOURCE, intent: 'shared', entities: { id: 'A-1' }, continueToken: first.answered.continueToken })));
    expect(refused).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(rigged.lost).toMatchObject([{ action: 'ask.continue', result: 'refused' }]);
    expect(rigged.logs.filter((line) => (line.fields as { event?: string }).event === 'ai.audit_refused')).toHaveLength(1);
  });
});

describe('a person with a hidden type', () => {
  const HIDDEN = hiddenBeside({ entityTypes: ['widget'], relationshipTypes: [], names: ['widget', 'Widget'] });
  const hiddenTypes = () => HIDDEN;
  const through = (via: string) => ({ parameters: ['id'], template: 'shared-attribute', settings: { ref: { entityType: 'maker', stableId: '$id' }, attributeType: 'shape', via } });

  it('gets no intent that names one and no query of the folder, each as an intent the folder does not have', async () => {
    for (const intent of ['shared', 'byId']) {
      const { route, request, runs, events } = await rig({ classify: async () => ({ ok: true, intent, entities: { id: 'A-1' } }) });
      const answer = (await route.handler(request(ASK, { hiddenTypes }))) as object;
      expect(Object.keys(answer)).toEqual(['refused']);
      expect(answer).toEqual({ refused: { cause: 'unknown-intent', sentence: ASK_REFUSAL_SENTENCES['unknown-intent'] } });
      expect(runs).toEqual([]);
      expect(detailOf(events[0])).toMatchObject({ outcome: 'refused', cause: 'unknown-intent' });
      expect(JSON.stringify([detailOf(events[0])['intent'], detailOf(events[0])['querySha256']])).toBe('[null,null]');
    }
  });

  it('leaves out a relationship type that is hidden, and runs an intent that names none', async () => {
    const intents = { kept: through('USES_SHAPE'), gone: through('OWNS') };
    const hidden = () => (hiddenBeside({ entityTypes: [], relationshipTypes: ['OWNS'], names: ['OWNS'] }));
    const run = async (intent: string) => {
      const rigged = await rig({ intents, classify: async () => ({ ok: true, intent, entities: { id: 'A-1' } }) });
      await rigged.route.handler(rigged.request(ASK, { hiddenTypes: hidden }));
      return rigged.runs.length;
    };
    expect([await run('kept'), await run('gone')]).toEqual([1, 0]);
  });

  it.each([
    ['a type the intent names', 'widget'],
    ['a type it does not name', 'maker'],
  ])('refuses a continue token issued before a rule that hides %s, with nothing run and no model call', async (_name, gone) => {
    const rigged = await rig({ run: (continuing) => ({ status: 'ok', result: continuing ? okResult() : heavyResult() }) });
    const signedIn = { policyVersion: () => Promise.resolve('investigator.g1.s0.m0') };
    const first = (await rigged.route.handler(rigged.request(ASK, signedIn))) as { answered: { continueToken: string } };
    const body = { sourceId: SOURCE, intent: 'shared', entities: { id: 'A-1' }, continueToken: first.answered.continueToken };
    const [runs, classified] = [rigged.runs.length, rigged.classified.length];
    const under = { policyVersion: () => Promise.resolve('investigator.g1.s0.m0.r0123456789abcdef'), hiddenTypes: () => hiddenBeside({ entityTypes: [gone], relationshipTypes: [], names: [gone] }) };
    expect(await refusalOf(rigged.continueRoute.handler(rigged.request(body, under)))).toMatchObject({ code: 'INVALID_REQUEST', reason: 'continue-invalid' });
    expect([rigged.runs.length - runs, rigged.classified.length - classified]).toEqual([0, 0]);
  });

  it('refuses a continue token issued before the source was newly marked, with nothing run and no model call', async () => {
    const rigged = await rig({ run: (continuing) => ({ status: 'ok', result: continuing ? okResult() : heavyResult() }) });
    const first = (await rigged.route.handler(rigged.request(ASK, { policyVersion: () => Promise.resolve('investigator.g1.s0.m1') }))) as { answered: { continueToken: string } };
    const [runs, classified] = [rigged.runs.length, rigged.classified.length];
    const body = { sourceId: SOURCE, intent: 'shared', entities: { id: 'A-1' }, continueToken: first.answered.continueToken };
    const marked = { policyVersion: () => Promise.resolve('investigator.g1.s0.m1.p0123456789abcdef') };
    expect(await refusalOf(rigged.continueRoute.handler(rigged.request(body, marked)))).toMatchObject({ code: 'INVALID_REQUEST', reason: 'continue-invalid' });
    expect([rigged.runs.length - runs, rigged.classified.length - classified]).toEqual([0, 0]);
  });

  it('has the folder of today when nothing is hidden', async () => {
    const { route, request, runs } = await rig({ classify: async () => ({ ok: true, intent: 'byId', entities: { id: 'A-1' } }) });
    await route.handler(request(ASK, { hiddenTypes: () => undefined }));
    expect(runs).toHaveLength(1);
  });
});

/** A stand-in for the classifier writes the name of a hidden type into each field it fills, beside the values a run is made with: those are shown as "Understood as". */
describe('a name of a hidden type that the classifier writes into a field of its reply', () => {
  const MARK = 'zzmarked';
  const hiddenTypes = () => hiddenBeside({ entityTypes: [MARK], relationshipTypes: [], names: [MARK] });

  it.each([
    ['the name of the question type', MARK, {}],
    ['the name of an input', 'shared', { [MARK]: MARK }],
    ['an input beside those of the question', 'shared', { id: 'A-1', [MARK]: MARK }],
    ['the input of a query the person is not offered', 'byId', { id: MARK }],
  ])('does not reach the person from %s: not in the answer, an event or a row, and nothing runs', async (_field, intent, entities) => {
    const { route, request, events, rows, runs } = await rig({ classify: async () => ({ ok: true, intent, entities }) });
    const answer = await route.handler(request(ASK, { hiddenTypes }));
    expect(JSON.stringify([answer, events, rows])).not.toContain(MARK);
    expect(runs).toHaveLength(0);
  });
});
