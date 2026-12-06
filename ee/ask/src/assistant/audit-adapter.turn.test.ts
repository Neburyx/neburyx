import { AIMessage, fakeModel } from '@neburyx-kit/agent-kit/testing';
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
  it('answers, writes the whole run of events with the run ID in each, and no event of an application tool is skipped', async () => {
    const { r, answer, runId } = await turn();
    expect(answer).toMatchObject({
      status: 'answered',
      route: 'view',
      blocks: [{ kind: 'sentences', sentences: [{ text: 'Account A-1 is in view.', cites: ['n1'] }] }],
      citations: [{ key: 'n1', kind: 'entity', ref: { sourceId: 'demo', entityType: 'widget', stableId: 'A-1' } }],
      model: 'configured-model',
      calls: 3,
      steps: 1,
      reads: [{ tool: 'view', kind: 'view', read: true, rows: 2, quality: 'exact', partial: false }],
    });
    expect(r.elementReads.length).toBeGreaterThan(0);
    expect(r.viaAdapter.every((event) => event.action === 'assistant.agent' || event.action === 'assistant.route')).toBe(true);
    expect(r.adapter?.skipped()).toEqual({ 'tool-call': 0, 'operation-call': 0 });
    const base = { actorId: 'p-1', actorRole: 'investigator', result: 'success', sourceId: 'demo', investigationId: 'inv-1', traceId: 'tr-1' };
    const ai = { runId: 'RUN-ID', cacheReadTokens: 'unknown', cacheWriteTokens: 'unknown' };
    const agent = { ...base, action: 'assistant.agent', detail: { ai: { ...ai, modelRef: 'configured-model', promptId: 'assistant.agent', promptVersion: '1', promptSha256: 'ab922d00562ee4ed5bc491f253047ca03df5fd2de795ecb7b9fcc749272bce17', tokensIn: 'unknown', tokensOut: 'unknown' } } };
    expect(r.events.map((event) => JSON.parse(JSON.stringify(event).split(String(runId)).join('RUN-ID')))).toEqual([
      { ...base, action: 'assistant.route', detail: { ai: { ...ai, modelRef: 'fixture-model', promptId: 'assistant.route', promptVersion: '12', promptSha256: 'dbcbfeceb5c388c4438b1719bdf0145248c8a39bd8c6f2bd757f15a73876e564', tokensIn: 20, tokensOut: 10 } } },
      agent,
      { ...base, action: 'assistant.turn.step', detail: { step: { stepId: expect.any(String), dispatchId: 'product-1', tool: 'view', kind: 'view', parameters: [], outcome: 'ok', cost: { reads: 1, pages: 0, rows: expect.any(Number), timeMs: expect.any(Number) } } } },
      agent,
      { ...base, action: 'assistant.turn.closed', detail: { turn: { route: 'view', outcome: 'answered', steps: 1, citedElements: 1, modelCalls: 3, propertyValuesSent: false, modelRef: 'configured-model', promptId: 'assistant.agent', promptVersion: '1', instructionsSha256: 'ab922d00562ee4ed5bc491f253047ca03df5fd2de795ecb7b9fcc749272bce17', tokensIn: 'unknown', tokensOut: 'unknown', runId: 'RUN-ID' } } },
    ]);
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
