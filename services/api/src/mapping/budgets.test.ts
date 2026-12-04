import { describe, expect, it } from 'vitest';
import { budgetsFrom } from '../gate/assemble.js';
import { DEFAULT_BUDGETS } from '../gate/budgets.js';
import { FULL_MASK } from '../gate/redact/mask.js';
import { baseSource, expectRefused, fileOf, firstSource, load } from '../testing/mapping.js';
import { BUDGET_DEFAULTS, budgetsSchema, resolveBudgets, VALUE_BYTES_CEILING, VALUE_BYTES_DEFAULT, VALUE_BYTES_MINIMUM } from './budgets.js';
import { parseMapping } from './load.js';

const FIELD = 'sources[0].budgets.max_value_bytes';
const withBound = (bytes: unknown) => baseSource({ budgets: { max_value_bytes: bytes } });

describe('the value byte bound a mapping refuses', () => {
  it('refuses a bound above the ceiling, naming the key and not the value', () => {
    const issue = expectRefused(withBound(VALUE_BYTES_CEILING + 1), FIELD, `must be at most ${VALUE_BYTES_CEILING}`);
    expect(issue.reason).not.toContain(String(VALUE_BYTES_CEILING + 1));
  });

  it.each([
    ['one byte under the minimum', VALUE_BYTES_MINIMUM - 1, `must be at least ${VALUE_BYTES_MINIMUM}`],
    ['zero', 0, `must be at least ${VALUE_BYTES_MINIMUM}`],
    ['a negative number', -VALUE_BYTES_DEFAULT, `must be at least ${VALUE_BYTES_MINIMUM}`],
    ['a fraction', VALUE_BYTES_MINIMUM + 0.5, 'must be int'],
    ['text', 'large', 'must be number'],
  ])('refuses %s', (_name, bytes, reason) => {
    expectRefused(withBound(bytes), FIELD, reason);
  });

  it('takes the minimum from the full mask, so a masked value always fits', () => {
    expect(VALUE_BYTES_MINIMUM).toBe(Buffer.byteLength(FULL_MASK, 'utf8'));
    expect(VALUE_BYTES_MINIMUM).toBe(18);
  });
});

describe('the value byte bound a mapping loads', () => {
  it('loads a bound exactly at the minimum and exactly at the ceiling', () => {
    expect(firstSource(load(withBound(VALUE_BYTES_MINIMUM))).budgets.maxValueBytes).toBe(VALUE_BYTES_MINIMUM);
    expect(firstSource(load(withBound(VALUE_BYTES_CEILING))).budgets.maxValueBytes).toBe(VALUE_BYTES_CEILING);
    expect(budgetsSchema.safeParse({ max_value_bytes: VALUE_BYTES_CEILING }).success).toBe(true);
  });

  it('gives a gate assembled from a mapping with no bound the default, below the ceiling, as the test and export budgets carry it', () => {
    expect(budgetsFrom(firstSource(load(baseSource()))).maxValueBytes).toBe(VALUE_BYTES_DEFAULT);
    expect(VALUE_BYTES_DEFAULT).toBeLessThan(VALUE_BYTES_CEILING);
    expect(VALUE_BYTES_DEFAULT).toBeGreaterThanOrEqual(VALUE_BYTES_MINIMUM);
    expect(DEFAULT_BUDGETS.maxValueBytes).toBe(VALUE_BYTES_DEFAULT);
    expect(BUDGET_DEFAULTS.maxValueBytes).toBe(VALUE_BYTES_DEFAULT);
    expect('maxValueBytes' in resolveBudgets(undefined)).toBe(false);
  });

  it('gives each source of one mapping its own bound', () => {
    const mapping = parseMapping(fileOf(baseSource({ id: 'first', budgets: { max_value_bytes: VALUE_BYTES_MINIMUM } }), baseSource({ id: 'second' })), 'neburyx.yaml');
    expect(mapping.sources.map((source) => [source.id, budgetsFrom(source).maxValueBytes])).toEqual([
      ['first', VALUE_BYTES_MINIMUM],
      ['second', VALUE_BYTES_DEFAULT],
    ]);
  });

  it('leaves the hash of a source that sets no bound as it was, and changes it when one is set', () => {
    const unset = firstSource(load(baseSource()));
    expect('maxValueBytes' in unset.budgets).toBe(false);
    expect(firstSource(load(withBound(VALUE_BYTES_MINIMUM))).configHash).not.toBe(unset.configHash);
  });
});
