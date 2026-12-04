import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AuditEvent, CaseSummaryInput, CaseSummaryOutcome } from '@neburyx/contracts';
import { JUDGE_MODULE, createCheckRunner, createInlineCheckRunner, judgeSentences, parseJudged, type CheckedText, type CheckRunner, type JudgeInput } from '@neburyx-kit/grounded-answers';
import { createAuditedModelCall, promptRecordOf, type ModelProvider } from '@neburyx/ee-ai-runtime';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createEnterpriseExtension } from '../index.js';
import { makeAskFolder, removeAskFolders } from '../testing/ask-folder.js';
import { stopWorkerWatches, tickingClock, watchWorkers, workerRunner } from '../testing/worker-runner.js';
import { judgeCheck } from './judge.js';
import { buildSummaryInstructions } from './instructions.js';
import { createMemorySummaryRunStore } from './run-store.js';
import { SUMMARY_CLOSING_ACTION, SummaryHandled, createCaseSummarizer } from './summarizer.js';

const TEXT: CheckedText = { text: 'n1: Ledger A', keys: new Map([['n1', true]]), lines: new Map([['n1', 'Ledger A']]), inexactCounts: [], unknownCountKeys: new Set() };
const SENTENCES = [{ text: 'Ledger A is listed.', cites: ['n1'] }, { text: 'Ledger B is listed.', cites: ['n9'] }];

describe('the check runner of the built package, with its own worker script and the real check module', () => {
  it('gives in a worker thread the result the check gives in place', async () => {
    let now = 0;
    const runner = createCheckRunner({ thresholdMs: 1, clock: () => now });
    const check = { name: 'built-judge', inline: (input: JudgeInput) => ((now += 100), judgeSentences(input.sentences, input.text)), module: JUDGE_MODULE, parse: parseJudged };
    const inPlace = await runner.run(check, { sentences: SENTENCES, text: TEXT }, { timeoutMs: 10_000 });
    const inWorker = await runner.run(check, { sentences: SENTENCES, text: TEXT }, { timeoutMs: 10_000 });
    expect(inPlace).toMatchObject({ status: 'done', value: { removed: 1 } });
    expect(inWorker).toEqual(inPlace);
  });
});

const input: CaseSummaryInput = { actorId: 'a', actorRole: 'investigator', traceId: 't', policyVersion: 'p1', request: { investigationId: '0192f000-0000-7000-8000-000000000042', sourceId: 'demo', entities: [], edges: [], aggregates: [], derived: [] }, reading: { nodes: [{ ref: { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }, display: { title: 'Ana Silva', type: 'widget' }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } }], edges: [], unresolved: 0, omitted: false, notRetrieved: { value: 0, quality: 'exact', scope: 'coverage' }, uncounted: 0 } };
const settings = { model: 'claude-sonnet-5-5', timeoutMs: 60_000, totalTimeoutMs: 180_000, maxCalls: 2, maxElements: 300, maxOutputTokens: 4000, maxInputTokens: 100_000, retentionDays: 30 };
const reply = (...sentences: { text: string; cites: string[] }[]): string => JSON.stringify({ sentences });
const KEPT = { text: 'A kept sentence.', cites: ['n1'] };
const REJECTED = { text: 'A rejected sentence.', cites: ['n9'] };
const VERDICT = { text: 'The widget is guilty.', cites: ['n1'] };
const DRAFT = reply(KEPT, REJECTED);
const KEYS = { current: { kid: 'abcd1234', bytes: Buffer.alloc(32, 7) } };
const NONE_PASSED_NOTE = 'No sentence of your last reply passed the checks. Reply again, with sentences that cite the elements given.';
const CONCLUSION_NOTE = 'Your last reply stated a conclusion. Describe only what the elements show.';
const SINK_CONTEXT = { databaseUrl: 'postgres://app@db.example.test:5432/neburyx', poolSize: 1, connectionTimeoutMs: 100, statementTimeoutMs: 100, queryTimeoutMs: 100, newId: () => 'id', onConnectionError: () => undefined };
afterEach(stopWorkerWatches);

const primer = { check: judgeCheck, input: { sentences: SENTENCES, text: TEXT } };

interface Click {
  readonly signal?: AbortSignal;
  readonly deadline?: AbortSignal;
}

function summarizerOf(checks: CheckRunner, over: Partial<typeof settings> = {}, replies: readonly string[] = [DRAFT]) {
  const told: string[] = [];
  const requests: string[] = [];
  const events: AuditEvent[] = [];
  const store = createMemorySummaryRunStore();
  const provider: ModelProvider = {
    complete: async (request) => {
      requests.push(request.values);
      return { status: 'ok', text: replies[Math.min(requests.length, replies.length) - 1] ?? DRAFT, usage: { kind: 'unknown' }, model: 'm', prompt: promptRecordOf(request) };
    },
  };
  const model = createAuditedModelCall({ provider, configuration: { model: 'm' }, sink: { record: async () => undefined } });
  const summarizer = createCaseSummarizer({ settings: { ...settings, ...over }, instructions: buildSummaryInstructions('PROMPT', 'TYPOLOGY'), model: () => model, audit: () => ({ record: async (event) => void events.push(event) }), tokenKeys: () => KEYS, runs: () => store, availability: () => ({ available: true }), checks, onCheckRefused: (why) => told.push(why) });
  return { told, requests, events, store, summarize: (click: Click = {}) => summarizer.summarize({ ...input, ...(click.deadline === undefined ? {} : { deadline: click.deadline }) }, click.signal ?? new AbortController().signal) };
}

const shownOf = (outcome: CaseSummaryOutcome) => ({ status: outcome.status, sentences: 'sentences' in outcome ? outcome.sentences : undefined, removedCount: 'removedCount' in outcome ? outcome.removedCount : undefined, calls: 'calls' in outcome ? outcome.calls : undefined, coverage: 'coverage' in outcome ? outcome.coverage : undefined });

describe('the AI case summary with its check in a worker thread', () => {
  it('answers as it does in place: the element citation is kept and the unknown one is removed, though the check ran in a worker', async () => {
    const inPlace = await summarizerOf(createInlineCheckRunner()).summarize();
    const worker = await workerRunner(primer);
    const inWorker = await summarizerOf(worker.runner).summarize();
    expect(worker.inline()).toBe(0);
    expect(inWorker).toMatchObject({ status: 'partial', sentences: [KEPT], removedCount: 1 });
    expect(shownOf(inWorker)).toEqual(shownOf(inPlace));
  });

  it('asks again with the fixed note when no sentence passes in the worker, and answers unsupported with no sentence when the calls are used up', async () => {
    const replies = [reply(REJECTED)];
    const inPlace = summarizerOf(createInlineCheckRunner(), {}, replies);
    const inPlaceAnswer = await inPlace.summarize();
    const worker = await workerRunner(primer);
    const inWorker = summarizerOf(worker.runner, {}, replies);
    const answer = await inWorker.summarize();
    expect(worker.inline()).toBe(0);
    expect(answer).toMatchObject({ status: 'unsupported', removedCount: 1, calls: 2 });
    expect(answer).not.toHaveProperty('sentences');
    expect(answer).not.toHaveProperty('summaryToken');
    expect(inWorker.requests[1]?.endsWith(NONE_PASSED_NOTE)).toBe(true);
    expect(shownOf(answer)).toEqual(shownOf(inPlaceAnswer));
    expect(inWorker.requests).toEqual(inPlace.requests);
  });

  it('asks again with the conclusion note for a verdict sentence in the worker, and answers partial with the kept sentence only when the calls are used up', async () => {
    const replies = [reply(VERDICT, KEPT)];
    const inPlace = summarizerOf(createInlineCheckRunner(), { maxCalls: 3 }, replies);
    const inPlaceAnswer = await inPlace.summarize();
    const worker = await workerRunner(primer);
    const inWorker = summarizerOf(worker.runner, { maxCalls: 3 }, replies);
    const answer = await inWorker.summarize();
    expect(worker.inline()).toBe(0);
    expect(inWorker.requests).toHaveLength(3);
    expect(inWorker.requests[1]?.endsWith(CONCLUSION_NOTE)).toBe(true);
    expect(answer).toMatchObject({ status: 'partial', removedCount: 1, calls: 3, sentences: [KEPT] });
    expect(JSON.stringify(answer)).not.toContain('is guilty');
    expect(shownOf(answer)).toEqual(shownOf(inPlaceAnswer));
    expect(inWorker.requests).toEqual(inPlace.requests);
  });

  it.each([
    ['fails', 'worker-failed', {}],
    ['never', 'timeout', { timeoutMs: 300 }],
  ] as const)('ends the click as handled, and tells the reason, when the worker %s: no sentence is kept', async (replace, reason, over) => {
    const worker = await workerRunner(primer, replace);
    const click = summarizerOf(worker.runner, over);
    await expect(click.summarize()).rejects.toBeInstanceOf(SummaryHandled);
    expect(click.told).toEqual([reason]);
    expect(click.events.at(-1)).toMatchObject({ action: SUMMARY_CLOSING_ACTION, result: 'failed' });
    expect(JSON.stringify(click.events)).not.toContain('A kept sentence');
    expect(worker.inline()).toBe(0);
    await Promise.all(worker.workers.observed.map((observed) => observed.exited));
    expect(worker.workers.observed).toHaveLength(1);
  });

  it('ends the click as cancelled when the client gives up after the worker began: no reason is told, no sentence is kept, and the worker thread ends', async () => {
    const worker = await workerRunner(primer, 'never');
    const click = summarizerOf(worker.runner);
    const client = new AbortController();
    const pending = click.summarize({ signal: client.signal });
    const handled = expect(pending).rejects.toBeInstanceOf(SummaryHandled);
    await worker.started;
    client.abort();
    await handled;
    await Promise.all(worker.workers.observed.map((observed) => observed.exited));
    expect(worker.workers.observed).toHaveLength(1);
    expect(click.told).toEqual([]);
    expect(click.store.runs[0]?.outcome).toBe('cancelled');
    expect(click.events.at(-1)).toMatchObject({ action: SUMMARY_CLOSING_ACTION, result: 'failed', detail: { summary: { outcome: 'cancelled' } } });
    expect(JSON.stringify(click.events)).not.toContain('A kept sentence');
  });

  it('ends the click as the time limit when the caller deadline expires after the worker began: no sentence is kept, and the worker thread ends', async () => {
    const worker = await workerRunner(primer, 'never');
    const click = summarizerOf(worker.runner);
    const deadline = new AbortController();
    const pending = click.summarize({ deadline: deadline.signal });
    await worker.started;
    deadline.abort();
    const answer = await pending;
    await Promise.all(worker.workers.observed.map((observed) => observed.exited));
    expect(answer).toEqual({ status: 'timeLimit', calls: 1 });
    expect(click.told).toEqual([]);
    expect(click.store.runs[0]?.outcome).toBe('timeLimit');
    expect(JSON.stringify(click.events)).not.toContain('A kept sentence');
  });

  it('completes a second click while the check of the first never answers, then ends the first as a timeout and its worker thread with it', async () => {
    const worker = await workerRunner(primer, (call) => (call === 0 ? 'never' : undefined));
    const click = summarizerOf(worker.runner, { timeoutMs: 1_500 });
    let firstEnded = false;
    // the first click is only ever seen as rejected: a fulfilled one resolves to nothing, and the instance check below fails it
    const first = click.summarize().then(
      () => undefined,
      (error: unknown) => {
        firstEnded = true;
        return error;
      },
    );
    await worker.started;
    const second = await click.summarize();
    expect(second).toMatchObject({ status: 'partial', sentences: [KEPT], removedCount: 1 });
    expect(firstEnded).toBe(false);
    expect(worker.inline()).toBe(0);
    expect(await first).toBeInstanceOf(SummaryHandled);
    expect(firstEnded).toBe(true);
    const [stuck, finished] = worker.workers.observed;
    await Promise.all([stuck?.exited, finished?.answered, finished?.exited]);
    expect(worker.workers.observed).toHaveLength(2);
    expect(click.told).toEqual(['timeout']);
  });
});

describe('the AI case summary of the extension, with the check runner the extension makes for itself', () => {
  let server: Server;
  let baseUrl: string;
  let stopClock: (() => void) | undefined;
  const folder = makeAskFolder(['demo']);
  const keyFolder = mkdtempSync(join(tmpdir(), 'summary-key-'));
  const keyFile = join(keyFolder, 'token.key');
  writeFileSync(keyFile, `${'7'.repeat(64)}\n`, { mode: 0o600 });

  beforeAll(async () => {
    server = createServer((request, response) => {
      request.resume();
      request.on('end', () => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [{ type: 'text', text: DRAFT }], stop_reason: 'end_turn', usage: { input_tokens: 3, output_tokens: 4 } }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address: string | AddressInfo | null = server.address();
    if (address === null || typeof address === 'string') throw new Error('the model stand-in has no port');
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterEach(() => stopClock?.());

  afterAll(async () => {
    removeAskFolders();
    rmSync(keyFolder, { recursive: true, force: true });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('runs the first click in place and sends the next to the installed worker script and judge module, which answer and end, with the same answer', async () => {
    const extension = createEnterpriseExtension({ modelBaseUrl: baseUrl, summaryRunStore: () => createMemorySummaryRunStore() });
    const configured = await extension.configure?.({ preview: true }, { NEBURYX_ASK_API_KEY: 'not-a-real-key', NEBURYX_ASK_MAPPING_FOLDER: folder, NEBURYX_SUMMARY_TOKEN_KEY_FILE: keyFile }, { sourceIds: ['demo'], features: { ask: true, summary: true, assistant: false } });
    expect(configured?.ok).toBe(true);
    extension.attachAudit?.({ record: () => Promise.resolve() });
    extension.attachDurableAudit?.({ record: () => Promise.resolve() });
    const mounted = extension.openStores?.(SINK_CONTEXT);
    const summarizer = extension.caseSummarizer?.();
    if (summarizer === undefined) throw new Error('the extension made no summarizer');
    const watch = watchWorkers();
    stopClock = tickingClock(100);
    try {
      const first = await summarizer.summarize(input, new AbortController().signal);
      expect(watch.observed).toHaveLength(0);
      const second = await summarizer.summarize(input, new AbortController().signal);
      expect(watch.observed).toHaveLength(1);
      const [worker] = watch.observed;
      await Promise.all([worker?.online, worker?.answered, worker?.exited]);
      expect(first).toMatchObject({ status: 'partial', sentences: [KEPT], removedCount: 1 });
      expect(shownOf(second)).toEqual(shownOf(first));
    } finally {
      watch.stop();
      await mounted?.close();
    }
  });
});
