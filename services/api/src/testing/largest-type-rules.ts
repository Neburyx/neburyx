import { baseSource, type Json } from './mapping.js';

const ROLES = ['administrator', 'investigator', 'viewer'] as const;

export interface LargestTypeRules {
  readonly text: string;
  /** The entity types every role loses. */
  readonly entities: readonly string[];
  readonly relationships: readonly string[];
}

/**
 * A mapping file near the load's size limit whose rules hide as much as it declares: many types under one label, so that each role hides them all by naming one, and relationship types with names of
 * many thousand characters, one of them with characters that the stored event must escape. `mark` starts every name, so that two such files share none.
 */
export function largestTypeRules(mark: string, connection: Json = {}): LargestTypeRules {
  const entities = Array.from({ length: 4000 }, (_, index) => `${mark}${index}`.padEnd(120, 'e'));
  const relationships = [`${mark}\u0001 "quoted" \\ é`, ...Array.from({ length: 4 }, (_, index) => `${mark}${index}`.padEnd(20_000, 'r'))];
  const source = {
    ...baseSource({ id: 'demo', ...connection }),
    entities: [...entities.map((type) => ({ type, label: 'Shared', stable_id: 'id' })), { type: 'kept', label: 'Kept', stable_id: 'id' }],
    relationships: relationships.map((type) => ({ type, from: 'kept', to: 'kept' })),
    hidden_types: Object.fromEntries(ROLES.map((role) => [role, { entities: [entities[0]], relationships }])),
  };
  return { text: JSON.stringify({ auth: { mode: 'user_based' }, sources: [source] }), entities, relationships };
}
