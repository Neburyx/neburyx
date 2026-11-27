// @vitest-environment node
import type { GraphEdge } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { elementKey } from '../state/keys.js';
import { edge, node, ref } from '../state/test-data.js';
import { loadedNeighborCounts } from './neighbor-count.js';

const at = (id: string): string => elementKey(ref('a', 'type-a', id));

function aggregate(id: string, from: string, to: string): GraphEdge {
  return { ...edge('a', id, from, to), ref: { sourceId: 'a', aggregate: { type: 'rel-a', from: ref('a', 'type-a', from), to: ref('a', 'type-a', to) } }, memberCount: { value: 3, quality: 'exact', scope: 'members' } };
}

function derived(id: string, from: string, to: string): GraphEdge {
  return { ...edge('a', id, from, to), semantics: 'derived', derivation: { ruleId: 'rule-a', ruleVersion: 1, supportingEdgeRefs: [] } };
}

describe('the loaded neighbours of an entity', () => {
  const nodes = ['s', 'a', 'b', 'c'].map((id) => node('a', id));

  it('count each entity joined by stored or aggregate relationships once, and leave out one joined only by a rule-derived relationship', () => {
    const counts = loadedNeighborCounts(nodes, [edge('a', 'r1', 's', 'a'), edge('a', 'r2', 'a', 's'), aggregate('g1', 's', 'b'), derived('d1', 's', 'c')]);
    expect(counts.get(at('s'))).toBe(2);
    expect(counts.get(at('a'))).toBe(1);
    expect(counts.get(at('b'))).toBe(1);
    expect(counts.get(at('c'))).toBe(0);
  });

  it('count an entity joined both by a rule-derived and a stored relationship once', () => {
    expect(loadedNeighborCounts(nodes, [derived('d1', 's', 'a'), edge('a', 'r1', 's', 'a')]).get(at('s'))).toBe(1);
  });

  it('do not count an entity as its own neighbour, nor an end that is not loaded', () => {
    const counts = loadedNeighborCounts(nodes, [edge('a', 'r1', 's', 's'), edge('a', 'r2', 's', 'gone')]);
    expect(counts.get(at('s'))).toBe(0);
    expect(counts.has(at('gone'))).toBe(false);
  });

  it('give 0 to an entity with no loaded relationship', () => {
    expect(loadedNeighborCounts(nodes, []).get(at('s'))).toBe(0);
  });

  it('rise by one for a new neighbour joined by a stored relationship, and not for one joined only by a rule-derived one', () => {
    const before = [edge('a', 'r1', 's', 'a')];
    const grown = [...nodes, node('a', 'd'), node('a', 'e')];
    expect(loadedNeighborCounts(grown, [...before, edge('a', 'r2', 's', 'd')]).get(at('s'))).toBe(2);
    expect(loadedNeighborCounts(grown, [...before, derived('d1', 's', 'e')]).get(at('s'))).toBe(1);
  });
});
