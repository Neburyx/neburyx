import type { PolicyDecision } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { parseMapping } from '../mapping/load.js';
import { identityHashOf } from '../registry/identity-hash.js';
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

describe('what an answer says of its source', () => {
  const person = { id: 'person-1', grantsVersion: 3 };
  const tagsOf = (over: Partial<Allowed> = {}, of = person, identity = identityHashOf(source), sourceId = 'demo') => tags.tagsOf(of, sourceId, { ...decision, ...over }, identity);
  const allowanceTag = (over?: Partial<Allowed>) => tagsOf(over).allowanceTag;

  it('is two texts of one length made one way, on every copy of a deployment, and that it may be kept', () => {
    expect(tagsOf()).toEqual({ allowanceTag: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), sourceTag: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), reusable: true });
    expect(tagsOf()).toEqual(createAccessTags(Buffer.alloc(32, 1)).tagsOf(person, 'demo', decision, identityHashOf(source)));
    expect(createAccessTags(Buffer.alloc(32, 2)).tagsOf(person, 'demo', decision, identityHashOf(source)).allowanceTag).not.toBe(allowanceTag());
  });

  it('is unchanged after a change of the grants counter alone, unlike the access mark', () => {
    expect(tagsOf({ policyVersion: 'investigator.g9.s0.m1' })).toEqual(tagsOf());
    expect(access({ policyVersion: 'investigator.g9.s0.m1' })).not.toBe(access());
  });

  it.each([
    ['the role', () => tagsOf({ policyVersion: 'viewer.g3.s0.m1' })],
    ['the sensitive-properties grant', () => tagsOf({ policyVersion: 'investigator.g3.s1.m1' })],
    ['masking', () => tagsOf({ policyVersion: 'investigator.g3.s0.m0', maskSensitive: false })],
    ['a hidden entity type', () => tagsOf({ restrictedEntityTypes: ['widget'] })],
    ['a hidden relationship type', () => tagsOf({ restrictedRelationshipTypes: ['LINKS'] })],
  ])('has another allowance text, and the same text of the source, for %s', (_name, other) => {
    expect(other().allowanceTag).not.toBe(allowanceTag());
    expect(other().allowanceTag).toHaveLength(43);
    expect(other().sourceTag).toBe(tagsOf().sourceTag);
  });

  it.each([
    ['another person', () => tagsOf({}, { id: 'person-2', grantsVersion: 3 })],
    ['another source of the same database', () => tagsOf({}, person, identityHashOf(source), 'second')],
  ])('has other texts of both kinds for %s, so that no two of them can be matched', (_name, other) => {
    expect(other().allowanceTag).not.toBe(allowanceTag());
    expect(other().sourceTag).not.toBe(tagsOf().sourceTag);
  });

  it('has another text of the source, and the same allowance, for a source pointed at another database', () => {
    const moved = tagsOf({}, person, identityHashOf(sourceWith({ uri: 'neo4j+s://other.example.test:7687' })));
    expect(moved.sourceTag).not.toBe(tagsOf().sourceTag);
    expect(moved.allowanceTag).toBe(allowanceTag());
    expect(tagsOf().sourceTag).not.toContain(identityHashOf(source));
  });

  it('may not be kept where a type is hidden', () => {
    expect(tagsOf({ restrictedEntityTypes: ['widget'] }).reusable).toBe(false);
  });

  it.each([
    ['no decision was made', undefined, identityHashOf(source)],
    ['the source was refused', { allowed: false as const, reason: 'no-grant' as const }, identityHashOf(source)],
    ['the policy could not answer', { allowed: false as const, reason: 'policy-unavailable' as const }, identityHashOf(source)],
    ['the source is not configured', decision, ''],
  ])('is no text, and not to be kept, where %s for a signed-in person; nothing at all with no sign-in', (_name, made, identity) => {
    expect(tags.tagsOf(person, 'demo', made, identity)).toEqual({ reusable: false });
    expect(tags.tagsOf({ id: 'person-1' }, 'demo', made, identity)).toEqual({});
  });

  it('is nothing under the Community policy', () => {
    expect(tags.tagsOf({ id: 'person-1' }, 'demo', { ...decision, policyVersion: 'none' }, identityHashOf(source))).toEqual({});
  });
});
