import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FULL_MASK, patternDefinitionSchema, type PatternProblem, type PatternValidateRequest, type PatternValidateResponse } from '@neburyx/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiResult } from '../../api/client.js';
import { listed, openPatterns, patternsWorkspace, settle } from '../patterns-kit.js';
import { afterDebounce, conditionRow, conditionsProfile, editRow, openStep, rowField, stepCard, stepTab } from './builder-kit.js';

vi.setConfig({ testTimeout: 20_000 });
beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 1 }));
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.useRealTimers();
});

const ID = '0192f000-0000-7000-8000-000000000001';
/** A value the person typed once, which no request may hold while its property is masked. */
const TYPED = 'typed-secret';
const text = (value: string) => ({ kind: 'text' as const, value });
const secret = (value = TYPED) => ({ on: 'neighbor', property: 'b-secret', op: 'eq', value: text(value) });
const named = { on: 'neighbor', property: 'b-name', op: 'eq', value: text('ann') };
const definitionOf = (...conditions: readonly unknown[]) => ({ anchorType: 'c-a', steps: [{ relationshipTypes: ['k-6'], direction: 'out', arrivesAt: 'c-b', conditions }] });

/** What the server answers: each condition on the masked property is a problem while the request is masked. */
const answerTo = (request: PatternValidateRequest, masked: boolean, others: readonly PatternProblem[] = []): ApiResult<PatternValidateResponse> => {
  const definition = patternDefinitionSchema.parse(request.definition);
  const problems: PatternProblem[] = definition.steps.flatMap((step, stepIndex) =>
    (step.conditions ?? []).flatMap((condition, at) => (masked && condition.property === 'b-secret' ? [{ path: ['steps', stepIndex, 'conditions', at, 'property'], code: 'personal-data-masked' as const, property: 'c-b.b-secret' }] : [])),
  );
  const all = [...problems, ...others];
  return { ok: true, value: all.length === 0 ? { status: 'ok' } : { status: 'invalid', problems: all } };
};

interface Options {
  /** `revealed` is a source a policy masks whose person turned the mask off; `none` is a source with no policy and the mask off. */
  readonly mask?: 'switch' | 'policy' | 'revealed' | 'none';
  readonly steps?: readonly unknown[];
  readonly others?: readonly PatternProblem[];
  readonly validate?: (request: PatternValidateRequest) => Promise<ApiResult<PatternValidateResponse>>;
}

/** Opens a stored pattern of the person's own for a change, under the masking asked for. */
async function changing(conditions: readonly unknown[], { mask = 'policy', steps, others, validate }: Options = {}) {
  const items = [listed({ id: ID, name: 'Alpha', definition: steps === undefined ? definitionOf(...conditions) : { anchorType: 'c-a', steps } })];
  const kit = await patternsWorkspace({
    profile: async () => ({ ok: true, value: conditionsProfile() }),
    patterns: { listPatterns: async () => ({ ok: true, value: { items, nextCursor: null } }) },
    validate: validate ?? (async (request) => answerTo(request, request.mask === true, others)),
  });
  act(() => {
    if (mask === 'policy') kit.state.lockMask('a');
    if (mask === 'switch') kit.state.setMask(true);
    if (mask === 'revealed') {
      kit.state.setMaskRules(new Map([['a', 'revealable']]));
      kit.state.setMask(false);
    }
  });
  await settle();
  await openPatterns();
  await userEvent.click(screen.getByRole('button', { name: 'More: Alpha' }));
  await userEvent.click(screen.getByRole('menuitem', { name: 'Change' }));
  await settle();
  await afterDebounce();
  return kit;
}

const builder = (): HTMLElement => screen.getByRole('region', { name: 'Change pattern: Alpha' });
const sent = (kit: Awaited<ReturnType<typeof changing>>): string => JSON.stringify([kit.validations, kit.previews, kit.patternCalls.filter((call) => call.method !== 'listPatterns').map((call) => call.args[0])]);
const previewOff = (): boolean => within(builder()).getByRole('button', { name: 'Preview' }).hasAttribute('disabled');
const says = (words: string | RegExp): boolean => within(builder()).queryAllByText(words).length > 0;

describe('a stored condition on a masked property', () => {
  it('is asked about with its property and place and the mask in place of what was typed, and is no problem of the mapping', async () => {
    const kit = await changing([named, secret()]);
    expect(kit.validations.at(-1)?.definition).toMatchObject({ steps: [{ conditions: [named, { on: 'neighbor', property: 'b-secret', op: 'eq', value: text(FULL_MASK) }] }] });
    expect(sent(kit)).not.toContain(TYPED);
    expect(says(/the mapping does not follow|is not available/)).toBe(false);
    expect(previewOff()).toBe(true);
    expect(kit.previews).toHaveLength(0);
  });

  it('keeps preview off even when the source answers that the stand-in is fine', async () => {
    await changing([secret()], { validate: async () => ({ ok: true, value: { status: 'ok' } }) });
    expect(previewOff()).toBe(true);
    expect(says('The mapping can follow this pattern')).toBe(false);
  });

  it('leaves a problem of the mapping elsewhere in the draft to be shown as before', async () => {
    await changing([secret(), { on: 'neighbor', property: 'gone', op: 'eq', value: text('x') }]);
    expect(says('Step 1: the condition on gone is not available on C-B.')).toBe(true);
    await openStep(1, 'Conditions');
    expect(within(conditionRow(1, 1)).getByRole('alert').textContent).toBe('B-secret is masked for your role. Remove this condition, or ask an administrator to change your access.');
  });

  it('is checked again with the values as typed once it is removed, and no answer for the earlier draft is shown', async () => {
    let release: (() => void) | undefined;
    const kit = await changing([named, secret()], {
      validate: (request) =>
        JSON.stringify(request.definition).includes('b-secret') ? new Promise((resolve) => (release = () => resolve(answerTo(request, true)))) : Promise.resolve(answerTo(request, true)),
    });
    await openStep(1, 'Conditions');
    await userEvent.click(within(conditionRow(1, 2)).getByRole('button', { name: /^Remove condition: / }));
    await afterDebounce();
    await act(async () => release?.());
    expect(kit.validations.at(-1)?.definition).toMatchObject({ steps: [{ conditions: [named] }] });
    expect(says('The mapping can follow this pattern')).toBe(true);
    expect(says(/b-secret is masked for your role/i)).toBe(false);
  });
});

describe('a stored pattern opened before the profile has arrived', () => {
  it.each(['Change', 'Change pattern'] as const)('takes six bullets on a property that is not personal as the value it is, once the profile says so (%s)', async (way) => {
    let arrive: (() => void) | undefined;
    const bullets = { on: 'neighbor', property: 'b-name', op: 'eq', value: text(FULL_MASK) };
    const unavailable = way === 'Change pattern' ? { availability: { status: 'unavailable' as const, reasons: [{ code: 'unknown-property' as const }] } } : {};
    const items = [listed({ id: ID, name: 'Alpha', definition: definitionOf(bullets), ...unavailable })];
    const kit = await patternsWorkspace({
      profile: () => new Promise((resolve) => (arrive = () => resolve({ ok: true, value: conditionsProfile() }))),
      patterns: { listPatterns: async () => ({ ok: true, value: { items, nextCursor: null } }) },
    });
    act(() => kit.state.lockMask('a'));
    await settle();
    await openPatterns();
    if (way === 'Change') {
      await userEvent.click(screen.getByRole('button', { name: 'More: Alpha' }));
      await userEvent.click(screen.getByRole('menuitem', { name: 'Change' }));
    } else await userEvent.click(screen.getByRole('button', { name: 'Change pattern' }));
    await settle();
    await act(async () => arrive?.());
    await settle();
    await afterDebounce();
    await openStep(1, 'Conditions');
    expect(within(conditionRow(1, 1)).getByText(`b-name is ${FULL_MASK}`)).toBeTruthy();
    expect(within(conditionRow(1, 1)).queryByText('The value was hidden from you. Type it again.')).toBeNull();
    expect(kit.validations.at(-1)?.definition).toMatchObject({ steps: [{ conditions: [bullets] }] });
  });
});

describe('masked conditions beyond one step', () => {
  const step = (direction: string, arrivesAt: string, conditions: readonly unknown[], types = ['k-6']) => ({ relationshipTypes: types, direction, arrivesAt, conditions });

  it('lists one for each step that holds one, and sends no typed value', async () => {
    const kit = await changing([], { steps: [step('out', 'c-b', [secret()]), step('in', 'c-a', []), step('out', 'c-b', [secret('other-typed')])] });
    expect(says('2 conditions use properties your role cannot see. Preview is off.')).toBe(true);
    expect(stepTab(1).textContent).toBe('Step 1 !');
    expect(stepTab(2).textContent).toBe('Step 2');
    expect(stepTab(3).textContent).toBe('Step 3 !');
    expect(sent(kit)).not.toContain(TYPED);
    expect(sent(kit)).not.toContain('other-typed');
  });

  it('stays listed and marked beside a step the mapping no longer follows, and the break is shown as before', async () => {
    const kit = await changing([], { steps: [step('out', 'c-b', [secret()]), step('out', 'c-c', [], ['k-gone'])] });
    const list = within(builder()).getByRole('group', { name: 'Your role cannot use this pattern yet' });
    expect(within(list).getByText('Step 1 · Conditions: b-secret is masked for your role.')).toBeTruthy();
    expect(stepTab(1).textContent).toBe('Step 1 !');
    expect(stepTab(2).textContent).toBe('Step 2 !');
    expect(says(/k-gone/)).toBe(true);
    expect(previewOff()).toBe(true);
    expect(sent(kit)).not.toContain(TYPED);
  });

  it('keeps its note while another row is not yet finished, with nothing asked', async () => {
    const kit = await changing([secret()]);
    const asked = kit.validations.length;
    await openStep(1, 'Conditions');
    await userEvent.click(within(stepCard(1)).getByRole('button', { name: '+ Add condition' }));
    await userEvent.click(within(screen.getByRole('menu')).getAllByRole('menuitem')[0] ?? document.body);
    await afterDebounce();
    expect(kit.validations).toHaveLength(asked);
    expect(within(conditionRow(1, 1)).getByRole('alert').textContent).toContain('masked for your role');
    expect(previewOff()).toBe(true);
    expect(sent(kit)).not.toContain(TYPED);
  });

  it('moves the focus with every Show, also between two rows of the tab already open', async () => {
    await changing([secret(), secret('other')]);
    for (const [problem, row] of [[1, 1], [2, 2], [1, 1]] as const) {
      await userEvent.click(screen.getByRole('button', { name: `Show problem ${problem}` }));
      await settle();
      expect(conditionRow(1, row).contains(document.activeElement)).toBe(true);
    }
  });
});

describe('a stored condition whose value was withheld', () => {
  const withheld = [secret(FULL_MASK)];

  it('is never sent as a filter after a reveal: it says to type it again, and is checked with what was typed', async () => {
    const kit = await changing(withheld, { mask: 'revealed' });
    await openStep(1, 'Conditions');
    expect(within(conditionRow(1, 1)).getByText(`b-secret is ${FULL_MASK}`)).toBeTruthy();
    expect(within(conditionRow(1, 1)).getByText('The value was hidden from you. Type it again.')).toBeTruthy();
    expect(kit.validations).toHaveLength(0);
    expect(previewOff()).toBe(true);
    await editRow(1, 1);
    expect(rowField(1, 1, 'Value')).toHaveProperty('value', '');
    fireEvent.change(rowField(1, 1, 'Value'), { target: { value: 'new-one' } });
    await afterDebounce();
    expect(kit.validations.at(-1)?.definition).toMatchObject({ steps: [{ conditions: [secret('new-one')] }] });
  });

  it('is not released by choosing another property or kind with nothing typed, and Cancel puts it back after typing', async () => {
    const kit = await changing(withheld, { mask: 'revealed' });
    await editRow(1, 1);
    await userEvent.selectOptions(rowField(1, 1, 'Property'), 'neighbor:b-name');
    await userEvent.selectOptions(rowField(1, 1, 'Kind of value'), 'text');
    await afterDebounce();
    expect(kit.validations).toHaveLength(0);
    expect(previewOff()).toBe(true);
    fireEvent.change(rowField(1, 1, 'Value'), { target: { value: 'ann' } });
    await userEvent.click(within(conditionRow(1, 1)).getByRole('button', { name: 'Cancel' }));
    await afterDebounce();
    expect(within(conditionRow(1, 1)).getByText(`b-secret is ${FULL_MASK}`)).toBeTruthy();
    expect(previewOff()).toBe(true);
    expect(JSON.stringify(kit.patternCalls.filter((call) => call.method !== 'listPatterns'))).toBe('[]');
  });

  it('is any other value where no policy masks the source: six bullets typed once are a value', async () => {
    const kit = await changing(withheld, { mask: 'none' });
    await openStep(1, 'Conditions');
    expect(within(conditionRow(1, 1)).queryByText('The value was hidden from you. Type it again.')).toBeNull();
    expect(kit.validations.at(-1)?.definition).toMatchObject({ steps: [{ conditions: [secret(FULL_MASK)] }] });
    expect(previewOff()).toBe(false);
  });

  it('is asked about with one stand-in in place of a range of stored values', async () => {
    const kit = await changing([{ on: 'neighbor', property: 'b-secret', op: 'between', from: text(FULL_MASK), to: text(FULL_MASK) }]);
    expect(kit.validations.at(-1)?.definition).toMatchObject({ steps: [{ conditions: [secret(FULL_MASK)] }] });
    expect(previewOff()).toBe(true);
  });

  it('takes a value typed for another property once its property is changed, and never the mask', async () => {
    const kit = await changing(withheld);
    await editRow(1, 1);
    await userEvent.selectOptions(rowField(1, 1, 'Property'), 'neighbor:b-name');
    expect(rowField(1, 1, 'Value')).toHaveProperty('value', '');
    fireEvent.change(rowField(1, 1, 'Value'), { target: { value: 'ann' } });
    await afterDebounce();
    expect(kit.validations.at(-1)?.definition).toMatchObject({ steps: [{ conditions: [named] }] });
    expect(previewOff()).toBe(false);
    await userEvent.click(within(builder()).getByRole('button', { name: 'Preview' }));
    await settle();
    await afterDebounce();
    expect(JSON.stringify(kit.previews)).not.toContain(FULL_MASK);
  });
});

describe('the words of a refused condition', () => {
  it('names the role where a policy holds masking on, marks the step and the tab, and says when access was checked only after the answer', async () => {
    let release: (() => void) | undefined;
    await changing([secret()], { validate: (request) => new Promise((resolve) => (release = () => resolve(answerTo(request, true)))) });
    expect(says(/Checked against your access/)).toBe(false);
    await act(async () => release?.());
    expect(says('1 condition uses a property your role cannot see. Preview is off.')).toBe(true);
    const list = within(builder()).getByRole('group', { name: 'Your role cannot use this pattern yet' });
    expect(within(list).getByText('Step 1 · Conditions: b-secret is masked for your role.')).toBeTruthy();
    expect(says(/^Checked against your access at \d\d:\d\d UTC\.$/)).toBe(true);
    expect(stepTab(1).textContent).toBe('Step 1 !');
    await openStep(1, 'Conditions');
    expect(within(stepCard(1)).getByRole('tab', { name: /^Conditions/ }).textContent).toBe('Conditions · 1 !');
    expect(within(conditionRow(1, 1)).getAllByRole('alert').map((note) => note.textContent)).toEqual(['B-secret is masked for your role. Remove this condition, or ask an administrator to change your access.']);
    expect(within(conditionRow(1, 1)).getByText(`b-secret is ${TYPED}`)).toBeTruthy();
  });

  it('speaks of masking and not of the role where the person turned it on, and counts several', async () => {
    await changing([secret(), secret('other')], { mask: 'switch' });
    expect(says('2 conditions use masked properties. Preview is off.')).toBe(true);
    expect(within(builder()).getByRole('group', { name: 'This pattern cannot be used while masking is on' })).toBeTruthy();
    expect(says(/^Checked by the source at /)).toBe(true);
    await openStep(1, 'Conditions');
    expect(within(conditionRow(1, 1)).getByRole('alert').textContent).toBe('B-secret is masked while masking is on. Remove this condition, or turn masking off.');
    expect(builder().textContent).not.toContain('your role cannot');
    expect(builder().textContent).not.toContain('masked for your role');
  });

  it('does not say the mapping cannot follow a masked condition beside a problem of another kind', async () => {
    await changing([secret(), named], { others: [{ path: ['steps', 0, 'conditions', 1, 'property'], code: 'not-filterable' }] });
    expect(within(builder()).getByRole('group', { name: 'This pattern cannot be used yet' })).toBeTruthy();
    expect(says('2 problems from the source. Preview is off.')).toBe(true);
    expect(says('The mapping cannot follow this pattern yet')).toBe(false);
  });

  it('does not tell a person who may not turn masking off to turn it off', async () => {
    await changing([secret()]);
    await openStep(1, 'Conditions');
    expect(within(stepCard(1)).getByText('1 property is masked for your role: it is not offered in conditions, and matches show it masked.')).toBeTruthy();
    await userEvent.click(within(stepCard(1)).getByRole('button', { name: '+ Add condition' }));
    expect(screen.getByText('1 personal-data property hidden (masked for your role)')).toBeTruthy();
    expect(builder().textContent).not.toContain('Turn masking off');
  });

  it('lets the condition Show put the focus on be replaced with the keyboard', async () => {
    const kit = await changing([secret()]);
    await userEvent.click(screen.getByRole('button', { name: 'Show problem 1' }));
    await settle();
    await userEvent.keyboard('{Enter}');
    expect(document.activeElement).toBe(rowField(1, 1, 'Property'));
    await userEvent.selectOptions(rowField(1, 1, 'Property'), 'neighbor:b-name');
    await userEvent.tripleClick(rowField(1, 1, 'Value'));
    await userEvent.keyboard('ann');
    await afterDebounce();
    expect(kit.validations.at(-1)?.definition).toMatchObject({ steps: [{ conditions: [named] }] });
    expect(previewOff()).toBe(false);
  });

  it('puts the focus on the condition with Show, from where it can be removed with the keyboard', async () => {
    await changing([named, secret()]);
    await userEvent.click(screen.getByRole('button', { name: 'Show problem 1' }));
    await settle();
    expect(conditionRow(1, 2).contains(document.activeElement)).toBe(true);
    await userEvent.tab();
    expect(document.activeElement?.getAttribute('aria-label')).toBe(`Remove condition: b-secret is ${TYPED}`);
    await userEvent.keyboard('{Enter}');
    await afterDebounce();
    expect(says('The mapping can follow this pattern')).toBe(true);
  });
});
