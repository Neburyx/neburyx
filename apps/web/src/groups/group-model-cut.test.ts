import type { GraphNode, GraphProperty } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { node, ref } from '../state/test-data.js';
import { groupsByProperty } from './group-model.js';

const text = (value: unknown): GraphProperty => ({ key: 'note', value, dataClass: 'text', masked: false });
const cut = (value: unknown): GraphProperty => ({ ...text(value), truncated: { limit: 1024 } });
const held = (id: string, property: GraphProperty): GraphNode => ({ ...node('a', id), ref: ref('a', 'k', id), properties: [property] });

describe('grouping the canvas by a property that holds cut values', () => {
  const nodes = [held('1', text('Dear')), held('2', cut('Dear')), held('3', cut('Dear')), held('4', cut(undefined)), held('5', text('Dear'))];
  const grouping = groupsByProperty(nodes, 'note');

  it('groups only the whole values and leaves every cut or left-out value in no group, never merged with another or with a whole value', () => {
    expect(grouping.groups).toHaveLength(1);
    expect(grouping.groups[0]?.members).toHaveLength(2);
    expect(grouping.left).toBe(0);
    expect(grouping.cut).toBe(3);
  });
});
