import { AIMessage, fakeModel } from '@neburyx-kit/agent-kit/testing';
import { ExtensionRefusal, parseAuditDetail, type AuditEvent } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { VIEW_BODY, V, answerOf, ok, rig, type RigOptions } from '../testing/assistant-rig.js';
import { STEP_ACTION } from '@neburyx/ee-assistant-agent';

afterAll(removeAskFolders);

const VIEW = ok('{"route":"view"}');
const SENTENCE = 'is in view.';
const view = { name: 'view', args: {} };
const answer = { name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: `${V.title} A-1 is in view.`, cites: ['n1'] }] }] } };
const stepsOf = (events: readonly AuditEvent[]) => events.filter((event) => event.action === STEP_ACTION).map((event) => parseAuditDetail(event.detail).step);
const control = () => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });

const turn = async (over: RigOptions, reads = 1) => {
  let model = fakeModel();
  for (let index = 0; index < reads; index += 1) model = model.respondWithTools([view]);
  const r = await rig({ reply: VIEW, agent: { model: model.respondWithTools([answer]).respond(new AIMessage('Done.')), maxCalls: 8 }, ...over });
  const outcome = await answerOf(r.route.handler(r.request(VIEW_BODY))).then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  return { r, outcome };
};

describe('one event per step of the assistant turn', () => {
  it('writes one event for each step that ran, each with its own step ID, and leaves the closing event of the turn as it was', async () => {
    const { r, outcome } = await turn({}, 2);
    expect(outcome).toMatchObject({ value: { status: 'answered', steps: 2 } });
    const steps = stepsOf(r.events);
    expect(steps).toHaveLength(2);
    expect(new Set(steps.map((step) => step?.stepId)).size).toBe(2);
    expect(steps.map((step) => [step?.tool, step?.kind, step?.outcome])).toEqual([['view', 'view', 'ok'], ['view', 'view', 'ok']]);
    expect(new Set(steps.map((step) => step?.dispatchId)).size).toBe(1);
    expect(r.events.filter((event) => event.action === 'assistant.turn.closed')).toHaveLength(1);
  });

  it('writes an over-ceiling event for a step the step limit refused, so the events equal the steps plus the refused steps', async () => {
    const { r, outcome } = await turn({ loopSteps: 1 }, 2);
    expect(outcome).toMatchObject({ value: { status: 'answered' } });
    const steps = stepsOf(r.events);
    expect(steps.map((step) => step?.outcome)).toEqual(['ok', 'over-ceiling']);
    expect(steps[1]).toMatchObject({ ceiling: 'steps', cost: { reads: 0, pages: 0, rows: 0, timeMs: 0 } });
  });

  it('holds no question, answer or value of the data in any event it wrote', async () => {
    const { r } = await turn({}, 1);
    const written = JSON.stringify(r.events.filter((event) => event.action === STEP_ACTION));
    for (const secret of [SENTENCE, 'SENTINEL-MESSAGE', 'A-1', V.title]) expect(written).not.toContain(secret);
  });

  it('refuses the step with AUDIT_UNAVAILABLE when its event cannot be stored, and shows no answer', async () => {
    const { r, outcome } = await turn({ sinkRejects: (event) => event.action === STEP_ACTION });
    expect(outcome).toMatchObject({ error: expect.any(ExtensionRefusal) });
    expect(outcome).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    expect(JSON.stringify(r.events)).not.toContain(SENTENCE);
    expect(stepsOf(r.events)).toHaveLength(0);
  });
});
