import type { NamedTypes } from '../investigations/source-access.js';

const fieldOf = (value: unknown, key: string): unknown => (typeof value === 'object' && value !== null ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined);
const texts = (value: unknown): readonly string[] => (Array.isArray(value) ? value.filter((entry) => typeof entry === 'string') : []);

interface Held {
  readonly definition?: unknown;
  readonly anchorEntityType?: string | null | undefined;
  readonly presetId?: string | null | undefined;
}

/** What a saved pattern, or a request to save or change one, names: the types of its definition and of its held entity, and its preset. */
export function namedByPattern(held: Held, ...anchorTypes: readonly (string | undefined)[]): NamedTypes {
  const named = typesNamedBy(held.definition);
  return {
    entityTypes: [...named.entityTypes, ...[held.anchorEntityType, ...anchorTypes].filter((type) => typeof type === 'string')],
    relationshipTypes: named.relationshipTypes,
    ...(typeof held.presetId === 'string' ? { presetIds: [held.presetId] } : {}),
  };
}

/** The types the parameters of a template run name, read from whatever was sent. */
export function typesNamedByParams(params: unknown): Required<Pick<NamedTypes, 'entityTypes' | 'relationshipTypes'>> {
  const via = fieldOf(params, 'via');
  return {
    entityTypes: texts([fieldOf(params, 'entityType'), fieldOf(params, 'targetType'), fieldOf(params, 'attributeType'), fieldOf(fieldOf(params, 'ref'), 'entityType')]),
    relationshipTypes: texts(Array.isArray(via) ? via : [via]),
  };
}

/** The types a pattern definition names, read from whatever was sent: a definition that is not one is judged elsewhere. */
export function typesNamedBy(definition: unknown): Required<Pick<NamedTypes, 'entityTypes' | 'relationshipTypes'>> {
  const steps = fieldOf(definition, 'steps');
  const listed: readonly unknown[] = Array.isArray(steps) ? steps : [];
  return {
    entityTypes: texts([fieldOf(definition, 'anchorType'), ...listed.map((step) => fieldOf(step, 'arrivesAt'))]),
    relationshipTypes: listed.flatMap((step) => texts(fieldOf(step, 'relationshipTypes'))),
  };
}
