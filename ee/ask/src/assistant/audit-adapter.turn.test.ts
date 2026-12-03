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

async function turn(agentAudit?: RigOptions['agentAudit']) {
  const store = createMemoryAssistantRunStore();
  const r = await rig({ reply: VIEW, agent: { model: scriptedModel() }, runStore: store, ...(agentAudit === undefined ? {} : { agentAudit }) });
  const answer = await answerOf(r.route.handler(r.request(VIEW_BODY)));
  return { r, answer, runId: store.runs[0]?.id };
}

/** An event with its run ID replaced by a fixed placeholder, so two runs of the same turn compare while the presence of the ID is asserted apart. */
const normalised = (event: AuditEvent, runId: string | undefined): unknown => JSON.parse(JSON.stringify(event).split(runId ?? '\u0000').join('RUN-ID'));

describe('a tool-using assistant turn whose model calls are audited through the library wrapper and the adapter', () => {
  it('answers, writes the same events as the same turn on the legacy path, and no event of an application tool is skipped', async () => {
    const legacy = await turn();
    const library = await turn('library');
    expect(library.answer).toEqual(legacy.answer);
    expect(library.r.elementReads.map(({ refs, mask }) => ({ refs, mask }))).toEqual(legacy.r.elementReads.map(({ refs, mask }) => ({ refs, mask })));
    expect(library.r.elementReads.length).toBeGreaterThan(0);
    expect(library.r.viaAdapter.length).toBeGreaterThan(0);
    expect(library.r.viaAdapter.every((event) => event.action === 'assistant.agent')).toBe(true);
    expect(library.r.adapter?.skipped()).toEqual({ 'tool-call': 0, 'operation-call': 0 });
    expect(library.r.events.map((event) => normalised(event, library.runId))).toEqual(legacy.r.events.map((event) => normalised(event, legacy.runId)));
  });

  it('names the same present run in each model event the adapter wrote and in the closing event of the turn', async () => {
    const { r, runId } = await turn('library');
    expect(runId).toBeDefined();
    for (const event of r.viaAdapter) expect(event.detail).toMatchObject({ ai: { runId } });
    const closed = r.events.filter((event) => event.action === 'assistant.turn.closed');
    expect(closed).toHaveLength(1);
    expect(closed[0]?.detail).toMatchObject({ turn: { runId } });
  });
});
