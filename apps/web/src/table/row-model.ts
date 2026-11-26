import type { GraphEdge, GraphNode, SourceProfile } from '@neburyx/contracts';
import { entityLook } from '../canvas/entity-look.js';
import { isNotReadNode, isUnmappedNode } from '../draft/unmapped.js';
import { UNAVAILABLE } from '../inspector/copy.js';
import { propertyText } from '../inspector/property-text.js';
import { elementKey } from '../state/keys.js';
import { observedInterval } from '../state/time-window.js';

export interface CellValue {
  readonly text: string;
  readonly masked: boolean;
}

export interface EntityRow {
  readonly key: string;
  readonly title: CellValue;
  readonly typeName: string;
  readonly keyValues: readonly CellValue[];
  readonly lastObserved: number | undefined;
}

/** The latest observed instant among the loaded relationships of each entity, at either end; an entity with no dated relationship has none. */
function latestObserved(loaded: readonly GraphEdge[]): ReadonlyMap<string, number> {
  const latest = new Map<string, number>();
  for (const edge of loaded) {
    const last = observedInterval(edge)?.[1];
    if (last === undefined) continue;
    for (const end of [edge.from, edge.to]) {
      const key = elementKey(end);
      latest.set(key, Math.max(last, latest.get(key) ?? last));
    }
  }
  return latest;
}

function rowOf(node: GraphNode, profile: SourceProfile | undefined, lastObserved: number | undefined): EntityRow {
  const key = elementKey(node.ref);
  if (isUnmappedNode(node) || isNotReadNode(node)) {
    const look = entityLook(node, profile);
    return { key, title: { text: look.line1, masked: false }, typeName: look.line2, keyValues: [], lastObserved };
  }
  const type = profile?.entityTypes.find((entry) => entry.type === node.ref.entityType);
  const keyValues = (type?.keyProperties ?? []).map((name): CellValue => {
    const property = node.properties.find((candidate) => candidate.key === name);
    return property === undefined ? { text: UNAVAILABLE, masked: false } : { text: propertyText(property), masked: property.masked };
  });
  // a title carries no mask flag of its own: it is masked when it is built from personal data and the gate masked this entity
  const titleMasked = type?.titleUsesPii === true && node.properties.some((property) => property.masked);
  return { key, title: { text: node.display.title, masked: titleMasked }, typeName: type?.displayName ?? node.ref.entityType, keyValues, lastObserved };
}

/** One row for each entity of `shown`, in its order; times come from every loaded relationship, shown or not. */
export function entityRows(shown: readonly GraphNode[], loaded: readonly GraphEdge[], profile: SourceProfile | undefined): readonly EntityRow[] {
  const latest = latestObserved(loaded);
  return shown.map((node) => rowOf(node, profile, latest.get(elementKey(node.ref))));
}
