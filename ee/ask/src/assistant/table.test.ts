import { z } from 'zod';
import { pluralOf } from '@neburyx/contracts';
import { createCheckRunner, removalNoteOf } from '@neburyx-kit/grounded-answers';
import { afterAll, describe, expect, it } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { answerTurn, type AnswerTurnOptions } from '../testing/answer-turn.js';
import { V, nodeOf, okResult } from '../testing/assistant-rig.js';
import { removedLine } from '../testing/removal-words.js';
import { judgeCheck } from '../case-summary/judge.js';
import { exactSetCount, judgeTableRows, labelWordsOf, labelsHold, parseTable, rowSentenceOf } from './table.js';

afterAll(removeAskFolders);

const VIEW_TEXT = [
  'Entities:',
  'n1 | "figure" | title: "Figure T-1" | id: "T-1" | codeUsd: 4200; status: "open"',
  'n2 | "lane" | title: "Lane C-1" | id: "C-1" | riskRating: "low"',
  'Relationships:',
  'e1 | "SENT" | n2 -> n1 | stored',
].join('\n');
const RESULT_TEXT = 'r1: tier: Tier A-1 | openedOn: "2020-01-02"\ns1: read of byAccount: 1 shown · exact';

describe('the reading of a table reply', () => {
  const ok = { columns: ['Element', 'Type'], rows: [{ cells: ['Account A-1', 'widget'], cites: ['n1'] }] };

  it('reads the exact shape, with every row held and the cells of a row in the order of the columns', () => {
    expect(parseTable(ok)).toEqual({ ...ok, uncited: 0 });
  });

  it.each([
    ['another member', { ...ok, title: 'x' }],
    ['no column', { ...ok, columns: [] }],
    ['seven columns', { columns: ['a', 'b', 'c', 'd', 'e', 'f', 'g'], rows: [{ cells: ['1', '2', '3', '4', '5', '6', '7'], cites: ['n1'] }] }],
    ['a blank label', { ...ok, columns: ['Element', ' '] }],
    ['a label over 40', { ...ok, columns: ['L'.repeat(41), 'Type'] }],
    ['a cell over 80', { ...ok, rows: [{ cells: ['C'.repeat(81), 'x'], cites: ['n1'] }] }],
    ['a control character', { ...ok, rows: [{ cells: ['a\u0007b', 'x'], cites: ['n1'] }] }],
    ['a short row', { ...ok, rows: [{ cells: ['x'], cites: ['n1'] }] }],
    ['a row with another member', { ...ok, rows: [{ cells: ['a', 'b'], cites: ['n1'], extra: 1 }] }],
    ['an empty cite', { ...ok, rows: [{ cells: ['a', 'b'], cites: [''] }] }],
    ['no row', { ...ok, rows: [] }],
    ['101 rows', { ...ok, rows: Array.from({ length: 101 }, () => ({ cells: ['a', 'b'], cites: ['n1'] })) }],
  ])('refuses %s', (_name, value) => {
    expect(parseTable(value)).toBeUndefined();
  });

  it('counts the bounds in UTF-16 units as the contract does, so that a cell that passes also passes the response schema', () => {
    const cell = (count: number) => ({ ...ok, rows: [{ cells: ['😀'.repeat(count), 'x'], cites: ['n1'] }] });
    expect(parseTable(cell(40))).toBeDefined();
    expect(parseTable(cell(41))).toBeUndefined();
    expect(parseTable({ ...ok, columns: ['😀'.repeat(20), 'Type'] })).toBeDefined();
    expect(parseTable({ ...ok, columns: ['😀'.repeat(21), 'Type'] })).toBeUndefined();
  });

  it('drops a row that cites nothing and counts it, and keeps every other row', () => {
    const draft = parseTable({ columns: ['Element', 'Type'], rows: [{ cells: ['a', 'b'], cites: ['n1'] }, { cells: ['c', 'd'], cites: [] }, { cells: ['e', 'f'], cites: ['n2'] }] });
    expect(draft?.rows.map((row) => row.cells[0])).toEqual(['a', 'e']);
    expect(draft?.uncited).toBe(1);
  });

  it('reads a row as one sentence of its cells, without the labels', () => {
    expect(rowSentenceOf({ cells: ['Account A-1', '', 'open'], cites: ['n1'] })).toEqual({ text: 'Account A-1; open', cites: ['n1'] });
  });

  it('writes the plural of a label by a fixed rule', () => {
    expect(['Widget', 'Company', 'Gadget', 'Box', 'Match', 'Wish', 'Day'].map(pluralOf)).toEqual(['Widgets', 'Companies', 'Gadgets', 'Boxes', 'Matches', 'Wishes', 'Days']);
  });
});

describe('the judging of column labels', () => {
  it('takes the words of the property keys and of the types of the text sent', () => {
    const words = labelWordsOf(VIEW_TEXT);
    for (const word of ['figure', 'lane', 'code', 'usd', 'status', 'risk', 'rating', 'title', 'id']) expect(words.has(word), word).toBe(true);
    for (const word of ['retail', 'low', 'open']) expect(words.has(word), word).toBe(false);
    expect([...labelWordsOf(RESULT_TEXT)]).toEqual(expect.arrayContaining(['tier', 'opened', 'on']));
  });

  it('keeps labels of plain words that the text or the fixed list backs, in singular or plural', () => {
    expect(labelsHold(['Element', 'Type', 'Date', 'Direction', 'Cite'], VIEW_TEXT)).toBe(true);
    expect(labelsHold(['Figure', 'Code', 'Risk rating', 'Lanes'], VIEW_TEXT)).toBe(true);
  });

  it('fails a label with a word nothing backs, a number, a verdict word, a symbol or a key that was not sent', () => {
    for (const label of ['Suspicion level', 'Fraud flag', 'Score 7', 'Code (USD)', 'Total', 'Rank', 'Sum', 'Email', '12', 'codeEur']) expect(labelsHold(['Element', label], VIEW_TEXT), label).toBe(false);
  });
});

describe('the rows of a table judged against the count of the cited elements', () => {
  const line = (key: string, title: string): string => `${key} | "figure" | title: "${title}" | id: "${key}x"`;
  const text = {
    text: [line('n1', 'Figure A'), line('n2', 'Figure B')].join('\n'),
    keys: new Map([['n1', true], ['n2', true]]),
    lines: new Map([['n1', line('n1', 'Figure A')], ['n2', line('n2', 'Figure B')]]),
    inexactCounts: [],
    unknownCountKeys: new Set<string>(),
    elementTypes: new Map([['n1', 'entity figure'], ['n2', 'entity figure']]),
  };
  const judge = (row: { text: string; cites: string[] }) => judgeTableRows({ rows: [row], columns: undefined, checks: createCheckRunner({ thresholdMs: 60000 }), judge: judgeCheck, text, timeoutMs: 5000, signal: new AbortController().signal, drop: () => false });

  it('removes a row that names a hidden type and does not repeat it, and keeps nothing of a table whose column label names one', async () => {
    const rows = [{ text: 'Figure A', cites: ['n1'] }, { text: 'Figure B', cites: ['n2'] }];
    const judged = (columns: readonly string[] | undefined, withheld: readonly string[] | undefined) => judgeTableRows({ rows, columns, checks: createCheckRunner({ thresholdMs: 60000 }), judge: judgeCheck, text: { ...text, withheld }, timeoutMs: 5000, signal: new AbortController().signal, drop: () => false });
    expect(await judged(['Figure'], undefined)).toMatchObject({ removed: 0, positions: [0, 1] });
    const withoutB = await judged(['Figure'], ['B']);
    expect('rejected' in withoutB ? withoutB.rejected : withoutB).toEqual([]);
    expect(await judged(['Figure'], ['B'])).toMatchObject({ kept: [{ text: 'Figure A' }], removed: 1, rejected: [], positions: [0] });
    expect(await judged(['Figure'], ['figures'])).toMatchObject({ kept: [], removed: 2, rejected: [] });
    expect(await judged(['Title'], undefined)).toMatchObject({ removed: 0 });
    const withoutTitle = await judged(['Title'], ['title']);
    expect('kept' in withoutTitle ? withoutTitle.kept : withoutTitle).toEqual([]);
  });

  it('removes a row whose cell holds a number no cited line holds, though it equals the number of cited elements', async () => {
    const judged = await judge({ text: '2 figures', cites: ['n1', 'n2'] });
    expect(judged).toMatchObject({ kept: [], removed: 1 });
  });

  it('keeps a row whose cells hold the cited line values', async () => {
    const judged = await judge({ text: 'Figure A', cites: ['n1'] });
    expect(judged).toMatchObject({ removed: 0, positions: [0] });
  });

  it('removes a row that writes a key in a cell, with the reason key', async () => {
    const judged = await judge({ text: 'Figure A (n1)', cites: ['n1'] });
    expect(judged).toMatchObject({ kept: [], removed: 1, rejected: [{ text: 'Figure A (n1)', reason: 'key' }] });
  });
});

describe('a table checked in a turn of the Assistant', () => {
  const nodes = [nodeOf('A-1'), nodeOf('A-2')];
  const title = (id: string): string => `${V.title} ${id}`;
  const supported = { cells: [title('A-1')], cites: ['n1'] };
  const table = (columns: string[], ...rows: { cells: string[]; cites: string[] }[]) => [{ kind: 'table', columns, rows }];
  const TABLE_ROUTE = '{"route":"view","form":"table"}';
  const turn = (answers: readonly (readonly unknown[])[], over: Omit<AnswerTurnOptions, 'answers' | 'route'> = {}) => answerTurn({ ...over, answers, route: TABLE_ROUTE, rig: { viewNodes: nodes, ...over.rig } });
  const shownRows = (given: unknown): (string | undefined)[] => {
    const parsed = z.object({ blocks: z.array(z.object({ table: z.object({ rows: z.array(z.object({ cells: z.array(z.string()) })) }) })) }).parse(given);
    return parsed.blocks[0]?.table.rows.map((row) => row.cells[0]) ?? [];
  };

  it('removes the row whose cell holds a number its line does not hold, keeps the supported row, and tells the model why', async () => {
    const unsupported = { cells: [`${title('A-2')} 7311`], cites: ['n2'] };
    const { given, checked } = await turn([table(['Element'], supported, unsupported)]);
    expect(shownRows(given)).toEqual([title('A-1')]);
    expect(given).toMatchObject({ blocks: [{ table: { droppedRows: 1 } }] });
    expect(checked[0]).toContain(removedLine(`${title('A-2')} 7311`, 'cell'));
    expect(checked[0]).not.toContain(removedLine(title('A-1'), 'cell'));
  });

  it('keeps both rows when no cell holds a number its line does not hold', async () => {
    const { given, checked } = await turn([table(['Element'], supported, { cells: [`${title('A-2')}`], cites: ['n2'] })]);
    expect(shownRows(given)).toEqual([title('A-1'), title('A-2')]);
    expect(checked.join('\n')).not.toContain('Removed:');
  });

  const meaning: Pick<AnswerTurnOptions, 'request'> = { request: { typeDescriptions: () => ({ entityTypes: [{ type: V.anchor, label: V.title, displayName: V.title, description: 'A synthetic unit that holds parts.' }], relationshipTypes: [] }) } };
  const noted: Pick<AnswerTurnOptions, 'request'> = {
    request: {
      aiNotes: {
        read: () => {
          const ref = nodes[0]?.ref;
          if (ref === undefined) throw new Error('the fixture holds no element');
          const cites = [{ key: 'n1', kind: 'entity' as const, ref }];
          return Promise.resolve({ entries: [{ tokenId: 'tok-1', generatedBy: 'person-1', modelRef: 'configured-model', promptId: 'case-summary', promptVersion: '1', generatedAt: '2026-11-15T10:00:00.000Z', wordListVersion: 2, label: 'AI-drafted', sentences: [{ text: `‹${V.anchor}#1› is listed.`, placeholders: [{ name: `‹${V.anchor}#1›`, descriptor: { kind: 'entity' as const, ref } }], cites }], inputRefs: cites }], version: 1, save: { state: 'unsaved' as const, savedAt: null } });
        },
        append: () => Promise.reject(new Error('not used')),
        canWrite: () => Promise.resolve(),
      },
    },
  };
  const rests = [
    ['a line of a read', 's1', { steps: [{ name: 'view', args: {} }, { name: 'byId', args: { id: 'A-1' } }], rig: { run: () => ({ status: 'ok' as const, result: okResult() }) } }],
    ['a meaning of a type', 'm1', meaning],
    ['a sentence of the notes', 'a1', { steps: [{ name: 'view', args: {} }, { name: 'ai-notes', args: {} }], ...noted }],
  ] as const;

  it.each(rests)('removes the row that rests on %s, which is no element, keeps the row that rests on an element, and tells the model why', async (_what, key, over) => {
    const resting = { cells: [title('A-2')], cites: [key] };
    const { given, checked } = await turn([table(['Element'], supported, resting)], over);
    expect(shownRows(given)).toEqual([title('A-1')]);
    expect(given).toMatchObject({ blocks: [{ table: { droppedRows: 1 } }] });
    expect((given as { citations: { key: string }[] }).citations.map((citation) => citation.key)).not.toContain(key);
    expect(checked[0]).toContain(removedLine(title('A-2'), 'row'));
    expect(checked[0]).not.toContain(removedLine(title('A-1'), 'row'));
  });

  it('keeps a row that rests on an element beside the line of a read it cites', async () => {
    const { given, checked } = await turn([table(['Element'], { cells: [title('A-1')], cites: ['n1'] })], rests[0][2]);
    expect(shownRows(given)).toEqual([title('A-1')]);
    expect(checked.join('\n')).not.toContain('Removed:');
  });

  it('removes every row of a table whose column label no word of the text sent backs, names the label, and shows the table once the label is corrected', async () => {
    const rows = [{ cells: [title('A-1'), ''], cites: ['n1'] }, { cells: [title('A-2'), ''], cites: ['n2'] }];
    const { given, checked } = await turn([table(['Element', 'Connected'], ...rows), table(['Element', 'Type'], ...rows)]);
    expect(checked[0]).toContain('A column label was refused: "Connected".');
    for (const row of rows) expect(checked[0]).toContain(removedLine(row.cells[0] ?? '', 'label'));
    expect(given).toMatchObject({ status: 'answered', blocks: [{ table: { columns: ['Element', 'Type'] } }] });
    expect(shownRows(given)).toEqual([title('A-1'), title('A-2')]);
  });
});

describe('the count of the set the rows of a table come from', () => {
  const rows = (...firsts: (string | undefined)[]) => firsts.map((first) => ({ cites: first === undefined ? [] : [first, 'n99'] }));
  it('is the size of the set when every row stands on its own element of it', () => {
    expect(exactSetCount(rows('n1', 'n2'), ['n1', 'n2', 'n3'])).toBe(3);
    expect(exactSetCount(rows('n1', 'n2'), ['n1', 'n2'])).toBe(2);
  });

  it('is nothing when two rows stand on one element, a row cites nothing, a row stands outside the set, or the set holds fewer elements than there are rows', () => {
    expect(exactSetCount(rows('n1', 'n1'), ['n1', 'n2'])).toBeUndefined();
    expect(exactSetCount(rows('n1', undefined), ['n1', 'n2'])).toBeUndefined();
    expect(exactSetCount(rows('n1', 'n9'), ['n1', 'n2'])).toBeUndefined();
    expect(exactSetCount(rows('n1', 'n2', 'n3'), ['n1'])).toBeUndefined();
    expect(exactSetCount([], ['n1'])).toBe(1);
  });
});

