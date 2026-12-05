import type { GraphNode, SourceProfile } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { testProfile } from '../dev/test-profile.js';
import { node } from '../state/test-data.js';
import { entityLook } from './entity-look.js';

function profileWith(overrides: Partial<SourceProfile['entityTypes'][number]>): SourceProfile {
  const base = testProfile('source-a');
  const first = base.entityTypes[0];
  if (first === undefined) throw new Error('the test profile has no entity type');
  return { ...base, entityTypes: [{ ...first, type: 'type-a', displayName: 'Widget', icon: 'money', stateProperty: null, ...overrides }, ...base.entityTypes.slice(1)] };
}
const entity = (cut: boolean): GraphNode => ({ ...node('source-a', 'n1'), display: { title: 'A long claim title', type: 'type-a', ...(cut ? { truncated: { limit: 1024 } } : {}) }, properties: [] });

describe('the look of a node whose title was cut', () => {
  it('ends the title in "…" and adds "title cut" to the type line', () => {
    expect(entityLook(entity(true), profileWith({}))).toEqual({ iconKey: 'money', line1: 'A long claim title…', line2: 'Widget · title cut' });
  });
  it('is exactly as before for a whole title', () => {
    expect(entityLook(entity(false), profileWith({}))).toEqual({ iconKey: 'money', line1: 'A long claim title', line2: 'Widget' });
  });
});
