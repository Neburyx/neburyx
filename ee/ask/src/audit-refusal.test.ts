import { createHmac } from 'node:crypto';
import { ExtensionRefusal, type AskFolder, type AuditEvent, type AuditSink, type ExtensionRequest, type SummaryRequest } from '@neburyx/contracts';
import { AuditUnavailableError as LibraryAuditUnavailableError } from '@neburyx-kit/llm-runtime';
import { AuditUnavailableError, createAuditedModelCall, promptRecordOf, type ModelProvider } from '@neburyx/ee-ai-runtime';
import { afterAll, describe, expect, it } from 'vitest';
import { createAskClassifier } from './classify/classifier.js';
import { buildSummaryInstructions } from './case-summary/instructions.js';
import { createMemorySummaryRunStore } from './case-summary/run-store.js';
import { createCaseSummarizer } from './case-summary/summarizer.js';
import { createSummaryRoute } from './case-summary/summary-route.js';
import { loadAskFolder } from './folder/load.js';
import { createAskQuestionRoute } from './questions/question-routes.js';
import type { RunStore } from './questions/run-store.js';
import { makeAskFolder, removeAskFolders } from './testing/ask-folder.js';
import { UNAVAILABLE_SUMMARIZER } from './testing/case-summarizer.js';
import { inlineChecks } from './testing/assistant-rig.js';

afterAll(removeAskFolders);

const MARKER = 'ANSWER-MARKER-7431';
const ASK_BODY = { sourceId: 'demo', question: 'Which accounts share a shape?' };
const INVESTIGATION = '0192f000-0000-7000-8000-000000000042';
const KEYS = { current: { kid: 'abcd1234', bytes: Buffer.alloc(32, 7) } };
const settings = { model: 'm', timeoutMs: 60_000, totalTimeoutMs: 180_000, maxCalls: 5, maxElements: 300, maxOutputTokens: 4000, maxInputTokens: 100_000, retentionDays: 30 };

const rejecting = (): AuditSink => ({ record: () => Promise.reject(new Error('the store is down')) });
const rejectingAfterDelay = (): AuditSink => ({ record: () => new Promise<void>((_resolve, reject) => setTimeout(() => reject(new Error('the store is slow')), 25)) });
const neverSettlingUntilBound = (): AuditSink => ({ record: () => new Promise<void>((_resolve, reject) => setTimeout(() => reject(new Error('the write timeout passed')), 40)) });
const WRITERS: readonly (readonly [string, () => AuditSink])[] = [
  ['a writer that rejects', rejecting],
  ['a writer that rejects after a delay', rejectingAfterDelay],
  ['a writer that never settles until its own bound', neverSettlingUntilBound],
];

async function refusalOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    return { answer: await promise };
  } catch (error) {
    return { error };
  }
}

function expectRefusal(outcome: unknown): void {
  expect(outcome).toHaveProperty('error');
  const { error } = outcome as { error: unknown };
  expect(error).toBeInstanceOf(ExtensionRefusal);
  expect(error).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  expect(JSON.stringify(error)).not.toContain(MARKER);
  expect(String((error as Error).message)).not.toContain(MARKER);
}

async function askRig(sink: AuditSink, classify?: () => Promise<never>) {
  const folder: AskFolder | undefined = await loadAskFolder({ folder: makeAskFolder(['demo']), sourceIds: ['demo'] }).then((loaded) => (loaded.ok ? loaded.folder : undefined));
  const provider: ModelProvider = { complete: async (request) => ({ status: 'ok', text: `{"intent":"byId","entities":{"id":"${MARKER}"}}`, usage: { kind: 'unknown' }, model: 'm', prompt: promptRecordOf(request) }) };
  const model = createAuditedModelCall({ provider, configuration: { model: 'm' }, sink });
  const classifier = createAskClassifier({ model, folder: () => folder });
  const rows: unknown[] = [];
  const logs: unknown[] = [];
  const ran: unknown[] = [];
  const runStore: RunStore = { record: async (row) => void rows.push(row) };
  const events: AuditEvent[] = [];
  const stored = { record: async (event: AuditEvent) => void events.push(event) };
  const route = createAskQuestionRoute({
    folder: () => folder,
    runs: () => runStore,
    logger: () => ({ warn: (fields, message) => void logs.push({ fields, message }), info: (fields, message) => void logs.push({ fields, message }) }),
    durable: () => stored,
    now: () => 1_800_000_000_000,
  });
  const request = {
    policyVersion: () => Promise.resolve('none'),
    principalId: '01939999-0000-7000-8000-0000000000aa',
    principalRole: 'investigator',
    previewOn: true,
    traceId: 'tr-1',
    audit: stored,
    askClassifier: classify === undefined ? classifier : { availability: () => ({ available: true }), classify },
    caseSummarizer: UNAVAILABLE_SUMMARIZER,
    signal: new AbortController().signal,
    signText: (text: string) => createHmac('sha256', 'a-test-key').update(text).digest('hex'),
    askSourceReadable: async () => undefined,
    askRunner: () => ({ run: async (asked: unknown) => (ran.push(asked), { status: 'refused' as const, refusal: { code: 'SOURCE_BUSY' as const } }) }),
    body: ASK_BODY,
  } as unknown as ExtensionRequest;
  return { route, request, rows, logs, ran, events };
}

describe('an Ask question whose model-call record cannot be stored', () => {
  it.each(WRITERS)('is refused with AUDIT_UNAVAILABLE, with no answer, run, row, event or log holding the reply (%s)', async (_name, writer) => {
    const { route, request, rows, logs, ran, events } = await askRig(writer());
    expectRefusal(await refusalOf(route.handler(request)));
    expect(ran).toEqual([]);
    expect(rows).toEqual([]);
    expect(JSON.stringify([events, logs])).not.toContain(MARKER);
  });

  it.each([
    ['with neither the event id nor the usage', new LibraryAuditUnavailableError()],
    ['with the event id and the usage', new LibraryAuditUnavailableError({ eventId: '0192f000-0000-7000-8000-000000000001', usage: { state: 'known', inputTokens: 3, outputTokens: 4 } })],
    ['the product error', new AuditUnavailableError()],
  ])('maps the error of the classifier to the one refusal (%s)', async (_name, thrown) => {
    const { route, request, ran } = await askRig(rejecting(), () => Promise.reject(thrown));
    expectRefusal(await refusalOf(route.handler(request)));
    expect(ran).toEqual([]);
  });
});

async function summaryRig(sink: AuditSink, thrown?: Error) {
  const store = createMemorySummaryRunStore();
  const events: AuditEvent[] = [];
  const provider: ModelProvider = {
    complete: async (request) => ({ status: 'ok', text: JSON.stringify({ sentences: [{ text: MARKER, cites: ['n1'] }] }), usage: { kind: 'unknown' }, model: 'm', prompt: promptRecordOf(request) }),
  };
  const model = createAuditedModelCall({ provider, configuration: { model: 'm' }, sink });
  const real = createCaseSummarizer({ checks: inlineChecks(), settings, instructions: buildSummaryInstructions('PROMPT', 'TYPOLOGY'), model: () => model, audit: () => ({ record: async (event) => void events.push(event) }), tokenKeys: () => KEYS, runs: () => store, availability: () => ({ available: true }) });
  const caseSummarizer = thrown === undefined ? real : { ...real, summarize: () => Promise.reject(thrown) };
  const node = { ref: { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }, display: { title: 'Ana Silva', type: 'widget' }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } };
  const body: SummaryRequest = { investigationId: INVESTIGATION, sourceId: 'demo', entities: [node.ref], edges: [], aggregates: [], derived: [] };
  const request = {
    policyVersion: () => Promise.resolve('none'),
    principalId: '01939999-0000-7000-8000-0000000000aa',
    principalRole: 'investigator',
    previewOn: true,
    traceId: 'tr-1',
    audit: { record: async (event: AuditEvent) => void events.push(event) },
    caseSummarizer,
    signal: new AbortController().signal,
    readElements: async () => ({ nodes: [node], edges: [], unresolved: 0, omitted: false, notRetrieved: { value: 0, quality: 'exact', scope: 'coverage' }, uncounted: 0, readUnder: { policyVersion: 'none' } }),
    body,
  } as unknown as ExtensionRequest;
  return { route: createSummaryRoute(), request, store, events };
}

describe('a case summary whose model-call record cannot be stored', () => {
  it.each(WRITERS)('is refused with AUDIT_UNAVAILABLE, with no sentence of the draft in the run record or the events (%s)', async (_name, writer) => {
    const { route, request, store, events } = await summaryRig(writer());
    expectRefusal(await refusalOf(route.handler(request)));
    expect(JSON.stringify([store.runs, events])).not.toContain(MARKER);
  });

  it.each([
    ['with neither the event id nor the usage', new LibraryAuditUnavailableError()],
    ['with the event id and the usage', new LibraryAuditUnavailableError({ eventId: '0192f000-0000-7000-8000-000000000001', usage: { state: 'known', inputTokens: 3, outputTokens: 4 } })],
    ['the product error', new AuditUnavailableError()],
  ])('maps the error of the summarizer to the one refusal (%s)', async (_name, thrown) => {
    const { route, request } = await summaryRig(rejecting(), thrown);
    expectRefusal(await refusalOf(route.handler(request)));
  });
});
