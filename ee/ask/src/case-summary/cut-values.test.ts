import { judgeSentences } from '@neburyx-kit/grounded-answers';
import { askRunResultSchema, type GraphNode, type SummaryReading } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { assembleResults } from '../assistant/tool-answer.js';
import { assembleText, cutMark, leftOutMark } from './assemble.js';
import { checkedTextOf, evidenceOf, withCutsSaid } from './judge.js';
import { rejudge } from './rejudge.js';

/** A value the gate cut to 1024 bytes, one it left out over that bound, a title it cut, and a whole value, on one element. */
const CUT = 'the start of a long text';
const node = (stableId: string, over: Partial<GraphNode> = {}): GraphNode => ({
  ref: { sourceId: 'demo', entityType: 'widget', stableId },
  display: { title: 'Ana Silva', type: 'widget' },
  properties: [
    { key: 'note', value: CUT, dataClass: 'text', masked: false, truncated: { limit: 1024 } },
    { key: 'blob', dataClass: 'text', masked: false, truncated: { limit: 1024 } },
    { key: 'tag', value: 'blue', dataClass: 'text', masked: false },
  ],
  qualityFlags: [],
  provenanceRefs: [],
  authorization: { canInspect: true, canExport: true },
  ...over,
});
const reading = (...nodes: GraphNode[]): SummaryReading => ({ nodes, edges: [], unresolved: 0, omitted: false, notRetrieved: { quality: 'exact', value: 0, scope: 'coverage' }, uncounted: 0 });

describe('a value the gate cut, as the answer check sees it', () => {
  it('writes a cut text with its limit, and a value left out as left out, in the line the model reads', () => {
    const { lines } = assembleText(reading(node('W-1')));
    expect(lines.get('n1')).toContain(`note: "${CUT}" (cut at 1,024 bytes)`);
    expect(lines.get('n1')).toContain('blob: (left out: longer than 1,024 bytes)');
    expect(lines.get('n1')).toContain('tag: "blue"');
    expect(lines.get('n1')).not.toContain('"blue" (cut');
  });

  it('writes a cut title with its limit and still reads its id as a name', () => {
    const text = assembleText(reading(node('W-1', { display: { title: 'Ana Si', type: 'widget', truncated: { limit: 6 } } })));
    expect(text.lines.get('n1')).toContain('title: "Ana Si" (cut at 6 bytes) | id: "W-1"');
    expect(text.sentValues?.get('n1')?.[0]).toMatchObject({ text: 'Ana Si', truncated: { limit: 6 } });
    expect(() => checkedTextOf(text)).not.toThrow();
  });

  it('keeps the label on the sent value, and holds the cut texts of the element for the check', () => {
    const text = assembleText(reading(node('W-1')));
    expect(text.sentValues?.get('n1')?.find((value) => value.key === 'note')).toMatchObject({ text: CUT, truncated: { limit: 1024 } });
    expect(text.sentValues?.get('n1')?.find((value) => value.key === 'tag')?.truncated).toBeUndefined();
    expect(text.sentValues?.get('n1')?.some((value) => value.key === 'blob')).toBe(false);
    expect(checkedTextOf(text).cuts?.get('n1')).toEqual([CUT]);
  });

  it('holds no order for a cut value', () => {
    const dated: GraphNode = node('W-1', { properties: [{ key: 'when', value: '2026-01-02', dataClass: 'date', masked: false, truncated: { limit: 4 } }] });
    expect(assembleText(reading(dated)).rankedValues?.get('n1')).toEqual([{ key: 'when', dataClass: 'date' }]);
  });

  it('labels the title in the lines of a read, and the cut title on the sent value of that read', () => {
    const result = askRunResultSchema.parse({
      templateId: 'shared-attribute',
      result: { status: 'ok', templateId: 'shared-attribute', templateVersion: '1', count: { quality: 'exact', value: 1, scope: 'test' }, matchIds: [], nodes: [node('W-1', { display: { title: 'Ana Si', type: 'widget', truncated: { limit: 6 } } })], edges: [], notices: [], warnings: [] },
    });
    const { assembled } = assembleResults([{ tool: 'shared', result }]);
    expect(assembled.lines.get('r1')).toContain('Ana Si (cut at 6 bytes)');
    expect(assembled.lines.get('r1')).toContain('note: "the start of a long text" (cut at 1,024 bytes)');
    expect(assembled.sentValues?.get('r1')?.[0]).toMatchObject({ text: 'Ana Si', truncated: { limit: 6 } });
    expect(checkedTextOf(assembled).cuts?.get('r1')).toEqual(expect.arrayContaining(['Ana Si', CUT]));
  });
});

describe('an answer that cites a cut value', () => {
  const text = checkedTextOf(assembleText(reading(node('W-1'))));
  const judged = (sentence: string) => withCutsSaid(judgeSentences([{ text: sentence, cites: ['n1'] }], text), text);

  it('is removed when it states the cut text and does not say that it is cut', () => {
    const outcome = judged(`The widget has the note "${CUT}".`);
    expect(outcome.kept).toEqual([]);
    expect(outcome.removed).toBe(1);
    expect(outcome.rejected).toEqual([{ text: `The widget has the note "${CUT}".`, reason: 'citation' }]);
  });

  it('is kept when it says that the text is cut', () => {
    const sentence = `The widget has a note that begins "${CUT}" and is cut.`;
    expect(judged(sentence).kept.map((kept) => kept.text)).toEqual([sentence]);
  });

  it('is kept when it states only a whole value of the same element', () => {
    const sentence = 'The widget has the tag "blue".';
    expect(judged(sentence).kept.map((kept) => kept.text)).toEqual([sentence]);
  });

  it('is removed by a later reading of a saved draft in the same way', () => {
    const payloadOf = (sentence: string) => ({ mask: true, inputRefs: [{ key: 'n1', kind: 'entity' as const, ref: node('W-1').ref }], sentences: [{ text: sentence, cites: ['n1'] }] });
    expect(rejudge(payloadOf(`The widget has the note "${CUT}".`) as never, reading(node('W-1'))).kept).toEqual([]);
    expect(rejudge(payloadOf(`The widget has a note that begins "${CUT}" and is cut.`) as never, reading(node('W-1'))).kept).toHaveLength(1);
  });
});

describe('the limit a marker writes', () => {
  it.each([
    [18, '(cut at 18 bytes)', '(left out: longer than 18 bytes)'],
    [1024, '(cut at 1,024 bytes)', '(left out: longer than 1,024 bytes)'],
    [16384, '(cut at 16,384 bytes)', '(left out: longer than 16,384 bytes)'],
  ])('writes %i with a thousands separator only from 1,000', (limit, cut, leftOut) => {
    expect(cutMark(limit)).toBe(cut);
    expect(leftOutMark(limit)).toBe(leftOut);
  });

  it('writes no marker on a value that was not cut', () => {
    const { lines } = assembleText(reading(node('W-1', { properties: [{ key: 'tag', value: 'blue', dataClass: 'text', masked: false }] })));
    expect(lines.get('n1')).not.toContain('(cut at');
    expect(lines.get('n1')).not.toContain('(left out');
  });
});

describe('the judge reads a title with its marker', () => {
  const titled = (limit: number) => assembleText(reading(node('W-1', { display: { title: 'Ana Si', type: 'widget', truncated: { limit } } })));
  const namesOf = (text: ReturnType<typeof assembleText>) => evidenceOf(text).elements.find((element) => element.key === 'n1')?.names;

  it.each([18, 1024, 16384])('keeps the quoted title and the id after a marker of %i bytes', (limit) => {
    const text = titled(limit);
    expect(text.lines.get('n1')).toContain(`title: "Ana Si" ${cutMark(limit)} | id: "W-1"`);
    expect(namesOf(text)).toEqual(['Ana Si', 'W-1']);
  });

  it('rejects a marker whose grouping is malformed: the title stays, the id after it is not read', () => {
    const text = titled(1024);
    const lines = new Map(text.lines);
    lines.set('n1', (text.lines.get('n1') ?? '').replace('(cut at 1,024 bytes)', '(cut at 1,02,4 bytes)'));
    expect(namesOf({ ...text, lines })).toEqual(['Ana Si']);
  });

  it('removes a sentence that states the whole cut prefix on a line with a formatted marker, and keeps it when it says it is cut', () => {
    const text = checkedTextOf(titled(1024));
    const judged = (sentence: string) => withCutsSaid(judgeSentences([{ text: sentence, cites: ['n1'] }], text), text);
    expect(judged('The record is named Ana Si.').rejected).toEqual([{ text: 'The record is named Ana Si.', reason: 'citation' }]);
    expect(judged('The record name begins Ana Si and is cut.').kept).toHaveLength(1);
  });
});
