import { describe, expect, it } from 'vitest';
import { resultOf } from './report.js';
import { scoredOf, type Scored } from './score.js';
import type { Question } from './questions.js';

const plan: Question = { id: 'p', wording: 'w', expect: { intent: 'byId', entities: { id: 'T-1' } } };
const numbered: Question = { id: 'n', wording: 'w', expect: { intent: 'byId', entities: { id: '1' } } };
const refusal: Question = { id: 'r', wording: 'w', expect: 'refuse' };

type Answer = Parameters<typeof scoredOf>[2];
const verdictOf = (question: Question, answer: Answer): { readonly miss?: string; readonly unsupported: boolean } => {
  const scored = scoredOf('set/q', question, answer);
  return { ...(scored.miss === undefined ? {} : { miss: scored.miss }), unsupported: scored.unsupported };
};

describe('the verdict on one question', () => {
  it('is right for the expected intent with exactly the expected entities', () => {
    expect(verdictOf(plan, { ok: true, intent: 'byId', entities: { id: 'T-1' } })).toEqual({ unsupported: false });
  });

  it.each([
    ['another intent', { ok: true as const, intent: 'pair', entities: { id: 'T-1' } }, 'wrong-intent'],
    ['another value', { ok: true as const, intent: 'byId', entities: { id: 'T-2' } }, 'wrong-entities'],
    ['a value that differs only by surrounding whitespace', { ok: true as const, intent: 'byId', entities: { id: ' T-1' } }, 'wrong-entities'],
    ['an extra entity', { ok: true as const, intent: 'byId', entities: { id: 'T-1', more: 'x' } }, 'wrong-entities'],
    ['a renamed entity', { ok: true as const, intent: 'byId', entities: { other: 'T-1' } }, 'wrong-entities'],
    ['a refusal of the classifier', { ok: false as const, cause: 'bad-reply' as const }, 'bad-reply'],
    ['no answer at all', undefined, 'no-reply'],
  ])('is a miss for %s, with its cause', (_name, answer, cause) => {
    expect(verdictOf(plan, answer).miss).toBe(cause);
  });

  it('never takes a number for the text of it', () => {
    expect(verdictOf(numbered, { ok: true, intent: 'byId', entities: { id: 1 } as unknown as Record<string, string> }).miss).toBe('wrong-entities');
    expect(verdictOf(numbered, { ok: true, intent: 'byId', entities: { id: '1' } }).miss).toBeUndefined();
  });

  it('counts a plan question answered no-intent as a miss and as unsupported', () => {
    expect(verdictOf(plan, { ok: false, cause: 'no-intent' })).toEqual({ miss: 'no-intent', unsupported: true });
  });

  it('refuses a refusal question only with the cause no-intent', () => {
    expect(verdictOf(refusal, { ok: false, cause: 'no-intent' })).toEqual({ unsupported: false });
    expect(verdictOf(refusal, { ok: false, cause: 'model-failed' }).miss).toBe('model-failed');
    expect(verdictOf(refusal, { ok: false, cause: 'unknown-intent' }).miss).toBe('unknown-intent');
    expect(verdictOf(refusal, { ok: true, intent: 'byId', entities: { id: 'T-1' } }).miss).toBe('answered');
  });
});

const entry = (name: string, expectation: 'plan' | 'refuse', miss?: string): Scored =>
  expectation === 'plan'
    ? scoredOf(name, plan, miss === undefined ? { ok: true, intent: 'byId', entities: { id: 'T-1' } } : { ok: true, intent: 'pair', entities: { id: 'T-1' } })
    : scoredOf(name, refusal, miss === undefined ? { ok: false, cause: 'no-intent' } : { ok: true, intent: 'byId', entities: { id: 'T-1' } });
const plans = (right: number, wrong: number) => [...Array.from({ length: right }, (_u, i) => entry(`r${i}`, 'plan')), ...Array.from({ length: wrong }, (_u, i) => entry(`w${i}`, 'plan', 'wrong-intent'))];

describe('the targets', () => {
  it.each([
    [0, 0],
    [12, 0],
    [13, 1],
    [20, 1],
    [27, 2],
    [100, 8],
  ])('allow floor(8%% of %i plans) = %i misses', (plans, allowed) => {
    expect(resultOf(plans === 0 ? [] : Array.from({ length: plans }, (_u, i) => entry(`r${i}`, 'plan')), false).plans.allowedMisses).toBe(allowed);
  });

  it('allow, for every number of plans from 0 to 500, the whole number of 8 in every 100', () => {
    for (let count = 0; count <= 500; count += 1) {
      const result = resultOf(Array.from({ length: count }, (_u, i) => entry(`r${i}`, 'plan')), false);
      expect(result.plans.allowedMisses, `${count} plans`).toBe(Math.floor((count * 8) / 100));
    }
  });

  it('counts a set with no plan question as no plans, with no misses allowed', () => {
    expect(resultOf([], false)).toMatchObject({ refusals: { total: 0, refused: 0 }, plans: { total: 0, right: 0, allowedMisses: 0 }, targetsMet: true });
  });

  it('is met with every refusal refused and 25 of 27 plans right, and not with 24 of 27', () => {
    expect(resultOf([...plans(25, 2), entry('x', 'refuse')], false).targetsMet).toBe(true);
    expect(resultOf([...plans(24, 3), entry('x', 'refuse')], false).targetsMet).toBe(false);
  });

  it('is not met when one refusal is answered', () => {
    expect(resultOf([...plans(27, 0), entry('x', 'refuse', 'answered')], false).targetsMet).toBe(false);
  });

  it('is met with 19 of 20 plans and not with 18 of 20, as the old target said', () => {
    expect(resultOf(plans(19, 1), false).targetsMet).toBe(true);
    expect(resultOf(plans(18, 2), false).targetsMet).toBe(false);
  });
});
