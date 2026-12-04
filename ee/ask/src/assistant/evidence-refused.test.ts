import { AIMessage, fakeModel } from '@neburyx-kit/agent-kit/testing';
import type { GraphNode, RecordQueue } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { VIEW_BODY, answerOf, nodeOf, ok, rig, V } from '../testing/assistant-rig.js';
import { createMemoryAssistantThreadStore } from './thread-store.js';

afterAll(removeAskFolders);

const PERSON = '0192f000-0000-7000-8000-000000000001';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const BODY = { ...VIEW_BODY, investigationId: INVESTIGATION };
const immediate: RecordQueue = { enqueue: (job) => void job.write() };
const drain = async (): Promise<void> => {
  for (let step = 0; step < 20; step += 1) await Promise.resolve();
};

const twice: GraphNode['properties'] = [
  { key: 'tier', value: 'gold', dataClass: 'text', masked: false },
  { key: 'tier', value: 'silver-SENTINEL', dataClass: 'text', masked: false },
];
const VIEW = ok('{"route":"view"}');
const SHOWN = `${V.title} A-1 is in view.`;

describe('evidence the library refuses, in the view answer', () => {
  it('answers unavailable with kind service and the read started, shows no sentence, makes no model call for the answer and names no value', async () => {
    const t = await rig({ view: ok(JSON.stringify({ sentences: [{ text: SHOWN, cites: ['n1'] }] })), viewNodes: [{ ...nodeOf('A-1'), properties: twice }, nodeOf('A-2')] });
    const answer = await answerOf(t.route.handler(t.request(VIEW_BODY)));
    expect(answer).toMatchObject({ status: 'unavailable', kind: 'service', readStarted: true });
    expect(JSON.stringify(answer)).not.toContain('is in view');
    expect(JSON.stringify(answer)).not.toContain('SENTINEL');
    expect(t.fixture.calls.map((call) => call.promptId)).not.toContain('assistant.view');
    const closing = JSON.stringify(t.events);
    expect(closing).toContain('"propertyValuesSent":false');
    expect(closing).not.toContain('"propertyValuesSent":true');
  });
});

describe('evidence the library refuses, in a turn of the agent', () => {
  const scripted = () =>
    fakeModel()
      .respond(() => {
        return new AIMessage({ content: '', tool_calls: [{ name: 'view', args: {}, id: 'view-1', type: 'tool_call' }] });
      })
      .respond(() => {
        return new AIMessage({ content: '', tool_calls: [{ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: SHOWN, cites: ['n1'] }] }] }, id: 'answer-1', type: 'tool_call' }] });
      })
      .respond(new AIMessage('Done.'));

  // the scripted read of the view gives the duplicate property; the text is first built when the view is read, so the answer tool is never reached with it
  const run = async (dirtyRead: boolean) => {
    const threads = createMemoryAssistantThreadStore();
    const dirty = (id: string) => ({ ...nodeOf(id), properties: twice });
    const r = await rig({
      reply: VIEW,
      agent: { model: scripted() },
      threadStore: threads,
      records: immediate,
      ...(dirtyRead ? { viewNodes: [dirty('A-1'), nodeOf('A-2')] } : {}),
    });
    const settled = await answerOf(r.route.handler(r.request(BODY, { principalId: PERSON }))).then(
      (answer) => ({ ended: 'answered' as const, answer }),
      (error: unknown) => ({ ended: 'rejected' as const, message: error instanceof Error ? error.message : '' }),
    );
    await drain();
    return { settled, actions: r.events.map((event) => `${event.action}:${event.result}`), text: JSON.stringify(r.events), stored: threads.threads.get(`${INVESTIGATION}:${PERSON}`)?.turns ?? [] };
  };

  const CLOSED_FAILED = 'assistant.turn.closed:failed';
  it('ends as an unexpected failure ends, with no sentence shown or stored, when the text of the view is built after one model call', async () => {
    const refused = await run(true);
    expect(refused.settled).toEqual({ ended: 'rejected', message: 'the evidence of a check was refused: duplicate-property (n1, elements.0.values.1)' });
    expect(refused.actions).toEqual(['assistant.route:success', 'assistant.agent:success', 'assistant.turn.step:success', CLOSED_FAILED]);
    expect(refused.text).not.toContain('is in view');
    expect(refused.text).not.toContain('SENTINEL');
    expect(refused.stored).toEqual([]);
  });

  it('answers and stores the answer when no evidence is refused, so that the cases above fail only for the refusal', async () => {
    const control = await run(false);
    expect(control.settled).toMatchObject({ ended: 'answered', answer: { status: 'answered', blocks: [{ kind: 'sentences', sentences: [{ cites: ['n1'] }] }] } });
    expect(control.stored).toHaveLength(1);
  });
});
