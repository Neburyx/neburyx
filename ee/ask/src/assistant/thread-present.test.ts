import { ASSISTANT_LAST_CALL_SENTENCE, ASSISTANT_POINTER_SENTENCES, SCREENING_LINE, assistantThreadResponseSchema, valueNotFitSentence, type StoredAnswer, type StoredCheckResult, type StoredTurnText } from '@neburyx/contracts';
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
    ['a property was newly marked', 'investigator.g4.s0.m1', 'investigator.g4.s0.m1.p0123456789abcdef'],
    ['the personal marks changed', 'investigator.g4.s0.m1.p0123456789abcdef', 'investigator.g4.s0.m1.pfedcba9876543210'],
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

describe('a stored answer drawn for a person something is hidden from', () => {
  const restricted = { sourceChanged: false, restricted: true, of: new Map<string, StoredCheckResult>([['0192f000-0000-7000-8000-0000000000f1', 'checked']]) };
  const shownFor = (stored: StoredAnswer, checks = restricted) => presentThread(read(turn(writtenOff({ answer: { given: [], ...stored } }))), false, 'sv1:a', false, 'none', checks).turns[0];
  const sentence = (text: string, cites: readonly (typeof REF)[] = [REF]) => ({ form: 'frozen' as const, text, cites: [...cites] });
  const texts = (turnShown: ReturnType<typeof shownFor>) => (turnShown?.answer?.blocks[0]?.kind === 'sentences' ? turnShown.answer.blocks[0].items.map((entry) => entry.item) : []);

  const LISTED = { blocks: [{ kind: 'sentences' as const, items: [sentence('Jordan is listed beside Riley.'), { ...sentence('The server wrote this.', []), by: 'server' as const }] }] };
  const SERVER_ONLY = [{ state: 'text', text: 'The server wrote this.' }];
  const listedRead = (given: StoredAnswer['given'], result?: StoredCheckResult) =>
    presentThread(read(turn(writtenOff({ answer: { ...LISTED, ...(given === undefined ? {} : { given }) } }))), false, 'sv1:a', false, 'none', { ...restricted, givenOf: new Map(result === undefined ? [] : [['0192f000-0000-7000-8000-0000000000f1', result]]) }).turns[0];

  it('draws what the model wrote where everything it was given still reads', () => {
    const shown = listedRead([REF], 'checked');
    expect(texts(shown)).toHaveLength(2);
    expect(shown?.leftOut).toBeUndefined();
  });

  it.each([
    ['an element the model was given no longer reads', [REF], 'unchecked' as const],
    ['the list was not checked', [REF], undefined],
    ['the turn keeps no list', undefined, undefined],
  ])('draws nothing the model wrote where %s, and says that something was left out', (_name, given, result) => {
    const shown = listedRead(given, result);
    expect(texts(shown)).toEqual(SERVER_ONLY);
    expect(shown?.leftOut).toBe(true);
    expect(JSON.stringify(shown)).not.toContain('Riley');
  });

  it('never sends the list itself', () => {
    expect(listedRead([REF], 'checked')?.answer).not.toHaveProperty('given');
  });

  it.each([
    ['a figure', 'They share 3 devices.'],
    ['a number word', 'They share three devices.'],
    ['a counted word', 'Dozens of devices are shared.'],
  ])('leaves out a sentence with %s, and says that something was left out', (_name, text) => {
    const shown = shownFor({ blocks: [{ kind: 'sentences', items: [sentence(text), sentence('Jordan is listed.')] }] });
    expect(texts(shown)).toEqual([{ state: 'text', text: 'Jordan is listed.' }]);
    expect(shown?.leftOut).toBe(true);
  });

  it('leaves out a sentence that cites no element, and no answer is left where that was all of it', () => {
    const shown = shownFor({ blocks: [{ kind: 'sentences', items: [sentence('Jordan is listed.', [])] }] });
    expect(shown?.answer).toBeUndefined();
    expect(shown?.leftOut).toBe(true);
  });

  it('keeps a number that is the value bound to a cited element, and says nothing where nothing was left out', () => {
    const shown = shownFor({ blocks: [{ kind: 'sentences', items: [{ form: 'bound', segments: [{ element: REF, property: 'holder' }, { literal: ' is listed.' }], cites: [REF] }] }] });
    expect(texts(shown)).toHaveLength(1);
    expect(shown).not.toHaveProperty('leftOut');
  });

  it('sends no coverage line, no dropped or further rows and no figure of a result card', () => {
    const card = { kind: 'ask-result' as const, templateId: 'entity' as const, outcome: 'partial' as const, values: [], count: { count: { value: 9, quality: 'exact' as const }, noun: 'match' as const }, listed: 1, notices: [], noticeTotals: [], omitted: { rows: 4, paths: 0, lines: 2, noticeEntries: 0 }, lines: [{ label: 'Relationships', count: { value: 8, quality: 'exact' as const }, shown: 1, more: true }], rows: [{ form: 'ref' as const, ref: REF }], paths: [] };
    const table = { kind: 'table' as const, columns: [{ form: 'frozen' as const, text: 'Holder' }], droppedRows: 2, moreNotShown: 5, rows: [{ cells: [{ form: 'frozen' as const, text: 'Jordan Lee' }], cites: [REF] }, { cells: [{ form: 'frozen' as const, text: 'Nobody' }], cites: [] }] };
    const shown = shownFor({ coverage: { retrieval: '27 shown', summary: '3 of 9' }, blocks: [card, table] } as never);
    expect(shown?.answer).not.toHaveProperty('coverage');
    const [first, second] = shown?.answer?.blocks ?? [];
    expect(first).toMatchObject({ kind: 'ask-result', lines: [], rows: [{ form: 'ref', ref: REF }] });
    for (const absent of ['count', 'listed', 'omitted']) expect(first).not.toHaveProperty(absent);
    expect(second).not.toHaveProperty('droppedRows');
    expect(second).not.toHaveProperty('moreNotShown');
    expect(second?.kind === 'table' ? second.rows.length : 0).toBe(1);
    expect(shown?.leftOut).toBe(true);
  });

  const cardOf = (over: object) => ({ kind: 'ask-result' as const, templateId: 'entity' as const, outcome: 'complete' as const, values: [], notices: [], noticeTotals: [], omitted: { rows: 0, paths: 0, lines: 0, noticeEntries: 0 }, lines: [], rows: [], paths: [], ...over });
  const frozen = { form: 'frozen' as const, text: 'Jordan Lee' };
  const byRef = { form: 'ref' as const, ref: REF };

  it('drops what a result card froze as text, which no reference names, and says so', () => {
    const paths = [{ hops: 1, steps: [{ relationshipType: 'OWNS', from: byRef, to: frozen }] }, { hops: 1, steps: [{ relationshipType: 'OWNS', from: byRef, to: byRef }] }];
    const shown = shownFor({ blocks: [cardOf({ rows: [frozen, byRef], lines: [{ label: 'Entity', item: frozen }], paths })] } as never);
    expect(shown?.answer?.blocks[0]).toMatchObject({ rows: [byRef], lines: [], paths: [] });
    expect(JSON.stringify(shown)).not.toContain('Jordan Lee');
    expect(shown?.leftOut).toBe(true);
  });

  it('draws no path of a result card, whose relationships keep no reference to check them by', () => {
    const stored = { blocks: [cardOf({ rows: [byRef], paths: [{ hops: 1, steps: [{ relationshipType: 'OWNS', from: byRef, to: byRef }] }] })] } as never;
    const shown = shownFor(stored);
    expect(shown?.answer?.blocks[0]).toMatchObject({ rows: [byRef], paths: [] });
    expect(JSON.stringify(shown)).not.toContain('OWNS');
    expect(shown?.leftOut).toBe(true);
    expect(shownFor(stored, { ...restricted, restricted: false })?.answer?.blocks[0]).toMatchObject({ paths: [expect.anything()] });
  });

  it.each([
    ['a turn that stopped', false],
    ['a later step', true],
  ])('leaves out a refusal that names an element by its title, which no reference names: %s', (_name, laterStep) => {
    const text = valueNotFitSentence({ kind: 'other-type', needed: 'gadget', found: 'widget', title: 'Jordan Lee', laterStep });
    const shown = shownFor({ blocks: [{ kind: 'refusal', sentence: { form: 'frozen', text } }] });
    expect(shown?.answer).toBeUndefined();
    expect(shown?.leftOut).toBe(true);
    expect(JSON.stringify(shown)).not.toContain('Jordan Lee');
  });

  it.each([
    ['not-found' as const],
    ['hidden' as const],
  ])('keeps the fixed refusal of a value that names no element (%s)', (kind) => {
    const text = valueNotFitSentence({ kind, needed: 'gadget' });
    const shown = shownFor({ blocks: [{ kind: 'refusal', sentence: { form: 'frozen', text } }] });
    expect(shown?.answer?.blocks).toEqual([{ kind: 'refusal', sentence: { state: 'text', text } }]);
    expect(shown).not.toHaveProperty('leftOut');
  });

  describe('a turn that holds no reference', () => {
    const none = { ...restricted, of: new Map<string, StoredCheckResult>([['0192f000-0000-7000-8000-0000000000f1', 'unchecked']]) };

    it('draws only what needs no check, and no count', () => {
      const own = { form: 'frozen' as const, text: 'Entity type widget: a thing.', cites: [], by: 'server' as const };
      const shown = shownFor({ blocks: [{ kind: 'sentences', items: [own, sentence('Jordan is listed.', [])] }] }, none);
      expect(texts(shown)).toEqual([{ state: 'text', text: own.text }]);
      expect(shown).not.toHaveProperty('unchecked');
      expect(shown).not.toHaveProperty('citedElements');
      expect(shown?.leftOut).toBe(true);
    });

    it('is not drawn at all where it holds one that did not pass', () => {
      const shown = shownFor({ blocks: [{ kind: 'sentences', items: [sentence('Jordan is listed.')] }] }, none);
      expect(shown).toMatchObject({ unchecked: true });
      expect(shown).not.toHaveProperty('answer');
    });
  });

  const tableOf = (cells: readonly object[], caption?: object) => ({ kind: 'table' as const, ...(caption === undefined ? {} : { caption }), columns: cells.map(() => ({ form: 'frozen' as const, text: 'Column' })), rows: [{ cells, cites: [REF] }] });

  it('sends no title of the element a table was listed from', () => {
    const shown = shownFor({ blocks: [tableOf([{ form: 'frozen', text: 'Listed' }], { subject: 'widget', anchor: frozen })] } as never);
    expect(shown?.answer?.blocks[0]).toMatchObject({ kind: 'table', caption: { subject: 'widget' } });
    expect(JSON.stringify(shown)).not.toContain('Jordan Lee');
    expect(shown).not.toHaveProperty('leftOut');
  });

  it.each([
    ['frozen', { form: 'frozen', text: '12 accounts' }],
    ['unbound', { form: 'unbound', text: '0.82' }],
    ['written around a bound value', { form: 'bound', segments: [{ element: REF, property: 'holder' }, { literal: ' and 4 more' }] }],
  ])('drops a table row whose cell is %s with a number', (_name, cell) => {
    const shown = shownFor({ blocks: [tableOf([cell])] } as never);
    expect(shown?.answer).toBeUndefined();
    expect(shown?.leftOut).toBe(true);
  });

  it.each([
    ['a digit', '12 linked accounts'],
    ['a number word', 'Three links'],
  ])('draws no table whose heading states %s, whichever row would have stayed', (_name, heading) => {
    const stored = { blocks: [{ kind: 'table' as const, columns: [{ form: 'frozen' as const, text: 'Holder' }, { form: 'unbound' as const, text: heading }], rows: [{ cells: [{ form: 'frozen' as const, text: 'Jordan Lee' }, { form: 'frozen' as const, text: 'Listed' }], cites: [REF] }] }] };
    const shown = shownFor(stored as never);
    expect(shown?.answer).toBeUndefined();
    expect(shown?.leftOut).toBe(true);
    expect(shownFor(stored as never, { ...restricted, restricted: false })?.answer?.blocks).toHaveLength(1);
  });

  it('keeps the items of a list and not its label where the label is a number word', () => {
    const stored = { blocks: [{ kind: 'list' as const, label: { form: 'frozen' as const, text: 'First' }, items: [sentence('Jordan is listed.')] }] };
    const shown = shownFor(stored as never);
    expect(shown?.answer?.blocks).toEqual([expect.not.objectContaining({ label: expect.anything() })]);
    expect(shown?.leftOut).toBe(true);
    expect(shownFor(stored as never, { ...restricted, restricted: false })?.answer?.blocks).toEqual([expect.objectContaining({ label: expect.anything() })]);
  });

  it.each([
    ['holds a number', sentence('Three of them are listed.')],
    ['cites no element', sentence('Riley is listed.', [])],
  ])('leaves out a list item that %s, and keeps the others', (_name, item) => {
    const stored = { blocks: [{ kind: 'list' as const, items: [item, sentence('Jordan is listed.')] }] };
    const shown = shownFor(stored as never);
    expect(shown?.answer?.blocks).toEqual([{ kind: 'list', items: [{ item: { state: 'text', text: 'Jordan is listed.' }, cites: [REF] }] }]);
    expect(shown?.leftOut).toBe(true);
    expect(shownFor(stored as never, { ...restricted, restricted: false })?.answer?.blocks).toEqual([expect.objectContaining({ items: [expect.anything(), expect.anything()] })]);
  });

  it.each([
    ['holds a number', sentence('Three of them are listed.')],
    ['cites no element', sentence('Riley is listed.', [])],
  ])('leaves out a line of the overview under a refusal that %s, and keeps the others', (_name, line) => {
    const stored = { blocks: [{ kind: 'refusal' as const, sentence: { form: 'frozen' as const, text: 'A fixed refusal.' }, overview: [line, sentence('Jordan is listed.')] }] };
    const shown = shownFor(stored as never);
    expect(shown?.answer?.blocks).toEqual([{ kind: 'refusal', sentence: { state: 'text', text: 'A fixed refusal.' }, overview: [{ item: { state: 'text', text: 'Jordan is listed.' }, cites: [REF] }] }]);
    expect(shown?.leftOut).toBe(true);
    expect(shownFor(stored as never, { ...restricted, restricted: false })?.answer?.blocks).toEqual([expect.objectContaining({ overview: [expect.anything(), expect.anything()] })]);
  });

  it('drops a table row that cites no element, whatever its cells say', () => {
    const stored = { blocks: [{ kind: 'table' as const, columns: [{ form: 'frozen' as const, text: 'Holder' }], rows: [{ cells: [{ form: 'frozen' as const, text: 'Jordan Lee' }], cites: [] }] }] };
    const shown = shownFor(stored as never);
    expect(shown?.answer).toBeUndefined();
    expect(shown?.leftOut).toBe(true);
    expect(shownFor(stored as never, { ...restricted, restricted: false })?.answer?.blocks).toHaveLength(1);
  });

  it('counts no digit of the identifier of a cited element as a number, and every other', () => {
    const shown = shownFor({ blocks: [{ kind: 'sentences', items: [sentence('A-1 is listed.'), sentence('A-12 is listed.'), sentence('A-1 has 1 device.')] }, tableOf([{ form: 'frozen', text: 'A-1' }])] } as never);
    expect(texts(shown)).toEqual([{ state: 'text', text: 'A-1 is listed.' }]);
    expect(shown?.answer?.blocks[1]).toMatchObject({ kind: 'table' });
  });

  it('excuses no identifier that is itself a number word', () => {
    const named = { sourceId: 'demo', entityType: 'widget', stableId: 'three' };
    const shown = shownFor({ blocks: [{ kind: 'sentences', items: [sentence('They share three devices.', [named])] }] });
    expect(shown?.answer).toBeUndefined();
  });

  it('leaves out an ordinal', () => {
    const shown = shownFor({ blocks: [{ kind: 'sentences', items: [sentence('It is the third widget.')] }] });
    expect(shown?.answer).toBeUndefined();
  });

  it('keeps the server’s own sentences, marked or the fixed ones of a turn stored before the mark', () => {
    const own = { form: 'frozen' as const, text: 'Entity type widget: a thing kept for 90 days.', cites: [], by: 'server' as const };
    const old = sentence(ASSISTANT_LAST_CALL_SENTENCE, []);
    const pointer = sentence(Object.values(ASSISTANT_POINTER_SENTENCES)[0] as string, []);
    const shown = shownFor({ blocks: [{ kind: 'sentences', items: [own, old, pointer] }] });
    expect(texts(shown)).toHaveLength(3);
    expect(shown).not.toHaveProperty('leftOut');
    expect(JSON.stringify(shown)).not.toContain('"by"');
  });

  it('does not check a turn whose stored references are not of the stored shape', () => {
    const stored = { ...turn(writtenOff()), heldUnreadable: true as const };
    const shown = presentThread(read(stored), false, 'sv1:a', false, 'none', restricted).turns[0];
    expect(shown).toMatchObject({ unchecked: true });
    expect(shown).not.toHaveProperty('answer');
    expect(shown).not.toHaveProperty('heldUnreadable');
  });

  it('keeps the screening lines where every sentence went', () => {
    const shown = shownFor({ screenings: [{ screeningId: 'S-1' }], blocks: [{ kind: 'sentences', items: [sentence('There are 2.')] }] } as never);
    expect(shown?.answer?.blocks).toEqual([]);
    expect(shown?.answer?.screenings).toHaveLength(1);
  });

  it('draws everything, figures included, for a person nothing is hidden from', () => {
    const shown = shownFor({ coverage: { retrieval: '27 shown', summary: '3 of 9' }, blocks: [{ kind: 'sentences', items: [sentence('They share 3 devices.')] }] }, { ...restricted, restricted: false });
    expect(shown?.answer?.coverage).toBeDefined();
    expect(texts(shown)).toHaveLength(1);
  });
});
