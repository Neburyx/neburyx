import { AIMessage, fakeModel } from '@neburyx-kit/agent-kit/testing';
import type { RecordQueue } from '@neburyx/contracts';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { VIEW_BODY, answerOf, nodeOf, ok, rig } from '../testing/assistant-rig.js';
import { createMemoryAssistantThreadStore } from './thread-store.js';

const control = vi.hoisted(() => ({ calls: 0, refuseOn: undefined as number | undefined }));

// the evidence of the Nth build is refused as the library refuses it: the builds of one turn are the render step after the view is read, then the `answer` tool
vi.mock('../case-summary/judge.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../case-summary/judge.js')>();
  return {
    ...actual,
    checkedTextOf: (...args: Parameters<typeof actual.checkedTextOf>) => {
      control.calls += 1;
      if (control.refuseOn === control.calls) throw new actual.CheckedTextRefused({ kind: 'adapter', problem: 'duplicate-key', key: 'n1', path: 'elements.0.key' });
      return actual.checkedTextOf(...args);
    },
  };
});

afterAll(removeAskFolders);

const PERSON = '0192f000-0000-7000-8000-000000000001';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const BODY = { ...VIEW_BODY, investigationId: INVESTIGATION };
const immediate: RecordQueue = { enqueue: (job) => void job.write() };
const drain = async (): Promise<void> => {
  for (let step = 0; step < 20; step += 1) await Promise.resolve();
};
const SHOWN = 'The view shows A-1.';

const scripted = () =>
  fakeModel()
    .respond(() => new AIMessage({ content: '', tool_calls: [{ name: 'view', args: {}, id: 'view-1', type: 'tool_call' }] }))
    .respond(() => new AIMessage({ content: '', tool_calls: [{ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: SHOWN, cites: ['n1'] }] }] }, id: 'answer-1', type: 'tool_call' }] }))
    .respond(new AIMessage('Done.'));

const turn = async (refuseOn: number | undefined) => {
  control.calls = 0;
  control.refuseOn = refuseOn;
  const threads = createMemoryAssistantThreadStore();
  const r = await rig({ reply: ok('{"route":"view"}'), agent: { model: scripted() }, threadStore: threads, records: immediate, viewNodes: [nodeOf('A-1'), nodeOf('A-2')] });
  const settled = await answerOf(r.route.handler(r.request(BODY, { principalId: PERSON }))).then(
    (answer) => ({ ended: 'answered' as const, answer }),
    (error: unknown) => ({ ended: 'rejected' as const, message: error instanceof Error ? error.message : '' }),
  );
  await drain();
  return { settled, builds: control.calls, actions: r.events.map((event) => `${event.action}:${event.result}`), text: JSON.stringify(r.events), stored: threads.threads.get(`${INVESTIGATION}:${PERSON}`)?.turns ?? [] };
};

describe('evidence the library refuses, in the render step and in the answer tool of the agent', () => {
  const REFUSED = 'the evidence of a check was refused: duplicate-key (n1, elements.0.key)';
  const CLOSED_FAILED = 'assistant.turn.closed:failed';

  it('builds its evidence in the render step after the view is read and again in the answer tool, so that the two can be refused apart', async () => {
    const control = await turn(undefined);
    expect(control.settled).toMatchObject({ ended: 'answered' });
    expect(control.builds).toBeGreaterThan(1);
    expect(control.stored).toHaveLength(1);
  });

  it('ends as an unexpected failure ends, with no sentence shown or stored, when the render step is refused before the tool runs', async () => {
    const refused = await turn(1);
    expect(refused.settled).toEqual({ ended: 'rejected', message: REFUSED });
    expect(refused.actions).toEqual(['assistant.route:success', 'assistant.agent:success', 'assistant.turn.step:success', CLOSED_FAILED]);
    expect(refused.builds).toBe(1);
    expect(refused.text).not.toContain(SHOWN);
    expect(refused.stored).toEqual([]);
  });

  it('ends the same way when the answer tool is refused after every render has succeeded: no sentence shown or stored', async () => {
    const all = (await turn(undefined)).builds;
    const refused = await turn(all);
    expect(refused.settled).toEqual({ ended: 'rejected', message: REFUSED });
    // the read of the view and its render step finished as a step of the turn before the answer tool was refused
    expect(refused.actions).toEqual(['assistant.route:success', 'assistant.agent:success', 'assistant.turn.step:success', 'assistant.agent:success', CLOSED_FAILED]);
    expect(refused.builds).toBe(all);
    expect(refused.text).not.toContain(SHOWN);
    expect(refused.stored).toEqual([]);
  });
});
