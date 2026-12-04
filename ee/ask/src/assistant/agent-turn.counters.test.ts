import { afterAll, describe, expect, it } from 'vitest';
import { AIMessage, fakeModel } from '@neburyx/ee-assistant-agent/testing';
import type { AgentRun } from '@neburyx/ee-assistant-agent';
import { removeAskFolders } from '../testing/ask-folder.js';
import { VIEW_BODY, answerOf, ok, rig, V } from '../testing/assistant-rig.js';

afterAll(removeAskFolders);

const VIEW = ok('{"route":"view"}');
const ANSWER = { name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: `${V.title} A-1 is in view.`, cites: ['n1'] }] }] } };
const closedOf = (events: readonly { action: string; detail?: unknown }[]) => (events.find((event) => event.action === 'assistant.turn.closed')?.detail as { turn: Record<string, unknown> }).turn;

describe('the counters of a turn, kept by the application on the library loop', () => {
  it('charges one read once: one gate read, one counted step, and the model calls the loop made', async () => {
    let run: AgentRun | undefined;
    const model = fakeModel().respondWithTools([{ name: 'view', args: {} }]).respondWithTools([ANSWER]).respond(new AIMessage('Done.'));
    const r = await rig({ reply: VIEW, agent: { model, onRun: (ran) => (run = ran) } });
    expect(await answerOf(r.route.handler(r.request(VIEW_BODY)))).toMatchObject({ status: 'answered', steps: 1 });
    expect(r.elementReads).toHaveLength(1);
    expect(run?.called.map((entry) => entry.name)).toEqual(['view', 'answer']);
    expect(run?.modelCalls).toBe(2);
    // the router's call and the loop's two
    expect(closedOf(r.events)).toMatchObject({ modelCalls: 3 });
  });

  it('charges two reads as two steps, never one read twice and never one missed', async () => {
    const model = fakeModel().respondWithTools([{ name: 'view', args: {} }]).respondWithTools([{ name: 'view', args: {} }]).respondWithTools([ANSWER]);
    const r = await rig({ reply: VIEW, agent: { model, maxCalls: 8 } });
    expect(await answerOf(r.route.handler(r.request(VIEW_BODY)))).toMatchObject({ status: 'answered', steps: 2 });
    expect(r.elementReads).toHaveLength(2);
  });

  it('still makes its last call, with the answer tool alone, when the call limit is reached, and the turn never ends as a budget', async () => {
    let run: AgentRun | undefined;
    const model = fakeModel().respondWithTools([{ name: 'view', args: {} }]).respondWithTools([{ name: 'view', args: {} }, ANSWER]);
    const r = await rig({ reply: VIEW, agent: { model, maxCalls: 3, onRun: (ran) => (run = ran) } });
    expect(await answerOf(r.route.handler(r.request(VIEW_BODY)))).toMatchObject({ status: 'answered' });
    expect(run?.offered.at(-1)).toEqual(['answer']);
    expect(run?.modelCalls).toBe(2);
    expect(run?.end).not.toBe('budget');
  });

  it('ends a turn whose model only reads at the call limit as the limit, never as a budget', async () => {
    let run: AgentRun | undefined;
    const model = fakeModel().respondWithTools([{ name: 'view', args: {} }]).respondWithTools([{ name: 'view', args: {} }]).respondWithTools([{ name: 'view', args: {} }]);
    const r = await rig({ reply: VIEW, agent: { model, maxCalls: 3, onRun: (ran) => (run = ran) } });
    expect(await answerOf(r.route.handler(r.request(VIEW_BODY)))).toMatchObject({ status: 'limit', limit: 'calls' });
    expect(run?.end).not.toBe('budget');
    expect(run?.modelCalls).toBe(2);
    expect(run?.offered.at(-1)).toEqual(['answer']);
  });
});
