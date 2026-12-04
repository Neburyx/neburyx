import { createHmac } from 'node:crypto';
import { ExtensionRefusal, type AskFolder, type AuditEvent, type AuditSink, type ExtensionRequest, type SummaryRequest } from '@neburyx/contracts';
import { AuditUnavailableError as LibraryAuditUnavailableError } from '@neburyx-kit/llm-runtime';
import { AuditUnavailableError, createAuditedModelCall, promptRecordOf, type ModelProvider } from '@neburyx/ee-ai-runtime';
import { afterAll, describe, expect, it } from 'vitest';
import { AUDIT_REFUSED_EVENT, createRefusalRecorder, refusalFactsOf, refusalRowOf, refusedTokensOf } from './audit-refusal.js';
import { createAskClassifier } from './classify/classifier.js';
import { buildSummaryInstructions } from './case-summary/instructions.js';
import { createMemorySummaryRunStore } from './case-summary/run-store.js';
import { createCaseSummarizer } from './case-summary/summarizer.js';
import { createSummaryRoute } from './case-summary/summary-route.js';
import { loadAskFolder } from './folder/load.js';
import { createAskQuestionRoute } from './questions/question-routes.js';
import { createMemoryAssistantRunStore } from './assistant/run-store.js';
import { createMemoryAssistantThreadStore } from './assistant/thread-store.js';
import { makeAskFolder, removeAskFolders } from './testing/ask-folder.js';
import { UNAVAILABLE_SUMMARIZER } from './testing/case-summarizer.js';
import { VIEW_BODY, inlineChecks, ok, rig } from './testing/assistant-rig.js';

afterAll(removeAskFolders);

const MARKER = 'REFUSED-MARKER-5512';
const EVENT_ID = '0192f000-0000-7000-8000-000000000001';
const TURN = '0192f000-0000-7000-8000-0000000000b1';
const INVESTIGATION = '0192f000-0000-7000-8000-000000000042';
const KEYS = { current: { kid: 'abcd1234', bytes: Buffer.alloc(32, 7) } };
const settings = { model: 'm', timeoutMs: 60_000, totalTimeoutMs: 180_000, maxCalls: 5, maxElements: 300, maxOutputTokens: 4000, maxInputTokens: 100_000, retentionDays: 30 };
const KNOWN = { state: 'known' as const, inputTokens: 11, outputTokens: 7 };

type Line = { readonly fields: Record<string, unknown>; readonly message: string };

const down = (): AuditSink => ({ record: () => Promise.reject(new Error('the store is down')) });

function kept() {
  const rows: AuditEvent[] = [];
  const counted: AuditEvent[] = [];
  const lines: Line[] = [];
  const writer = (fails: boolean): { sink: AuditSink; attempts: AuditEvent[] } => {
    const attempts: AuditEvent[] = [];
    return { attempts, sink: { record: (event) => (attempts.push(event), fails ? Promise.reject(new Error('down')) : (rows.push(event), Promise.resolve())) } };
  };
  const counter: AuditSink = { record: () => Promise.resolve(), failed: (event) => void counted.push(event) };
  const logger = { warn: (fields: Readonly<Record<string, unknown>>, message: string) => void lines.push({ fields: { ...fields }, message }) };
  return { rows, counted, lines, writer, counter, logger };
}

const REQUEST = { principalId: '01939999-0000-7000-8000-0000000000aa', principalRole: 'investigator', traceId: 'tr-1' } as unknown as ExtensionRequest;
const closing = refusalRowOf(REQUEST, 'ask.question', { sourceId: 'demo' });

describe('the facts and the counts a refused call carries', () => {
  it('reads nothing for a refusal before the provider and keeps an unknown count unknown', () => {
    expect(refusalFactsOf(new AuditUnavailableError())).toEqual({});
    expect(refusalFactsOf(new Error('x'))).toEqual({});
    expect(refusedTokensOf(new LibraryAuditUnavailableError())).toBeUndefined();
    expect(refusedTokensOf(new LibraryAuditUnavailableError({ eventId: EVENT_ID, usage: { state: 'unknown' } }))).toBeUndefined();
  });

  it('reads the event id and the known counts from the library error or from the product error that carries it', () => {
    const library = new LibraryAuditUnavailableError({ eventId: EVENT_ID, usage: KNOWN });
    expect(refusedTokensOf(library)).toEqual({ tokensIn: 11, tokensOut: 7 });
    expect(refusalFactsOf(library).eventId).toBe(EVENT_ID);
    expect(refusedTokensOf(new AuditUnavailableError({ cause: library }))).toEqual({ tokensIn: 11, tokensOut: 7 });
  });
});

describe('the refusal row and its fallback', () => {
  it('has no detail and the result refused, with the closing action of the path', () => {
    expect(closing).toEqual({ actorId: REQUEST.principalId, actorRole: 'investigator', action: 'ask.question', result: 'refused', sourceId: 'demo', traceId: 'tr-1' });
  });

  it('stores one row and writes no line and no count when the store takes it', async () => {
    const k = kept();
    const w = k.writer(false);
    await createRefusalRecorder({ durable: () => w.sink, counter: () => k.counter, logger: () => k.logger }).record({ facts: { eventId: EVENT_ID }, closing });
    expect(w.attempts).toEqual([closing]);
    expect(k.counted).toEqual([]);
    expect(k.lines).toEqual([]);
  });

  it('makes one attempt, counts once and writes one line with the event id, the code and the counts when the store stays down', async () => {
    const k = kept();
    const w = k.writer(true);
    await createRefusalRecorder({ durable: () => w.sink, counter: () => k.counter, logger: () => k.logger }).record({ facts: refusalFactsOf(new LibraryAuditUnavailableError({ eventId: EVENT_ID, usage: KNOWN })), closing, ids: { route: 'view', turnId: TURN } });
    expect(w.attempts).toHaveLength(1);
    expect(k.counted).toEqual([closing]);
    expect(k.lines).toHaveLength(1);
    expect(k.lines[0]?.fields).toEqual({ event: AUDIT_REFUSED_EVENT, code: 'AUDIT_UNAVAILABLE', action: 'ask.question', eventId: EVENT_ID, tokensIn: 11, tokensOut: 7, route: 'view', turnId: TURN });
  });

  it('writes no count for an unknown count and counts without a writer attached', async () => {
    const k = kept();
    await createRefusalRecorder({ durable: () => undefined, counter: () => k.counter, logger: () => k.logger }).record({ facts: { usage: { kind: 'unknown' } }, closing });
    expect(k.counted).toHaveLength(1);
    expect(k.lines[0]?.fields).toEqual({ event: AUDIT_REFUSED_EVENT, code: 'AUDIT_UNAVAILABLE', action: 'ask.question' });
  });

  it('never throws when the counter or the logger fails', async () => {
    const throwing = { warn: () => { throw new Error('log'); } };
    const counter: AuditSink = { record: () => Promise.resolve(), failed: () => { throw new Error('count'); } };
    await expect(createRefusalRecorder({ durable: down, counter: () => counter, logger: () => throwing }).record({ facts: {}, closing })).resolves.toBeUndefined();
  });
});

async function askRoute(k: ReturnType<typeof kept>, writerDown: boolean, classify: () => Promise<never>) {
  const folder: AskFolder | undefined = await loadAskFolder({ folder: makeAskFolder(['demo']), sourceIds: ['demo'] }).then((loaded) => (loaded.ok ? loaded.folder : undefined));
  const w = k.writer(writerDown);
  const route = createAskQuestionRoute({ folder: () => folder, runs: () => undefined, logger: () => k.logger, durable: () => w.sink, refusals: createRefusalRecorder({ durable: () => w.sink, counter: () => k.counter, logger: () => k.logger }) });
  const request = {
    ...REQUEST,
    previewOn: true,
    audit: { record: async () => undefined },
    askClassifier: { availability: () => ({ available: true }), classify },
    caseSummarizer: UNAVAILABLE_SUMMARIZER,
    signal: new AbortController().signal,
    signText: (text: string) => createHmac('sha256', 'a-test-key').update(text).digest('hex'),
    askSourceReadable: async () => undefined,
    askRunner: () => ({ run: async () => ({ status: 'refused' as const, refusal: { code: 'SOURCE_BUSY' as const } }) }),
    body: { sourceId: 'demo', question: `Which accounts share a shape? ${MARKER}` },
  } as unknown as ExtensionRequest;
  return { route, request, w };
}

describe('an Ask question refused for its model-call record', () => {
  it('stores the refusal row of ask.question once on the same writer and still answers AUDIT_UNAVAILABLE', async () => {
    const k = kept();
    const { route, request, w } = await askRoute(k, false, () => Promise.reject(new LibraryAuditUnavailableError({ eventId: EVENT_ID, usage: KNOWN })));
    await expect(route.handler(request)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(w.attempts.map((event) => [event.action, event.result, event.detail])).toEqual([['ask.question', 'refused', undefined]]);
    expect(k.counted).toEqual([]);
  });

  it('counts and logs once, without the question, when the writer stays down', async () => {
    const k = kept();
    const { route, request, w } = await askRoute(k, true, () => Promise.reject(new LibraryAuditUnavailableError({ eventId: EVENT_ID, usage: KNOWN })));
    const error: unknown = await route.handler(request).then(() => undefined, (thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(ExtensionRefusal);
    expect(w.attempts).toHaveLength(1);
    expect(k.counted).toHaveLength(1);
    expect(k.lines).toHaveLength(1);
    expect(k.lines[0]?.fields).toMatchObject({ code: 'AUDIT_UNAVAILABLE', eventId: EVENT_ID });
    expect(JSON.stringify([k.lines, k.counted, error instanceof Error ? error.message : error])).not.toContain(MARKER);
  });

  it('counts nothing of tokens for a call refused before the provider', async () => {
    const k = kept();
    const { route, request } = await askRoute(k, true, () => Promise.reject(new AuditUnavailableError()));
    await expect(route.handler(request)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(k.lines[0]?.fields).not.toHaveProperty('tokensIn');
    expect(k.lines[0]?.fields).not.toHaveProperty('eventId');
  });
});

async function summaryRoute(k: ReturnType<typeof kept>, writerDown: boolean, usage: 'known' | 'unknown') {
  const store = createMemorySummaryRunStore();
  const w = k.writer(writerDown);
  const provider: ModelProvider = {
    complete: async (request) => ({ status: 'ok', text: JSON.stringify({ sentences: [{ text: MARKER, cites: ['n1'] }] }), usage: usage === 'known' ? { kind: 'known', inputTokens: 11, outputTokens: 7 } : { kind: 'unknown' }, model: 'm', prompt: promptRecordOf(request) }),
  };
  const model = createAuditedModelCall({ provider, configuration: { model: 'm' }, sink: down() });
  const caseSummarizer = createCaseSummarizer({ checks: inlineChecks(), settings, instructions: buildSummaryInstructions('PROMPT', 'TYPOLOGY'), model: () => model, audit: () => ({ record: async () => undefined }), tokenKeys: () => KEYS, runs: () => store, availability: () => ({ available: true }) });
  const node = { ref: { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }, display: { title: 'Ana Silva', type: 'widget' }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } };
  const body: SummaryRequest = { investigationId: INVESTIGATION, sourceId: 'demo', entities: [node.ref], edges: [], aggregates: [], derived: [] };
  const request = {
    ...REQUEST,
    previewOn: true,
    audit: { record: async () => undefined },
    caseSummarizer,
    signal: new AbortController().signal,
    readElements: async () => ({ nodes: [node], edges: [], unresolved: 0, omitted: false, notRetrieved: { value: 0, quality: 'exact', scope: 'coverage' }, uncounted: 0 }),
    body,
  } as unknown as ExtensionRequest;
  const route = createSummaryRoute({ refusals: createRefusalRecorder({ durable: () => w.sink, counter: () => k.counter, logger: () => k.logger }) });
  return { route, request, store, w };
}

describe('a case summary refused for its model-call record', () => {
  it('stores the refusal row of the closing action once, with no detail', async () => {
    const k = kept();
    const { route, request, w } = await summaryRoute(k, false, 'known');
    await expect(route.handler(request)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(w.attempts).toHaveLength(1);
    expect(w.attempts[0]).toMatchObject({ action: 'ai.case-summary.closed', result: 'refused', investigationId: INVESTIGATION });
    expect(w.attempts[0]?.detail).toBeUndefined();
  });

  it('counts the known tokens of the refused call in the call row of the run, and writes one line without the draft, when the writer is down', async () => {
    const k = kept();
    const { route, request, store, w } = await summaryRoute(k, true, 'known');
    await expect(route.handler(request)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(w.attempts).toHaveLength(1);
    expect(k.counted).toHaveLength(1);
    expect(k.lines).toHaveLength(1);
    expect(k.lines[0]?.fields).toMatchObject({ tokensIn: 11, tokensOut: 7 });
    expect(store.runs[0]?.callEnds[0]).toMatchObject({ tokensIn: 11, tokensOut: 7 });
    expect(JSON.stringify([k.lines, k.counted, store.runs])).not.toContain(MARKER);
  });

  it('keeps an unknown count unknown in the call row and the line', async () => {
    const k = kept();
    const { route, request, store } = await summaryRoute(k, true, 'unknown');
    await expect(route.handler(request)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(store.runs[0]?.callEnds[0]).not.toHaveProperty('tokensIn');
    expect(k.lines[0]?.fields).not.toHaveProperty('tokensIn');
  });
});

describe('an assistant turn refused for its model-call record', () => {
  const lines = (logs: Line[]) => logs.filter((line) => line.fields['event'] === AUDIT_REFUSED_EVENT);

  it('counts the known tokens in the call row, and writes one line with the turn, the route and the event id and no text, when the writer is down', async () => {
    const k = kept();
    const logs: Line[] = [];
    const runStore = createMemoryAssistantRunStore();
    const w = k.writer(true);
    const r = await rig({ sink: 'fails', reply: ok(`${MARKER}\n{"route":"view"}`), runStore, logs, threadStore: createMemoryAssistantThreadStore(), refusals: createRefusalRecorder({ durable: () => w.sink, counter: () => k.counter, logger: () => ({ warn: (fields, message) => void logs.push({ fields: { ...fields }, message }) }) }) });
    const error: unknown = await r.route.handler(r.request({ ...VIEW_BODY, turnId: TURN })).then(() => undefined, (thrown: unknown) => thrown);
    expect(error).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(w.attempts).toHaveLength(1);
    expect(w.attempts[0]).toMatchObject({ action: 'assistant.turn.closed', result: 'refused' });
    expect(w.attempts[0]?.detail).toBeUndefined();
    expect(k.counted).toHaveLength(1);
    expect(lines(logs)).toHaveLength(1);
    expect(lines(logs)[0]?.fields).toMatchObject({ event: AUDIT_REFUSED_EVENT, code: 'AUDIT_UNAVAILABLE', action: 'assistant.turn.closed' });
    expect(lines(logs)[0]?.fields).toHaveProperty('tokensIn', 20);
    expect(runStore.runs[0]?.callEnds[0]).toMatchObject({ tokensIn: 20, tokensOut: 10 });
    expect(JSON.stringify([logs, runStore.runs, r.events])).not.toContain(MARKER);
  });

  it('stores the refusal row and writes no line when the store takes it', async () => {
    const k = kept();
    const logs: Line[] = [];
    const w = k.writer(false);
    const r = await rig({ sink: 'fails', reply: ok(`${MARKER}\n{"route":"view"}`), logs, refusals: createRefusalRecorder({ durable: () => w.sink, counter: () => k.counter, logger: () => k.logger }) });
    await expect(r.route.handler(r.request(VIEW_BODY))).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(w.attempts).toHaveLength(1);
    expect(lines(logs)).toEqual([]);
    expect(k.counted).toEqual([]);
  });
});
