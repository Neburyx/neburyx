import { AIMessage, fakeModel } from '@neburyx/ee-assistant-agent/testing';
import { createCheckRunner, createInlineCheckRunner, type CheckRunner } from '@neburyx-kit/grounded-answers';
import { afterEach, describe, expect, it } from 'vitest';
import { judgeCheck } from '../case-summary/judge.js';
import { removeAskFolders } from '../testing/ask-folder.js';
import { VIEW_BODY, answerOf, ok, rig, V, zeroResult } from '../testing/assistant-rig.js';
import { stopWorkerWatches, tickingClock, watchWorkers, workerRunner } from '../testing/worker-runner.js';

afterEach(() => {
  stopWorkerWatches();
  removeAskFolders();
});

const primer = { check: judgeCheck, input: { sentences: [{ text: 'A sentence.', cites: ['n1'] }], text: { text: 'n1: a', keys: new Map([['n1', true]]), lines: new Map([['n1', 'a']]), inexactCounts: [], unknownCountKeys: new Set<string>() } } };
const VIEW = ok('{"route":"view"}');
const ASK = ok('{"route":"ask"}');
const NOT_ANSWERED = 'I can’t support an answer from this investigation.';

const coverageTurn = () =>
  fakeModel()
    .respondWithTools([{ name: 'view', args: {} }])
    .respondWithTools([{ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: 'No relationship is shown in the view.', cites: ['c1'] }, { text: `${V.title} A-1 is in view.`, cites: ['n1'] }, { text: 'Nothing else is shown.', cites: ['n9'] }] }] } }])
    .respond(new AIMessage('Done.'));
const readTurn = () =>
  fakeModel()
    .respondWithTools([{ name: 'byId', args: { id: 'A-2' } }])
    .respondWithTools([{ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: 'The read of byId found nothing.', cites: ['s1'] }, { text: 'Nothing else is shown.', cites: ['n9'] }] }] } }])
    .respond(new AIMessage('Done.'));
const removedTurn = () =>
  fakeModel()
    .respondWithTools([{ name: 'view', args: {} }])
    .respondWithTools([{ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: `${V.title} Z-9 is in view.`, cites: ['n9'] }] }] } }])
    .respond(new AIMessage('Done.'));

const CASES = [
  { name: 'a kept coverage-only citation', turn: coverageTurn, reply: VIEW, body: VIEW_BODY, kept: 'c1', run: undefined },
  { name: 'a kept read-only citation', turn: readTurn, reply: ASK, body: undefined, kept: 's1', run: () => ({ status: 'ok' as const, result: zeroResult() }) },
] as const;

const startTurn = async (checks: CheckRunner, chosen: (typeof CASES)[number]) => {
  const t = await rig({ reply: chosen.reply, agent: { model: chosen.turn() }, checks, ...(chosen.run === undefined ? {} : { run: chosen.run }) });
  return answerOf(t.route.handler(t.request(chosen.body)));
};

describe('the checked answer tool with its check in a worker thread', () => {
  it.each(CASES)('answers as it does in place, for $name and a removed one: the citation stays in the answer and the removed sentence is not shown', async (chosen) => {
    const inPlace = await startTurn(createInlineCheckRunner(), chosen);
    const worker = await workerRunner(primer);
    const inWorker = await startTurn(worker.runner, chosen);
    expect(worker.inline()).toBe(0);
    expect(worker.workers.observed.length).toBeGreaterThan(0);
    expect(inWorker).toMatchObject({ status: 'answered', citations: expect.arrayContaining([expect.objectContaining({ key: chosen.kept })]) });
    expect(JSON.stringify(inWorker)).not.toContain('Nothing else is shown');
    expect(JSON.stringify(inWorker)).not.toContain('"n9"');
    expect(JSON.stringify(inWorker)).toBe(JSON.stringify(inPlace));
  });

  it('answers partial with the investigator-facing coverage line when a sentence is removed in the worker', async () => {
    const worker = await workerRunner(primer);
    const answer = await startTurn(worker.runner, CASES[0]);
    expect(answer).toMatchObject({ status: 'answered', coverage: { retrieval: 'view: 2 shown · 0 not yet retrieved (exact)', summary: 'The answer cites 1 of the 2 elements the reads returned.' } });
  });

  it('ends with the fixed sentence, and shows no removed sentence, when the worker removes every sentence', async () => {
    const worker = await workerRunner(primer);
    const t = await rig({ reply: VIEW, agent: { model: removedTurn() }, checks: worker.runner });
    const answer = await answerOf(t.route.handler(t.request(VIEW_BODY)));
    expect(answer).toEqual({ status: 'not-answered', route: 'view', sentence: NOT_ANSWERED });
    expect(worker.workers.observed.length).toBeGreaterThan(0);
    expect(JSON.stringify(answer)).not.toContain('Z-9');
  });
});

describe('the checked answer tool with the check runner the extension makes for itself', () => {
  it.each(CASES)('runs the first turn in place and sends the next to the installed worker script and judge module, with the same answer, for $name', async (chosen) => {
    const runner = createCheckRunner();
    const watch = watchWorkers();
    const stopClock = tickingClock(100);
    try {
      const first = await startTurn(runner, chosen);
      expect(watch.observed).toHaveLength(0);
      const second = await startTurn(runner, chosen);
      expect(watch.observed).toHaveLength(1);
      const [worker] = watch.observed;
      await Promise.all([worker?.online, worker?.answered, worker?.exited]);
      expect(second).toMatchObject({ status: 'answered', citations: expect.arrayContaining([expect.objectContaining({ key: chosen.kept })]) });
      expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    } finally {
      stopClock();
    }
  });
});

describe('the view answer with its check in a worker thread', () => {
  const good = ok(JSON.stringify({ sentences: [{ text: 'Account A-1 is in view.', cites: ['n1'] }] }));
  const mixed = ok(JSON.stringify({ sentences: [{ text: 'Account A-1 is in view.', cites: ['n1'] }, { text: 'Account Z-9 is in view.', cites: ['n9'] }] }));
  const removed = ok(JSON.stringify({ sentences: [{ text: 'Account Z-9 is in view.', cites: ['n9'] }] }));

  it('answers unavailable with kind service, and shows no sentence, when the worker fails', async () => {
    const worker = await workerRunner(primer, 'fails');
    const t = await rig({ view: good, checks: worker.runner });
    const answer = await answerOf(t.route.handler(t.request(VIEW_BODY)));
    expect(answer).toMatchObject({ status: 'unavailable', kind: 'service', readStarted: true });
    expect(JSON.stringify(answer)).not.toContain('is in view');
  });

  it('answers unavailable with kind timeout, and shows no sentence, when the time of the turn is spent after the worker began, and the worker thread ends', async () => {
    const worker = await workerRunner(primer, 'never');
    const t = await rig({ view: good, checks: worker.runner });
    const turn = answerOf(t.route.handler(t.request(VIEW_BODY)));
    await worker.started;
    t.expire();
    const answer = await turn;
    await Promise.all(worker.workers.observed.map((observed) => observed.exited));
    expect(worker.workers.observed).toHaveLength(1);
    expect(answer).toMatchObject({ status: 'unavailable', kind: 'timeout' });
    expect(JSON.stringify(answer)).not.toContain('is in view');
  });

  it('ends the turn as cancelled, shows no sentence, and ends the worker thread, when the client gives up after the worker began', async () => {
    const worker = await workerRunner(primer, 'never');
    const t = await rig({ view: good, checks: worker.runner });
    const client = new AbortController();
    const turn = t.route.handler(t.request(VIEW_BODY, { signal: client.signal }));
    const cancelled = expect(turn).rejects.toThrow('the request was cancelled');
    await worker.started;
    client.abort();
    await cancelled;
    await Promise.all(worker.workers.observed.map((observed) => observed.exited));
    expect(worker.workers.observed).toHaveLength(1);
    const closing = t.events.filter((event) => event.action === 'assistant.turn.closed').map((event) => JSON.stringify(event));
    expect(closing).toHaveLength(1);
    expect(closing[0]).toContain('"outcome":"cancelled"');
    expect(JSON.stringify(t.events)).not.toContain('is in view');
  });

  it('answers with the kept sentence and its coverage line, and not the removed one, when the worker removes one of two', async () => {
    const worker = await workerRunner(primer);
    const t = await rig({ view: mixed, checks: worker.runner });
    const answer = await answerOf(t.route.handler(t.request(VIEW_BODY)));
    expect(worker.inline()).toBe(0);
    expect(answer).toMatchObject({ status: 'answered', blocks: [{ kind: 'sentences', sentences: [{ text: 'Account A-1 is in view.', cites: ['n1'] }] }] });
    expect(JSON.stringify(answer)).not.toContain('Z-9');
  });

  it('ends with the fixed sentence when the worker removes every sentence', async () => {
    const worker = await workerRunner(primer);
    const t = await rig({ view: removed, checks: worker.runner });
    const answer = await answerOf(t.route.handler(t.request(VIEW_BODY)));
    expect(worker.workers.observed.length).toBeGreaterThan(0);
    expect(answer).toMatchObject({ status: 'not-answered', sentence: NOT_ANSWERED });
    expect(JSON.stringify(answer)).not.toContain('Z-9');
  });
});
