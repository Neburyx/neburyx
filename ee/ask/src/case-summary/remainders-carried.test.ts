import { JUDGE_MODULE, checkedTextOf as libraryCheckedTextOf, createCheckRunner, judgeSentences as libraryJudge, parseJudged, type JudgeInput } from '@neburyx-kit/grounded-answers';
import { type Count, type GraphEdge, type GraphNode, type SummaryReading } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { assembleResults } from '../assistant/tool-answer.js';
import { lowerBoundResult, okResult } from '../testing/assistant-rig.js';
import { assembleText } from './assemble.js';
import { judgeSentences } from './checks.js';
import { checkedTextOf, evidenceOf } from './judge.js';
import { rejudge } from './rejudge.js';

const ref = (stableId: string) => ({ sourceId: 'demo', entityType: 'widget', stableId });
const node = (stableId: string, title: string): GraphNode => ({ ref: ref(stableId), display: { title, type: 'widget' }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } });
const edgeOf = (from: GraphNode, to: GraphNode, count: Count): GraphEdge => ({
  ref: { sourceId: 'demo', aggregate: { type: 'USES', from: from.ref, to: to.ref } },
  memberCount: count,
  from: from.ref,
  to: to.ref,
  type: 'USES',
  direction: 'from-to',
  semantics: 'stored',
  properties: [],
  evidenceRefs: [],
  qualityFlags: [],
});
const ana = node('W-1', 'Ana Silva');
const bo = node('W-2', 'Bo Chen');
const reading: SummaryReading = { nodes: [ana, bo], edges: [edgeOf(ana, bo, { quality: 'exact', value: 7, scope: 'aggregate:members' })], unresolved: 0, omitted: false, notRetrieved: { quality: 'exact', value: 0, scope: 'coverage' }, uncounted: 0 };

/** A read that lists one match of a count of 150 that is a lower bound: 149 are not yet retrieved. */
const lowerBound = assembleResults([{ tool: 'shared', result: lowerBoundResult() }]).assembled;
const reply = (text: string, cites: readonly string[]) => [{ text, cites }];

describe('the library remainders reach the checker input whole', () => {
  it('holds the map the library built, not anything the assembly carries under that name', () => {
    const library = libraryCheckedTextOf(evidenceOf(lowerBound));
    if (!library.ok) throw new Error('refused');
    const decoy = Object.assign({}, lowerBound, { remainders: new Map([['zz9', { quality: 'exact', value: 1, scope: 'not-retrieved' }]]) });
    const input = checkedTextOf(decoy);
    expect(input.remainders).toEqual(library.value.remainders);
    expect(input.remainders?.has('zz9')).toBe(false);
    expect(input.remainders?.get('s1')).toEqual({ quality: 'lowerBound', value: 149, scope: 'not-retrieved' });
  });

  it('holds an empty map when no read states a remainder, on a view with no read', () => {
    expect(checkedTextOf(assembleText(reading)).remainders).toEqual(new Map());
  });

  it('crosses to a worker whole and gives the same verdict as the original', () => {
    const input = checkedTextOf(lowerBound);
    const copy = structuredClone(input);
    expect(copy.remainders).toEqual(input.remainders);
    const sentences = reply('At least 149 remain.', ['s1']);
    expect(judgeSentences(sentences, copy)).toEqual(judgeSentences(sentences, input));
  });
});

describe('the check runner of the library, in place and in a worker thread', () => {
  it('gives the same verdict on the checker input, the remainders crossing to the worker whole', async () => {
    let now = 0;
    const runner = createCheckRunner({ thresholdMs: 1, clock: () => now });
    const check = { name: 'remainder-judge', inline: (job: JudgeInput) => ((now += 100), libraryJudge(job.sentences, job.text)), module: JUDGE_MODULE, parse: parseJudged };
    const job = { sentences: [...reply('At least 149 remain.', ['s1']), ...reply('At least 150 remain.', ['s1'])], text: checkedTextOf(lowerBound) };
    const inPlace = await runner.run(check, job, { timeoutMs: 10_000 });
    const inWorker = await runner.run(check, job, { timeoutMs: 10_000 });
    expect(inPlace).toMatchObject({ status: 'done', value: { removed: 1 } });
    expect(inWorker).toEqual(inPlace);
  });
});

describe('what a reply says remains is kept only when a cited remainder backs it', () => {
  const input = checkedTextOf(lowerBound);
  const verdictOf = (text: string, cites: readonly string[]) => {
    const judged = judgeSentences(reply(text, cites), input);
    return { kept: judged.kept.length, reasons: judged.rejected.map((item) => item.reason) };
  };

  it('keeps the figure the remainder holds, with its quality, when the read is cited', () => {
    expect(verdictOf('At least 149 remain.', ['s1'])).toEqual({ kept: 1, reasons: [] });
  });

  it('removes a figure the remainder does not hold, and a statement that cites no remainder, with the reason count', () => {
    expect(verdictOf('At least 150 remain.', ['s1']).reasons).toEqual(['count']);
    expect(verdictOf('At least 149 remain.', ['r1']).reasons).toEqual(['count']);
    expect(verdictOf('At least 149 remain.', ['s1', 'r1'])).toEqual({ kept: 1, reasons: [] });
  });

  it('leaves a reply that states no remainder as it was', () => {
    expect(verdictOf('The read shows one match.', ['s1'])).toEqual({ kept: 1, reasons: [] });
  });
});

describe('a route with no read has no remainder to cite', () => {
  const input = checkedTextOf(assembleText(reading));

  it('removes a statement of what remains that cites only elements, with the reason count', () => {
    const judged = judgeSentences(reply('No more remain.', ['n1']), input);
    expect(judged.kept).toHaveLength(0);
    expect(judged.rejected.map((item) => item.reason)).toEqual(['count']);
  });

  it('keeps a sentence about the elements that says nothing of what remains', () => {
    expect(judgeSentences(reply('Ana Silva uses Bo Chen.', ['n1', 'n2']), input).kept).toHaveLength(1);
  });
});

describe('a read that lists exactly its count', () => {
  it('has an exact remainder of zero and keeps a statement that nothing more remains', () => {
    const input = checkedTextOf(assembleResults([{ tool: 'shared', result: okResult() }]).assembled);
    expect(input.remainders?.get('s1')).toEqual({ quality: 'exact', value: 0, scope: 'not-retrieved' });
    expect(judgeSentences(reply('Nothing more remains to be retrieved.', ['s1']), input).kept).toHaveLength(1);
  });
});

describe('a stored draft judged again over the current reading, which is the route of an export', () => {
  const inputs = [{ key: 'n1', kind: 'entity', ref: ref('W-1') }, { key: 'n2', kind: 'entity', ref: ref('W-2') }];
  const again = (text: string) => rejudge({ sentences: [{ text, cites: ['n1', 'n2'] }], inputRefs: inputs, mask: true } as never, reading);

  it('drops a stored sentence that states what remains and cites only elements, and keeps one that does not', () => {
    expect(again('No more remain.').kept).toHaveLength(0);
    expect(again('Ana Silva uses Bo Chen.').kept).toHaveLength(1);
  });
});
