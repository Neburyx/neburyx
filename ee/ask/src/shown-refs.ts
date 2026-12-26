import { readViewKeys, type ElementRefs, type HiddenTypes } from '@neburyx/contracts';

/** The references that name only what the person's view of the source holds; all of them when nothing is hidden from the person. A reference a client sends is its own text, so it is judged here as no read judges it. */
export function shownRefs(refs: ElementRefs, hidden: HiddenTypes | undefined): ElementRefs {
  if (hidden === undefined) return refs;
  const { entityTypes, relationshipTypes, derivedRules } = hidden.shown;
  const holds = (...types: readonly string[]): boolean => types.every((type) => entityTypes.includes(type));
  return {
    entities: refs.entities.filter((ref) => holds(ref.entityType)),
    edges: refs.edges.filter((ref) => relationshipTypes.includes(ref.type) && holds(ref.from, ref.to)),
    aggregates: refs.aggregates.filter(({ aggregate }) => relationshipTypes.includes(aggregate.type) && holds(aggregate.from.entityType, aggregate.to.entityType)),
    derived: refs.derived.filter(({ derived }) => derivedRules.includes(derived.ruleId) && holds(derived.from.entityType, derived.to.entityType)),
  };
}

/** Whether a key of the view stays: one that does not read is kept, so that the request is still refused for its form. */
function isShownKey(key: string, sourceId: string, hidden: HiddenTypes): boolean {
  const read = readViewKeys([key], sourceId);
  return !read.ok || Object.values(shownRefs(read.refs, hidden)).some((refs) => refs.length > 0);
}

/** The keys a client sends without those of hidden elements; all of them when nothing is hidden from the person. */
export function shownKeys(keys: readonly string[], sourceId: string, hidden: HiddenTypes | undefined): string[] {
  return hidden === undefined ? [...keys] : keys.filter((key) => isShownKey(key, sourceId, hidden));
}

/**
 * The request with the view and selection keys of hidden elements taken out, before anything of it reads or counts them: a canvas may still hold them after a rule or a role changed, and no figure or line of an answer may differ by how many
 * it holds.
 */
export function withShownKeys<T extends { readonly sourceId: string; readonly viewElementKeys?: readonly string[] | undefined; readonly selectionKeys?: readonly string[] | undefined }>(body: T, hidden: HiddenTypes | undefined): T {
  if (hidden === undefined) return body;
  const kept = (keys: readonly string[]): string[] => shownKeys(keys, body.sourceId, hidden);
  return { ...body, ...(body.viewElementKeys === undefined ? {} : { viewElementKeys: kept(body.viewElementKeys) }), ...(body.selectionKeys === undefined ? {} : { selectionKeys: kept(body.selectionKeys) }) };
}
