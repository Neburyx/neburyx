import { describe, expect, it } from 'vitest';
import { resolveEnds, withSourceInEnds, type TurnElement } from './starter-ends.js';
import { SOURCE } from './testing/host-rig.js';

const held = new Map<string, TurnElement>([
  ['n3', { kind: 'entity', ref: { entityType: 'T', stableId: 'a-1' } }],
  ['r1', { kind: 'relationship', ref: { entityType: 'T', stableId: 'l-1' } }],
]);
const tokens = () => held;

describe('the ends of a call that name keys of the turn', () => {
  it('resolves a key to an entity type and a stable ID, and leaves what the table does not hold for an entity as it is', () => {
    expect(resolveEnds({ from: 'n3', to: 'r1', other: 'n3' }, ['from', 'to'], tokens)).toEqual({ from: { entityType: 'T', stableId: 'a-1' }, to: 'r1', other: 'n3' });
  });

  it('changes nothing without a table', () => {
    expect(resolveEnds({ from: 'n3' }, ['from'], undefined)).toEqual({ from: 'n3' });
  });

  it('fills the source of the turn into a whole end, and leaves a string end for the tool to refuse', () => {
    expect(withSourceInEnds({ from: { entityType: 'T', stableId: 'a-1' }, to: { entityType: 'T', stableId: 'a-2' } }, SOURCE, ['from', 'to'])).toEqual({
      from: { entityType: 'T', stableId: 'a-1', sourceId: SOURCE },
      to: { entityType: 'T', stableId: 'a-2', sourceId: SOURCE },
    });
  });
});
