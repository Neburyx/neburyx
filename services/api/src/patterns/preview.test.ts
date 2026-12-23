import { MAX_FILTER_TEXT, patternPreviewResponseSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { budgetsFrom } from '../gate/assemble.js';
import { allowlistFromMapping } from '../gate/allowlist.js';
import { patternParamsSchema, patternRequestOf } from '../gate/templates/pattern-request.js';
import { parseMapping } from '../mapping/load.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { previewOrProblems } from './preview.js';
import { validatePattern } from './validate.js';

const ENTITIES = [
  { type: 'maker', label: 'Maker', stable_id: 'makerId', search: ['makerId'], filterable: ['grade', 'since', 'ownerName', 'proud'], pii: [{ property: 'ownerName', class: 'name' }] },
  { type: 'tool', label: 'Tool', stable_id: 'toolId', search: ['toolId'] },
  { type: 'shop', label: 'Shop', stable_id: 'shopId', search: ['shopId'] },
];
const RELATIONSHIPS = [
  { type: 'LINKS', from: 'maker', to: 'maker', stable_id: 'linkId', observed_at: 'seenAt', filterable: ['weight', 'note'] },
  { type: 'KNOWS', from: 'maker', to: 'maker' },
  { type: 'USES_TOOL', from: 'maker', to: 'tool', stable_id: 'useId' },
  { type: 'STOCKED_AT', from: 'tool', to: 'shop' },
];

function sourceOf(overrides: Record<string, unknown> = {}, entities: readonly unknown[] = ENTITIES) {
  const found = parseMapping(fileOf(baseSource({ id: 'demo', entities, relationships: RELATIONSHIPS, ...overrides })), 'neburyx.yaml').sources[0];
  if (found === undefined) throw new Error('no source');
  return found;
}

const step = (extra: Record<string, unknown> = {}) => ({ relationshipTypes: ['LINKS'], direction: 'out', arrivesAt: 'maker', ...extra });
const definition = (steps: readonly unknown[] = [step()]) => ({ anchorType: 'maker', steps });
const previewOf = (input: unknown, source = sourceOf()) => {
  const answer = previewOrProblems(input, source);
  if (answer.status !== 'ok') throw new Error('not ok');
  return answer.preview;
};

describe('the preview of an acceptable pattern', () => {
  it('names the start and each step by the display names of the types, the relationship types as the mapping names them and the direction in words', () => {
    const preview = previewOf(definition([step({ relationshipTypes: ['USES_TOOL'], arrivesAt: 'tool' }), step({ relationshipTypes: ['STOCKED_AT'], arrivesAt: 'shop', direction: 'out' })]));
    expect(preview.start).toEqual({ type: 'maker', name: 'Maker', text: 'Start: Maker' });
    expect(preview.steps.map((part) => part.text)).toEqual(['Step 1: follow USES_TOOL forward to Tool', 'Step 2: follow STOCKED_AT forward to Shop']);
    expect(previewOf(definition([step({ relationshipTypes: ['LINKS', 'KNOWS'], direction: 'both' })])).steps[0]?.text).toBe('Step 1: follow LINKS or KNOWS in either direction to Maker');
    expect(previewOf(definition([step({ direction: 'in' })])).steps[0]?.text).toBe('Step 1: follow LINKS backward to Maker');
    expect(patternPreviewResponseSchema.parse({ status: 'ok', preview })).toBeTruthy();
  });

  it('follows a display name the mapping gives, and writes no type name of its own', () => {
    const named = sourceOf({}, [{ ...ENTITIES[0], display: { name: 'Craftsperson' } }, ENTITIES[1], ENTITIES[2]]);
    const preview = previewOf(definition(), named);
    expect(preview.start.name).toBe('Craftsperson');
    expect(preview.steps[0]?.arrivesAt.name).toBe('Craftsperson');
    expect(preview.steps[0]?.text).toContain('to Craftsperson');
  });

  it.each([
    [{ max_hops: 2, max_page: 10, heavy_op_threshold: 300 }],
    [{ max_hops: 1, max_page: 1, heavy_op_threshold: 1 }],
    [{ max_hops: 3, max_page: 7, heavy_op_threshold: 4000 }],
  ])('states the limits of the source, as numbers and in words, and follows them when they change (%j)', (budgets) => {
    const preview = previewOf(definition(), sourceOf({ budgets }));
    expect(preview.bounds.hopLimit.value).toBe(budgets.max_hops);
    expect(preview.bounds.pageLimit.value).toBe(budgets.max_page);
    expect(preview.bounds.countCap.value).toBe(budgets.heavy_op_threshold);
    expect(preview.bounds.hopLimit.text).toContain(String(budgets.max_hops));
    expect(preview.bounds.pageLimit.text).toContain(String(budgets.max_page));
    expect(preview.bounds.countCap.text).toContain(String(budgets.heavy_op_threshold));
    expect(preview.bounds.hopLimit.text).toBe(`At most ${budgets.max_hops} ${budgets.max_hops === 1 ? 'step' : 'steps'} in a pattern`);
  });

  it('reads the limits from the same budgets the gate uses', () => {
    const source = sourceOf({ budgets: { max_hops: 3, max_page: 9, heavy_op_threshold: 321 } });
    const bounds = previewOf(definition(), source).bounds;
    const gate = budgetsFrom(source);
    expect([bounds.hopLimit.value, bounds.pageLimit.value, bounds.countCap.value]).toEqual([gate.maxHops, gate.maxPage, gate.countCap]);
  });
});

describe('a pattern with more steps than the source allows', () => {
  it.each([[1], [2], [3]])('is acceptable with exactly max_hops (%i) steps and a problem at steps with one more, in the validation and in the preview alike', (hops) => {
    const source = sourceOf({ budgets: { max_hops: hops } });
    const within = definition(Array.from({ length: hops }, () => step()));
    const over = definition(Array.from({ length: hops + 1 }, () => step()));
    expect(validatePattern(within, source)).toEqual([]);
    expect(previewOrProblems(within, source).status).toBe('ok');
    expect(validatePattern(over, source)).toEqual([{ path: ['steps'], code: 'too-many-hops' }]);
    expect(previewOrProblems(over, source)).toEqual({ status: 'invalid', problems: [{ path: ['steps'], code: 'too-many-hops' }] });
  });

  it('is a problem of the shape alone above four steps, whatever the source allows, and adds the other problems of the mapping to too-many-hops', () => {
    const source = sourceOf({ budgets: { max_hops: 1 } });
    const five = definition(Array.from({ length: 5 }, () => step()));
    expect(validatePattern(five, source)).toEqual([{ path: ['steps'], code: 'too-many' }]);
    const mixed = definition([step({ relationshipTypes: ['NOPE'] }), step()]);
    expect(validatePattern(mixed, source).map((problem) => problem.code)).toEqual(['too-many-hops', 'unknown-relationship-type']);
  });
});

describe('a pattern that does not validate', () => {
  it('answers the problems of the validation and no preview', () => {
    for (const input of [{}, definition([step({ relationshipTypes: ['NOPE'] })]), definition([step({ arrivesAt: 'nothing' })]), { anchorType: 'maker', steps: [] }, definition([step({ extra: 1 })])]) {
      const answer = previewOrProblems(input, sourceOf());
      expect(answer).toEqual({ status: 'invalid', problems: validatePattern(input, sourceOf()) });
      expect(answer).not.toHaveProperty('preview');
    }
  });
});

const text = (value: string) => ({ kind: 'text', value });
const neighbor = (property: string, rest: Record<string, unknown>) => ({ on: 'neighbor', property, ...rest });
const relationship = (property: string, rest: Record<string, unknown>) => ({ on: 'relationship', property, ...rest });
const conditionsOf = (conditions: readonly unknown[], source = sourceOf()) => previewOf(definition([step({ conditions })]), source).steps[0]?.conditions ?? [];

describe('the conditions of a step in words', () => {
  it('say what each applies to, the property as the mapping names it, the operator and the values: eq, in, and between with both ends or one', () => {
    const parts = conditionsOf([
      neighbor('grade', { op: 'eq', value: text('gold') }),
      neighbor('grade', { op: 'in', values: [text('gold'), text('silver')] }),
      relationship('weight', { op: 'between', from: { kind: 'number', value: 2 }, to: { kind: 'number', value: 9 } }),
      relationship('weight', { op: 'between', from: { kind: 'number', value: 2 } }),
      relationship('weight', { op: 'between', to: { kind: 'number', value: 9 } }),
    ]);
    expect(parts.map((part) => part.text)).toEqual(['Maker: grade is "gold"', 'Maker: grade is one of "gold", "silver"', 'LINKS: weight is between 2 and 9', 'LINKS: weight is from 2', 'LINKS: weight is up to 9']);
    expect(parts.map((part) => [part.on, part.op, part.appliesTo])).toEqual([['neighbor', 'eq', 'Maker'], ['neighbor', 'in', 'Maker'], ['relationship', 'between', 'LINKS'], ['relationship', 'between', 'LINKS'], ['relationship', 'between', 'LINKS']]);
  });

  it.each([
    [{ kind: 'text', value: 'gold' }, '"gold"'],
    [{ kind: 'number', value: 12.5 }, '12.5'],
    [{ kind: 'boolean', value: true }, 'true'],
    [{ kind: 'date', value: '2026-01-31' }, '2026-01-31'],
    [{ kind: 'dateTime', value: '2026-01-31T10:00:00Z' }, '2026-01-31T10:00:00Z'],
    [{ kind: 'localDateTime', value: '2026-01-31T10:00:00' }, '2026-01-31T10:00:00'],
    [{ kind: 'time', value: '10:00:00Z' }, '10:00:00Z'],
    [{ kind: 'localTime', value: '10:00:00' }, '10:00:00'],
  ])('gives a value of kind %j as %s and keeps its kind in the typed part', (value, words) => {
    const [part] = conditionsOf([neighbor('since', { op: 'eq', value })]);
    expect(part?.text).toBe(`Maker: since is ${words}`);
    expect(part?.values).toEqual([value]);
  });

  it('holds a value of 256 characters whole and answers a value of 257 with a problem and no preview', () => {
    const whole = 'x'.repeat(MAX_FILTER_TEXT);
    expect(conditionsOf([neighbor('grade', { op: 'eq', value: text(whole) })])[0]?.text).toContain(whole);
    const over = previewOrProblems(definition([step({ conditions: [neighbor('grade', { op: 'eq', value: text(`${whole}x`) })] })]), sourceOf());
    expect(over).toEqual({ status: 'invalid', problems: [{ path: ['steps', 0, 'conditions', 0, 'value', 'value'], code: 'bad-value' }] });
  });

  it('keeps a value with quotes, line breaks and markup as data, whole, in the part and in the words', () => {
    const hostile = 'a "b"\n<script>x</script> \\ `c`';
    const [part] = conditionsOf([neighbor('grade', { op: 'eq', value: text(hostile) })]);
    expect(part?.values).toEqual([text(hostile)]);
    expect(part?.text).toBe(`Maker: grade is "${hostile}"`);
    expect(JSON.parse(JSON.stringify(previewOf(definition([step({ conditions: [neighbor('grade', { op: 'eq', value: text(hostile) })] })])))).steps[0].conditions[0].values[0].value).toBe(hostile);
  });
});

describe('the window of a step in words', () => {
  it('says the days, or the two dates, in UTC, and the relationship types it applies to; a step with no window has none', () => {
    const days = previewOf(definition([step({ window: { days: 30 } }), step({ window: { days: 1 } })])).steps;
    expect(days.map((part) => part.window?.text)).toEqual(['Window on LINKS: the last 30 days and today (UTC)', 'Window on LINKS: the last 1 day and today (UTC)']);
    expect(days[0]?.window).toMatchObject({ appliesTo: ['LINKS'], notAppliedTo: [], days: 30 });
    expect(previewOf(definition()).steps[0]).not.toHaveProperty('window');
  });

  it('names apart the relationship types that carry no date in the mapping, which the window does not filter, and says so when it applies to none', () => {
    const mixed = previewOf(definition([step({ relationshipTypes: ['LINKS', 'KNOWS'], window: { from: '2026-01-01', to: '2026-01-31' } })])).steps[0]?.window;
    expect(mixed).toEqual({ appliesTo: ['LINKS'], notAppliedTo: ['KNOWS'], from: '2026-01-01', to: '2026-01-31', text: 'Window on LINKS: from 2026-01-01 to 2026-01-31, both included (UTC). The window does not apply to KNOWS: no date is declared for it' });
    const none = previewOf(definition([step({ relationshipTypes: ['KNOWS'], window: { days: 7 } })])).steps[0]?.window;
    expect(none).toEqual({ appliesTo: [], notAppliedTo: ['KNOWS'], days: 7, text: 'The window does not apply to KNOWS: no date is declared for it' });
  });
});

describe('the window of a step reads the rows that carry the step, as the run does', () => {
  const rows = [
    ...RELATIONSHIPS,
    { type: 'SEES', from: 'maker', to: 'maker', stable_id: 'seeId', observed_at: 'seenAt' },
    { type: 'SEES', from: 'maker', to: 'tool' },
    { type: 'OWNS', from: 'maker', to: 'tool', stable_id: 'ownId', observed_at: 'seenAt' },
    { type: 'OWNS', from: 'tool', to: 'maker' },
  ];
  const source = () => {
    const found = parseMapping(fileOf(baseSource({ id: 'demo', entities: ENTITIES, relationships: rows })), 'neburyx.yaml').sources[0];
    if (found === undefined) throw new Error('no source');
    return found;
  };
  const windowOf = (extra: Record<string, unknown>) => previewOf(definition([step({ window: { days: 7 }, ...extra })]), source()).steps[0]?.window;

  it('does not count a date a row has that does not carry the step: the type is dated on another pair of entity types and not on this one', () => {
    expect(windowOf({ relationshipTypes: ['SEES'], arrivesAt: 'tool' })).toMatchObject({ appliesTo: [], notAppliedTo: ['SEES'] });
    expect(windowOf({ relationshipTypes: ['SEES'], arrivesAt: 'maker' })).toMatchObject({ appliesTo: ['SEES'], notAppliedTo: [] });
  });

  it('says the same types a run says the window does not apply to', () => {
    const list = allowlistFromMapping(source());
    for (const extra of [{ relationshipTypes: ['SEES'], arrivesAt: 'tool' }, { relationshipTypes: ['SEES'], arrivesAt: 'maker' }, { relationshipTypes: ['OWNS'], arrivesAt: 'tool', direction: 'both' }, { relationshipTypes: ['OWNS'], arrivesAt: 'tool' }, { relationshipTypes: ['LINKS', 'KNOWS'] }]) {
      const preview = windowOf(extra);
      const run = patternRequestOf(list, patternParamsSchema.parse({ anchorType: 'maker', stableId: 'A-1', steps: [step({ ...extra, windowFrom: '2026-01-01T00:00:00Z', windowTo: '2026-02-01T00:00:00Z' })] }));
      expect(preview?.notAppliedTo).toEqual(run.untimedTypes);
      expect(preview?.appliesTo.length === 0).toBe(!run.windowApplied);
    }
  });

  it('puts a type in both lists when one row that carries the step has a date and another has none', () => {
    expect(windowOf({ relationshipTypes: ['OWNS'], arrivesAt: 'tool', direction: 'both' })).toMatchObject({ appliesTo: ['OWNS'], notAppliedTo: ['OWNS'] });
    expect(windowOf({ relationshipTypes: ['OWNS'], arrivesAt: 'tool', direction: 'out' })).toMatchObject({ appliesTo: ['OWNS'], notAppliedTo: [] });
  });
});

describe('a condition on personal data', () => {
  const pii = neighbor('ownerName', { op: 'eq', value: text('SENTINEL-PERSON') });

  it('is a problem, and the answer is invalid with no preview and no trace of the value, while masking is asked', () => {
    const answer = previewOrProblems(definition([step({ conditions: [pii] })]), sourceOf(), { mask: true });
    expect(answer).toEqual({ status: 'invalid', problems: [{ path: ['steps', 0, 'conditions', 0, 'property'], code: 'personal-data-masked', property: 'maker.ownerName' }] });
    expect(JSON.stringify(answer)).not.toContain('SENTINEL-PERSON');
  });

  it('shows the value when masking is not asked, as Expand does', () => {
    const answer = previewOrProblems(definition([step({ conditions: [pii] })]), sourceOf());
    expect(answer.status).toBe('ok');
    expect(JSON.stringify(answer)).toContain('SENTINEL-PERSON');
    expect(JSON.stringify(previewOrProblems(definition([step({ conditions: [pii] })]), sourceOf(), { mask: false }))).toContain('SENTINEL-PERSON');
  });

  it('leaves a value of a property that is not personal data visible while masking is asked', () => {
    const answer = previewOrProblems(definition([step({ conditions: [neighbor('grade', { op: 'eq', value: text('gold') })] })]), sourceOf(), { mask: true });
    expect(JSON.stringify(answer)).toContain('gold');
  });
});

describe('the preview of a fan, a time order and a cycle', () => {
  it('says each in the words of the approved frames in the sentence of its step, and as a typed part', () => {
    const preview = previewOf(definition([step({ fan: { atLeast: 3 } }), step({ after: 'previous', direction: 'in' }), step({ closesAtAnchor: true })]));
    expect(preview.steps[0]?.text).toBe('Step 1: follow LINKS forward to at least 3 other Makers');
    expect(preview.steps[0]).toMatchObject({ fan: { atLeast: 3, direction: 'out', text: 'at least 3 other Makers' } });
    expect(preview.steps[0]).not.toHaveProperty('timeOrder');
    expect(preview.steps[1]?.text).toBe('Step 2: follow LINKS backward to Maker, after the previous step (by seenAt)');
    expect(preview.steps[1]).toMatchObject({ timeOrder: { properties: ['seenAt'], previousProperties: ['seenAt'], text: 'after the previous step (by seenAt)' } });
    expect(preview.steps[2]?.text).toBe('Step 3: follow LINKS forward and close back at the start Maker');
    expect(preview.steps[2]).toMatchObject({ closesAtAnchor: { type: 'maker', name: 'Maker', text: 'close back at the start Maker' } });
    expect(patternPreviewResponseSchema.safeParse({ status: 'ok', preview }).success).toBe(true);
  });

  it('says the delay of an ordered step in the unit it was written, in the sentence of the step and in the typed part of its order', () => {
    const words: [Record<string, number>, string, string, number][] = [
      [{ hours: 24 }, 'within 24 hours', 'hours', 24],
      [{ minutes: 90 }, 'within 90 minutes', 'minutes', 90],
      [{ days: 3 }, 'within 3 days', 'days', 3],
      [{ hours: 1 }, 'within 1 hour', 'hours', 1],
    ];
    for (const [within, text, unit, amount] of words) {
      const preview = previewOf(definition([step(), step({ after: 'previous', within })]));
      expect(preview.steps[1]?.text, text).toBe(`Step 2: follow LINKS forward to Maker, after the previous step, ${text} (by seenAt)`);
      expect(preview.steps[1]?.timeOrder, text).toEqual({ properties: ['seenAt'], previousProperties: ['seenAt'], within: { unit, amount, text }, text: `after the previous step, ${text}` });
      expect(patternPreviewResponseSchema.safeParse({ status: 'ok', preview }).success, text).toBe(true);
    }
  });

  it('says a delay beside a closing and a fan, and leaves an order with no delay as it was', () => {
    const preview = previewOf(definition([step(), step({ closesAtAnchor: true, after: 'previous', fan: { atLeast: 3 }, within: { hours: 24 } })]));
    expect(preview.steps[1]?.text).toBe('Step 2: follow LINKS forward and close back at the start Maker with at least 3 other Makers to choose from, after the previous step, within 24 hours (by seenAt)');
    const plain = previewOf(definition([step(), step({ after: 'previous' })]));
    expect(plain.steps[1]?.timeOrder).not.toHaveProperty('within');
  });

  it('answers the problem and no preview for a delay on a step that is not ordered', () => {
    expect(previewOrProblems(definition([step(), step({ within: { hours: 24 } })]), sourceOf())).toEqual({ status: 'invalid', problems: [{ path: ['steps', 1, 'within'], code: 'bad-value' }] });
  });

  it('says every kind a step carries in its sentence: a closing with an order and a fan keeps both', () => {
    const preview = previewOf(definition([step(), step({ closesAtAnchor: true, after: 'previous', fan: { atLeast: 3 } })]));
    expect(preview.steps[1]?.text).toBe('Step 2: follow LINKS forward and close back at the start Maker with at least 3 other Makers to choose from, after the previous step (by seenAt)');
  });

  it('puts the fan of a later step on its own arrival type', () => {
    const preview = previewOf(definition([step({ relationshipTypes: ['USES_TOOL'], arrivesAt: 'tool' }), step({ relationshipTypes: ['USES_TOOL'], direction: 'in', fan: { atLeast: 4 } })]));
    expect(preview.steps[1]?.text).toBe('Step 2: follow USES_TOOL backward to at least 4 other Makers');
  });

  it('answers the problems and no preview when a new field is not acceptable', () => {
    expect(previewOrProblems(definition([step(), step({ relationshipTypes: ['KNOWS'], after: 'previous' })]), sourceOf())).toEqual({ status: 'invalid', problems: [{ path: ['steps', 1, 'after'], code: 'time-not-mapped' }] });
    expect(previewOrProblems(definition([step({ fan: { atLeast: 501 } })]), sourceOf())).toEqual({ status: 'invalid', problems: [{ path: ['steps', 0, 'fan', 'atLeast'], code: 'over-ceiling' }] });
    expect(previewOrProblems(definition([step({ closesAtAnchor: true })]), sourceOf())).toEqual({ status: 'invalid', problems: [{ path: ['steps', 0, 'closesAtAnchor'], code: 'bad-value' }] });
  });

  it('leaves every step of a definition saved before the extension as it was: no part of the new kinds', () => {
    const preview = previewOf(definition([step({ window: { days: 7 } }), step({ direction: 'both' })]));
    for (const entry of preview.steps) for (const part of ['fan', 'timeOrder', 'closesAtAnchor']) expect(entry).not.toHaveProperty(part);
  });
});
