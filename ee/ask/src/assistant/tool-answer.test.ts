import { ASSISTANT_NOT_ANSWERED_SENTENCE, ASSISTANT_READ_FINDING_MAX, askRunResultSchema, type AskRunResult, sentencesOfBlocks, type AssistantBlocks } from '@neburyx/contracts';
import { findingCitationOf } from './tool-answer.js';
import { afterAll, describe, expect, it } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { answerOf, derivedRuleResult, expandResult, fileQueryResult, lowerBoundResult, nodeOf, ok, okResult, rig, routeAsk, unknownCountResult, zeroResult, type Rig } from '../testing/assistant-rig.js';
import { assistantTurnAnswerSchema } from '@neburyx/contracts';
import { assembleText } from '../case-summary/assemble.js';
import { checkedTextOf } from '../case-summary/judge.js';
import { judgeSentences } from '@neburyx-kit/grounded-answers';
import { listedElements } from '../summary/index.js';
import { anchorItem } from '../summary/shared.js';
import { assembleResults, citationTitleOf } from './tool-answer.js';
import { listOf } from '../summary/core.js';
import { TURN_CLOSED_ACTION } from './turn-audit.js';
import type { FixtureReply } from '../../../ai-runtime/src/testing/fixture.js';

afterAll(removeAskFolders);

const SHARED = routeAsk('shared', { id: 'A-1' });
const TOOL = ok(JSON.stringify({ tool: 'byId', values: { id: 'A-2' } }));
const DONE = ok('{"done":true}');
const sentences = (...list: { text: string; cites: string[] }[]) => ok(JSON.stringify({ sentences: list }));
const sequence = (...replies: FixtureReply[]) => {
  let next = 0;
  return () => replies[Math.min(next++, replies.length - 1)] ?? DONE;
};
const turn = (r: Rig) => (r.events.find((event) => event.action === TURN_CLOSED_ACTION)?.detail as { turn: Record<string, unknown> }).turn;
const setup = (answer: FixtureReply | (() => FixtureReply), extra: Parameters<typeof rig>[0] = {}) => rig({ reply: SHARED, step: sequence(TOOL, DONE), answer, run: () => ({ status: 'ok', result: okResult() }), ...extra });

describe('the title of a citation', () => {
  const answerWith = (title: string | undefined) => assistantTurnAnswerSchema.safeParse({ status: 'answered', route: 'ask', blocks: [{ kind: 'sentences', sentences: [{ text: 'Account A-1 is listed.', cites: ['r1'] }] }], citations: [{ key: 'r1', kind: 'entity', ref: { sourceId: 'a', entityType: 'widget', stableId: 'A-1' }, ...(title === undefined ? {} : { title }) }], coverage: { retrieval: 'x', summary: 'y' }, model: 'm', calls: 4, steps: 2, reads: [{ tool: 't', kind: 'intent', read: true, rows: 1, quality: 'exact', partial: false }, { tool: 'u', kind: 'intent', read: false }] });

  it('is cut to what the schema allows, counted as the schema counts it, for a long entity title, a relationship title of two long ends, emoji, and a cut that would fall inside a pair; and is none when blank', () => {
    const cases = ['é'.repeat(1000), `MADE_FROM: ${'A'.repeat(300)} → ${'B'.repeat(300)}`, '😀'.repeat(500), `${'a'.repeat(399)}😀tail`, 'Account A-1'];
    for (const title of cases) {
      const cut = citationTitleOf(title);
      expect(cut?.length).toBeLessThanOrEqual(400);
      expect(answerWith(cut).success).toBe(true);
      // the cut never ends in the first half of a pair
      expect(/[\uD800-\uDBFF]$/.test(cut ?? '')).toBe(false);
    }
    expect(citationTitleOf(`${'a'.repeat(399)}😀tail`)).toBe('a'.repeat(399));
    expect(citationTitleOf('😀'.repeat(500))).toBe('😀'.repeat(200));
    expect(citationTitleOf('Account A-1')).toBe('Account A-1');
    expect(citationTitleOf('   ')).toBeUndefined();
    expect(citationTitleOf(undefined)).toBeUndefined();
  });
});

describe('the title of a citation the gate cut', () => {
  it('is kept whole when it fits, and otherwise shortened to the longest start that fits with one ellipsis, never inside a pair', () => {
    expect(citationTitleOf('Ana Si…', true)).toBe('Ana Si…');
    for (const title of ['é'.repeat(1000), `MADE_FROM: ${'A'.repeat(300)}… → ${'B'.repeat(300)}…`, '😀'.repeat(500), `${'a'.repeat(397)}😀😀tail`]) {
      const cut = citationTitleOf(title, true);
      expect(cut?.length).toBeLessThanOrEqual(400);
      expect(cut?.endsWith('…')).toBe(true);
      expect(/[\uD800-\uDBFF]…$/.test(cut ?? '')).toBe(false);
    }
    expect(citationTitleOf('😀'.repeat(500), true)).toBe(`${'😀'.repeat(199)}…`);
    expect(citationTitleOf('é'.repeat(1000), true)).toBe(`${'é'.repeat(399)}…`);
  });

  it('is not given an ellipsis by the bound when the gate did not cut it', () => {
    expect(citationTitleOf('é'.repeat(1000))).toBe('é'.repeat(400));
  });
});

describe('the answer after tool steps', () => {
  it('numbers each element the reads listed once, as a type and a title and nothing else, then writes a line for each read', () => {
    const { assembled, readKeys } = assembleResults([{ tool: 'shared', result: okResult() }, { tool: 'byId', result: okResult() }]);
    expect([...assembled.lines.values()]).toEqual(['r1: widget: Account A-1', 'r2: widget: Account A-2', expect.stringMatching(/^s1: read of shared: /), expect.stringMatching(/^s2: read of byId: /)]);
    expect(readKeys).toEqual(['s1', 's2']);
    expect([...assembled.keys.keys()]).toEqual(['r1', 'r2']);
    expect(assembled.carriesPropertyValues).toBe(false);
  });

  it('keeps for each element a read listed the values sent for it, as pairs: the title of an element, the properties of one that came with its node, and those of a relationship that came with its edge', () => {
    const { assembled } = assembleResults([{ tool: 'shared', result: okResult() }, { tool: 'sentBy', result: expandResult() }]);
    expect(assembled.sentValues?.get('r1')).toEqual([{ key: '(title)', text: expect.any(String), masked: false }]);
    for (const key of assembled.keys.keys()) expect(assembled.sentValues?.has(key), key).toBe(true);
  });

  it('writes the read of an expansion in its own unit, 2 matches and not the 3 nodes with the anchor, and a relationship with its type once', () => {
    const { assembled } = assembleResults([{ tool: 'sentBy', result: expandResult() }]);
    expect(assembled.lines.get('s1')).toBe('s1: read of sentBy: 2 matches shown · exact');
    const relationship = [...assembled.lines.values()].find((line) => line.includes('SENT'));
    expect(relationship).toBe('r4: SENT: Account A-1 → Account A-2 | stored');
  });

  it('holds the two ends of each relationship a read listed, so that a count of the entities cited through relationships is checked against them', () => {
    const { assembled } = assembleResults([{ tool: 'sentBy', result: expandResult() }]);
    const [relationshipKey] = [...assembled.keys].filter(([, held]) => held.kind === 'relationship').map(([key]) => key);
    expect(assembled.relationshipEnds?.get(relationshipKey ?? '')).toEqual([['widget', 'A-1'], ['widget', 'A-2']]);
    const checked = checkedTextOf(assembled);
    const judge = (text: string) => judgeSentences([{ text, cites: [relationshipKey ?? ''] }], checked).kept.length;
    expect(judge('Two widgets are joined by the relationship.')).toBe(1);
    expect(judge('Three widgets are joined by the relationship.')).toBe(0);
    expect(judge('One widget is joined by the relationship.')).toBe(0);
  });

  it('writes a read that found nothing as its own line, and a read with an exact zero with the zero', () => {
    const { assembled } = assembleResults([{ tool: 'shared', result: okResult() }, { tool: 'byId' }, { tool: 'sharedGadget', result: zeroResult() }]);
    expect(assembled.lines.get('s2')).toBe('s2: read of byId: found nothing');
    expect(assembled.lines.get('s3')).toContain('0 matches');
    expect(assembled.lines.get('s3')).toContain('exact');
  });

  it('drops a sentence that cites no key, and a key no read returned, and answers the fixed sentence when none is left', async () => {
    const r = await setup(sentences({ text: 'Account A-1 is listed.', cites: [] }, { text: 'Account A-2 is listed.', cites: ['n99'] }));
    expect(await answerOf(r.route.handler(r.request()))).toEqual({ status: 'not-answered', route: 'ask', sentence: ASSISTANT_NOT_ANSWERED_SENTENCE });
    expect(turn(r)).toMatchObject({ route: 'ask', outcome: 'refused', cause: 'not-answered' });
  });

  it('drops a number that is not in the lines it cites and keeps the supported sentence', async () => {
    const r = await setup(sentences({ text: 'There are 17 accounts.', cites: ['r1'] }, { text: 'Account A-1 is listed.', cites: ['r1'] }));
    const answer = await answerOf(r.route.handler(r.request()));
    expect(answer).toMatchObject({ status: 'answered', route: 'ask', blocks: [{ kind: 'sentences', sentences: [{ text: 'Account A-1 is listed.', cites: ['r1'] }] }] });
  });

  it('shows the count of the elements the reads listed and cited, and removes the next count', async () => {
    const shown = await setup(sentences({ text: '2 widgets are listed.', cites: ['r1', 'r2'] }));
    expect(await answerOf(shown.route.handler(shown.request()))).toMatchObject({ status: 'answered', blocks: [{ kind: 'sentences', sentences: [{ text: '2 widgets are listed.', cites: ['r1', 'r2'] }] }] });
    const wrong = await setup(sentences({ text: '3 widgets are listed.', cites: ['r1', 'r2'] }));
    expect(await answerOf(wrong.route.handler(wrong.request()))).toMatchObject({ status: 'not-answered' });
  });

  it('shows 25 widgets over the 25 elements a read listed and cited, and removes 26', async () => {
    const listed = (count: number): AskRunResult => askRunResultSchema.parse({ templateId: 'shared-attribute', result: { status: 'ok', templateId: 'shared-attribute', templateVersion: '1', count: { quality: 'exact', value: count, scope: 'test' }, matchIds: [], nodes: Array.from({ length: count }, (_, index) => nodeOf(`A-${index + 1}`)), edges: [], notices: [], warnings: [] } });
    const cites = Array.from({ length: 25 }, (_, index) => `r${index + 1}`);
    const shown = await setup(sentences({ text: '25 widgets are listed.', cites }), { run: () => ({ status: 'ok', result: listed(25) }) });
    expect(await answerOf(shown.route.handler(shown.request()))).toMatchObject({ status: 'answered', blocks: [{ kind: 'sentences', sentences: [{ text: '25 widgets are listed.' }] }] });
    const wrong = await setup(sentences({ text: '26 widgets are listed.', cites }), { run: () => ({ status: 'ok', result: listed(25) }) });
    expect(await answerOf(wrong.route.handler(wrong.request()))).toMatchObject({ status: 'not-answered' });
  });

  it('removes a count of the cited elements that says a bound or a total', async () => {
    const r = await setup(sentences({ text: 'At least 2 widgets are listed.', cites: ['r1', 'r2'] }, { text: 'There are 2 widgets in total.', cites: ['r1', 'r2'] }));
    expect(await answerOf(r.route.handler(r.request()))).toMatchObject({ status: 'not-answered' });
  });

  it('rejects a reply with verdict wording, whole, and answers the fixed sentence', async () => {
    const r = await setup(sentences({ text: 'Account A-1 is guilty of fraud.', cites: ['r1'] }, { text: 'Account A-2 is listed.', cites: ['r2'] }));
    expect(await answerOf(r.route.handler(r.request()))).toMatchObject({ status: 'not-answered' });
  });

  it('keeps a sentence that cites only the line of a read, though it cites no element', async () => {
    const r = await setup(sentences({ text: 'The read of the second tool found 0 matches.', cites: ['s2'] }), { run: () => ({ status: 'ok', result: zeroResult() }) });
    const answer = await answerOf(r.route.handler(r.request()));
    expect(answer).toMatchObject({ status: 'answered', route: 'ask', citations: [{ key: 's2', kind: 'read', label: expect.any(String), finding: expect.stringContaining('0 matches shown') }] });
  });

  it('keeps the read citation of a sentence whose count of the cited elements stands beside a number its read line holds', async () => {
    const r = await setup(sentences({ text: 'The read shows 1 match, and 2 widgets are listed.', cites: ['s1', 'r1', 'r2'] }));
    const answer = await answerOf(r.route.handler(r.request()));
    expect(answer).toMatchObject({ status: 'answered', route: 'ask', blocks: [{ kind: 'sentences', sentences: [{ text: 'The read shows 1 match, and 2 widgets are listed.' }] }], citations: expect.arrayContaining([expect.objectContaining({ key: 's1', kind: 'read', finding: expect.stringContaining('1 match shown') })]) });
  });

  it('removes the sentence when the count of the cited elements is wrong though the number of its read line is right', async () => {
    const r = await setup(sentences({ text: 'The read shows 1 match, and 3 widgets are listed.', cites: ['s1', 'r1', 'r2'] }));
    expect(await answerOf(r.route.handler(r.request()))).toMatchObject({ status: 'not-answered' });
  });

  it('counts the cited elements of a read, or those less the one the sentence names apart, in digits and in words, and removes the counts that are neither', async () => {
    const survives = async (text: string): Promise<boolean> => {
      const r = await setup(sentences({ text, cites: ['r1', 'r2'] }));
      return (await answerOf(r.route.handler(r.request()))).status === 'answered';
    };
    expect(await survives('One widget, Account A-1, is listed beside the widget Account A-2.')).toBe(true);
    expect(await survives('1 widget, Account A-1, is listed beside the widget Account A-2.')).toBe(true);
    expect(await survives('Two widgets, Account A-1, are listed beside the widget Account A-2.')).toBe(true);
    expect(await survives('Three widgets, Account A-1, are listed beside the widget Account A-2.')).toBe(false);
    expect(await survives('2 widgets are listed.')).toBe(true);
    expect(await survives('Three widgets are listed.')).toBe(false);
  });

  it('says all of a type only when every element of it that a read listed is cited, and an absence only against a line of a read', async () => {
    const survives = async (text: string, cites: string[]): Promise<boolean> => {
      const r = await setup(sentences({ text, cites }));
      return (await answerOf(r.route.handler(r.request()))).status === 'answered';
    };
    expect(await survives('All the widgets are listed.', ['r1', 'r2'])).toBe(true);
    expect(await survives('All the widgets are listed.', ['r1'])).toBe(false);
    expect(await survives('No relationship is listed.', ['s1'])).toBe(true);
    expect(await survives('No relationship is listed.', ['r1'])).toBe(false);
  });

  const second = (result: () => ReturnType<typeof okResult>) => {
    let next = 0;
    return { run: () => ({ status: 'ok' as const, result: next++ === 0 ? okResult() : result() }) };
  };
  const survivors = async (result: () => ReturnType<typeof okResult>, ...texts: { text: string; cites: string[] }[]) => {
    const r = await setup(sentences(...texts), second(result));
    const answer = await answerOf(r.route.handler(r.request()));
    return answer.status === 'answered' && 'blocks' in answer ? sentencesOfBlocks(answer.blocks).map((sentence) => sentence.text) : [];
  };

  it('drops a number of a read whose count is a lower bound when the sentence leaves out the phrase of the line, and keeps it with the phrase', async () => {
    expect(await survivors(lowerBoundResult, { text: 'The second read found 149 more not yet retrieved.', cites: ['s2'] }, { text: 'The second read found ≥ 149 more.', cites: ['s2'] }, { text: 'The second read found ≥ 149 more not yet retrieved.', cites: ['s2'] })).toEqual(['The second read found ≥ 149 more not yet retrieved.']);
  });

  it('drops a number of a read whose count is not known', async () => {
    expect(await survivors(unknownCountResult, { text: 'The second read found 1 match.', cites: ['s2'] }, { text: 'Account A-1 is listed.', cites: ['r1'] })).toEqual(['Account A-1 is listed.']);
  });

  it('takes the keys of the reads out of a sentence in brackets and removes a sentence that uses one in its grammar', async () => {
    expect(await survivors(zeroResult, { text: 'Account A-1 is listed (r1).', cites: ['r1'] }, { text: 'The second read found 0 matches in the read (s2).', cites: ['s2'] }, { text: 'r1 shares a phone with r2.', cites: ['r1', 'r2'] })).toEqual(['Account A-1 is listed.', 'The second read found 0 matches in the read.']);
  });

  it('removes a sentence that cites only the line of a read and names an element that read does not list, and keeps it when it cites that element too', async () => {
    expect(
      await survivors(zeroResult, { text: 'Account A-1 and the read found 0 matches.', cites: ['s2'] }, { text: 'Account A-1 and the read found 0 matches.', cites: ['r1', 's2'] }),
    ).toEqual(['Account A-1 and the read found 0 matches.']);
  });
});

describe('the properties in the lines of a tool result', () => {
  const AMOUNT = { key: 'figure', value: 739184265, dataClass: 'number', masked: false };
  const OWNER = { key: 'alias', value: 'Name-1', dataClass: 'name', masked: true };
  const HIDDEN = { key: 'code', dataClass: 'text', masked: true };
  /** An expansion of A-1 whose second neighbour carries the amount, a masked name and a property the gate returned no value for. */
  const withProperties = (): AskRunResult => {
    const base = expandResult();
    if (base.templateId !== 'expand') throw new Error('an expansion');
    return { ...base, result: { ...base.result, nodes: base.result.nodes.map((node) => (node.ref.stableId === 'A-2' ? { ...node, properties: [AMOUNT, OWNER, HIDDEN] } : node)) } } as AskRunResult;
  };

  it('writes a node line with the properties as the view writes them: key, quoted value, and the masked and not shown marks', () => {
    const { assembled } = assembleResults([{ tool: 'sentBy', result: withProperties() }]);
    expect(assembled.lines.get('r2')).toBe('r2: widget: Account A-2 | figure: 739184265; alias: "Name-1" (masked); code: (not shown)');
    expect(assembled.carriesPropertyValues).toBe(true);
    const view = assembleText({ nodes: [{ ...nodeOf('A-2'), properties: [AMOUNT, OWNER, HIDDEN] }], edges: [], unresolved: 0, omitted: false, notRetrieved: { quality: 'exact', value: 0, scope: 'test' }, uncounted: 0 } as never);
    expect(view.lines.get('n1')).toContain('figure: 739184265; alias: "Name-1" (masked); code: (not shown)');
  });

  it('keeps the line of a node that holds no property as it was, and carries no property value', () => {
    const { assembled } = assembleResults([{ tool: 'sentBy', result: expandResult() }]);
    expect(assembled.lines.get('r1')).toBe('r1: widget: Account A-1');
    expect(assembled.carriesPropertyValues).toBe(false);
  });

  it('gives an element the view already holds the view\'s key and one line, and the result adds no second copy of its values', () => {
    const reading = { nodes: [{ ...nodeOf('A-2'), properties: [AMOUNT] }], edges: [], unresolved: 0, omitted: false, notRetrieved: { quality: 'exact', value: 0, scope: 'test' }, uncounted: 0 } as never;
    const view = assembleText(reading);
    const { assembled } = assembleResults([{ tool: 'sentBy', result: withProperties() }], view);
    const lines = [...assembled.lines.values()].filter((line) => line.includes('A-2'));
    expect(lines).toHaveLength(2);
    expect(lines.filter((line) => line.includes('figure: 739184265'))).toHaveLength(1);
    expect([...assembled.keys.keys()].filter((key) => key.startsWith('n'))).toEqual(['n1']);
  });

  it('keeps the view\'s key, as an entity, for an element that the view and a result both hold', () => {
    const reading = { nodes: [{ ...nodeOf('A-2'), properties: [AMOUNT] }], edges: [], unresolved: 0, omitted: false, notRetrieved: { quality: 'exact', value: 0, scope: 'test' }, uncounted: 0 } as never;
    const { assembled } = assembleResults([{ tool: 'sentBy', result: withProperties() }], assembleText(reading));
    expect(assembled.keys.get('n1')).toMatchObject({ kind: 'entity' });
  });

  it('records in the closing event that property values were sent when a line of the answer call held one, and that none were when no line did, never a value', async () => {
    const withValue = await setup(sentences({ text: 'Account A-2 has an amount of 739184265.', cites: ['r2'] }), { run: () => ({ status: 'ok', result: withProperties() }) });
    await answerOf(withValue.route.handler(withValue.request()));
    expect(turn(withValue)).toMatchObject({ propertyValuesSent: true });
    expect(JSON.stringify(withValue.events)).not.toContain('739184265');
    const without = await setup(sentences({ text: 'Account A-1 and account A-2 are listed.', cites: ['r1', 'r2'] }));
    await answerOf(without.route.handler(without.request()));
    expect(turn(without)).toMatchObject({ propertyValuesSent: false });
  });

  it('lists an anchor held by reference only without a node, so that no property is invented for it', () => {
    const listed = anchorItem(nodeOf('A-9').ref, new Map());
    expect(listed.node).toBeUndefined();
    expect(listed).toMatchObject({ type: 'widget', title: 'A-9' });
  });

  it('carries the node object of each node a result lists, for each kind of result that lists nodes', () => {
    for (const result of [withProperties(), okResult(), derivedRuleResult(), fileQueryResult()]) {
      const listed = [...(listedElements(result)?.values() ?? [])].filter((item) => 'entityType' in item.element);
      expect(listed.length).toBeGreaterThan(0);
      for (const item of listed) expect(item.node).toBeDefined();
    }
  });

  it('keeps a sentence that states the amount of a transaction a tool returned, and drops the same sentence with an amount the line does not hold', async () => {
    const kept = await setup(sentences({ text: 'Account A-2 has an amount of 739184265.', cites: ['r2'] }), { run: () => ({ status: 'ok', result: withProperties() }) });
    const keptAnswer = await answerOf(kept.route.handler(kept.request()));
    expect(keptAnswer).toMatchObject({ status: 'answered', blocks: [{ kind: 'sentences', sentences: [{ text: 'Account A-2 has an amount of 739184265.' }] }] });
    const planted = await setup(sentences({ text: 'Account A-2 has an amount of 4300.', cites: ['r2'] }), { run: () => ({ status: 'ok', result: withProperties() }) });
    expect(await answerOf(planted.route.handler(planted.request()))).not.toMatchObject({ status: 'answered', blocks: [{ kind: 'sentences', sentences: [{ text: 'Account A-2 has an amount of 4300.' }] }] });
  });
});

describe('the lines of the relationships of a tool result', () => {
  const SRC = 'demo';
  const ref = (stableId: string) => ({ sourceId: SRC, entityType: 'widget', stableId });
  /** An expansion of A-1 with one stored relationship that carries a time and an amount, and one aggregate with an estimated member count. */
  const withEdges = (): AskRunResult => {
    const base = expandResult();
    if (base.templateId !== 'expand') throw new Error('an expansion');
    const [stored] = base.result.edges;
    if (stored === undefined) throw new Error('an edge');
    const aggregate = {
      ref: { sourceId: SRC, aggregate: { type: 'PAID', from: ref('A-1'), to: ref('A-3') } },
      from: ref('A-1'),
      to: ref('A-3'),
      type: 'PAID',
      direction: 'out',
      semantics: 'unknown',
      memberCount: { quality: 'estimated', value: 5, scope: 'test' },
      observedFirst: '2026-01-01',
      observedLast: '2026-02-01',
      properties: [],
      evidenceRefs: [],
      qualityFlags: [],
    };
    return { ...base, result: { ...base.result, edges: [{ ...stored, observedAt: '2026-01-02', properties: [{ key: 'figure', value: 12.5, dataClass: 'number', masked: false }] }, aggregate] } } as AskRunResult;
  };

  it('writes a stored relationship with its type, its ends in the direction the source holds it, its time and its projected properties, as the view writes them', () => {
    const { assembled } = assembleResults([{ tool: 'sentBy', result: withEdges() }]);
    expect(assembled.lines.get('r4')).toBe('r4: SENT: Account A-1 → Account A-2 | stored | observed at "2026-01-02" | figure: 12.5');
    expect(assembled.carriesPropertyValues).toBe(true);
    expect(assembled.lines.get('r4')?.indexOf('Account A-1')).toBeLessThan(assembled.lines.get('r4')?.indexOf('Account A-2') ?? 0);
  });

  it('writes an aggregate relationship with no property and the rest as the view writes it: its times and its member count phrase', () => {
    const { assembled, } = assembleResults([{ tool: 'sentBy', result: withEdges() }]);
    expect(assembled.lines.get('r5')).toBe('r5: PAID: Account A-1 → Account A-3 | unknown | observed "2026-01-01" to "2026-02-01" | relationships between them: ~5 (estimated)');
    expect(assembled.counts).toContainEqual(expect.objectContaining({ key: 'r5', phrase: '~5 (estimated)' }));
  });

  it('keeps every figure of a relationship line the view wrote and the starter read added with its own label: an exact member count of the view and an estimated one of the read are both entries', () => {
    const aggregate = (memberCount: unknown) => ({ ref: { sourceId: SRC, aggregate: { type: 'PAID', from: ref('A-1'), to: ref('A-3') } }, from: ref('A-1'), to: ref('A-3'), type: 'PAID', direction: 'from-to', semantics: 'stored', memberCount, properties: [], evidenceRefs: [], qualityFlags: [] });
    const reading = { nodes: [nodeOf('A-1'), nodeOf('A-3')], edges: [aggregate({ quality: 'exact', value: 5, scope: 'test' })], unresolved: 0, omitted: false, notRetrieved: { quality: 'exact', value: 0, scope: 'test' }, uncounted: 0 } as never;
    const view = assembleText(reading);
    const edge = aggregate({ quality: 'estimated', value: 9, scope: 'test' }) as never as { ref: never; type: string; from: { stableId: string }; to: { stableId: string } };
    const starter = { kind: 'elements' as const, listed: listOf([{ element: edge.ref, type: edge.type, title: 'PAID', edge: edge as never }]), notRead: [], partial: false, unlisted: 0 };
    const { assembled } = assembleResults([{ tool: 'get_elements', label: 'Get elements', starter }], view);
    const key = [...assembled.lines.keys()].find((candidate) => (assembled.lines.get(candidate) ?? '').includes('PAID'));
    expect(key).toBeDefined();
    const labels = (assembled.counts ?? []).filter((count) => count.key === key).map((count) => count.label);
    expect(labels).toContainEqual({ quality: 'exact', value: 5, scope: 'test' });
    expect(labels).toContainEqual({ quality: 'estimated', value: 9, scope: 'test' });
    expect(assembled.lines.get(key ?? '')).toContain('~9 (estimated)');
  });

  it('gives a relationship that two reads list one key and one line', () => {
    const { assembled } = assembleResults([{ tool: 'sentBy', result: withEdges() }, { tool: 'again', result: withEdges() }]);
    expect([...assembled.lines.values()].filter((line) => line.includes('SENT:'))).toHaveLength(1);
  });

  it('says in the line of a read that lists elements and no relationship that no relationship was listed, and not in the line of a read that lists one', () => {
    const { assembled } = assembleResults([{ tool: 'shared', result: okResult() }, { tool: 'sentBy', result: expandResult() }]);
    expect(assembled.lines.get('s1')).toMatch(/ · no relationship listed$/);
    expect(assembled.lines.get('s2')).not.toContain('no relationship listed');
  });

  it('says it of a search that returns nodes only, and not of a search that returns an evidence hit, which is a relationship', () => {
    const exact = (value: number) => ({ quality: 'exact' as const, value, scope: 's' });
    const search = (hits: unknown[]): AskRunResult =>
      ({
        templateId: 'search',
        result: { sourceId: 'demo', exact: [nodeOf('A-1')], exactMatches: [], cap: 25, searchable: true, counts: { exact: exact(1) }, disabledTypes: [], related: { hits: [], count: exact(0), searchable: true, disabledTypes: [] }, evidence: { hits, count: exact(hits.length), searchable: true, disabledRelationshipTypes: [] }, failures: [], dropped: {}, warnings: [], elapsedMs: 1 },
      }) as never;
    const hit = { aggregate: { type: 'PAID', from: nodeOf('A-1').ref, to: nodeOf('A-2').ref }, members: [], memberCount: exact(1), rules: [] };
    expect(assembleResults([{ tool: 'byReference', result: search([]) }]).assembled.lines.get('s1')).toMatch(/ · no relationship listed$/);
    expect(assembleResults([{ tool: 'byReference', result: search([hit]) }]).assembled.lines.get('s1')).not.toContain('no relationship listed');
  });

  it('does not say it of a read that found nothing to list, or of a read of the application\'s own tools', () => {
    const { assembled } = assembleResults([{ tool: 'typology', typology: ['A shape.'] }, { tool: 'shared' }]);
    expect(assembled.lines.get('s1')).not.toContain('no relationship listed');
    expect(assembled.lines.get('s2')).not.toContain('no relationship listed');
  });

});

describe('the finding of a read citation', () => {
  it('is cut to what the contract allows, with an ellipsis and no split surrogate pair, and a short one is kept as it is', () => {
    expect(findingCitationOf('25 matches shown · exact')).toBe('25 matches shown · exact');
    const long = `connected elements by type: ${Array.from({ length: 120 }, (_, index) => `Type${index} 1,${index} (exact)`).join(' · ')}`;
    const cut = findingCitationOf(long);
    expect(cut.length).toBeLessThanOrEqual(ASSISTANT_READ_FINDING_MAX);
    expect(cut.endsWith('…')).toBe(true);
    const pair = `${'a'.repeat(ASSISTANT_READ_FINDING_MAX - 2)}😀😀`;
    expect(findingCitationOf(pair)).toBe(`${'a'.repeat(ASSISTANT_READ_FINDING_MAX - 2)}…`);
  });
});
