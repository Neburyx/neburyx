import { afterAll, describe, expect, it } from 'vitest';
import { AIMessage, fakeModel } from '@neburyx-kit/agent-kit/testing';
import { parseAuditDetail } from '@neburyx/contracts';
import { removeAskFolders } from '../testing/ask-folder.js';
import { VIEW_BODY, answerOf, ok, rig, V } from '../testing/assistant-rig.js';

afterAll(removeAskFolders);

const VIEW = ok('{"route":"view"}');
const ANSWER = { name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: `${V.title} A-1 is in view.`, cites: ['n1'] }] }] } };
const MARKER = 'quokka-marker-9921';
const stepsOf = (events: readonly { action: string; detail?: unknown }[]) => events.filter((event) => event.action === 'assistant.turn.step').map((event) => parseAuditDetail(event.detail).step);

describe('a call the loop refuses before dispatch, through the assistant route', () => {
  it('an unknown tool writes one not-offered event with no name, is no counted step, and the turn is answered as before', async () => {
    const model = fakeModel().respondWithTools([{ name: `shell_${MARKER}`, args: { command: MARKER } }]).respondWithTools([{ name: 'view', args: {} }]).respondWithTools([ANSWER]).respond(new AIMessage('Done.'));
    const r = await rig({ reply: VIEW, agent: { model, maxCalls: 8 } });
    expect(await answerOf(r.route.handler(r.request(VIEW_BODY)))).toMatchObject({ status: 'answered', steps: 1 });
    const steps = stepsOf(r.events);
    expect(steps.filter((step) => step?.outcome === 'not-offered')).toHaveLength(1);
    expect(steps.find((step) => step?.outcome === 'not-offered')).toMatchObject({ tool: 'unknown', dispatchId: 'none' });
    expect(JSON.stringify(r.events)).not.toContain(MARKER);
  });

  it('arguments that do not fit write one invalid-arguments event naming `arguments` and the kind from the registry, no value', async () => {
    const model = fakeModel().respondWithTools([{ name: 'view', args: { extra: MARKER } }]).respondWithTools([{ name: 'view', args: {} }]).respondWithTools([ANSWER]).respond(new AIMessage('Done.'));
    const r = await rig({ reply: VIEW, agent: { model, maxCalls: 8 } });
    await answerOf(r.route.handler(r.request(VIEW_BODY)));
    expect(stepsOf(r.events).filter((step) => step?.outcome === 'invalid-arguments')).toMatchObject([{ tool: 'view', kind: 'view', fields: ['arguments'] }]);
    expect(JSON.stringify(r.events)).not.toContain(MARKER);
  });

  it('a read asked for with the answer, on the last call, is over-ceiling on `calls`', async () => {
    const model = fakeModel().respondWithTools([{ name: 'view', args: {} }]).respondWithTools([{ name: 'view', args: {} }, ANSWER]);
    const r = await rig({ reply: VIEW, agent: { model, maxCalls: 3 } });
    expect(await answerOf(r.route.handler(r.request(VIEW_BODY)))).toMatchObject({ steps: 1 });
    expect(stepsOf(r.events).filter((step) => step?.outcome === 'over-ceiling')).toMatchObject([{ tool: 'view', kind: 'view', ceiling: 'calls' }]);
  });

  it('writes the step event of a read before the not-offered event of the unknown name that followed it in the response', async () => {
    const model = fakeModel().respondWithTools([{ name: 'view', args: {} }, { name: 'ghost_tool', args: {} }]).respondWithTools([ANSWER]).respond(new AIMessage('Done.'));
    const r = await rig({ reply: VIEW, agent: { model, maxCalls: 8 } });
    await answerOf(r.route.handler(r.request(VIEW_BODY)));
    expect(stepsOf(r.events).map((step) => step?.outcome === 'not-offered' ? 'not-offered' : step?.tool)).toEqual(['view', 'not-offered']);
  });

  it('a read refused by the loop after the steps ceiling was reached in the same response names that ceiling, not the call limit', async () => {
    const model = fakeModel().respondWithTools([{ name: 'view', args: {} }]).respondWithTools([{ name: 'view', args: {} }, { name: 'view', args: {} }]).respondWithTools([ANSWER]).respond(new AIMessage('Done.'));
    const r = await rig({ reply: VIEW, loopSteps: 1, agent: { model, maxCalls: 8 } });
    await answerOf(r.route.handler(r.request(VIEW_BODY)));
    expect(stepsOf(r.events).filter((step) => step?.outcome === 'over-ceiling').map((step) => step?.ceiling)).toEqual(['steps', 'steps']);
  });

  it('a refused call of the final tool writes no step event', async () => {
    const model = fakeModel().respondWithTools([{ name: 'answer', args: { blocks: 'not blocks' } }]).respondWithTools([{ name: 'view', args: {} }]).respondWithTools([ANSWER]).respond(new AIMessage('Done.'));
    const r = await rig({ reply: VIEW, agent: { model, maxCalls: 8 } });
    await answerOf(r.route.handler(r.request(VIEW_BODY)));
    expect(stepsOf(r.events).filter((step) => step?.tool === 'answer' || step?.tool === 'unknown')).toEqual([]);
  });

  it('a writer that refuses the event ends the turn as AUDIT_UNAVAILABLE with no further model call', async () => {
    let afterRefusal = 0;
    const model = fakeModel()
      .respondWithTools([{ name: 'nothing_here', args: {} }])
      .respond(() => {
        afterRefusal += 1;
        return new AIMessage('Done.');
      });
    const r = await rig({ reply: VIEW, agent: { model, maxCalls: 8 }, sinkRejects: (event) => event.action === 'assistant.turn.step' });
    await expect(r.route.handler(r.request(VIEW_BODY))).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(afterRefusal).toBe(0);
    expect(r.events.filter((event) => event.action === 'assistant.turn.closed').map((event) => event.result)).toEqual(['failed']);
    expect(r.events.filter((event) => event.action === 'assistant.turn.step')).toEqual([]);
  });
});
