import { createHash } from 'node:crypto';
import { communityDecision, type PolicyDecision, type TypeRestriction } from '@neburyx/contracts';
import type { DeclaredTypesOf } from '../identity/source-decision.js';
import { parseMapping } from '../mapping/load.js';
import type { MappingModel } from '../mapping/model.js';
import type { Seams } from '../seams/seams.js';
import { mappingOf } from './gate-fixtures.js';
import { baseSource, fileOf, type Json } from './mapping.js';

/** A source where two entity types share a label, one relationship type joins two pairs, and a derived rule with a stop list passes through the types a test hides. */
export function hiddenSource(overrides: Json = {}): Json {
  return baseSource({
    id: 'demo',
    synthetic: true,
    entities: [
      { type: 'person', label: 'Person', stable_id: 'id', search: ['id'] },
      { type: 'member', label: 'Person', stable_id: 'memberId' },
      { type: 'item', label: 'Item', stable_id: 'id', search: ['id'] },
      { type: 'vault', label: 'Vault', stable_id: 'id', search: ['id'] },
    ],
    relationships: [
      { type: 'KNOWS', from: 'person', to: 'person' },
      { type: 'OWNS', from: 'person', to: 'item', stable_id: 'ownId' },
      { type: 'OWNS', from: 'person', to: 'vault' },
      { type: 'KEPT_IN', from: 'item', to: 'vault' },
      { type: 'OPENS', from: 'person', to: 'vault' },
    ],
    derived: [
      { id: 'through-item', from: 'person', to: 'person', via: ['OWNS', 'item', 'OWNS'], rule_version: 1 },
      { id: 'through-vault', from: 'person', to: 'person', via: ['OWNS', 'item', 'KEPT_IN', 'vault', 'OPENS'], rule_version: 1, stop_list_property: 'shared' },
    ],
    patterns: [
      { id: 'own-item', name: 'Own item', template: 'linked-entities', bind: { anchor: 'person', target: 'person', via: 'OWNS' } },
      { id: 'own-vault', name: 'Own vault', template: 'shared-attribute', bind: { anchor: 'person', attribute: 'vault', via: 'OPENS' } },
    ],
    style_rules: [{ id: 'vault-rule', label: 'Review', applies_to: 'vault', when: { property: 'id', op: 'eq', value: 'x' }, effect: { badge: 'amber' } }],
    demo_case: { entity: { type: 'vault', id: 'v1' }, case_ref: 'CASE-1' },
    ...overrides,
  });
}

/** The entity types of `hiddenSource` with the `pii` marks and the labels a test gives them, as an override of it. */
export function markedEntities(marks: Readonly<Record<string, readonly unknown[]>>, labels: Readonly<Record<string, string>> = {}): Json {
  return {
    entities: (hiddenSource()['entities'] as Json[]).map((entity) => {
      const type = String(entity['type']);
      return { ...entity, ...(marks[type] === undefined ? {} : { pii: marks[type] }), ...(labels[type] === undefined ? {} : { label: labels[type] }) };
    }),
  };
}

/** `signIn` is the file's `auth` block, which a rule that hides a type needs beside it. */
export const hiddenMapping = (overrides: Json = {}, signIn?: Json): MappingModel =>
  signIn === undefined ? mappingOf(hiddenSource(overrides)) : parseMapping(`auth: ${JSON.stringify(signIn)}\n${fileOf(hiddenSource(overrides))}`, 'neburyx.yaml');

export const DECLARED: DeclaredTypesOf = () => ({ entityTypes: new Set(['person', 'member', 'item', 'vault']), relationshipTypes: new Set(['KNOWS', 'OWNS', 'KEPT_IN', 'OPENS']) });

/** For declared types written by hand: names a restriction in a version, so that another restriction gives another version. */
export const ruleDigestForTest = ({ entityTypes, relationshipTypes }: TypeRestriction): string =>
  createHash('sha256').update(JSON.stringify([[...entityTypes].sort(), [...relationshipTypes].sort()])).digest('hex').slice(0, 16);

export interface Hidden {
  readonly entityTypes?: readonly string[];
  readonly relationshipTypes?: readonly string[];
}

/** A policy under which each person, by ID, may read every source but not the types named for them; anyone not named reads everything. */
export function restrictingPolicy(hidden: Readonly<Record<string, Hidden>>): Seams['policy'] {
  return {
    authorizeSource: () => Promise.resolve({ allowed: true }),
    decidePerson: () => Promise.resolve(communityDecision()),
    decideSource: ({ principal }) => {
      const found = hidden[principal.id];
      const decision: PolicyDecision = { ...communityDecision(), restrictedEntityTypes: [...(found?.entityTypes ?? [])], restrictedRelationshipTypes: [...(found?.relationshipTypes ?? [])] };
      return Promise.resolve(decision);
    },
  };
}

/**
 * A policy that reads everything until `arm` is called, still answers as before for the `whole` decisions after it, and answers every later one with `after`: what a change of access between two decisions
 * of one request looks like. `ended` takes the source away.
 */
export function changingPolicy(after: Hidden | 'ended', whole = 1): { readonly policy: Seams['policy']; readonly arm: () => void } {
  let decisionsAfterArm: number | undefined;
  return {
    arm: () => void (decisionsAfterArm = 0),
    policy: {
      authorizeSource: () => Promise.resolve({ allowed: true }),
      decidePerson: () => Promise.resolve(communityDecision()),
      decideSource: () => {
        const changed = decisionsAfterArm !== undefined && decisionsAfterArm++ >= whole;
        if (!changed) return Promise.resolve(communityDecision());
        if (after === 'ended') return Promise.resolve({ allowed: false as const, reason: 'no-grant' as const });
        return Promise.resolve({ ...communityDecision(), restrictedEntityTypes: [...(after.entityTypes ?? [])], restrictedRelationshipTypes: [...(after.relationshipTypes ?? [])] });
      },
    },
  };
}
