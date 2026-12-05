import type { GraphNode, GraphProperty } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { choicesOf, choiceTextOf, satisfies, type ChoiceCondition } from './property-filter.js';
import { node, ref } from './test-data.js';

const prop = (key: string, value: unknown, masked = false): GraphProperty => ({ key, value, dataClass: 'text', masked });
const cut = (value: unknown, masked = false): GraphProperty => ({ ...prop('p', value, masked), truncated: { limit: 1024 } });
const held = (id: string, ...properties: GraphProperty[]): GraphNode => ({ ...node('a', id), ref: ref('a', 'k', id), display: { title: id, type: 'k' }, properties });
const condition: ChoiceCondition = { on: 'entity', type: 'k', property: 'p', kind: 'text', op: 'in', values: ['Dear'] };

describe('an exact filter and a cut value', () => {
  it('never lists a cut or left-out value as a choice, and a cut start never equals the same whole text', () => {
    expect(choiceTextOf(cut('Dear'))).toBeUndefined();
    expect(choiceTextOf(cut(undefined))).toBeUndefined();
    expect(choiceTextOf(prop('p', 'Dear'))).toBe('Dear');
  });

  it('never matches a cut value, even when its kept start is a chosen value', () => {
    expect(satisfies(condition, cut('Dear'))).toBe(false);
    expect(satisfies(condition, prop('p', 'Dear'))).toBe(true);
  });

  it('counts the cut and left-out values it did not test, from the loaded items, and omits the count when none', () => {
    const items = [held('1', prop('p', 'Dear')), held('2', cut('Dear')), held('3', cut(undefined)), held('4', prop('p', 'X', true))];
    expect(choicesOf(items, 'p')).toMatchObject({ values: ['Dear'], masked: true, cut: 2, missing: 0, loaded: 4 });
    expect('cut' in choicesOf([held('1', prop('p', 'Dear'))], 'p')).toBe(false);
  });

  it('treats a masked value that also carries the label as masked only', () => {
    expect(choicesOf([held('1', cut('J•••', true))], 'p')).toMatchObject({ masked: true });
    expect('cut' in choicesOf([held('1', cut('J•••', true))], 'p')).toBe(false);
  });
});
