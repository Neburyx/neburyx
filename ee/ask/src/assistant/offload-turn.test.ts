import { AIMessage, fakeModel } from '@neburyx/ee-assistant-agent/testing';
import { createInlineCheckRunner, type CheckRunner } from '@neburyx-kit/grounded-answers';
import { describe, expect, it } from 'vitest';
import { judgeCheck } from '../case-summary/judge.js';
import { VIEW_BODY, answerOf, ok, rig, V, zeroResult } from '../testing/assistant-rig.js';
import { workerRunner } from '../testing/worker-runner.js';

/** New with the move of the answer check to the library: the Assistant's own checks, run in the library's worker thread. */
const primer = { check: judgeCheck, input: { sentences: [{ text: 'A sentence.', cites: ['n1'] }], text: { text: 'n1: a', keys: new Map([['n1', true]]), lines: new Map([['n1', 'a']]), inexactCounts: [], unknownCountKeys: new Set<string>() } } };
const VIEW = ok('{"route":"view"}');
const ASK = ok('{"route":"ask"}');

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

describe('the checked answer tool with its check in a worker thread', () => {
  it.each([
    ['a kept coverage-only citation', coverageTurn, VIEW, VIEW_BODY, undefined],
    ['a kept read-only citation', readTurn, ASK, undefined, () => ({ status: 'ok' as const, result: zeroResult() })],
  ] as const)('answers as it does in place, for %s and a removed one', async (_name, turn, reply, body, run) => {
    const start = async (checks: CheckRunner) => {
      const t = await rig({ reply, agent: { model: turn() }, checks, ...(run === undefined ? {} : { run }) });
      return answerOf(t.route.handler(t.request(body)));
    };
    const inPlace = await start(createInlineCheckRunner());
    const worker = await workerRunner(primer);
    const inWorker = await start(worker.runner);
    expect(worker.inline()).toBe(0);
    expect(inWorker).toMatchObject({ status: 'answered', blocks: [{ kind: 'sentences', sentences: [{}, ...(_name.includes('coverage') ? [{}] : [])] }] });
    expect(JSON.stringify(inWorker)).not.toContain('Nothing else is shown');
    expect(JSON.stringify(inWorker)).toBe(JSON.stringify(inPlace));
  });
});

describe('the view answer with its check in a worker thread', () => {
  const good = ok(JSON.stringify({ sentences: [{ text: 'Account A-1 is in view.', cites: ['n1'] }] }));

  it('answers unavailable with kind service, and shows no sentence, when the worker fails', async () => {
    const worker = await workerRunner(primer, 'fails');
    const t = await rig({ view: good, checks: worker.runner });
    const answer = await answerOf(t.route.handler(t.request(VIEW_BODY)));
    expect(answer).toMatchObject({ status: 'unavailable', kind: 'service', readStarted: true });
    expect(JSON.stringify(answer)).not.toContain('is in view');
  });

  it('answers unavailable with kind timeout, and shows no sentence, when the time of the turn is spent while the worker runs', async () => {
    const worker = await workerRunner(primer, 'never');
    const t = await rig({ view: good, checks: worker.runner });
    const turn = answerOf(t.route.handler(t.request(VIEW_BODY)));
    await new Promise((resolve) => setTimeout(resolve, 300));
    t.expire();
    const answer = await turn;
    expect(answer).toMatchObject({ status: 'unavailable', kind: 'timeout' });
    expect(JSON.stringify(answer)).not.toContain('is in view');
  });
});
