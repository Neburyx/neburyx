import { type AiNotesCapability } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { answerOf, nodeOf, ok, rig, routeAsk, zeroResult } from '../testing/assistant-rig.js';
import type { FixtureReply } from '../../../ai-runtime/src/testing/fixture.js';

afterAll(removeAskFolders);

const A1 = nodeOf('A-1').ref;
const A2 = nodeOf('A-2').ref;
const SHARED = routeAsk('shared', { id: 'A-1' });
const NOTES = ok('{"tool":"ai-notes","values":{}}');
const DONE = ok('{"done":true}');
const sentences = (...list: { text: string; cites: string[] }[]) => ok(JSON.stringify({ sentences: list }));
const sequence = (...replies: FixtureReply[]) => {
  let next = 0;
  return () => replies[Math.min(next++, replies.length - 1)] ?? DONE;
};

const stored = (tokenId: string, sentenceCount = 1): Record<string, unknown> => ({
  tokenId,
  generatedBy: 'person-1',
  modelRef: 'claude-sonnet-5-5',
  promptId: 'case-summary',
  promptVersion: '1',
  generatedAt: '2026-11-15T10:00:00.000Z',
  wordListVersion: 2,
  label: 'AI-drafted',
  sentences: Array.from({ length: sentenceCount }, () => ({ text: '‹widget#1› is linked to ‹widget#2›.', placeholders: [{ name: '‹widget#1›', descriptor: { kind: 'entity', ref: A1 } }, { name: '‹widget#2›', descriptor: { kind: 'entity', ref: A2 } }], cites: [{ key: 'n1', kind: 'entity', ref: A1 }, { key: 'n2', kind: 'entity', ref: A2 }] })),
  inputRefs: [{ key: 'n1', kind: 'entity', ref: A1 }, { key: 'n2', kind: 'entity', ref: A2 }],
});

const capability = (entries: Record<string, unknown>[], seen: string[] = [], refuse?: Error): AiNotesCapability => ({
  append: async () => Promise.reject(new Error('the assistant writes nothing')),
  canWrite: async () => undefined,
  read: async (investigationId) => {
    seen.push(investigationId);
    if (refuse !== undefined) throw refuse;
    return { entries, version: 1, save: { state: 'unsaved', savedAt: null } };
  },
});


const cutOf = (stableId: string, title: string) => ({ ...nodeOf(stableId, title), display: { title, type: nodeOf(stableId).display.type, truncated: { limit: 6 } } });
const readNodes = () => [nodeOf('A-1'), cutOf('A-2', nodeOf('A-2').display.title)];
const countStored = (): Record<string, unknown> => ({
  ...stored('tok-1'),
  sentences: [{ text: 'The note links two elements.', placeholders: [], cites: [{ key: 'n1', kind: 'entity', ref: A1 }, { key: 'n2', kind: 'entity', ref: A2 }] }],
});
const turn = (answer: FixtureReply) => rig({ reply: SHARED, step: sequence(NOTES, DONE), answer, readNodes, run: () => ({ status: 'ok' as const, result: zeroResult() }) });

describe('a title the gate cut, supplied by the AI notes alone', () => {
  it('reaches the answer\'s citation with the ellipsis and the gate\'s limit', async () => {
    const r = await turn(sentences({ text: 'The note links two elements.', cites: ['a1'] }));
    const answer = await answerOf(r.route.handler(r.request(undefined, { aiNotes: capability([countStored()]) })));
    const citations = answer.status === 'answered' && 'citations' in answer ? answer.citations : [];
    expect(citations).toContainEqual(expect.objectContaining({ key: 'r2', title: `${nodeOf('A-2').display.title}…`, titleCut: { limitBytes: 6 } }));
    expect(citations.find((citation) => citation.key === 'r1')).not.toHaveProperty('titleCut');
  });

  it('is checked as cut: a sentence that states the whole cut start without saying it is cut is removed', async () => {
    const r = await turn(sentences({ text: `The element is ${nodeOf('A-2').display.title}.`, cites: ['a1'] }));
    const answer = await answerOf(r.route.handler(r.request(undefined, { aiNotes: capability([countStored()]) })));
    expect(JSON.stringify(answer)).not.toContain(`The element is ${nodeOf('A-2').display.title}.`);
  });
});
