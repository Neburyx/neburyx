import { MAX_READ_REFS, type EdgeRef, type ElementRef, type GraphEdge, type GraphNode, type InvestigationResponse, type UnmappedItems } from '@neburyx/contracts';
import { ACCESS_CHANGED, type ApiClient, type ApiFailure } from '../api/client.js';
import { DEFAULT_LAYOUT } from '../state/layout-choice.js';
import { keptFrom, refsOf, type KeptItems } from './draft-document.js';
import { placeholderEdge, placeholderNode, withoutUnmapped } from './unmapped.js';

interface RestoredItems {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly kept: KeptItems;
  /** Whether any item of the draft did not come back; the person is told so without a count. */
  readonly someMissing: boolean;
}

export type RestoreOutcome = { readonly ok: true; readonly restored: RestoredItems } | { readonly ok: false; readonly failure: ApiFailure };

export function chunks<T>(list: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < list.length; at += MAX_READ_REFS) out.push(list.slice(at, at + MAX_READ_REFS));
  return out;
}

/** Whether a draft is only what opening an investigation writes: its starting entity, with nothing moved, pinned, hidden, filtered or expanded. */
export function isOpeningDraft(draft: InvestigationResponse['draft'], start: { readonly entityType: string; readonly stableId: string } | null): boolean {
  const [node] = draft.layout.nodes;
  return (
    start !== null &&
    draft.layout.nodes.length === 1 &&
    node !== undefined &&
    node.t === start.entityType &&
    node.id === start.stableId &&
    node.x === undefined &&
    node.y === undefined &&
    !node.pinned &&
    !node.hidden &&
    draft.layout.edges.length === 0 &&
    draft.layout.viewport === undefined &&
    draft.layout.layout === DEFAULT_LAYOUT &&
    draft.queryContext.loaded.edges.length === 0 &&
    draft.queryContext.loaded.nodes.length === 1 &&
    draft.queryContext.loaded.nodes[0]?.t === start.entityType &&
    draft.queryContext.loaded.nodes[0]?.id === start.stableId &&
    node.groupId === null &&
    draft.layout.groups.length === 0 &&
    draft.queryContext.filters.entityTypes.length === 0 &&
    draft.queryContext.filters.relTypes.length === 0 &&
    draft.queryContext.filters.time === null &&
    draft.queryContext.filters.properties.length === 0 &&
    draft.queryContext.expansions.length === 0
  );
}

/**
 * Reads again the items a draft names, in calls of at most the number of references one call takes; the first failure ends the restore, and nothing it read is shown. The entities are asked for
 * first and the relationships after, each kind a chunk at a time. What the mapping no longer covers is not asked of the source: it comes back as placeholders that stay in the draft. A chunk read
 * under other access than `under` names ends the restore as a failure does.
 */
export async function readDraftItems(client: ApiClient, sourceId: string, mask: boolean, draft: InvestigationResponse['draft'], unmapped?: UnmappedItems, signal?: AbortSignal, under?: { readonly access: string | undefined }): Promise<RestoreOutcome> {
  const wanted = withoutUnmapped(draft.queryContext, unmapped);
  const asked = refsOf(sourceId, wanted);
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const missingEntities: ElementRef[] = [];
  const missingEdges: EdgeRef[] = [];
  const calls = [
    ...chunks(asked.entities).map((entities) => ({ entities })),
    ...chunks(asked.edges).map((list) => ({ edges: list })),
    ...chunks(asked.aggregates).map((list) => ({ aggregates: list })),
    ...chunks(asked.derived).map((list) => ({ derived: list })),
  ];
  for (const call of calls) {
    const result = await client.readRefs({ sourceId, ...(mask ? { mask: true } : {}), entities: [], edges: [], aggregates: [], derived: [], ...call }, signal);
    if (!result.ok) return { ok: false, failure: result.failure };
    if (under !== undefined && result.value.access !== under.access) return { ok: false, failure: ACCESS_CHANGED };
    nodes.push(...result.value.nodes);
    edges.push(...result.value.edges);
    missingEntities.push(...result.value.missing.entities);
    missingEdges.push(...result.value.missing.edges);
  }
  const kept = keptFrom(sourceId, draft.layout, wanted, { entities: missingEntities, edges: missingEdges });
  nodes.push(...(unmapped?.nodes ?? []).map((entry) => placeholderNode(sourceId, entry)));
  edges.push(...(unmapped?.edges ?? []).map((entry) => placeholderEdge(sourceId, entry)));
  return { ok: true, restored: { nodes, edges, kept, someMissing: missingEntities.length + missingEdges.length > 0 } };
}
