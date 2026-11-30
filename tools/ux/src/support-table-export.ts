import {
  csvCell,
  entityTableCells,
  EXPORT_SCOPE,
  exportedTimeLine,
  latestObservedOf,
  loadedNeighborCountsOf,
  maskedFieldCountOf,
  notRetrievedText,
  observedInterval,
  relationshipOriginText,
  relationshipTableCells,
  tableColumnOf,
  tableCsvLines,
  tableEntityKey,
  tableHeadings,
  type ElementRef,
  type GraphEdge,
  type GraphNode,
  type SourceProfile,
  type TableColumn,
  type TableExportRequest,
} from '@neburyx/contracts';
import type { Served } from './support-served.ts';

const BYTE_ORDER_MARK = '﻿';
const LINE_END = '\r\n';
const TAB_NAMES = { entities: 'Entities', relationships: 'Relationships' } as const;

/** The file of a table export as the support server makes it, or the refusal of a listed row it never answered (as the API refuses a row that does not come back). */
export type TableFile = { readonly ok: true; readonly text: string } | { readonly ok: false };

function allOf<T>(items: readonly (T | undefined)[]): readonly T[] | undefined {
  const found = items.filter((item): item is T => item !== undefined);
  return found.length === items.length ? found : undefined;
}

function headerLines(request: TableExportRequest, sourceId: string, rows: number, nodes: readonly GraphNode[], edges: readonly GraphEdge[], exportedAt: Date): readonly string[] {
  const masked = maskedFieldCountOf(nodes, edges);
  const masking = masked > 0 ? `masking: ${masked} critical fields masked` : request.mask === true ? 'masking: on · 0 fields masked' : 'masking: off';
  return [
    `source: ${sourceId}`,
    exportedTimeLine(exportedAt),
    `scope: ${EXPORT_SCOPE}`,
    `coverage: ${rows.toLocaleString('en-US')} shown · ${notRetrievedText({ value: 0, quality: 'exact', scope: 'not yet retrieved' }, 0)}`,
    masking,
    `table: ${TAB_NAMES[request.tab]} · ${rows.toLocaleString('en-US')} ${rows === 1 ? 'row' : 'rows'}`,
  ];
}

const fileOf = (header: readonly string[], lines: readonly string[]): string => `${BYTE_ORDER_MARK}${[...header.map((line) => csvCell(`# ${line}`)), ...lines].join(LINE_END)}${LINE_END}`;

/** The one CSV file of a table export, its cells by the shared rule the page's copy and the API's file follow, from the items the support server answered under the request's mask. */
export function tableFileOf(request: TableExportRequest, profile: SourceProfile, sourceName: string, served: Served, exportedAt: Date): TableFile {
  const mask = request.mask === true;
  const columns = request.columns.flatMap((id): TableColumn[] => {
    const column = tableColumnOf(request.tab, id);
    return column === undefined ? [] : [column];
  });
  const nodeOf = (ref: Pick<ElementRef, 'entityType' | 'stableId'>): GraphNode | undefined => served.node(mask, ref);
  if (request.tab === 'entities') {
    const nodes = allOf(request.rows.map((row) => ('entityType' in row ? nodeOf(row) : undefined)));
    const supporting = allOf([...(request.supporting?.edges ?? []), ...(request.supporting?.aggregates ?? [])].map((ref) => served.edge(ref)));
    const loaded = allOf((request.supporting?.loaded ?? []).map(nodeOf));
    if (nodes === undefined || supporting === undefined || loaded === undefined) return { ok: false };
    const listed = new Set([...nodes, ...loaded].map((node) => tableEntityKey(node.ref)));
    const context = { profile, sourceName, lastObserved: latestObservedOf(supporting), neighbors: loadedNeighborCountsOf(listed, supporting) };
    const typeNames = new Map(profile.entityTypes.map((type) => [type.type, type.displayName]));
    const rows = nodes.map((node) => entityTableCells({ node, state: 'read', title: node.display.title, typeName: typeNames.get(node.ref.entityType) ?? node.ref.entityType }, columns, context));
    const present = new Set(nodes.map((node) => node.ref.entityType));
    const headings = tableHeadings(columns, profile.entityTypes.filter((type) => present.has(type.type)));
    return { ok: true, text: fileOf(headerLines(request, profile.sourceId, rows.length, nodes, [], exportedAt), tableCsvLines(headings, rows)) };
  }
  const edges = allOf(request.rows.map((row) => ('entityType' in row ? undefined : served.edge(row))));
  const ends = allOf((request.ends ?? []).map(nodeOf));
  if (edges === undefined || ends === undefined) return { ok: false };
  const named = new Map(ends.map((node) => [tableEntityKey(node.ref), { node, title: node.display.title }]));
  const context = { profile, sourceName, ends: named };
  const rows = edges.map((edge) => relationshipTableCells({ edge, state: 'read', name: edge.type, origin: relationshipOriginText(edge), lastObserved: observedInterval(edge)?.[1] }, columns, context));
  const stored = edges.flatMap((edge) => ('stableId' in edge.ref && 'type' in edge.ref ? [edge.ref] : []));
  const listings = profile.relationshipTypes.filter((row) => !row.aggregate && stored.some((ref) => ref.type === row.type && ref.from === row.from && ref.to === row.to));
  return { ok: true, text: fileOf(headerLines(request, profile.sourceId, rows.length, ends, edges, exportedAt), tableCsvLines(tableHeadings(columns, listings), rows)) };
}
