import { SCREENING_LINE, assistantThreadResponseSchema, type StoredAnswer, type StoredTurnText } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { presentThread } from './thread-present.js';
import type { AssistantThreadRead } from './thread-store.js';

const REF = { sourceId: 'demo', entityType: 'widget', stableId: 'A-1' };
const turn = (stored?: StoredTurnText) => ({ id: '0192f000-0000-7000-8000-0000000000f1', seq: 1, at: '2026-11-18T10:00:00.000Z', route: 'view' as const, outcome: 'answered' as const, citedElements: 1, steps: 0, ...(stored === undefined ? {} : { stored }) });
const read = (...turns: ReturnType<typeof turn>[]): AssistantThreadRead => ({ turns, earlierTurns: 0, previousThreadClearedAt: null, epoch: 0 });
const answer: StoredAnswer = {
  blocks: [
    {
      kind: 'sentences',
      items: [
        { form: 'frozen', text: 'Two items are listed.', cites: [REF] },
        { form: 'bound', segments: [{ element: REF, property: 'holder' }, { literal: ' is listed.' }], cites: [REF] },
        { form: 'unbound', text: 'Jordan is listed.', cites: [REF] },
      ],
    },
    { kind: 'table', columns: [{ form: 'frozen', text: 'Holder' }], rows: [{ cells: [{ form: 'unbound', text: 'Jordan Lee' }], cites: [REF] }] },
  ],
};
const sentences = (shown: ReturnType<typeof presentThread>) => (shown.turns[0]?.answer?.blocks[0]?.kind === 'sentences' ? shown.turns[0].answer.blocks[0].items.map((entry) => entry.item) : []);
const cells = (shown: ReturnType<typeof presentThread>) => (shown.turns[0]?.answer?.blocks[1]?.kind === 'table' ? shown.turns[0].answer.blocks[1].rows[0]?.cells : undefined);
const writtenOff = (over: Partial<StoredTurnText> = {}): StoredTurnText => ({ question: 'Who?', maskOn: false, answer, sensitivityVersion: 'sv1:a', ...over });

describe('what a read sends of a stored thread', () => {
  it('gives a person the policy masks no answer and no count of a turn not written with the mask on, and keeps the question', () => {
    for (const stored of [writtenOff(), writtenOff({ maskOn: undefined }), undefined]) {
      const [shown] = presentThread(read(turn(stored)), true, 'sv1:a', true, 'none').turns;
      expect(shown).not.toHaveProperty('answer');
      expect(shown).not.toHaveProperty('citedElements');
      expect(shown).not.toHaveProperty('steps');
      expect(shown?.question).toBe(stored?.question);
    }
    const [masked] = presentThread(read(turn(writtenOff({ maskOn: true }))), true, 'sv1:a', true, 'none').turns;
    expect(masked).toMatchObject({ citedElements: 1, steps: 0, answer: expect.any(Object) });
  });

  it('sends a bound item as segments and a frozen one as stored, with the mask on or off, and never a bound value', () => {
    for (const mask of [true, false]) {
      const shown = presentThread(read(turn(writtenOff())), mask, 'sv1:a', false, 'none');
      expect(sentences(shown)[0]).toEqual({ state: 'text', text: 'Two items are listed.' });
      expect(sentences(shown)[1]).toEqual({ state: 'segments', segments: [{ element: REF, property: 'holder' }, { literal: ' is listed.' }] });
    }
  });

  it('withholds an unbound item under the mask, with a marker and no text, sends the other items, and sends it as stored with the mask off', () => {
    const on = presentThread(read(turn(writtenOff())), true, 'sv1:a', false, 'none');
    expect(sentences(on)[2]).toEqual({ state: 'withheld' });
    expect(cells(on)).toEqual([{ state: 'withheld' }]);
    expect(JSON.stringify(on)).not.toContain('Jordan');
    const off = presentThread(read(turn(writtenOff())), false, 'sv1:a', false, 'none');
    expect(sentences(off)[2]).toEqual({ state: 'text', text: 'Jordan is listed.' });
    expect(cells(off)).toEqual([{ state: 'text', text: 'Jordan Lee' }]);
  });

  it('sends a turn written with the mask on as stored under either state, when its version is the current one', () => {
    const masked: StoredAnswer = { blocks: [{ kind: 'sentences', items: [{ form: 'frozen', text: 'The holder is ****** here.', cites: [REF] }] }] };
    for (const mask of [true, false]) {
      const shown = presentThread(read(turn({ question: 'Who?', maskOn: true, answer: masked, sensitivityVersion: 'sv1:a' })), mask, 'sv1:a', false, 'none');
      expect(sentences(shown)).toEqual([{ state: 'text', text: 'The holder is ****** here.' }]);
      expect(shown.turns[0]?.question).toBe('Who?');
    }
  });

  it.each([['another version', 'sv1:b', 'sv1:a'], ['no stored version', undefined, 'sv1:a'], ['no current version', 'sv1:a', undefined]])('withholds every item of the turn under the mask, whatever it was written under, when there is %s, and sends them as stored with the mask off', (_name, stored, current) => {
    for (const maskOn of [false, true]) {
      const turnText = writtenOff({ maskOn, ...(stored === undefined ? { sensitivityVersion: undefined } : { sensitivityVersion: stored }) });
      const on = presentThread(read(turn(turnText)), true, current, false, 'none');
      expect(sentences(on)).toEqual([{ state: 'withheld' }, { state: 'withheld' }, { state: 'withheld' }]);
      expect(JSON.stringify(on)).not.toMatch(/Jordan|Two items|holder|segments/u);
      const off = presentThread(read(turn(turnText)), false, current, false, 'none');
      expect(sentences(off)[2]).toEqual({ state: 'text', text: 'Jordan is listed.' });
    }
  });

  it('sends a turn kept before text was kept as it was, with no question and no answer, and a turn with a question and no answer with the question alone', () => {
    const before = presentThread(read(turn()), true, 'sv1:a', false, 'none');
    expect(before.turns[0]).not.toHaveProperty('answer');
    expect(before.turns[0]).not.toHaveProperty('question');
    const alone = presentThread(read(turn({ question: 'Who?', maskOn: false })), true, 'sv1:a', false, 'none');
    expect(alone.turns[0]).toMatchObject({ question: 'Who?' });
    expect(alone.turns[0]).not.toHaveProperty('answer');
  });

  it('sends the model and the lines of coverage of an answer as they were stored, under either state of the mask and also when its version is not verified, and nothing for an answer stored without them', () => {
    const made = { model: 'fixture-model', coverage: { retrieval: '27 shown · ≥ 184,506 not yet retrieved (lower bound)', summary: 'The answer cites 3 of the 27 elements the reads returned.' } };
    for (const [mask, version] of [[true, 'sv1:a'], [false, 'sv1:a'], [true, 'sv1:other'], [true, undefined]] as const) {
      const shown = presentThread(read(turn(writtenOff({ answer: { ...answer, ...made } }))), mask, version, false, 'none');
      expect(shown.turns[0]?.answer).toMatchObject(made);
    }
    const without = presentThread(read(turn(writtenOff())), false, 'sv1:a', false, 'none');
    expect(without.turns[0]?.answer).not.toHaveProperty('model');
    expect(without.turns[0]?.answer).not.toHaveProperty('coverage');
  });

  it('sends a list block item by item as it sends sentences, its label withheld under the mask when it is unbound, and an item that is bound as segments', () => {
    const list: StoredAnswer = { blocks: [{ kind: 'list', label: { form: 'unbound', text: 'Jordan Lee holds' }, items: [{ form: 'frozen', text: 'Two items.', cites: [REF] }, { form: 'bound', segments: [{ element: REF, property: 'holder' }], cites: [REF] }, { form: 'unbound', text: 'Jordan.', cites: [REF] }] }] };
    const masked = presentThread(read(turn(writtenOff({ answer: list }))), true, 'sv1:a', false, 'none').turns[0]?.answer?.blocks[0];
    expect(masked).toEqual({ kind: 'list', label: { state: 'withheld' }, items: [{ item: { state: 'text', text: 'Two items.' }, cites: [REF] }, { item: { state: 'segments', segments: [{ element: REF, property: 'holder' }] }, cites: [REF] }, { item: { state: 'withheld' }, cites: [REF] }] });
    const open = presentThread(read(turn(writtenOff({ answer: list }))), false, 'sv1:a', false, 'none').turns[0]?.answer?.blocks[0];
    expect(open).toMatchObject({ label: { state: 'text', text: 'Jordan Lee holds' }, items: [{ item: { state: 'text' } }, { item: { state: 'segments' } }, { item: { state: 'text', text: 'Jordan.' } }] });
  });

  it('sends a stored result with its frozen rows as stored when the mask is off or the version is the one it was written under, and withholds them, keeping the counts, when the mask is on and the version is unknown or changed, so that a title that was public and became sensitive does not come back, through a change of the mapping and back', () => {
    const result = { kind: 'ask-result', templateId: 'entity', outcome: 'complete', values: [{ name: 'widget', text: 'typed' }], count: { count: { value: 2, quality: 'exact', scope: 's' }, noun: 'row' }, lines: [{ label: 'Entity', item: { form: 'frozen', text: 'Jordan Lee' } }], rows: [{ form: 'frozen', text: 'Jordan Lee → rel → Maria' }, { form: 'ref', ref: REF }], paths: [{ hops: 1, steps: [{ relationshipType: 'rel', from: { form: 'frozen', text: 'Jordan Lee' }, to: { form: 'ref', ref: REF } }] }], notices: [], noticeTotals: [], omitted: { rows: 0, paths: 0, lines: 0, noticeEntries: 0 } } as const;
    const stored = writtenOff({ maskOn: true, answer: { blocks: [result] } as unknown as StoredAnswer });
    const shown = (mask: boolean, version: string | undefined) => presentThread(read(turn(stored)), mask, version, false, 'none').turns[0]?.answer?.blocks[0];
    // verified under the mapping it was written under (the sensitivity version of the turn is 'sv1:a'), in either mask state
    for (const mask of [true, false]) expect(shown(mask, 'sv1:a')).toEqual(result);
    // mask off: shown as stored whatever the version
    for (const version of ['sv1:b', undefined]) expect(shown(false, version)).toEqual(result);
    // mask on and the version changed (A to B), unknown, or back again (B to A, the turn's version being 'sv1:a' only when it is current again)
    for (const version of ['sv1:b', undefined]) {
      const block = shown(true, version);
      expect(JSON.stringify(block)).not.toContain('Jordan');
      expect(block).toMatchObject({ count: result.count, values: result.values, rows: [{ form: 'withheld' }, { form: 'ref' }], lines: [{ item: { form: 'withheld' } }], paths: [{ steps: [{ from: { form: 'withheld' }, to: { form: 'ref' } }] }] });
    }
    expect(shown(true, 'sv1:a')).toEqual(result);
  });

  it('keeps the count of the earlier turns and the clearing', () => {
    expect(presentThread({ turns: [], earlierTurns: 4, previousThreadClearedAt: '2026-11-18T10:00:00.000Z', epoch: 2 }, false, undefined, false, 'none')).toEqual({ turns: [], earlierTurns: 4, previousThreadClearedAt: '2026-11-18T10:00:00.000Z', epoch: 2 });
  });

  it('withholds an unbound item under the mask whatever mask the turn was written under, a refusal with its overview and an unbound column label when the version is not verified or the item may hold a value, and sends no literal of a bound item then', () => {
    const odd: StoredAnswer = { blocks: [{ kind: 'sentences', items: [{ form: 'unbound', text: 'Jordan Lee is listed.', cites: [REF] }] }] };
    expect(sentences(presentThread(read(turn({ question: 'Q?', maskOn: true, answer: odd, sensitivityVersion: 'sv1:a' })), true, 'sv1:a', false, 'none'))).toEqual([{ state: 'withheld' }]);
    const refusal: StoredAnswer = { blocks: [{ kind: 'refusal', sentence: { form: 'frozen', text: 'A fixed refusal.' }, overview: [{ form: 'unbound', text: 'Jordan Lee is in view.', cites: [REF] }] }] };
    const shown = presentThread(read(turn({ question: 'Q?', maskOn: false, answer: refusal, sensitivityVersion: 'sv1:a' })), true, 'sv1:old', false, 'none');
    expect(JSON.stringify(shown)).not.toMatch(/Jordan|A fixed refusal/u);
    expect(shown.turns[0]?.answer?.blocks[0]).toEqual({ kind: 'refusal', sentence: { state: 'withheld' }, overview: [{ item: { state: 'withheld' }, cites: [REF] }] });
    const label: StoredAnswer = { blocks: [{ kind: 'table', columns: [{ form: 'unbound', text: 'Jordan Lee' }], rows: [{ cells: [{ form: 'frozen', text: 'x' }], cites: [REF] }] }] };
    const labelled = presentThread(read(turn({ question: 'Q?', maskOn: false, answer: label, sensitivityVersion: 'sv1:a' })), true, 'sv1:a', false, 'none');
    expect(JSON.stringify(labelled)).not.toContain('Jordan');
    const literal: StoredAnswer = { blocks: [{ kind: 'sentences', items: [{ form: 'bound', segments: [{ literal: 'Newly sensitive words ' }, { element: REF, property: 'holder' }], cites: [REF] }] }] };
    expect(JSON.stringify(presentThread(read(turn({ question: 'Q?', maskOn: false, answer: literal, sensitivityVersion: 'sv1:a' })), true, 'sv1:other', false, 'none'))).not.toContain('Newly sensitive');
  });

  it('sends the caption of a table: the type, the numbers and the units as stored, and the anchor as an item: text only where it may be shown, withheld under the mask when unbound or unverified', () => {
    const table = (anchor: { form: 'frozen' | 'unbound'; text: string }): StoredAnswer => ({ blocks: [{ kind: 'table', caption: { subject: 'widget', anchor }, units: [{ type: 'widget', property: 'sizeUsd' }], droppedRows: 1, moreNotShown: 3, columns: [{ form: 'frozen', text: 'Holder' }], rows: [{ cells: [{ form: 'frozen', text: 'x' }], cites: [REF] }] }] });
    const caption = (shown: ReturnType<typeof presentThread>) => (shown.turns[0]?.answer?.blocks[0]?.kind === 'table' ? shown.turns[0].answer.blocks[0] : undefined);
    const frozen = writtenOff({ answer: table({ form: 'frozen', text: 'Jordan Lee' }) });
    const unbound = writtenOff({ answer: table({ form: 'unbound', text: 'Jordan Lee' }) });
    expect(caption(presentThread(read(turn(frozen)), true, 'sv1:a', false, 'none'))).toMatchObject({ caption: { subject: 'widget', anchor: { state: 'text', text: 'Jordan Lee' } }, units: [{ type: 'widget', property: 'sizeUsd' }], droppedRows: 1, moreNotShown: 3 });
    expect(caption(presentThread(read(turn(unbound)), true, 'sv1:a', false, 'none'))?.caption?.anchor).toEqual({ state: 'withheld' });
    expect(caption(presentThread(read(turn(unbound)), false, 'sv1:a', false, 'none'))?.caption?.anchor).toEqual({ state: 'text', text: 'Jordan Lee' });
    // the version of the mapping's sensitivity is not the one it was written under: withheld under the mask, frozen or not
    expect(caption(presentThread(read(turn(frozen)), true, 'sv1:b', false, 'none'))?.caption?.anchor).toEqual({ state: 'withheld' });
    expect(caption(presentThread(read(turn(frozen)), true, undefined, false, 'none'))?.caption?.anchor).toEqual({ state: 'withheld' });
    // what is sent is the read form of the contract: the web draws the same card from it
    for (const mask of [true, false]) for (const version of ['sv1:a', 'sv1:b', undefined]) expect(assistantThreadResponseSchema.safeParse(presentThread(read(turn(unbound)), mask, version, false, 'none')).success).toBe(true);
    // the type, the units and the numbers hold no source text and are sent in every case
    expect(caption(presentThread(read(turn(unbound)), true, undefined, false, 'none'))).toMatchObject({ caption: { subject: 'widget' }, units: [{ type: 'widget', property: 'sizeUsd' }], droppedRows: 1, moreNotShown: 3 });
  });
});

describe('a turn of a signed-in person made under other access to its source', () => {
  const now = 'investigator.g4.s0.m1';
  const everything = (): StoredTurnText =>
    writtenOff({
      policyVersion: 'investigator.g4.s0.m1',
      answer: {
        model: 'a-model',
        coverage: { retrieval: 'Two elements were read.', summary: 'Both were summarized.' },
        screenings: [{ screeningId: '0192f000-0000-4000-8000-0000000000aa' }],
        blocks: answer.blocks,
      },
    });
  const marker = { id: '0192f000-0000-7000-8000-0000000000f1', seq: 1, at: '2026-11-18T10:00:00.000Z', route: 'view', outcome: 'answered', question: 'Who?', accessChanged: true };

  it.each([
    ['the role changed', 'administrator.g4.s0.m1', now],
    ['the sensitive grant changed', 'investigator.g4.s1.m1', now],
    ['masking changed', 'investigator.g4.s0.m0', now],
    ['a part a type rule adds changed', 'investigator.g4.s0.m1.r1', 'investigator.g4.s0.m1.r2'],
    ['a type rule was added', 'investigator.g4.s0.m1', 'investigator.g4.s0.m1.r1'],
    ['no version was recorded', undefined, now],
    ['the version cannot be told now', now, undefined],
    ['the turn was made with no sign-in', 'none', now],
  ])('keeps the question, the time, the route and the outcome and says so, and sends nothing else, when %s', (_name, recorded, current) => {
    for (const mask of [true, false]) {
      for (const floored of [true, false]) {
        const stored = { ...everything(), policyVersion: recorded };
        expect(presentThread(read(turn(stored)), mask, 'sv1:a', floored, current).turns).toStrictEqual([marker]);
      }
    }
  });

  it('says so of a turn that kept no text, and sends none of its counts, intent or cause', () => {
    const bare = { ...turn({ policyVersion: 'investigator.g4.s0.m0' }), intent: 'widgetById', cause: 'nothing-found' };
    const { question: _question, ...unasked } = marker;
    expect(presentThread(read(bare), false, 'sv1:a', false, now).turns).toStrictEqual([unasked]);
  });

  it.each([
    ['the same decision', 'investigator.g4.s0.m1'],
    ['only grants of other sources changed', 'investigator.g9.s0.m1'],
    ['a turn stored when the counter was lower', 'investigator.g0.s0.m1'],
  ])('is drawn as before with %s', (_name, recorded) => {
    const shown = presentThread(read(turn(writtenOff({ policyVersion: recorded }))), false, 'sv1:a', false, now);
    expect(sentences(shown)[2]).toEqual({ state: 'text', text: 'Jordan is listed.' });
    expect(shown.turns[0]).not.toHaveProperty('accessChanged');
    expect(shown.turns[0]).toMatchObject({ citedElements: 1, steps: 0 });
  });

  it('is drawn again once every part is as it was', () => {
    const stored = read(turn(writtenOff({ policyVersion: 'investigator.g4.s0.m0' })));
    expect(presentThread(stored, false, 'sv1:a', false, 'investigator.g5.s1.m0').turns[0]).toHaveProperty('accessChanged', true);
    expect(presentThread(stored, false, 'sv1:a', false, 'investigator.g6.s0.m0').turns[0]).toHaveProperty('answer');
  });

  it('is read as before with no sign-in, whatever was recorded', () => {
    for (const recorded of [undefined, now]) expect(presentThread(read(turn(writtenOff({ policyVersion: recorded }))), false, 'sv1:a', false, 'none').turns[0]).toHaveProperty('answer');
  });
});

describe('the screenings of a stored turn when the thread is read', () => {
  const screeningId = '0192f000-0000-4000-8000-0000000000aa';
  const second = '0192f000-0000-4000-8000-0000000000ab';

  it('are shown with the fixed line and every ID, and nothing else of it, with the mask on and off', () => {
    for (const mask of [false, true]) {
      const shown = presentThread(read(turn(writtenOff({ answer: { ...answer, screenings: [{ screeningId }, { screeningId: second }] } }))), mask, 'sv1:a', false, 'none');
      expect(shown.turns[0]?.answer?.screenings).toEqual([{ screeningId, line: SCREENING_LINE }, { screeningId: second, line: SCREENING_LINE }]);
      expect(assistantThreadResponseSchema.safeParse(shown).success).toBe(true);
    }
  });

  it('is absent when the turn kept none', () => {
    expect(presentThread(read(turn(writtenOff())), false, 'sv1:a', false, 'none').turns[0]?.answer?.screenings).toBeUndefined();
  });

  it('says the variant of the line a stored screening was kept with, and nothing for one kept without', () => {
    const shown = presentThread(read(turn(writtenOff({ answer: { ...answer, screenings: [{ screeningId, variant: 'nothing-compared' }, { screeningId: second }] } }))), false, 'sv1:a', false, 'none');
    expect(shown.turns[0]?.answer?.screenings).toEqual([{ screeningId, line: SCREENING_LINE, variant: 'nothing-compared' }, { screeningId: second, line: SCREENING_LINE }]);
  });

  it('carries the mark of a turn that is the screening message alone whether or not the stored sentence can be shown, and nothing for an old turn without it', () => {
    const marked = writtenOff({ answer: { ...answer, screenings: [{ screeningId }], screeningOnly: true } });
    for (const [mask, verified] of [[false, 'sv1:a'], [true, 'sv1:a'], [true, 'sv1:other']] as const) {
      const shown = presentThread(read(turn(marked)), mask, verified, false, 'none');
      expect(shown.turns[0]?.answer?.screeningOnly, `${mask} ${verified}`).toBe(true);
      expect(assistantThreadResponseSchema.safeParse(shown).success).toBe(true);
    }
    expect(presentThread(read(turn(writtenOff({ answer: { ...answer, screenings: [{ screeningId }] } }))), false, 'sv1:a', false, 'none').turns[0]?.answer?.screeningOnly).toBeUndefined();
  });
});
