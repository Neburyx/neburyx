import { writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import type { CaseSummarizer } from '@neburyx/contracts';
import { DEFAULT_OFFLOAD_THRESHOLD_MS, judgeSentences, type CheckedText } from '@neburyx-kit/grounded-answers';
import { createEnterpriseExtension, createInlineCheckRunner, createMemoryAssistantRunStore, createMemoryAssistantPendingStore, createMemoryAssistantThreadStore } from '@neburyx/ee-ask';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_AI_SLOT_SHARE } from '../../../services/api/src/seams/ai-share.js';
import { makeAskFolder, removeAskFolders } from '../../../services/api/src/testing/ask-folder.js';
import { stopWorkerWatches, tickingClock, watchWorkers } from '../../../ee/ask/src/testing/worker-runner.js';
import { startModelStub, type ModelStub } from '../../ask-safety-suite/src/stub.js';
import { timeManualExpand } from './ai-load.js';
import { RECORD_PATH, percentile, readRecord, statisticsOf, type AiRuntimeRecord, type Statistics } from './ai-load.record.js';
import { finishAll, startRig, type RigOptions } from './rig.js';

afterAll(removeAskFolders);
afterEach(stopWorkerWatches);

/** Set by `pnpm --filter @neburyx/concurrency-suite calibrate`; without it the calibration below runs short and writes nothing, so a run of the tests never rewrites the record. */
const CALIBRATING = process.env['NBX_AI_CALIBRATE'] !== undefined;

/** The rig's client holds at most 64 sockets, and the manual expand needs one of them, so the AI requests in flight are 48: more than the 32 slots of a source and the 2 of a person. */
const AI_REQUESTS = 48;
const READ_MS_LIST = [10, 15, 20, 25, 30, 35, 40, 45, 50];
const SHORT_READ_MS_LIST = [10, 20];
const SHARE = DEFAULT_AI_SLOT_SHARE;
/** Headroom over the measured regression of the manual expand's time, rounded up to a twentieth. */
const HEADROOM = 1.25;
const CHECK_ELEMENTS = 300;
const CHECK_SENTENCES = 30;
const CHECK_RUNS = 200;
const OFFLOAD_STEP_MS = 5;
const OFFLOAD_FACTOR = 4;

// A case that measures runs 18 manual expands through the real API, 9 alone and 9 with 48 AI requests beside each.
// Beside the whole workspace's parallel tests, cases of this file ran 6 to 14 times slower than alone and went past the suite's 15 s.
// The asserted figures are on the suite's clock and came out the same on fast and slow cores, so 60 s gives a loaded machine time and still ends a hang.
const LOADED_RUN_TIMEOUT_MS = 60_000;

const SUMMARIZER: CaseSummarizer = {
  maxElements: 300,
  availability: () => ({ available: true }),
  summarize: async () => ({ status: 'ok', sentences: [], citations: [], coverage: { retrieval: '0 shown', summary: 'none' }, removedCount: 0, sent: '', model: 'm', calls: 1, summaryToken: 'v1.x' }),
};

const INTENTS = { nodeById: { parameters: ['id'], template: 'entity', settings: { ref: { entityType: 'node_a', stableId: '$id' } } } };

/** The real enterprise extension, configured as an operator would, with a stub summarizer and a stub classifier in place of the model: the reads of an Ask question and of a summary click are the real ones. */
async function aiLoadOptions(): Promise<RigOptions> {
  const extension = createEnterpriseExtension({ checks: createInlineCheckRunner() });
  const configured = await extension.configure?.({ preview: true }, { NEBURYX_ASK_API_KEY: 'not-a-real-key', NEBURYX_ASK_MAPPING_FOLDER: makeAskFolder(['demo'], INTENTS) }, { sourceIds: ['demo'] });
  if (configured?.ok !== true) throw new Error('the extension of the AI load could not be configured');
  return { extension, caseSummarizer: SUMMARIZER, askClassifier: { availability: () => ({ available: true }), classify: async () => ({ ok: true, intent: 'nodeById', entities: { id: 'H-1' } }) } };
}

function toolNamesOf(body: string): string[] {
  const parsed: unknown = JSON.parse(body);
  if (typeof parsed !== 'object' || parsed === null || !('tools' in parsed) || !Array.isArray(parsed.tools)) return [];
  return parsed.tools.flatMap((entry: unknown) => (typeof entry === 'object' && entry !== null && 'name' in entry && typeof entry.name === 'string' ? [entry.name] : []));
}

/** The model of the assistant as a load sees it: the router sends every turn to the intent, the agent asks for the reads it is given in turn and is then done, and its answer cites the first read. */
function readingModel(readsWanted: number): (body: string) => string {
  return scriptedModel({ route: { route: 'ask', intent: 'nodeById', entities: { id: 'H-1' } }, readsWanted, read: (reads) => ({ tool: 'nodeById', values: { id: `H-${reads + 1}` } }), sentence: { text: 'A node is listed.', cites: ['r1'] } });
}

interface Script {
  readonly route: Record<string, unknown>;
  readonly readsWanted: number;
  readonly read: (reads: number) => Record<string, unknown>;
  readonly sentence: { readonly text: string; readonly cites: readonly string[] };
}

function scriptedModel(script: Script): (body: string) => string {
  let lastBody = '';
  return (body) => {
    const offered = toolNamesOf(body);
    if (offered.length === 0) return JSON.stringify(script.route);
    const answer = JSON.stringify({ sentences: [script.sentence] });
    if (offered.length === 1 && offered[0] === 'answer') return answer;
    const reads = body.split('"tool_result"').length - 1;
    if (reads < script.readsWanted) return JSON.stringify(script.read(reads));
    // the stand-in asks for this reply twice in a request that ends the reading: first the end of it, then the answer
    const asked = lastBody === body;
    lastBody = asked ? '' : body;
    return asked ? answer : '{"done":true}';
  };
}

const assistantModelReply = readingModel(2);

/** The same extension with the assistant on, its model a stand-in on the loopback address: a turn makes its two reads through the gate as AI reads, beside the Ask and summary reads. */
async function assistantLoadOptions(model: ModelStub, checks: 'inline' | 'packaged' = 'inline'): Promise<RigOptions> {
  const extension = createEnterpriseExtension({ ...(checks === 'inline' ? { checks: createInlineCheckRunner() } : {}), modelBaseUrl: model.baseUrl, assistantRunStore: () => createMemoryAssistantRunStore(), assistantThreadStore: () => createMemoryAssistantThreadStore(), assistantPendingStore: () => createMemoryAssistantPendingStore() });
  const configured = await extension.configure?.({ preview: true }, { NEBURYX_ASK_API_KEY: 'not-a-real-key', NEBURYX_ASK_MAPPING_FOLDER: makeAskFolder(['demo'], INTENTS), NEBURYX_ASSISTANT_MAX_STEPS: '4' }, { sourceIds: ['demo'], features: { ask: true, summary: true, assistant: true } });
  if (configured?.ok !== true) throw new Error('the extension of the assistant load could not be configured');
  extension.attachAudit?.({ record: () => Promise.resolve() });
  return { extension, caseSummarizer: SUMMARIZER, askClassifier: { availability: () => ({ available: true }), classify: async () => ({ ok: true, intent: 'nodeById', entities: { id: 'H-1' } }) } };
}

function checkTimeP95(): number {
  const lines = Array.from({ length: CHECK_ELEMENTS }, (_, index) => `n${index + 1} | "widget" | title: "Ana Silva ${index + 1}" | id: W-${index + 1}`);
  const text: CheckedText = {
    text: lines.join('\n'),
    keys: new Map(lines.map((_, index) => [`n${index + 1}`, true])),
    lines: new Map(lines.map((line, index) => [`n${index + 1}`, line])),
    inexactCounts: [],
    unknownCountKeys: new Set(),
  };
  const sentences = Array.from({ length: CHECK_SENTENCES }, (_, index) => ({ text: `Ana Silva ${index + 1} is listed with W-${index + 1}.`, cites: [`n${index + 1}`, `n${index + 2}`] }));
  const times: number[] = [];
  for (let run = 0; run < CHECK_RUNS; run += 1) {
    const started = performance.now();
    judgeSentences(sentences, text);
    times.push(performance.now() - started);
  }
  return percentile(times, 0.95);
}

/** The calibration: times the manual expand alone, with the AI requests under the share and with the share off, for each source read time, and the shared check on the largest view. */
async function calibrate(options: RigOptions, readMsList: readonly number[]): Promise<AiRuntimeRecord> {
  const alone: number[] = [];
  const withAi: number[] = [];
  const withoutShare: number[] = [];
  const ratios: number[] = [];
  for (const readMs of readMsList) {
    const base = (await timeManualExpand(options, { aiRequests: 0, readMs })).expandMs;
    const shared = (await timeManualExpand(options, { aiRequests: AI_REQUESTS, readMs, aiShare: SHARE })).expandMs;
    alone.push(base);
    withAi.push(shared);
    withoutShare.push((await timeManualExpand(options, { aiRequests: AI_REQUESTS, readMs })).expandMs);
    ratios.push(shared / base);
  }
  const checkP95 = checkTimeP95();
  return {
    workload: { aiRequests: AI_REQUESTS, readMsList, repetitions: readMsList.length },
    share: SHARE,
    alone: statisticsOf(alone),
    withAiRequests: statisticsOf(withAi),
    withoutShare: statisticsOf(withoutShare),
    margin: { ratio: Math.ceil((percentile(ratios, 0.95) * HEADROOM) / 0.05) * 0.05 },
    offload: { thresholdMs: Math.max(OFFLOAD_STEP_MS, Math.ceil((checkP95 * OFFLOAD_FACTOR) / OFFLOAD_STEP_MS) * OFFLOAD_STEP_MS), measuredP95Ms: Math.round(checkP95 * 1000) / 1000 },
  };
}

describe('the calibration of the AI runtime', () => {
  it.runIf(CALIBRATING)('records the workload, the margin and the offload threshold from a full run', async () => {
    const record = await calibrate(await aiLoadOptions(), READ_MS_LIST);
    expect(record.withAiRequests.p95Ms).toBeLessThanOrEqual(record.alone.p95Ms * record.margin.ratio);
    writeFileSync(RECORD_PATH, `${JSON.stringify(record, null, 2)}\n`);
  });

  // a shorter run of 6 manual expands: 2.3 s alone on the dev machine, so 60 s is about 26 times that
  it('gives a record from a short run that holds the share to its margin and shows the share off to be slower', { timeout: LOADED_RUN_TIMEOUT_MS }, async () => {
    const record = await calibrate(await aiLoadOptions(), SHORT_READ_MS_LIST);
    expect(record.workload).toMatchObject({ aiRequests: AI_REQUESTS, repetitions: SHORT_READ_MS_LIST.length });
    expect(record.withAiRequests.p95Ms).toBeLessThanOrEqual(record.alone.p95Ms * record.margin.ratio);
    expect(record.withoutShare.p95Ms).toBeGreaterThan(record.alone.p95Ms * record.margin.ratio);
    expect(record.offload.thresholdMs).toBeGreaterThanOrEqual(OFFLOAD_STEP_MS);
  });
});

describe.skipIf(CALIBRATING)('a manual expand beside AI requests', () => {
  const within = (record: AiRuntimeRecord, statistics: Statistics, alone: Statistics): boolean => statistics.medianMs <= alone.medianMs * record.margin.ratio && statistics.p95Ms <= alone.p95Ms * record.margin.ratio;

  async function measured(record: AiRuntimeRecord, aiShare: number | undefined): Promise<{ alone: Statistics; withAi: Statistics }> {
    const options = await aiLoadOptions();
    const alone: number[] = [];
    const withAi: number[] = [];
    for (const readMs of record.workload.readMsList) {
      alone.push((await timeManualExpand(options, { aiRequests: 0, readMs })).expandMs);
      withAi.push((await timeManualExpand(options, { aiRequests: record.workload.aiRequests, readMs, ...(aiShare === undefined ? {} : { aiShare }) })).expandMs);
    }
    return { alone: statisticsOf(alone), withAi: statisticsOf(withAi) };
  }

  it('stays within the recorded margin of its time alone, in the median and the 95th percentile, with the recorded number of AI requests running', { timeout: LOADED_RUN_TIMEOUT_MS }, async () => {
    const record = readRecord();
    const { alone, withAi } = await measured(record, record.share);
    expect(within(record, withAi, alone)).toBe(true);
  });

  it('is caught when the share is off: the same run goes over the margin', { timeout: LOADED_RUN_TIMEOUT_MS }, async () => {
    const record = readRecord();
    const { alone, withAi } = await measured(record, undefined);
    expect(within(record, withAi, alone)).toBe(false);
  });

  it('has the recorded figures as the defaults of the share and of the offload threshold', () => {
    const record = readRecord();
    expect(record.share).toBe(DEFAULT_AI_SLOT_SHARE);
    expect(record.offload.thresholdMs).toBe(DEFAULT_OFFLOAD_THRESHOLD_MS);
  });
});

describe.skipIf(CALIBRATING)('the check runner the extension makes for itself, under real assistant turns', () => {
  const TURNS = 3;

  it('runs the check of the first turn in place and sends the checks of the later turns to the installed worker script and judge module, each of which answers and ends, while every turn is answered with its citation', async () => {
    const model = await startModelStub(readingModel(1));
    const watch = watchWorkers();
    let stopClock: (() => void) | undefined;
    let rig: Awaited<ReturnType<typeof startRig>> | undefined;
    try {
      stopClock = tickingClock(DEFAULT_OFFLOAD_THRESHOLD_MS * 2);
      rig = await startRig({ ...(await assistantLoadOptions(model, 'packaged')), summary: true });
      const answers: Awaited<ReturnType<typeof rig.http>>[] = [];
      const startedWorkers: number[] = [];
      for (let turn = 0; turn < TURNS; turn += 1) {
        const pending = rig.http(undefined, 'assistant');
        await finishAll(rig, [pending]);
        answers.push(await pending);
        startedWorkers.push(watch.observed.length);
      }
      expect(startedWorkers[0]).toBe(0);
      expect(startedWorkers.at(-1)).toBeGreaterThan(0);
      await Promise.all(watch.observed.flatMap((worker) => [worker.online, worker.answered, worker.exited]));
      for (const answer of answers) {
        expect(answer.status).toBe(200);
        expect(answer.body).toMatchObject({ status: 'answered', citations: [{ key: 'r1' }] });
      }
    } finally {
      stopClock?.();
      watch.stop();
      await rig?.close();
      await model.close();
    }
  });
});

describe.skipIf(CALIBRATING)('the check runner the extension makes for itself, with an answer that cites no element', () => {
  const TURNS = 3;
  const CASES = [
    { name: 'the coverage line of the view', key: 'c1', view: [JSON.stringify(['node', 'demo', 'node_a', 'H-1'])], model: () => scriptedModel({ route: { route: 'view' }, readsWanted: 1, read: () => ({ tool: 'view', values: {} }), sentence: { text: 'No relationship is shown in the view.', cites: ['c1'] } }) },
    { name: 'the line of a read', key: 's1', view: [], model: () => scriptedModel({ route: { route: 'ask', intent: 'nodeById', entities: { id: 'H-1' } }, readsWanted: 1, read: () => ({ tool: 'nodeById', values: { id: 'H-1' } }), sentence: { text: 'The read of nodeById is listed.', cites: ['s1'] } }) },
  ] as const;

  it.each(CASES)('keeps $name cited in every answer, the first checked in place and the later ones in worker threads', { timeout: LOADED_RUN_TIMEOUT_MS }, async (chosen) => {
    const model = await startModelStub(chosen.model());
    const watch = watchWorkers();
    let stopClock: (() => void) | undefined;
    let rig: Awaited<ReturnType<typeof startRig>> | undefined;
    try {
      stopClock = tickingClock(DEFAULT_OFFLOAD_THRESHOLD_MS * 2);
      rig = await startRig({ ...(await assistantLoadOptions(model, 'packaged')), summary: true });
      const answers: Awaited<ReturnType<typeof rig.http>>[] = [];
      const startedWorkers: number[] = [];
      for (let turn = 0; turn < TURNS; turn += 1) {
        const pending = rig.http(undefined, 'assistant', chosen.view);
        await finishAll(rig, [pending]);
        answers.push(await pending);
        startedWorkers.push(watch.observed.length);
      }
      expect(startedWorkers[0]).toBe(0);
      expect(startedWorkers.at(-1)).toBeGreaterThan(0);
      await Promise.all(watch.observed.flatMap((worker) => [worker.online, worker.answered, worker.exited]));
      for (const answer of answers) {
        expect(answer.status).toBe(200);
        expect(answer.body).toMatchObject({ status: 'answered', citations: expect.arrayContaining([expect.objectContaining({ key: chosen.key })]) });
      }
    } finally {
      stopClock?.();
      watch.stop();
      await rig?.close();
      await model.close();
    }
  });
});

describe.skipIf(CALIBRATING)('a manual expand beside real assistant turns', () => {
  const KINDS = ['ask', 'summary', 'assistant'] as const;

  async function measured(aiShare: number | undefined, checks: 'inline' | 'packaged' = 'inline'): Promise<{ record: AiRuntimeRecord; alone: Statistics; withAi: Statistics; steps: number }> {
    const record = readRecord();
    const model = await startModelStub(assistantModelReply);
    try {
      const options = await assistantLoadOptions(model, checks);
      const alone: number[] = [];
      const withAi: number[] = [];
      for (const readMs of record.workload.readMsList) {
        alone.push((await timeManualExpand(options, { aiRequests: 0, readMs })).expandMs);
        withAi.push((await timeManualExpand(options, { aiRequests: record.workload.aiRequests, readMs, kinds: KINDS, ...(aiShare === undefined ? {} : { aiShare }) })).expandMs);
      }
      return { record, alone: statisticsOf(alone), withAi: statisticsOf(withAi), steps: model.requests.filter((body) => body.includes('"tool_result"')).length };
    } finally {
      await model.close();
    }
  }
  const within = (record: AiRuntimeRecord, statistics: Statistics, alone: Statistics): boolean => statistics.medianMs <= alone.medianMs * record.margin.ratio && statistics.p95Ms <= alone.p95Ms * record.margin.ratio;

  it('stays within the recorded margin of its time alone with a third of the AI requests real assistant turns, whose model is asked for a next step and whose reads go through the gate', { timeout: LOADED_RUN_TIMEOUT_MS }, async () => {
    const { record, alone, withAi, steps } = await measured(readRecord().share);
    expect(steps).toBeGreaterThan(0);
    expect(within(record, withAi, alone)).toBe(true);
  });

  it('stays within the recorded margin with the extension making its own check runner, the packaged one, instead of the inline runner a test injects', { timeout: LOADED_RUN_TIMEOUT_MS }, async () => {
    const { record, alone, withAi, steps } = await measured(readRecord().share, 'packaged');
    expect(steps).toBeGreaterThan(0);
    expect(within(record, withAi, alone)).toBe(true);
  });

  it('is caught when the share is off: the same run goes over the margin', { timeout: LOADED_RUN_TIMEOUT_MS }, async () => {
    const { record, alone, withAi } = await measured(undefined);
    expect(within(record, withAi, alone)).toBe(false);
  });
});
