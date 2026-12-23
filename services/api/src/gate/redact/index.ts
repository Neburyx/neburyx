import type { GraphNode, GraphProperty, PiiClass, UnreferencedHit } from '@neburyx/contracts';
import { isNormalizedItem, type Normalized } from '../normalize/index.js';
import type { EntityNormalizer } from '../normalize/model.js';
import { PLACEHOLDER, placeholderText } from '../normalize/node.js';
import type { GateContext, Item } from '../types.js';
import { canonicalJson } from '../cursor/binding.js';
import { FULL_MASK, maskValue } from './mask.js';

export { maskValue } from './mask.js';

/**
 * The title of a node when it is built from a `pii` field: the title template filled with the mask of each such field and the plain value of the others. A title that is
 * not built from a `pii` field stays as it is; one that fell back to the type and the stable ID because a value was missing holds no `pii` value unless the type is keyed, whose fallback is masked.
 * A template with a `pii` field but a missing value returns `built: false` with the partial title; that is unreachable today (the title properties are always projected, and the normalizer flags a missing one `title-incomplete`).
 * `built` is true when the mask built the title (a template with a `pii` field whose every placeholder has a value, or a keyed fallback), whether or not the text differs from the unmasked one.
 */
function maskedTitle(node: GraphNode, entity: EntityNormalizer): { readonly title: string; readonly built: boolean } {
  if (node.qualityFlags.includes('title-incomplete')) return entity.keyed ? { title: keyedFallbackTitle(node, entity), built: true } : { title: node.display.title, built: false };
  if (!entity.titleProperties.some((key) => entity.pii.includes(key))) return { title: node.display.title, built: false };
  let complete = true;
  const title = entity.title.replace(PLACEHOLDER, (_whole, key: string) => {
    const property = node.properties.find((candidate) => candidate.key === key);
    if (property?.value === undefined) {
      complete = false;
      return '';
    }
    return entity.pii.includes(key) ? maskOf(property, classOf(entity, key)) : (placeholderText(property.value) ?? '');
  });
  return { title, built: complete };
}

/** The fallback title of a keyed node (its type and its stable ID) with the stable ID masked as its own class says, since that value is the personal data itself. */
function keyedFallbackTitle(node: GraphNode, entity: EntityNormalizer): string {
  const property = node.properties.find((candidate) => candidate.key === entity.stableId);
  return `${entity.type} ${property === undefined ? FULL_MASK : maskOf(property, classOf(entity, entity.stableId))}`;
}

/** The class the mapping gives a field, read only from the entity's own classes (a field named `constructor` has none). */
const classOf = (entity: EntityNormalizer, key: string): PiiClass | undefined => (Object.hasOwn(entity.piiClasses, key) ? entity.piiClasses[key] : undefined);

/** The mask of a property's value: in the shape of its class when the value is text, and the full mask for any other kind of value (a number, a date, a list). */
const maskOf = (property: GraphProperty, piiClass: PiiClass | undefined): string => (property.dataClass === 'text' ? maskValue(property.value, piiClass) : FULL_MASK);

function maskProperties(properties: readonly GraphProperty[], entity: EntityNormalizer, maskedBy: GateContext['maskedBy']): GraphProperty[] {
  return properties.map((property) => {
    if (!entity.pii.includes(property.key)) return property;
    // a value an earlier step left out over the bound still tells that it was long, so it takes the full mask and no label, as the same value masked first does
    if (property.value === undefined) return property.truncated === undefined ? property : { key: property.key, value: FULL_MASK, dataClass: classOf(entity, property.key) ?? property.dataClass, masked: true, maskedBy };
    const piiClass = classOf(entity, property.key);
    const { truncated: _cut, ...whole } = property;
    return { ...whole, value: maskOf(property, piiClass), dataClass: piiClass ?? property.dataClass, masked: true, maskedBy };
  });
}

/**
 * A title the mask built, kept to the value bound as a masked property is: one over it (a name of many words) becomes the full mask, so the bound step never cuts it and no cut label follows a masked title
 * (a cut label on a mask would tell how long the hidden value is). The flag the mask sets, not a comparison with the unmasked text, decides it: a mask that equals the value is the same case. A title the mask did not build is left to the bound step.
 */
function fitMasked(title: string, built: boolean, limit: number): string {
  return built && Buffer.byteLength(title, 'utf8') > limit ? FULL_MASK : title;
}

function maskNode(node: GraphNode, entity: EntityNormalizer, limit: number, maskedBy: GateContext['maskedBy']): GraphNode {
  const built = maskedTitle(node, entity);
  const title = fitMasked(built.title, built.built, limit);
  // a title the mask built carries no cut label, whatever an earlier step did to the title it was built from: a label would tell how long the hidden value is
  const { truncated: _cut, ...display } = node.display;
  return { ...node, display: { ...(built.built ? { ...display, masked: true as const } : node.display), title }, properties: maskProperties(node.properties, entity, maskedBy) };
}

/**
 * An unreferenced hit with its `pii` fields masked as a node's are. Its title is built again from its unmasked properties, with the mask of each `pii` field; one with a placeholder that has no value
 * is the entity type alone, as the normalizer made it, which holds no value.
 */
function maskUnreferenced(hit: UnreferencedHit, entity: EntityNormalizer, limit: number, maskedBy: GateContext['maskedBy']): UnreferencedHit {
  let incomplete = false;
  const title = entity.title.replace(PLACEHOLDER, (_whole, key: string) => {
    const property = hit.properties.find((candidate) => candidate.key === key);
    const text = property?.value === undefined ? undefined : entity.pii.includes(key) ? maskOf(property, classOf(entity, key)) : placeholderText(property.value);
    if (text === undefined) incomplete = true;
    return text ?? '';
  });
  // the mask built the title when the template holds a `pii` field and every placeholder had a value; a missing value makes the title the entity type, which the mask did not build
  const built = !incomplete && entity.titleProperties.some((key) => entity.pii.includes(key));
  const properties = maskProperties(hit.properties, entity, maskedBy);
  // every shown property masked tells the same: nothing the hit shows is the source's own
  const masked = built || (properties.length > 0 && properties.every((property) => property.masked));
  // a masked hit carries no cut fact, so a title over the bound (the type name of an incomplete title included) is the full mask and never cut and labelled later
  const shown = fitMasked(incomplete ? entity.type : title, masked, limit);
  const { titleTruncated: _cut, ...unlabelled } = hit;
  return { ...(masked ? unlabelled : hit), title: shown, properties, masked };
}

/** A reference as text that does not depend on the order of its fields. */
const keyOf = canonicalJson;

/** A derived edge is shown only when both its ends are nodes of the result, every edge that supports it is an edge of the result, and both ends of each of those edges (the entities in the middle of its chain) are nodes of the result. */
function withoutHiddenDerived(result: Normalized): Normalized {
  const shownNodes = new Set(result.nodes.map((node) => keyOf(node.ref)));
  const supports = new Map(result.edges.filter((edge) => edge.semantics !== 'derived').map((edge) => [keyOf(edge.ref), edge]));
  const supportShown = (ref: Normalized['edges'][number]['ref']): boolean => {
    const support = supports.get(keyOf(ref));
    return support !== undefined && shownNodes.has(keyOf(support.from)) && shownNodes.has(keyOf(support.to));
  };
  const edges = result.edges.filter(
    (edge) => edge.semantics !== 'derived' || (shownNodes.has(keyOf(edge.from)) && shownNodes.has(keyOf(edge.to)) && (edge.derivation?.supportingEdgeRefs ?? []).every(supportShown)),
  );
  // dropped without a word: no count, no warning and no other hint that a derived relationship was hidden. What hides one is that an end, a middle entity or a supporting relationship is not in the result, and
  // a policy that hides an element (a later edition's) is one cause of that; the person is told nothing a hidden element would reveal. A later edition may record the number in the audit event, never in the answer.
  return edges.length === result.edges.length ? result : { ...result, edges };
}

/**
 * For a person something is hidden from, a result cannot show whether a derived edge has a support that was left out of it, so a derived edge stands only when the statement that read it checked every support.
 * A read that builds one without that check gives none, silently.
 */
function withoutUncheckedDerived(result: Normalized, context: GateContext): Normalized {
  if (context.model.hidden === undefined || context.supportsChecked === true) return result;
  const edges = result.edges.filter((edge) => edge.semantics !== 'derived');
  return edges.length === result.edges.length ? result : { ...result, edges };
}

/** Redacts a normalized result: the derived-edge rules always, and the masking when the request or the policy asks. */
export function redactResult(visible: Normalized, context: GateContext): Normalized {
  const result = withoutUncheckedDerived(withoutHiddenDerived(visible), context);
  // with no masking a hit is not masked: the answer says so, so a reader can tell it from an answer that never carried the field
  if (!context.mask) return result.unreferenced.length === 0 ? result : { ...result, unreferenced: result.unreferenced.map((hit) => ({ ...hit, masked: false })) };
  const limit = context.budgets.maxValueBytes;
  const nodes = result.nodes.map((node) => {
    const entity = context.model.entitiesByType.get(node.ref.entityType);
    return entity === undefined ? node : maskNode(node, entity, limit, context.maskedBy);
  });
  const unreferenced = result.unreferenced.map((hit) => {
    const entity = context.model.entitiesByType.get(hit.entityType);
    return entity === undefined ? { ...hit, masked: false } : maskUnreferenced(hit, entity, limit, context.maskedBy);
  });
  return { ...result, nodes, unreferenced };
}

/**
 * The redact stage: when the request or the policy asks for masking, the `pii` fields of the nodes and the unreferenced hits of a normalized result are replaced by their masks before anything leaves the gate.
 * An item that is not a normalized result passes through.
 */
export function redactItems(items: readonly Item[], context: GateContext): readonly Item[] {
  return items.map((item) => (isNormalizedItem(item) ? { ...redactResult(item, context) } : item));
}
