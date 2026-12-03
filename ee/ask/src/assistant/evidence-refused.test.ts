import { AIMessage, fakeModel } from '@neburyx/ee-assistant-agent/testing';
import { describe, expect, it, vi } from 'vitest';
import { VIEW_BODY, answerOf, nodeOf, ok, rig, V } from '../testing/assistant-rig.js';

/** New with the move of the answer check to the library: evidence the check refuses ends the Assistant's request as an unexpected failure does, at each place the evidence is built. */
const twice = [{ key: 'tier', value: 'gold', dataClass: 'text' as const, masked: false }, { key: 'tier', value: 'silver-SENTINEL', dataClass: 'text' as const, masked: false }];
const VIEW = ok('{"route":"view"}');

describe('evidence the library refuses, in the view answer', () => {
  it('answers unavailable with kind service and the read started, shows no sentence, makes no model call for the answer and names no value', async () => {
    const t = await rig({ view: ok(JSON.stringify({ sentences: [{ text: 'Account A-1 is in view.', cites: ['n1'] }] })), viewNodes: [{ ...nodeOf('A-1'), properties: twice }, nodeOf('A-2')] as never });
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
  type Failing = { readonly on: number; readonly how: 'refused' | 'unexpected' };
  /** Runs one turn whose evidence is built `on` times (the model step, then the `answer` tool), and fails at the one named: with the library's refusal, or with a plain error as the reference. */
  const run = async (failing: Failing) => {
    vi.resetModules();
    let built = 0;
    vi.doMock('@neburyx-kit/grounded-answers', async (original) => {
      const real = await original<typeof import('@neburyx-kit/grounded-answers')>();
      return {
        ...real,
        checkedTextOf: (evidence: Parameters<typeof real.checkedTextOf>[0]) => {
          built += 1;
          if (built !== failing.on) return real.checkedTextOf(evidence);
          if (failing.how === 'unexpected') throw new Error('SENTINEL-UNEXPECTED');
          return { ok: false as const, failure: { kind: 'adapter' as const, problem: 'duplicate-property' as const, key: 'n1', path: 'elements.0.values.1' } };
        },
      };
    });
    const testing = await import('../testing/assistant-rig.js');
    const model = fakeModel()
      .respondWithTools([{ name: 'view', args: {} }])
      .respondWithTools([{ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: `${V.title} A-1 is in view.`, cites: ['n1'] }] }] } }])
      .respond(new AIMessage('Done.'));
    const r = await testing.rig({ reply: VIEW, agent: { model } });
    const settled = await testing.answerOf(r.route.handler(r.request(VIEW_BODY))).then(
      (answer) => ({ ended: 'answered' as const, answer }),
      (error: unknown) => ({ ended: 'rejected' as const, message: error instanceof Error ? error.message : '' }),
    );
    vi.doUnmock('@neburyx-kit/grounded-answers');
    vi.resetModules();
    return { settled, actions: r.events.map((event) => `${event.action}:${event.result}`), text: JSON.stringify(r.events) };
  };

  it.each([
    ['when the text of a model step is built', 1],
    ['inside the answer tool', 2],
  ])('ends as an unexpected failure ends, with no sentence shown, %s', async (_place, on) => {
    const reference = await run({ on, how: 'unexpected' });
    const refused = await run({ on, how: 'refused' });
    expect(reference.settled.ended).toBe('rejected');
    expect(refused.settled.ended).toBe('rejected');
    expect(refused.actions).toEqual(reference.actions);
    expect(refused.text).not.toContain('is in view');
    expect(JSON.stringify(refused.settled)).not.toContain('is in view');
  });

  it('answers when no evidence is refused, so that the cases above fail only for the refusal', async () => {
    const control = await run({ on: 99, how: 'refused' });
    expect(control.settled).toMatchObject({ ended: 'answered', answer: { status: 'answered', blocks: [{ kind: 'sentences', sentences: [{ cites: ['n1'] }] }] } });
  });
});
