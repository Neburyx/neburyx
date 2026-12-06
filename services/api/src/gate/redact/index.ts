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
 */
function maskedTitle(node: GraphNode, entity: EntityNormalizer): string {
  if (node.qualityFlags.includes('title-incomplete')) return entity.keyed ? keyedFallbackTitle(node, entity) : node.display.title;
  if (!entity.titleProperties.some((key) => entity.pii.includes(key))) return node.display.title;
  return entity.title.replace(PLACEHOLDER, (_whole, key: string) => {
    const property = node.properties.find((candidate) => candidate.key === key);
    if (property?.value === undefined) return '';
    return entity.pii.includes(key) ? maskOf(property, classOf(entity, key)) : (placeholderText(property.value) ?? '');
  });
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

function maskProperties(properties: readonly GraphProperty[], entity: EntityNormalizer): GraphProperty[] {
  return properties.map((property) => {
    if (!entity.pii.includes(property.key)) return property;
    // a value an earlier step left out over the bound still tells that it was long, so it takes the full mask and no label, as the same value masked first does
    if (property.value === undefined) return property.truncated === undefined ? property : { key: property.key, value: FULL_MASK, dataClass: classOf(entity, property.key) ?? property.dataClass, masked: true, maskedBy: 'request' as const };
    const piiClass = classOf(entity, property.key);
    const { truncated: _cut, ...whole } = property;
    return { ...whole, value: maskOf(property, piiClass), dataClass: piiClass ?? property.dataClass, masked: true, maskedBy: 'request' as const };
  });
}

/**
 * A title the mask built, kept to the value bound as a masked property is: one over it (a name of many words) becomes the full mask, so the bound step never cuts it and no cut label follows a masked title
 * (a cut label on a mask would tell how long the hidden value is). A title the mask did not change is left to the bound step.
 */
function fitMasked(title: string, unmasked: string, limit: number): string {
  return title !== unmasked && Buffer.byteLength(title, 'utf8') > limit ? FULL_MASK : title;
}

function maskNode(node: GraphNode, entity: EntityNormalizer, limit: number): GraphNode {
  const title = fitMasked(maskedTitle(node, entity), node.display.title, limit);
  // a title the mask built carries no cut label, whatever an earlier step did to the title it was built from: a label would tell how long the hidden value is
  const { truncated: _cut, ...display } = node.display;
  return { ...node, display: { ...(title === node.display.title ? node.display : display), title }, properties: maskProperties(node.properties, entity) };
}

/**
 * An unreferenced hit with its `pii` fields masked as a node's are. Its title is built again from its unmasked properties, with the mask of each `pii` field; one with a placeholder that has no value
 * is the entity type alone, as the normalizer made it, which holds no value.
 */
function maskUnreferenced(hit: UnreferencedHit, entity: EntityNormalizer, limit: number): UnreferencedHit {
  let incomplete = false;
  const title = entity.title.replace(PLACEHOLDER, (_whole, key: string) => {
    const property = hit.properties.find((candidate) => candidate.key === key);
    const text = property?.value === undefined ? undefined : entity.pii.includes(key) ? maskOf(property, classOf(entity, key)) : placeholderText(property.value);
    if (text === undefined) incomplete = true;
    return text ?? '';
  });
  const { titleTruncated: _cut, ...unlabelled } = hit;
  const shown = incomplete ? entity.type : fitMasked(title, hit.title, limit);
  return { ...(shown === hit.title ? hit : unlabelled), title: shown, properties: maskProperties(hit.properties, entity) };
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

/** Redacts a normalized result: the derived-edge rule always, and the masking when the request asks. */
export function redactResult(visible: Normalized, context: GateContext): Normalized {
  const result = withoutHiddenDerived(visible);
  if (!context.mask) return result;
  const limit = context.budgets.maxValueBytes;
  const nodes = result.nodes.map((node) => {
    const entity = context.model.entitiesByType.get(node.ref.entityType);
    return entity === undefined ? node : maskNode(node, entity, limit);
  });
  const unreferenced = result.unreferenced.map((hit) => {
    const entity = context.model.entitiesByType.get(hit.entityType);
    return entity === undefined ? hit : maskUnreferenced(hit, entity, limit);
  });
  return { ...result, nodes, unreferenced };
}

/**
 * The redact stage: when the request asks for masking, the `pii` fields of the nodes and the unreferenced hits of a normalized result are replaced by their masks before anything leaves the gate.
 * An item that is not a normalized result passes through.
 */
export function redactItems(items: readonly Item[], context: GateContext): readonly Item[] {
  return items.map((item) => (isNormalizedItem(item) ? { ...redactResult(item, context) } : item));
}
