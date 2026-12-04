import { judgeSentences, type CheckedText } from '@neburyx-kit/grounded-answers';
import { askRunResultSchema, type AskRunResult, type Count, type GraphEdge, type GraphNode, type SummaryReading } from '@neburyx/contracts';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { answerTurn } from '../testing/answer-turn.js';
import { V, VIEW_BODY, expandResult, nodeOf } from '../testing/assistant-rig.js';
import { removedLine } from '../testing/removal-words.js';
import { assembleResults } from '../assistant/tool-answer.js';
import { assembleText, type AssembledText } from './assemble.js';
import { CheckedTextRefused, checkedTextOf } from './judge.js';

afterAll(removeAskFolders);

type Property = GraphNode['properties'][number];
const ref = (stableId: string) => ({ sourceId: 'demo', entityType: 'widget', stableId });
const node = (stableId: string, title: string, properties: Property[]): GraphNode => ({ ref: ref(stableId), display: { title, type: 'widget' }, properties, qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } });
const reading = (nodes: GraphNode[], edges: GraphEdge[] = []): SummaryReading => ({ nodes, edges, unresolved: 0, omitted: false, notRetrieved: { value: 0, quality: 'exact', scope: 'coverage' }, uncounted: 0 });
const prop = (key: string, value: unknown, dataClass: Property['dataClass'], masked = false): Property => ({ key, value, dataClass, masked });
const edgeOf = (form: 'aggregate' | 'derived' | 'stored', from: GraphNode, to: GraphNode, count?: Count, properties: Property[] = []): GraphEdge => ({
  ref: form === 'aggregate' ? { sourceId: 'demo', aggregate: { type: 'USES', from: from.ref, to: to.ref } } : form === 'derived' ? { sourceId: 'demo', derived: { ruleId: 'shared-address', from: from.ref, to: to.ref } } : { sourceId: 'demo', type: 'USES', from: 'widget', to: 'widget', stableId: 'E-1' },
  ...(count === undefined ? {} : { memberCount: count }),
  from: from.ref,
  to: to.ref,
  type: 'USES',
  direction: 'from-to',
  semantics: 'stored',
  properties,
  evidenceRefs: [],
  qualityFlags: [],
});

/** What the product's own builder gave for the same text before the library built it, kept here as the reference the adapter is compared with: the fields are the ones the checks read, built straight from the assembled text. */
function referenceOf(assembled: AssembledText, instructions?: string): CheckedText {
  const wordsOf = (text: string): string[] => [...new Set(text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [])];
  const written = /\| title: ("(?:[^"\\]|\\.)*")(?: \| id: ("(?:[^"\\]|\\.)*"))?/u;
  const names = (key: string): string[] => {
    const held = assembled.keys.get(key);
    const match = written.exec(assembled.lines.get(key) ?? '');
    const quoted: unknown = match?.[1] === undefined ? undefined : JSON.parse(match[1]);
    const title = held?.title ?? (typeof quoted === 'string' ? quoted : undefined);
    const id = held?.kind === 'entity' && match?.[2] === JSON.stringify(held.ref.stableId) ? [held.ref.stableId] : [];
    return [...new Set([...(title === undefined ? [] : [title]), ...id])];
  };
  return {
    text: assembled.text,
    keys: new Map([...assembled.keys.keys()].map((key) => [key, true] as const)),
    elementTypes: new Map([...assembled.keys].map(([key, held]) => [key, held.kind === 'entity' ? `entity ${held.ref.entityType}` : `relationship ${'aggregate' in held.ref ? held.ref.aggregate.type : 'derived' in held.ref ? held.ref.derived.ruleId : held.ref.type}`] as const)),
    ...(instructions === undefined ? {} : { knownWords: wordsOf(instructions) }),
    elementNames: new Map([...assembled.keys.keys()].map((key) => [key, names(key)] as const)),
    elementEnds: new Map([...assembled.keys].map(([key, held]) => [key, held.kind === 'entity' ? [[held.ref.entityType, held.ref.stableId] as const] : (assembled.relationshipEnds?.get(key) ?? [])] as const)),
    ...(assembled.rankedValues === undefined ? {} : { rankedValues: assembled.rankedValues }),
    ...(assembled.propertyKeys === undefined ? {} : { propertyKeys: assembled.propertyKeys }),
    ...(assembled.sentValues === undefined ? {} : { elementValues: assembled.sentValues }),
    lines: assembled.lines,
    inexactCounts: (assembled.counts ?? []).flatMap((count) => (count.phrase === undefined || count.label.quality === 'unknown' ? [] : [{ phrase: count.phrase, value: String(count.label.value) }])),
    unknownCountKeys: new Set((assembled.counts ?? []).filter((count) => count.label.quality === 'unknown').map((count) => count.key)),
  };
}

const ana = node('W-1', 'Ana Silva', [prop('amountDue', 900, 'number'), prop('opened', '2026-01-05', 'date'), prop('tier', 'gold', 'text'), prop('note', 'SECRET-NOTE', 'text', true), prop('owed', undefined, 'number')]);
const bo = node('W-2', 'Bo Chen', [prop('amountDue', 'abc', 'number'), prop('opened', '2026-02-31', 'date'), prop('tier', 'gold', 'text'), prop('active', true, 'boolean')]);
const cy = node('W-3', 'Cy Park', [prop('amountDue', Number.NaN, 'number'), prop('opened', '2026-03-09', 'date'), prop('tier', 'silver', 'text')]);
const edges = [edgeOf('aggregate', ana, bo, { quality: 'lowerBound', value: 400, scope: 'coverage' }, [prop('weight', 48, 'number')]), edgeOf('derived', bo, cy, { quality: 'unknown', scope: 'coverage' }), edgeOf('stored', ana, cy, { quality: 'estimated', value: 12, scope: 'coverage' })];
const whole = assembleText(reading([ana, bo, cy], edges));
const INSTRUCTIONS = 'Write short sentences. Cite every element you name. Never judge a person.';

describe('the check input built by the library from the assembled text', () => {
  it('holds what the product held for the same text, field by field, with the instructions as known words', () => {
    const built = checkedTextOf(whole, INSTRUCTIONS);
    const reference = referenceOf(whole, INSTRUCTIONS);
    for (const field of ['text', 'keys', 'lines', 'elementTypes', 'knownWords', 'elementNames', 'elementEnds', 'rankedValues', 'propertyKeys', 'inexactCounts', 'unknownCountKeys'] as const) {
      expect(built[field], field).toEqual(reference[field]);
    }
    expect([...(built.elementValues ?? [])]).toEqual([...(reference.elementValues ?? [])]);
    expect(built.knownWords).toContain('judge');
  });

  it('carries a masked value as its mask, a property that is not shown or invalid or of a class with no order by its key and class with no order, and an unmasked valid value as its key', () => {
    const built = checkedTextOf(whole);
    expect(built.elementValues?.get('n1')).toContainEqual({ key: 'note', text: 'SECRET-NOTE', masked: true });
    const ranked = (key: string) => built.rankedValues?.get(key) ?? [];
    expect(ranked('n1')).toContainEqual({ key: 'amountDue', dataClass: 'number', value: '900' });
    expect(ranked('n1')).toContainEqual({ key: 'note', dataClass: 'text' });
    expect(ranked('n1')).toContainEqual({ key: 'owed', dataClass: 'number' });
    expect(ranked('n2')).toContainEqual({ key: 'amountDue', dataClass: 'number' });
    expect(ranked('n2')).toContainEqual({ key: 'opened', dataClass: 'date' });
    expect(ranked('n2')).toContainEqual({ key: 'active', dataClass: 'boolean' });
    expect(ranked('n3')).toContainEqual({ key: 'amountDue', dataClass: 'number' });
    expect(JSON.stringify([...(built.rankedValues ?? [])])).not.toContain('SECRET');
    expect(built.propertyKeys?.get('n2')).toContain('amountDue');
  });

  it('gives the verdicts the product gave, for a ranking, a statement of sameness and a possessive that cite an invalid number and an invalid date', () => {
    const built = checkedTextOf(whole, INSTRUCTIONS);
    const reference = referenceOf(whole, INSTRUCTIONS);
    const sentences = [
      { text: 'Ana Silva has the highest amountDue of the three.', cites: ['n1', 'n2', 'n3'] },
      { text: 'Bo Chen has the lowest amountDue of the three.', cites: ['n1', 'n2', 'n3'] },
      { text: 'Bo Chen and Cy Park have the same amountDue.', cites: ['n2', 'n3'] },
      { text: 'Ana Silva and Bo Chen have the same tier.', cites: ['n1', 'n2'] },
      { text: 'Ana Silva and Cy Park have the same tier.', cites: ['n1', 'n3'] },
      { text: 'Bo Chen was opened before Cy Park.', cites: ['n2', 'n3'] },
      { text: 'Ana Silva was opened before Cy Park.', cites: ['n1', 'n3'] },
      { text: "Bo Chen's amountDue is abc.", cites: ['n2'] },
      { text: "Ana Silva's amountDue is 900.", cites: ['n1'] },
      { text: 'Ana Silva is listed.', cites: ['n1'] },
      { text: 'Ana Silva is listed.', cites: [] },
      { text: 'Ana Silva is listed.', cites: ['zz9'] },
    ];
    const now = judgeSentences(sentences, built);
    expect(now).toEqual(judgeSentences(sentences, reference));
    // the verdicts and reasons the product's own check gave for these sentences before the move, taken from that check
    expect(now.kept.map((sentence) => `${sentence.text}|${sentence.cites.join(',')}`)).toEqual([
      'Ana Silva and Bo Chen have the same tier.|n1,n2',
      'Bo Chen was opened before Cy Park.|n2,n3',
      'Ana Silva was opened before Cy Park.|n1,n3',
      "Bo Chen's amountDue is abc.|n2",
      "Ana Silva's amountDue is 900.|n1",
      'Ana Silva is listed.|n1',
    ]);
    expect(now.rejected).toEqual([
      { text: 'Ana Silva has the highest amountDue of the three.', reason: 'comparison' },
      { text: 'Bo Chen has the lowest amountDue of the three.', reason: 'comparison' },
      { text: 'Bo Chen and Cy Park have the same amountDue.', reason: 'comparison' },
      { text: 'Ana Silva and Cy Park have the same tier.', reason: 'comparison' },
      { text: 'Ana Silva is listed.', reason: 'citation' },
      { text: 'Ana Silva is listed.', reason: 'citation' },
    ]);
  });

  it('gives the verdicts the product gave for a ranking, a sameness and a possessive over a valid and an invalid date', () => {
    const built = checkedTextOf(whole, INSTRUCTIONS);
    const sentences = [
      { text: 'Ana Silva has the earliest opened of the three.', cites: ['n1', 'n2', 'n3'] },
      { text: 'Cy Park has the latest opened of the three.', cites: ['n1', 'n2', 'n3'] },
      { text: 'Bo Chen and Cy Park have the same opened.', cites: ['n2', 'n3'] },
      { text: 'Ana Silva and Cy Park have the same opened.', cites: ['n1', 'n3'] },
      { text: "Bo Chen's opened is 2026-02-31.", cites: ['n2'] },
      { text: "Ana Silva's opened is 2026-01-05.", cites: ['n1'] },
    ];
    const judged = judgeSentences(sentences, built);
    expect(judged.kept.map((sentence) => sentence.text)).toEqual(["Bo Chen's opened is 2026-02-31.", "Ana Silva's opened is 2026-01-05."]);
    expect(judged.rejected).toEqual(sentences.slice(0, 4).map((sentence) => ({ text: sentence.text, reason: 'comparison' })));
  });

  it('carries a sent value that cannot be ordered as it was sent, which the library keeps by its key and class', () => {
    const only = assembleText(reading([node('W-4', 'Dee Wu', [prop('amountDue', '1,5', 'number'), prop('opened', '2026-02-30', 'date')]), node('W-5', 'Eli Ng', [prop('amountDue', 3, 'number')])]));
    const built = checkedTextOf(only);
    expect(built.rankedValues?.get('n1')).toEqual([{ key: 'amountDue', dataClass: 'number' }, { key: 'opened', dataClass: 'date' }]);
    expect(built.elementValues?.get('n1')).toContainEqual({ key: 'amountDue', text: '1,5', masked: false });
    expect(judgeSentences([{ text: 'Dee Wu has the highest amountDue of the two.', cites: ['n1', 'n2'] }], built).kept).toEqual([]);
  });
});

describe('a masked value in the check input', () => {
  it('is the mask: a ranking over it is removed, and the input holds the mask where the value would be', () => {
    const masked = assembleText(reading([node('W-7', 'Gus Ho', [prop('amountDue', '***', 'number', true)]), node('W-8', 'Hal Ito', [prop('amountDue', 5, 'number')])]));
    const built = checkedTextOf(masked);
    const judged = judgeSentences([{ text: 'Hal Ito has the lowest amountDue of the two.', cites: ['n1', 'n2'] }], built);
    expect(judged.kept).toEqual([]);
    expect(judged.rejected).toEqual([{ text: 'Hal Ito has the lowest amountDue of the two.', reason: 'comparison' }]);
    expect(built.elementValues?.get('n1')).toEqual([{ key: '(title)', text: 'Gus Ho', masked: false }, { key: 'amountDue', text: '***', masked: true }]);
  });
});

describe('a mapped property that is named like the title key', () => {
  const people = (masked: boolean) => assembleText(reading([['W-9', 'Ana Silva', 19], ['W-10', 'Bo Chen', 4], ['W-11', 'Cy Park', 7]].map(([id, title, value]) => node(String(id), String(title), [prop('(title)', masked ? '***' : value, 'number', masked)]))));

  it('is a property, not the title: a ranking over it holds as it did with the product builder', () => {
    const assembled = people(false);
    const built = checkedTextOf(assembled);
    const reference = referenceOf(assembled);
    expect(built.elementValues?.get('n1')).toEqual(reference.elementValues?.get('n1'));
    const sentences = [{ text: 'Ana Silva has the highest title, 19.', cites: ['n1', 'n2', 'n3'] }, { text: 'Bo Chen has the highest title, 4.', cites: ['n1', 'n2', 'n3'] }];
    expect(judgeSentences(sentences, built)).toEqual(judgeSentences(sentences, reference));
    expect(judgeSentences(sentences, built).kept.map((sentence) => sentence.text)).toEqual([sentences[0]?.text]);
  });

  it('stays masked: a claim of sameness over masks is not accepted and no value is in the input', () => {
    const assembled = people(true);
    const built = checkedTextOf(assembled);
    expect(built.elementValues?.get('n1')).toEqual(assembled.sentValues?.get('n1'));
    expect(JSON.stringify([...(built.elementValues ?? [])])).not.toMatch(/"text":"(19|4|7)"/u);
    const sentences = [{ text: 'Ana Silva and Bo Chen have the same title.', cites: ['n1', 'n2'] }];
    expect(judgeSentences(sentences, built)).toEqual(judgeSentences(sentences, referenceOf(assembled)));
    expect(judgeSentences(sentences, built).kept).toEqual([]);
  });
});

const thrownBy = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
};

describe('where the title comes from', () => {
  it('is the display title the assembly marked, even when empty, beside a mapped property of the same key', () => {
    const assembled = assembleText(reading([node('W-12', '', [prop('(title)', 'x', 'text')])]));
    const built = checkedTextOf(assembled);
    expect(built.elementValues?.get('n1')).toEqual(assembled.sentValues?.get('n1'));
  });

  it('is the display title of an element a read listed, and a mapped property named (title) with the same value stays a property', () => {
    const listed = node('W-13', 'Ana Silva', [prop('(title)', 'Ana Silva', 'text')]);
    const { assembled } = assembleResults([{ tool: 'entity', result: askRunResultSchema.parse({ templateId: 'entity', result: listed }) }]);
    expect(assembled.titledKeys?.has('r1')).toBe(true);
    const built = checkedTextOf(assembled);
    expect(built.propertyKeys?.get('r1')).toContain('(title)');
    expect(built.rankedValues?.get('r1')?.map((property) => property.key)).toContain('(title)');
    expect(built.elementValues?.get('r1')).toEqual(assembled.sentValues?.get('r1'));
  });

  it('is no title of a relationship a read listed whose mapped property named (title) has the generated title as its value', () => {
    const base = expandResult();
    if (base.templateId !== 'expand') throw new Error('an expansion');
    const withProperty = (value: string): AskRunResult => ({ ...base, result: { ...base.result, edges: base.result.edges.map((edge) => ({ ...edge, properties: [{ key: '(title)', value, dataClass: 'text' as const, masked: false }] })) } });
    const results = (value: string) => [{ tool: 'expand', result: withProperty(value) }];
    const probe = assembleResults(results('x')).assembled;
    const relationship = [...probe.keys].find(([, held]) => held.kind === 'relationship');
    if (relationship === undefined || relationship[1].title === undefined) throw new Error('a listed relationship');
    const { assembled } = assembleResults(results(relationship[1].title));
    const built = checkedTextOf(assembled);
    expect(assembled.titledKeys?.has(relationship[0])).toBe(false);
    expect(built.propertyKeys?.get(relationship[0])).toContain('(title)');
    expect(built.elementValues?.get(relationship[0])).toEqual([{ key: '(title)', text: relationship[1].title, masked: false }]);
  });
});

describe('evidence the library refuses', () => {
  it('refuses two values for one key of an element, with the problem, the key and the place and no value', () => {
    const twice = assembleText(reading([node('W-6', 'Fay Li', [prop('tier', 'gold-SENTINEL', 'text'), prop('tier', 'silver', 'text')])]));
    const thrown = thrownBy(() => checkedTextOf(twice));
    if (!(thrown instanceof CheckedTextRefused)) throw new Error('the evidence was not refused');
    expect(thrown.failure).toEqual({ kind: 'adapter', problem: 'duplicate-property', key: 'n1', path: 'elements.0.values.1' });
    expect(thrown.message).not.toContain('SENTINEL');
  });

  it('refuses what the contracts refuse, with their codes and paths', async () => {
    vi.resetModules();
    vi.doMock('@neburyx-kit/grounded-answers', async (original) => ({ ...(await original<typeof import('@neburyx-kit/grounded-answers')>()), checkedTextOf: () => ({ ok: false, failure: { kind: 'contract', issues: [{ code: 'unlisted-element', path: 'reads.0.record.listed.0' }] } }) }));
    const { checkedTextOf: refused, CheckedTextRefused: Refused } = await import('./judge.js');
    expect(() => refused(whole)).toThrow(Refused);
    expect(() => refused(whole)).toThrow('unlisted-element (reads.0.record.listed.0)');
    vi.doUnmock('@neburyx-kit/grounded-answers');
    vi.resetModules();
  });
});

describe('a masked value in a turn of the Assistant', () => {
  const REAL = { amount: 7421, other: 5319, tier: 'Quill-7731' };
  const MASK = '***';
  const nodesFor = (mask: boolean) => [
    { ...nodeOf('A-1'), properties: [prop('amountDue', mask ? MASK : REAL.amount, 'number', mask), prop('tier', mask ? MASK : REAL.tier, 'text', mask)] },
    { ...nodeOf('A-2'), properties: [prop('amountDue', mask ? MASK : REAL.other, 'number', mask), prop('tier', mask ? MASK : REAL.tier, 'text', mask)] },
  ];
  const title = (id: string): string => `${V.title} ${id}`;
  const claim = (text: string) => [{ kind: 'sentences', sentences: [{ text, cites: ['n1', 'n2'] }] }];
  const listed = [{ kind: 'sentences', sentences: [{ text: `${title('A-1')} is in view.`, cites: ['n1'] }] }];
  const turn = (mask: boolean, answers: readonly (readonly unknown[])[]) => answerTurn({ answers, rig: { readNodes: (_refs, masked) => nodesFor(masked) }, body: { ...VIEW_BODY, mask } });
  const REAL_VALUES = [String(REAL.amount), String(REAL.other), REAL.tier];

  it.each([
    ['a ranking', `${title('A-1')} has the largest amountDue.`],
    ['a statement of sameness', `${title('A-1')} and ${title('A-2')} have the same tier.`],
  ])('removes %s over masked values, and no pre-mask value is in the evidence sent, the feedback or the answer', async (_what, text) => {
    const { given, checked, model } = await turn(true, [claim(text), listed]);
    expect(checked[0]).toContain(removedLine(text, 'comparison'));
    expect(given).toMatchObject({ status: 'answered', blocks: [{ kind: 'sentences', sentences: [{ text: `${title('A-1')} is in view.` }] }] });
    const everything = JSON.stringify([model.calls.map((call) => call.messages.map((message) => message.content)), checked, given]);
    expect(everything).toContain(MASK);
    for (const value of REAL_VALUES) expect(everything).not.toContain(value);
  });

  it.each([
    ['a ranking', `${title('A-1')} has the largest amountDue.`],
    ['a statement of sameness', `${title('A-1')} and ${title('A-2')} have the same tier.`],
  ])('keeps %s over the same values when they are not masked, so that the masking alone removes it', async (_what, text) => {
    const { given, checked, model } = await turn(false, [claim(text)]);
    expect(given).toMatchObject({ status: 'answered', blocks: [{ kind: 'sentences', sentences: [{ text }] }] });
    expect(checked).toEqual([]);
    expect(JSON.stringify(model.calls.map((call) => call.messages.map((message) => message.content)))).toContain(String(REAL.amount));
  });
});
