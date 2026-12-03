import { JUDGE_MODULE, createCheckRunner, createInlineCheckRunner, judgeSentences, parseJudged, type CheckedText, type CheckRunner, type JudgeInput } from '@neburyx-kit/grounded-answers';
import { createAuditedModelCall, promptRecordOf, type ModelProvider } from '@neburyx/ee-ai-runtime';
import { describe, expect, it } from 'vitest';
import { workerRunner } from '../testing/worker-runner.js';
import { judgeCheck } from './judge.js';
import { buildSummaryInstructions } from './instructions.js';
import { createMemorySummaryRunStore } from './run-store.js';
import { SummaryHandled, createCaseSummarizer } from './summarizer.js';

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

// New with the move of the answer check to the library: the product's own check, through the AI case summary, in the library's worker.
describe('the AI case summary with its check in a worker thread', () => {
  const input = { actorId: 'a', actorRole: 'investigator' as const, traceId: 't', policyVersion: 'p1', request: { investigationId: '0192f000-0000-7000-8000-000000000042', sourceId: 'demo', entities: [], edges: [], aggregates: [], derived: [] }, reading: { nodes: [{ ref: { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }, display: { title: 'Ana Silva', type: 'widget' }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } }], edges: [], unresolved: 0, omitted: false, notRetrieved: { value: 0, quality: 'exact' as const, scope: 'coverage' }, uncounted: 0 } };
  const settings = { model: 'claude-sonnet-5-5', timeoutMs: 60_000, totalTimeoutMs: 180_000, maxCalls: 2, maxElements: 300, maxOutputTokens: 4000, maxInputTokens: 100_000, retentionDays: 30 };
  const DRAFT = JSON.stringify({ sentences: [{ text: 'A kept sentence.', cites: ['n1'] }, { text: 'A rejected sentence.', cites: ['n9'] }] });
  const KEYS = { current: { kid: 'abcd1234', bytes: Buffer.alloc(32, 7) } };
  const primer = { check: judgeCheck, input: { sentences: SENTENCES, text: TEXT } };

  const summarize = async (checks: CheckRunner, told: string[] = [], over: Partial<typeof settings> = {}) => {
    const provider: ModelProvider = { complete: async (request) => ({ status: 'ok', text: DRAFT, usage: { kind: 'unknown' }, model: 'm', prompt: promptRecordOf(request) }) };
    const model = createAuditedModelCall({ provider, configuration: { model: 'm' }, sink: { record: async () => undefined } });
    const summarizer = createCaseSummarizer({ settings: { ...settings, ...over }, instructions: buildSummaryInstructions('PROMPT', 'TYPOLOGY'), model: () => model, audit: () => ({ record: async () => undefined }), tokenKeys: () => KEYS, runs: () => createMemorySummaryRunStore(), availability: () => ({ available: true }), checks, onCheckRefused: (why) => told.push(why) });
    return summarizer.summarize(input, new AbortController().signal);
  };

  it('answers as it does in place: the element citation is kept and the unknown one is removed, though the check ran in a worker', async () => {
    const inPlace = await summarize(createInlineCheckRunner());
    const worker = await workerRunner(primer);
    const inWorker = await summarize(worker.runner);
    expect(worker.inline()).toBe(0);
    expect(inWorker).toMatchObject({ status: 'partial', sentences: [{ text: 'A kept sentence.', cites: ['n1'] }], removedCount: 1 });
    expect(inWorker).toMatchObject({ status: inPlace.status, sentences: inPlace.status === 'partial' ? inPlace.sentences : [], removedCount: 1 });
  });

  it.each([
    ['fails', 'worker-failed', {}],
    ['never', 'timeout', { timeoutMs: 300 }],
  ] as const)('ends the click as handled, and tells the reason, when the worker %s: no sentence is kept', async (replace, reason, over) => {
    const worker = await workerRunner(primer, replace);
    const told: string[] = [];
    await expect(summarize(worker.runner, told, over)).rejects.toBeInstanceOf(SummaryHandled);
    expect(told).toEqual([reason]);
    expect(worker.inline()).toBe(0);
  });

  it('completes a second request while a check that never answers is outstanding, then ends that check as a timeout', async () => {
    const stuck = await workerRunner(primer, 'never');
    const order: string[] = [];
    const slow = stuck.runner.run(judgeCheck, primer.input, { timeoutMs: 600 }).then((outcome) => (order.push('slow'), outcome));
    const second = createCheckRunner({ thresholdMs: 1_000_000 }).run(judgeCheck, primer.input, { timeoutMs: 10_000 }).then((outcome) => (order.push('second'), outcome));
    expect(await second).toMatchObject({ status: 'done' });
    expect(await slow).toEqual({ status: 'refused', reason: 'timeout' });
    expect(order).toEqual(['second', 'slow']);
  });
});
