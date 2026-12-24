import type { PolicyDecision } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { parseMapping } from '../mapping/load.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { createAccessTags } from './access-tag.js';

const sourceWith = (over: Parameters<typeof baseSource>[0]) => {
  const [source] = parseMapping(fileOf(baseSource({ id: 'demo', uri: 'neo4j+s://demo.example.test:7687', entities: [{ type: 'widget', label: 'Widget', stable_id: 'widgetId' }], relationships: [], ...over })), 'neburyx.yaml').sources;
  if (source === undefined) throw new Error('the fixture has a source');
  return source;
};
const source = sourceWith({});

type Allowed = Extract<PolicyDecision, { allowed: true }>;
const decision: Allowed = { allowed: true, policyVersion: 'investigator.g3.s0.m1', capabilities: ['explore'], maskSensitive: true, sensitiveGrant: false, restrictedEntityTypes: [], restrictedRelationshipTypes: [] };

const tags = createAccessTags(Buffer.alloc(32, 1));
const access = (over: Partial<Allowed> = {}, personId = 'person-1', of = source): string | undefined => tags.markOf(personId, { ...decision, ...over }, of)?.access;

describe('the access mark of a signed-in person', () => {
  it('is the same text for the same inputs, on every copy of a deployment, and holds no name', () => {
    expect(access()).toBe(createAccessTags(Buffer.alloc(32, 1)).markOf('person-1', decision, source)?.access);
    expect(access()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it.each([
    ['another person', () => access({}, 'person-2')],
    ['another version of their grants', () => access({ policyVersion: 'investigator.g4.s0.m1' })],
    ['masking', () => access({ maskSensitive: false })],
    ['the right to unmask', () => access({ mayReveal: true })],
    ['a hidden type', () => access({ restrictedEntityTypes: ['widget'] })],
    ['another database', () => access({}, 'person-1', sourceWith({ uri: 'neo4j+s://other.example.test:7687' }))],
    ['another mapping', () => access({}, 'person-1', sourceWith({ entities: [{ type: 'widget', label: 'Gadget', stable_id: 'widgetId' }] }))],
    ['a source that is no longer configured', () => tags.markOf('person-1', decision, undefined)?.access],
    ['another key', () => createAccessTags(Buffer.alloc(32, 2)).markOf('person-1', decision, source)?.access],
  ])('is another text for %s, of the same length', (_name, other) => {
    const changed = other();
    expect(changed).not.toBe(access());
    expect(changed).toHaveLength(43);
  });

  it('may be kept only where no type is hidden', () => {
    expect(tags.markOf('person-1', decision, source)?.reusable).toBe(true);
    expect(tags.markOf('person-1', { ...decision, restrictedRelationshipTypes: ['LINKS'] }, source)?.reusable).toBe(false);
  });

  it('is none for a refusal and for the Community policy', () => {
    expect(tags.markOf('person-1', { allowed: false, reason: 'no-grant' }, source)).toBeUndefined();
    expect(tags.markOf('person-1', { ...decision, policyVersion: 'none' }, source)).toBeUndefined();
  });
});
