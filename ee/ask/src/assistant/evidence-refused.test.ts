import { AIMessage, fakeModel } from '@neburyx/ee-assistant-agent/testing';
import type { GraphNode, RecordQueue } from '@neburyx/contracts';
import { afterAll, describe, expect, it, vi } from 'vitest';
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

type Building = 'model-step' | 'answer-tool';
interface Fault {
  building: Building | undefined;
  how: 'refused' | 'unexpected';
}

const fault = vi.hoisted((): Fault => ({ building: undefined, how: 'refused' }));
const phase = vi.hoisted((): { current: Building } => ({ current: 'model-step' }));

vi.mock('@neburyx-kit/grounded-answers', async (original) => {
  const real = await original<typeof import('@neburyx-kit/grounded-answers')>();
  return {
    ...real,
    checkedTextOf: (evidence: Parameters<typeof real.checkedTextOf>[0]) => {
      if (fault.building !== phase.current) return real.checkedTextOf(evidence);
      if (fault.how === 'unexpected') throw new Error('SENTINEL-UNEXPECTED');
      return { ok: false as const, failure: { kind: 'adapter' as const, problem: 'duplicate-property' as const, key: 'n1', path: 'elements.0.values.1' } };
    },
  };
});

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
        phase.current = 'model-step';
        return new AIMessage({ content: '', tool_calls: [{ name: 'view', args: {}, id: 'view-1', type: 'tool_call' }] });
      })
      .respond(() => {
        phase.current = 'answer-tool';
        return new AIMessage({ content: '', tool_calls: [{ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: SHOWN, cites: ['n1'] }] }] }, id: 'answer-1', type: 'tool_call' }] });
      })
      .respond(new AIMessage('Done.'));

  const run = async (building: Building | undefined, how: Fault['how']) => {
    fault.building = building;
    fault.how = how;
    const threads = createMemoryAssistantThreadStore();
    const r = await rig({ reply: VIEW, agent: { model: scripted() }, threadStore: threads, records: immediate });
    const settled = await answerOf(r.route.handler(r.request(BODY, { principalId: PERSON }))).then(
      (answer) => ({ ended: 'answered' as const, answer }),
      (error: unknown) => ({ ended: 'rejected' as const, message: error instanceof Error ? error.message : '' }),
    );
    await drain();
    fault.building = undefined;
    return { settled, actions: r.events.map((event) => `${event.action}:${event.result}`), text: JSON.stringify(r.events), stored: threads.threads.get(`${INVESTIGATION}:${PERSON}`)?.turns ?? [] };
  };

  const CLOSED_FAILED = 'assistant.turn.closed:failed';
  it.each<[string, Building, readonly string[]]>([
    ['when the text of a model step is built, after one model call', 'model-step', ['assistant.route:success', 'assistant.agent:success', CLOSED_FAILED]],
    ['inside the answer tool, after two model calls', 'answer-tool', ['assistant.route:success', 'assistant.agent:success', 'assistant.agent:success', CLOSED_FAILED]],
  ])('ends as an unexpected failure ends, with no sentence shown or stored, %s', async (_place, building, expectedActions) => {
    const reference = await run(building, 'unexpected');
    const refused = await run(building, 'refused');
    expect(reference.settled).toEqual({ ended: 'rejected', message: 'SENTINEL-UNEXPECTED' });
    expect(refused.settled).toEqual({ ended: 'rejected', message: 'the evidence of a check was refused: duplicate-property (n1, elements.0.values.1)' });
    expect(reference.actions).toEqual(expectedActions);
    expect(refused.actions).toEqual(expectedActions);
    expect(refused.text).not.toContain('is in view');
    expect(refused.stored).toEqual([]);
  });

  it('answers and stores the answer when no evidence is refused, so that the cases above fail only for the refusal', async () => {
    const control = await run(undefined, 'refused');
    expect(control.settled).toMatchObject({ ended: 'answered', answer: { status: 'answered', blocks: [{ kind: 'sentences', sentences: [{ cites: ['n1'] }] }] } });
    expect(control.stored).toHaveLength(1);
  });
});
