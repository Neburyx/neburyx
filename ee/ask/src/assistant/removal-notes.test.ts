import { REMOVAL_REASONS, removalNoteOf, type RemovalReason } from '@neburyx-kit/grounded-answers';
import { afterAll, describe, expect, it } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { V, lowerBoundResult, nodeOf, okResult, type RigOptions } from '../testing/assistant-rig.js';
import { answerTurn, type ToolCall } from '../testing/answer-turn.js';
import { REMOVAL_WORDS, removedLine } from '../testing/removal-words.js';

afterAll(removeAskFolders);

describe('the note the model is given for a removed sentence', () => {
  it.each(REMOVAL_REASONS)('is, for the reason %s, the words the product used', (reason) => {
    expect(removalNoteOf([{ text: 'A removed sentence.', reason }])).toBe(removedLine('A removed sentence.', reason));
  });

  it('holds a line for each removed sentence, in order, and a line for each of the ten reasons', () => {
    expect(REMOVAL_REASONS).toHaveLength(10);
    expect(Object.keys(REMOVAL_WORDS).sort()).toEqual([...REMOVAL_REASONS].sort());
    const note = removalNoteOf(REMOVAL_REASONS.map((reason, index) => ({ text: `Sentence ${index}.`, reason })));
    expect(note.split('\n')).toHaveLength(10);
    expect(note.split('\n').every((line, index) => line.startsWith(`Removed: "Sentence ${index}."`))).toBe(true);
  });
});

describe('the note the model is told after an answer of the Assistant', () => {
  const view = [{ ...nodeOf('A-1'), properties: [{ key: 'amountDue', value: 10, dataClass: 'number' as const, masked: false }] }, { ...nodeOf('A-2'), properties: [{ key: 'amountDue', value: 20, dataClass: 'number' as const, masked: false }] }];
  const title = (id: string): string => `${V.title} ${id}`;
  const sentences = (...list: { text: string; cites: string[] }[]) => [{ kind: 'sentences', sentences: list }];
  const table = (columns: string[], ...rows: { cells: string[]; cites: string[] }[]) => [{ kind: 'table', columns, rows }];
  const good = sentences({ text: `${title('A-1')} is in view.`, cites: ['n1'] });
  const read: ToolCall = { name: 'byId', args: { id: 'A-1' } };

  interface Case {
    readonly reason: RemovalReason;
    /** The text the note quotes: the sentence, or the row read as a sentence. */
    readonly removed: string;
    readonly bad: readonly unknown[];
    readonly corrected?: readonly unknown[];
    readonly steps?: readonly ToolCall[];
    readonly route?: string;
    readonly rig?: Omit<RigOptions, 'agent' | 'reply'>;
  }
  const cases: readonly Case[] = [
    { reason: 'verdict', removed: `${title('A-1')} is guilty of fraud.`, bad: sentences({ text: `${title('A-1')} is guilty of fraud.`, cites: ['n1'] }) },
    { reason: 'key', removed: `n1 shows ${title('A-1')}.`, bad: sentences({ text: `n1 shows ${title('A-1')}.`, cites: ['n1'] }) },
    { reason: 'citation', removed: `${title('A-1')} is in view.`, bad: sentences({ text: `${title('A-1')} is in view.`, cites: [] }) },
    { reason: 'number', removed: `${title('A-1')} has 7311 rows.`, bad: sentences({ text: `${title('A-1')} has 7311 rows.`, cites: ['n1'] }) },
    { reason: 'comparison', removed: `${title('A-1')} has the largest amountDue, 10.`, bad: sentences({ text: `${title('A-1')} has the largest amountDue, 10.`, cites: ['n1', 'n2'] }) },
    { reason: 'name', removed: `${title('Z-9')} is in view.`, bad: sentences({ text: `${title('Z-9')} is in view.`, cites: ['n1'] }) },
    { reason: 'count', removed: 'The read left 149 not yet retrieved.', bad: sentences({ text: 'The read left 149 not yet retrieved.', cites: ['s1'] }), corrected: sentences({ text: `${title('A-1')} is listed.`, cites: ['r1'] }), steps: [read], rig: { run: () => ({ status: 'ok', result: lowerBoundResult() }) } },
    { reason: 'label', removed: title('A-1'), bad: table(['Element', 'Connected'], { cells: [title('A-1'), ''], cites: ['n1'] }), corrected: table(['Element', 'Type'], { cells: [title('A-1'), ''], cites: ['n1'] }), route: '{"route":"view","form":"table"}' },
    { reason: 'cell', removed: `${title('A-1')} 7311`, bad: table(['Element'], { cells: [`${title('A-1')} 7311`], cites: ['n1'] }), corrected: table(['Element'], { cells: [title('A-1')], cites: ['n1'] }), route: '{"route":"view","form":"table"}' },
    { reason: 'row', removed: title('A-2'), bad: table(['Element'], { cells: [title('A-2')], cites: ['s1'] }), corrected: table(['Element'], { cells: [title('A-2')], cites: ['n2'] }), steps: [{ name: 'view', args: {} }, read], route: '{"route":"view","form":"table"}', rig: { run: () => ({ status: 'ok', result: okResult() }) } },
  ];

  it('is tested for each of the ten reasons', () => {
    expect(cases.map((each) => each.reason).sort()).toEqual([...REMOVAL_REASONS].sort());
  });

  it.each(cases)('tells the model the words of the reason $reason, and nothing of the kind when the corrected answer is kept', async ({ reason, removed, bad, corrected, steps, route, rig }) => {
    const { given, checked } = await answerTurn({ steps, route, answers: [bad, corrected ?? good], rig: { viewNodes: view, ...rig } });
    expect(checked).toHaveLength(1);
    expect(checked[0]).toContain(removedLine(removed, reason));
    expect(given).toMatchObject({ status: 'answered' });
    expect(JSON.stringify(given)).not.toContain('Removed:');
  });
});
