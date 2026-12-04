import { afterAll, describe, expect, it } from 'vitest';
import { AIMessage, fakeModel } from '@neburyx-kit/agent-kit/testing';
import type { AgentRun } from '@neburyx/ee-assistant-agent';
import { removeAskFolders } from '../testing/ask-folder.js';
import type { CheckRunner } from '@neburyx-kit/grounded-answers';
import { VIEW_BODY, answerOf, inlineChecks, ok, rig, V } from '../testing/assistant-rig.js';
import { READ_VIEW_FIRST } from './agent-turn.js';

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
    expect(run?.end).toBe('answered');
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

const view = { name: 'view', args: {} };
const ONE = { kind: 'sentences', sentences: [{ text: `${V.title} A-1 is in view.`, cites: ['n1'] }] };
const CLEAN = { name: 'answer', args: { blocks: [ONE] } };
const REMOVED = { text: `${V.title} Z-9 is in view.`, cites: ['n9'] };

/** What the model read as the result of its previous call, for each model call after the first. */
const readsOf = (reads: string[]) => (messages: readonly { readonly type: string; readonly content: unknown }[]) => {
  reads.push(String(messages.filter((message) => message.type === 'tool').at(-1)?.content));
  return new AIMessage('Done.');
};

interface Case {
  readonly name: string;
  readonly first: readonly { name: string; args: Record<string, unknown> }[];
  readonly told: string;
  readonly viewFirst?: false;
}
const NON_CLEAN: readonly Case[] = [
  { name: 'a partly removed answer', first: [{ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [...ONE.sentences, REMOVED] }] } }], told: 'Checked: 1 sentences kept, 1 removed.' },
  { name: 'an answer with verdict wording', first: [{ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [...ONE.sentences, { text: `${V.title} A-2 is guilty of fraud.`, cites: ['n2'] }] }] } }], told: '(verdict wording found)' },
  { name: 'an answer that is not valid', first: [{ name: 'answer', args: { blocks: [{ kind: 'nothing' }] } }], told: 'The answer is not valid' },
  { name: 'an answer with every sentence removed', first: [{ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [REMOVED] }] } }], told: 'Checked: 0 sentences kept, 1 removed.' },
  { name: 'an answer with every sentence removed that names a type with no description', first: [{ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [REMOVED] }], noDescription: [V.anchor] } }], told: 'Checked: 0 sentences kept, 1 removed.' },
];

describe('an answer the checks did not accept whole', () => {
  it.each(NON_CLEAN)('is answered with the application\'s own sentence, gives the model its next call and ends only on a clean answer: $name', async ({ first, told }) => {
    let run: AgentRun | undefined;
    const reads: string[] = [];
    const model = fakeModel().respondWithTools([view]).respondWithTools([...first]).respond(readsOf(reads) as never);
    const r = await rig({ reply: VIEW, agent: { model, maxCalls: 8, onRun: (ran) => (run = ran) } });
    await answerOf(r.route.handler(r.request(VIEW_BODY)));
    expect(run?.called.map((entry) => entry.name)).toEqual(['view', 'answer']);
    expect(run?.modelCalls).toBe(3);
    expect(run?.end).toBe('no-tool-call');
    expect(reads.at(-1)).toContain(told);
    expect(reads.at(-1)).not.toBe('Checked.');
  });

  it('refuses an answer given before any element was looked at, once, and tells the model to read first', async () => {
    let run: AgentRun | undefined;
    const reads: string[] = [];
    const model = fakeModel().respondWithTools([CLEAN]).respond(readsOf(reads) as never);
    const r = await rig({ reply: VIEW, agent: { model, maxCalls: 8, onRun: (ran) => (run = ran) } });
    await answerOf(r.route.handler(r.request(VIEW_BODY)));
    expect(reads).toEqual([READ_VIEW_FIRST]);
    expect(run?.modelCalls).toBe(2);
  });

  it.each(['worker-failed', 'timeout', 'cancelled'] as const)('ends the turn as the service failing at once, with no further model call, when the check cannot be run (%s)', async (reason) => {
    let calls = 0;
    let run: AgentRun | undefined;
    const model = fakeModel().respondWithTools([view]).respond(() => {
      calls += 1;
      return new AIMessage({ content: '', tool_calls: [{ name: 'answer', args: { blocks: [ONE] }, id: 'answer-call' }] });
    }).respond(() => {
      calls += 1;
      return new AIMessage('a call after a check that could not run');
    });
    const refusing: CheckRunner = { run: () => Promise.resolve({ status: 'refused', reason }) };
    const r = await rig({ reply: VIEW, checks: refusing, agent: { model, maxCalls: 8, onRun: (ran) => (run = ran) } });
    expect(await answerOf(r.route.handler(r.request(VIEW_BODY)))).toMatchObject({ status: 'unavailable', kind: 'service' });
    expect(calls).toBe(1);
    expect(run?.modelCalls).toBe(2);
    expect(closedOf(r.events)).toMatchObject({ outcome: 'failed', failureKind: 'service' });
    expect(r.events.filter((event) => event.action === 'assistant.turn.closed')).toHaveLength(1);
  });

  it('ends a table answer whose rows cannot be checked as the service failing too, with no further model call', async () => {
    let calls = 0;
    const model = fakeModel().respondWithTools([view]).respond(() => {
      calls += 1;
      return new AIMessage({ content: '', tool_calls: [{ name: 'answer', args: { blocks: [{ kind: 'table', columns: ['Element'], rows: [{ cells: [`${V.title} A-1`], cites: ['n1'] }] }] }, id: 'table-call' }] });
    }).respond(() => {
      calls += 1;
      return new AIMessage('a call after a check that could not run');
    });
    const refusing: CheckRunner = { run: () => Promise.resolve({ status: 'refused', reason: 'worker-failed' }) };
    const r = await rig({ reply: ok('{"route":"view","form":"table"}'), checks: refusing, agent: { model, maxCalls: 8 } });
    expect(await answerOf(r.route.handler(r.request(VIEW_BODY)))).toMatchObject({ status: 'unavailable', kind: 'service' });
    expect(calls).toBe(1);
  });

  it('keeps the answer an earlier check kept when a later check cannot be run, and makes no further model call', async () => {
    let calls = 0;
    const model = fakeModel().respondWithTools([view]).respondWithTools([{ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [...ONE.sentences, REMOVED] }] } }]).respond(() => {
      calls += 1;
      return new AIMessage({ content: '', tool_calls: [{ name: 'answer', args: { blocks: [ONE] }, id: 'second-answer' }] });
    }).respond(() => {
      calls += 1;
      return new AIMessage('a call after a check that could not run');
    });
    let checks = 0;
    const inline = inlineChecks();
    const second: CheckRunner = {
      run: (...args) => (checks++ === 0 ? inline.run(...args) : Promise.resolve({ status: 'refused', reason: 'worker-failed' })),
    };
    const r = await rig({ reply: VIEW, checks: second, agent: { model, maxCalls: 8 } });
    expect(await answerOf(r.route.handler(r.request(VIEW_BODY)))).toMatchObject({ status: 'answered', blocks: [{ kind: 'sentences' }] });
    expect(calls).toBe(1);
  });

  it('keeps the ending of the deadline when it passed while the check waited, and makes no further model call', async () => {
    let expire: (() => void) | undefined;
    let calls = 0;
    const model = fakeModel().respondWithTools([view]).respond(() => {
      calls += 1;
      return new AIMessage({ content: '', tool_calls: [{ name: 'answer', args: { blocks: [ONE] }, id: 'answer-call' }] });
    }).respond(() => {
      calls += 1;
      return new AIMessage('a call after the deadline');
    });
    const waiting: CheckRunner = {
      run: () => {
        expire?.();
        return Promise.resolve({ status: 'refused', reason: 'timeout' });
      },
    };
    const r = await rig({ reply: VIEW, checks: waiting, agent: { model, maxCalls: 8 } });
    expire = r.expire;
    expect(await answerOf(r.route.handler(r.request(VIEW_BODY)))).toMatchObject({ status: 'limit', limit: 'time' });
    expect(calls).toBe(1);
    expect(closedOf(r.events)).not.toMatchObject({ failureKind: 'service' });
  });

  it('keeps the cancel as it was when the request is cancelled while the check waits', async () => {
    const controller = new AbortController();
    const model = fakeModel().respondWithTools([view]).respondWithTools([CLEAN]).respond(new AIMessage('Done.'));
    const waiting: CheckRunner = {
      run: () => {
        controller.abort();
        return Promise.resolve({ status: 'refused', reason: 'cancelled' });
      },
    };
    const r = await rig({ reply: VIEW, checks: waiting, agent: { model, maxCalls: 8 } });
    await expect(r.route.handler(r.request(VIEW_BODY, { signal: controller.signal }))).rejects.toThrow();
    expect(closedOf(r.events)).not.toMatchObject({ failureKind: 'service' });
  });

  it('ends the turn with the error a check threw, as it was, and makes no further call, so the model never reads it', async () => {
    let calls = 0;
    const seen: string[] = [];
    const model = fakeModel().respondWithTools([view]).respond((messages: readonly { readonly content: unknown }[]) => {
      calls += 1;
      seen.push(JSON.stringify(messages.map((message) => message.content)));
      return new AIMessage({ content: '', tool_calls: [{ name: 'answer', args: { blocks: [ONE] }, id: 'answer-call' }] });
    }).respond(() => {
      calls += 1;
      return new AIMessage('a call after a failed check');
    });
    const throwing: CheckRunner = { run: () => Promise.reject(new Error('the check failed')) };
    const r = await rig({ reply: VIEW, checks: throwing, agent: { model, maxCalls: 8 } });
    await expect(answerOf(r.route.handler(r.request(VIEW_BODY)))).rejects.toThrow('the check failed');
    expect(calls).toBe(1);
    expect(seen.join('')).not.toContain('the check failed');
  });
});

describe('an answer the checks accepted whole', () => {
  it('ends the loop, never gives the model the library\'s own acceptance text, and ignores a second answer of the same response without checking it', async () => {
    let run: AgentRun | undefined;
    const model = fakeModel().respondWithTools([view]).respondWithTools([CLEAN, { name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [REMOVED] }] } }]).respond(() => {
      throw new Error('a call after an accepted answer');
    });
    const r = await rig({ reply: VIEW, agent: { model, maxCalls: 8, onRun: (ran) => (run = ran) } });
    expect(await answerOf(r.route.handler(r.request(VIEW_BODY)))).toMatchObject({ status: 'answered', blocks: [{ kind: 'sentences', sentences: [{ text: `${V.title} A-1 is in view.` }] }] });
    expect(run?.called.map((entry) => entry.name)).toEqual(['view', 'answer']);
    expect(run?.end).toBe('answered');
    expect(JSON.stringify(r.events)).not.toContain('Checked.');
  });
});
