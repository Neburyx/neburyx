import { afterAll, describe, expect, it } from 'vitest';
import { removeAskFolders } from '../../../services/api/src/testing/ask-folder.js';
import { assistantTurnProblems, timeManualExpand } from './ai-load.js';
import { readRecord } from './ai-load.record.js';
import { startAssistantModel } from './assistant-model.js';
import { manyRows, singleRows, startRig } from './rig.js';
import { assistantLoadOptions } from './testing/ai-stand-ins.js';

afterAll(removeAskFolders);

const TIMEOUT_MS = 60_000;

/** The stable ID a node of the scripted source holds: the property `id` of a NodeA, `key` of a NodeB. */
function idOf(node: unknown): unknown {
  if (typeof node !== 'object' || node === null || !('properties' in node) || typeof node.properties !== 'object' || node.properties === null) return undefined;
  return 'id' in node.properties ? node.properties.id : 'key' in node.properties ? node.properties.key : undefined;
}

describe('the assistant turns of the load', () => {
  it('every assistant turn of the load, beside Ask questions and summary clicks, reaches the answer check: each is answered 200 with the checked sentence and its citation after both reads, none 500', { timeout: TIMEOUT_MS }, async () => {
    const model = await startAssistantModel();
    try {
      const options = await assistantLoadOptions(model);
      for (const readMs of [10, 50]) {
        const { aiAnswers } = await timeManualExpand(options, { aiRequests: 48, readMs, kinds: ['ask', 'summary', 'assistant'], aiShare: readRecord().share });
        expect(aiAnswers.filter((answer) => answer.kind === 'assistant')).toHaveLength(16);
        expect(assistantTurnProblems(aiAnswers)).toEqual([]);
      }
      expect(model.steps()).toBeGreaterThan(0);
    } finally {
      await model.close();
    }
  });

  it('the guard names a turn that was refused or answered 500', () => {
    const turn = (status: number, body: unknown) => ({ kind: 'assistant' as const, status, outcome: 'x', body });
    const refusal = { status: 'answered', route: 'refuse', cause: 'other-source', sentence: 'No.' };
    expect(assistantTurnProblems([turn(500, { error: { code: 'INTERNAL_ERROR' } }), turn(200, refusal)])).toEqual(['turn 0: status 500, x', 'turn 1: answered by refuse']);
  });

  it('a turn reads H-1 and then H-2, and the source answers each with the node it names', { timeout: TIMEOUT_MS }, async () => {
    const model = await startAssistantModel();
    try {
      const rig = await startRig({ ...(await assistantLoadOptions(model)), summary: true });
      try {
        rig.mode = 'answer';
        const answer = await rig.http(undefined, 'assistant');
        expect(answer.status).toBe(200);
        expect(assistantTurnProblems([{ kind: 'assistant', status: answer.status, outcome: 'answered', body: answer.body }])).toEqual([]);
      } finally {
        await rig.close();
      }
    } finally {
      await model.close();
    }
  });

  it('answers a batched read with a row for each reference the source holds, at its position in the list, and none for one it does not', () => {
    const ref = (entityType: string, stableId: string) => ({ sourceId: 'demo', entityType, stableId });
    const rows = (outcome: ReturnType<typeof manyRows>) => (outcome.status === 'rows' ? outcome.rows.map((row) => [row['i'], idOf(row['n'])]) : []);
    expect(rows(manyRows({ entityType: 'node_a', refs: [ref('node_a', 'H-2'), ref('node_a', 'H-9'), ref('node_a', 'H-1')] }))).toEqual([[0, 'H-2'], [2, 'H-1']]);
    expect(rows(manyRows({ entityType: 'node_b', refs: [ref('node_b', 'K-1'), ref('node_b', 'H-1')] }))).toEqual([[0, 'K-1']]);
    expect(singleRows({ stableId: 'H-9' })).toEqual({ status: 'rows', rows: [] });
  });
});
