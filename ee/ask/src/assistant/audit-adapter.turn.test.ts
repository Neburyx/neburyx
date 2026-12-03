import { AIMessage, fakeModel } from '@neburyx/ee-assistant-agent/testing';
import type { AuditEvent } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { V, VIEW_BODY, answerOf, ok, rig, type RigOptions } from '../testing/assistant-rig.js';
import { createMemoryAssistantRunStore } from './run-store.js';

afterAll(removeAskFolders);

const VIEW = ok('{"route":"view"}');

const scriptedModel = () =>
  fakeModel()
    .respondWithTools([{ name: 'view', args: {} }])
    .respondWithTools([{ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: `${V.title} A-1 is in view.`, cites: ['n1'] }] }] } }])
    .respond(new AIMessage('Done.'));

async function turn() {
  const store = createMemoryAssistantRunStore();
  const r = await rig({ reply: VIEW, agent: { model: scriptedModel() }, runStore: store });
  const answer = await answerOf(r.route.handler(r.request(VIEW_BODY)));
  return { r, answer, runId: store.runs[0]?.id };
}

describe('a tool-using assistant turn whose model calls are audited through the library wrapper and the adapter', () => {
  it('answers, writes the model events through the adapter, and no event of an application tool is skipped', async () => {
    const { r, answer } = await turn();
    expect(answer).toBeDefined();
    expect(r.elementReads.length).toBeGreaterThan(0);
    expect(r.viaAdapter.length).toBeGreaterThan(0);
    expect(r.viaAdapter.every((event) => event.action === 'assistant.agent')).toBe(true);
    expect(r.adapter?.skipped()).toEqual({ 'tool-call': 0, 'operation-call': 0 });
    for (const event of r.viaAdapter) expect(r.events).toContainEqual(event);
  });

  it('names the same present run in each model event the adapter wrote and in the closing event of the turn', async () => {
    const { r, runId } = await turn();
    expect(runId).toBeDefined();
    for (const event of r.viaAdapter) expect(event.detail).toMatchObject({ ai: { runId } });
    const closed = r.events.filter((event) => event.action === 'assistant.turn.closed');
    expect(closed).toHaveLength(1);
    expect(closed[0]?.detail).toMatchObject({ turn: { runId } });
  });
});
