import { ExtensionRefusal, type AskAnswer } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { refusalOfValues } from '../questions/written-values.js';
import { removeAskFolders, hiddenBeside } from '../testing/ask-folder.js';
import type { FixtureReply } from '../../../ai-runtime/src/testing/fixture.js';
import { answerOf, offerOf, ok, okResult as okResultOf, rig, routeAsk } from '../testing/assistant-rig.js';

afterAll(removeAskFolders);

/**
 * A value the person writes for a role that needs a type is looked up through the gate before the intent runs. The role `id` of the intent `shared` needs the type `widget`; `K-1` stands for an element of another
 * mapped type (`gadget`) and `NOBODY` for an id that exists as nothing. The source's answer to the intent, if it ran, is scripted as the gate's own for an anchor that is not there: refused as not found, which Ask
 * answers as `nothing-found`.
 */
const NO_ANCHOR = { run: () => ({ status: 'refused' as const, refusal: { code: 'NOT_FOUND' as const } }) };
const TYPES = ['widget', 'gadget'] as const;

const askOf = (answer: Awaited<ReturnType<typeof answerOf>>): AskAnswer => {
  if (answer.status !== 'answered' || answer.route !== 'ask' || !('answer' in answer)) throw new Error(`not an ask answer: ${answer.status}`);
  return answer.answer;
};

describe('a written value of a person with a hidden type', () => {
  const TYPE_NAMES = { entityTypes: [{ type: 'widget', label: 'widget', displayName: 'widget' }], relationshipTypes: [] };
  const HIDDEN = hiddenBeside({ entityTypes: ['gadget'], relationshipTypes: [], names: ['gadget'] });
  const check = async (needed: string, value: string, hidden = HIDDEN, descriptions = TYPE_NAMES) => {
    const reads: string[] = [];
    const answer = await refusalOfValues({
      sourceId: 'demo',
      mask: false,
      signal: new AbortController().signal,
      intent: 'shared',
      values: [{ role: 'id', value, needed }],
      descriptions,
      hidden,
      readSource: (_scope, refs) => {
        reads.push(...refs.entities.map((ref) => `${ref.entityType}/${ref.stableId}`));
        return Promise.resolve({ nodes: [], edges: [], unresolved: refs.entities.length, omitted: false, notRetrieved: { value: 0, quality: 'exact' as const, scope: 'coverage' }, uncounted: 0 });
      },
    });
    return { answer, reads };
  };

  it('is looked up among the types they see, so an element of a hidden type is as one that does not exist', async () => {
    const { answer, reads } = await check('widget', 'K-1');
    expect(answer).toMatchObject({ refused: { cause: 'value-not-fit', valueNotFit: { kind: 'not-found', needed: 'widget' } } });
    expect(reads).toEqual(['widget/K-1']);
    expect(JSON.stringify(answer)).not.toContain('gadget');
  });

  it('is not checked when its role needs a hidden type: nothing is read and nothing is named', async () => {
    const checked = await check('gadget', 'K-1');
    expect(checked.reads).toEqual([]);
    expect(checked.answer).toBeUndefined();
  });

  it('is not checked when the role needs a type nothing declares either, also with every type hidden', async () => {
    const all = hiddenBeside({ entityTypes: ['widget', 'gadget', 'maker', 'shape', 'gizmo'], relationshipTypes: [], names: ['widget'] });
    const none = { entityTypes: [], relationshipTypes: [] };
    expect(await check('widget', 'K-1', all, none)).toEqual({ answer: undefined, reads: [] });
    expect(await check('nothing', 'K-1', all, none)).toEqual({ answer: undefined, reads: [] });
    expect(await check('nothing', 'K-1')).toEqual({ answer: undefined, reads: [] });
  });
});

describe('a written value on the ask route', () => {
  it.each([
    ['a value of another mapped type', 'K-1', ['gadget/K-1'], false, { kind: 'other-type', needed: 'widget', found: 'gadget' }, 'gadget K-1 is a gadget; this question needs a widget. Nothing was run.'],
    ['an id that exists as nothing', 'NOBODY', [], false, { kind: 'not-found', needed: 'widget' }, 'There is no widget with that id. Nothing was run.'],
    ['an id the read left something out for', 'NOBODY', [], true, { kind: 'hidden', needed: 'widget' }, 'That value does not give a widget this question can use. Nothing was run.'],
  ])('answers %s with the fixed refusal, runs nothing and reads the elements through the gate, the needed type and then the other types', async (_name, value, source, omits, fit, sentence) => {
    const { route, request, runs, sourceReads } = await rig({ reply: routeAsk('shared', { id: value }), source, sourceOmits: omits, types: TYPES, ...NO_ANCHOR });
    const answer = askOf(await answerOf(route.handler(request())));
    expect(answer).toMatchObject({ refused: { cause: 'value-not-fit', intent: 'shared', sentence, valueNotFit: fit } });
    expect(runs).toHaveLength(0);
    expect(sourceReads.map((read) => read.refs.entities.map((ref) => `${ref.entityType}/${ref.stableId}`))).toEqual([[`widget/${value}`], [`gadget/${value}`]]);
  });

  it('runs the intent as it did for a value that is an element of the type its role needs', async () => {
    const { route, request, runs, sourceReads } = await rig({ reply: routeAsk('shared', { id: 'A-1' }), source: ['widget/A-1'], types: TYPES });
    expect(askOf(await answerOf(route.handler(request())))).toMatchObject({ answered: { intent: 'shared', entities: { id: 'A-1' } } });
    expect(runs).toHaveLength(1);
    expect(sourceReads).toHaveLength(1);
  });

  it('masks the lookup as the request says and cites the title the gate gave', async () => {
    const { route, request, sourceReads } = await rig({ reply: routeAsk('shared', { id: 'K-1' }), source: ['gadget/K-1'], types: TYPES });
    await route.handler(request({ sourceId: 'demo', investigationId: 'inv-1', message: 'Which accounts share a device with K-1?', viewElementKeys: [], mask: true }));
    expect(sourceReads[0]?.mask).toBe(true);
  });

  it('shows no refusal of this kind when the check is removed: the intent runs with the unchecked value and ends nothing found (the canary of every test above)', async () => {
    const { route, request, runs } = await rig({ reply: routeAsk('shared', { id: 'K-1' }), source: ['gadget/K-1'], types: TYPES, ...NO_ANCHOR });
    const answer = askOf(await answerOf(route.handler(request(undefined, { readSourceElements: undefined }))));
    expect(answer).toMatchObject({ refused: { cause: 'nothing-found', intent: 'shared' } });
    expect(runs).toHaveLength(1);
  });

  it('ends the turn as any read of it does when the read fails, and never answers that no element exists', async () => {
    const { route, request, runs } = await rig({ reply: routeAsk('shared', { id: 'K-1' }), types: TYPES });
    const answer = await answerOf(route.handler(request(undefined, { readSourceElements: () => Promise.reject(new ExtensionRefusal({ code: 'SOURCE_BUSY' } as never)) })));
    expect(answer).toMatchObject({ status: 'unavailable' });
    expect(runs).toHaveLength(0);
  });

  it('records a lookup that fails as a failed question of the turn, with the cause of the error and no value', async () => {
    const { route, request, events } = await rig({ reply: routeAsk('shared', { id: 'K-1' }), types: TYPES });
    await answerOf(route.handler(request(undefined, { readSourceElements: () => Promise.reject(new ExtensionRefusal({ code: 'SOURCE_BUSY' } as never)) })));
    const asked = events.find((event) => event.action === 'assistant.ask');
    expect(asked).toMatchObject({ result: 'failed', detail: { askRun: { intent: 'shared', outcome: 'failed', cause: 'source-busy' } } });
    expect(JSON.stringify(events)).not.toContain('K-1');
  });

  it('says there is no element on a mapping with a keyed type, looking up only the types a typed value can stand for', async () => {
    const { route, request, sourceReads } = await rig({ reply: routeAsk('shared', { id: 'NOBODY' }), source: [], types: ['widget', 'gadget', 'phone'], keyed: ['phone'] });
    expect(askOf(await answerOf(route.handler(request())))).toMatchObject({ refused: { valueNotFit: { kind: 'not-found' } } });
    expect(sourceReads.flatMap((read) => read.refs.entities.map((ref) => ref.entityType))).toEqual(['widget', 'gadget']);
  });
});

describe('a written value on the saved-pattern anchor', () => {
  const held = offerOf('22222222-2222-4222-8222-222222222222', 'A-PATTERN');
  const asked = { ...held, projection: { ...held.projection, startingEntity: 'asked' as const } };

  it('is looked up against the type the pattern starts at: an anchor of another type answers the refusal and the pattern does not run', async () => {
    const { route, request, runs, sourceReads } = await rig({ patterns: [asked], reply: routeAsk('saved-pattern', { pattern: 'pat_1', anchor: 'K-1' }), source: ['gadget/K-1'], types: TYPES, ...NO_ANCHOR });
    expect(askOf(await answerOf(route.handler(request())))).toMatchObject({ refused: { cause: 'value-not-fit', valueNotFit: { kind: 'other-type', needed: 'widget', found: 'gadget' } } });
    expect(runs).toHaveLength(0);
    expect(sourceReads).toHaveLength(2);
  });

  it('runs the pattern for an anchor of the right type', async () => {
    const { route, request, runs } = await rig({ patterns: [asked], reply: routeAsk('saved-pattern', { pattern: 'pat_1', anchor: 'A-1' }), source: ['widget/A-1'], types: TYPES });
    await route.handler(request());
    expect(runs).toHaveLength(1);
  });
});

describe('a written value in a step of the tool loop', () => {
  const sequence = (...replies: FixtureReply[]) => {
    let next = 0;
    return () => replies[Math.min(next++, replies.length - 1)] ?? ok('{"done":true}');
  };
  const GOOD = ok(JSON.stringify({ sentences: [{ text: 'Account A-1 is listed.', cites: ['r1'] }] }));
  const step = (id: string) => ok(JSON.stringify({ tool: 'shared', values: { id } }));
  const loop = (source: readonly string[], steps: ReturnType<typeof sequence>, over: Record<string, unknown> = {}) => rig({ reply: routeAsk('shared', { id: 'A-1' }), maxCalls: 10, loopSteps: 4, step: steps, answer: GOOD, source, types: TYPES, ...over });

  it('ends the turn with the fixed refusal when a step whose value the model wrote is an element of another type: the reads of the earlier steps are listed, no limit, the intent of the step does not run and the model is not asked again', async () => {
    const r = await loop(['widget/A-1', 'gadget/K-1'], sequence(step('K-1'), ok('{"done":true}')));
    const answer = await answerOf(r.route.handler(r.request()));
    expect(answer).toMatchObject({ status: 'answered', route: 'ask', answer: { refused: { cause: 'value-not-fit', valueNotFit: { kind: 'other-type', needed: 'widget', found: 'gadget' } } }, reads: [{ tool: 'shared', read: true }] });
    expect(answer).not.toHaveProperty('stoppedAt');
    expect(r.runs.map((run) => JSON.stringify(run.asked)).filter((asked) => asked.includes('K-1'))).toHaveLength(0);
    expect(r.fixture.calls.map((call) => call.promptId)).toEqual(['assistant.route']);
  });

  it.each([
    ['another type', ['widget/A-1', 'gadget/K-1'], false, 'K-1', 'gadget K-1 is a gadget; this question needs a widget. That step was not run; the results above stand.'],
    ['an id that exists as nothing', ['widget/A-1'], false, 'NOBODY', 'There is no widget with that id. That step was not run; the results above stand.'],
    ['an element the read left out', ['widget/A-1'], true, 'NOBODY', 'That value does not give a widget this question can use. That step was not run; the results above stand.'],
  ])('says that the step was not run and the results above stand, not that nothing was run, when a step after a read that ran does not fit: %s', async (_name, source, omits, id, sentence) => {
    const r = await loop(source, sequence(step(id), ok('{"done":true}')), { sourceOmits: omits });
    const answer = await answerOf(r.route.handler(r.request()));
    expect(answer).toMatchObject({ status: 'answered', route: 'ask', answer: { refused: { cause: 'value-not-fit', sentence } }, reads: [{ tool: 'shared', read: true }] });
    expect(JSON.stringify(answer)).not.toContain('Nothing was run');
  });

  it('keeps the sentence within what a refusal holds for an element with a very long title: the answer parses and the sentence is at most 300 characters, with the ending of a step', async () => {
    const r = await loop(['widget/A-1', 'gadget/K-1'], sequence(step('K-1'), ok('{"done":true}')), { titles: 'T'.repeat(400) });
    const answer = await answerOf(r.route.handler(r.request()));
    const refused = (answer as { answer: { refused: { sentence: string } } }).answer.refused;
    expect(refused.sentence.length).toBeLessThanOrEqual(300);
    expect(refused.sentence.endsWith('That step was not run; the results above stand.')).toBe(true);
  });

  it('ends the same way for an id that exists as nothing', async () => {
    const r = await loop(['widget/A-1'], sequence(step('NOBODY')));
    expect(await answerOf(r.route.handler(r.request()))).toMatchObject({ answer: { refused: { valueNotFit: { kind: 'not-found', needed: 'widget' } } } });
  });

  it('counts the lookup as a read of the turn but not as a step or a call: a loop of two steps still runs its second step', async () => {
    const r = await loop(['widget/A-1', 'widget/A-2'], sequence(step('A-2'), ok('{"done":true}')), { loopSteps: 2 });
    await answerOf(r.route.handler(r.request()));
    expect(r.runs.map((run) => JSON.stringify(run.asked)).some((asked) => asked.includes('A-2'))).toBe(true);
    expect(r.sourceReads.length).toBeGreaterThan(0);
  });

  it('does not add the nodes the lookup returns to the rows the loop may read: a turn that uses the lookup stops at the same rows limit, with the same reads, as the same turn without it', async () => {
    const turn = async (withLookup: boolean) => {
      const r = await loop(['widget/A-1', 'widget/A-2', 'widget/A-3'], sequence(step('A-2'), step('A-3'), ok('{"done":true}')), { loopRows: 3 });
      const answer = await answerOf(r.route.handler(r.request(undefined, withLookup ? {} : { readSourceElements: undefined })));
      return { answer, runs: r.runs.length, lookups: r.sourceReads.length };
    };
    const used = await turn(true);
    const without = await turn(false);
    expect(used.lookups).toBeGreaterThan(0);
    expect(without.lookups).toBe(0);
    expect(used.answer).toMatchObject({ status: 'answered', route: 'ask', stoppedAt: 'rows' });
    expect(used.runs).toBe(without.runs);
    expect(JSON.stringify((used.answer as { reads: unknown }).reads)).toBe(JSON.stringify((without.answer as { reads: unknown }).reads));
    expect((used.answer as { stoppedAt: string }).stoppedAt).toBe((without.answer as { stoppedAt: string }).stoppedAt);
  });

  it('reads the elements once more for a step, with a reference of the type the role needs and one of each other type, through the capability and not the loop\'s own reads', async () => {
    const r = await loop(['widget/A-1', 'widget/A-2'], sequence(step('A-2'), ok('{"done":true}')));
    await answerOf(r.route.handler(r.request()));
    expect(r.sourceReads.flatMap((read) => read.refs.entities.map((ref) => `${ref.entityType}/${ref.stableId}`))).toEqual(['widget/A-1', 'widget/A-2']);
    const other = await loop(['widget/A-1', 'gadget/K-1'], sequence(step('K-1'), ok('{"done":true}')));
    await answerOf(other.route.handler(other.request()));
    expect(other.sourceReads.flatMap((read) => read.refs.entities.map((ref) => `${ref.entityType}/${ref.stableId}`))).toEqual(expect.arrayContaining(['widget/K-1', 'gadget/K-1']));
  });
});
