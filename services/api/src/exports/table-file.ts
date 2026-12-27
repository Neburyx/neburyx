import { csvCell, entityTableCells, relationshipOriginText, observedInterval, relationshipTableCells, tableEntityKey, tableColumnOf, tableCsvLines, tableHeadings, type ElementRef, type ExportHeader, type GraphEdge, type GraphNode, type SourceProfile, type StoredEdgeRef, type TableColumn, type TableExportRequest, type TableRowContext, type TableTab } from '@neburyx/contracts';
import { AppError } from '../errors.js';
import { canonicalJson } from '../gate/cursor/binding.js';

const BYTE_ORDER_MARK = '﻿';
const LINE_END = '\r\n';
const TAB_NAMES: Readonly<Record<TableTab, string>> = { entities: 'Entities', relationships: 'Relationships' };

/** What a table file holds of the export's header. */
type TableHeader = Pick<ExportHeader, 'lines'>;

/** The header line of a table export: the tab and how many rows the file lists, `table: Entities · 7 rows`. */
export const tableLineOf = (tab: TableTab, rows: number): string => `table: ${TAB_NAMES[tab]} · ${rows.toLocaleString('en-US')} ${rows === 1 ? 'row' : 'rows'}`;

export const entityRefsOf = (request: TableExportRequest): readonly ElementRef[] => request.rows.flatMap((row) => ('entityType' in row ? [row] : []));

type Listing = Pick<SourceProfile['entityTypes'][number], 'properties' | 'propertyDisplay'>;

/** The listed types' mapping listings: a property column is offered by them, and named over them. */
function entityListings(profile: SourceProfile, refs: readonly ElementRef[]): readonly Listing[] {
  const present = new Set(refs.map((ref) => ref.entityType));
  return profile.entityTypes.filter((type) => present.has(type.type));
}

/** The mapping rows of the listed stored relationships; an aggregate or a rule-derived one lists no property. */
function relationshipListings(profile: SourceProfile, refs: readonly StoredEdgeRef[]): readonly Listing[] {
  return profile.relationshipTypes.filter((row) => !row.aggregate && refs.some((ref) => ref.type === row.type && ref.from === row.from && ref.to === row.to));
}

const storedRefsOf = (request: TableExportRequest): readonly StoredEdgeRef[] => request.rows.flatMap((row) => ('stableId' in row && 'type' in row ? [row] : []));

const listingsOf = (request: TableExportRequest, profile: SourceProfile): readonly Listing[] => (request.tab === 'entities' ? entityListings(profile, entityRefsOf(request)) : relationshipListings(profile, storedRefsOf(request)));

/**
 * The columns of the request, checked before anything is read: each id names a column of the tab, none twice, and a property column is one the listed types map. Rows are listed once each, since
 * the order of the file is the order of the request. Anything else is `INVALID_REQUEST`.
 */
export function checkedTableColumns(request: TableExportRequest, profile: SourceProfile): readonly TableColumn[] {
  if (new Set(request.columns).size !== request.columns.length) throw new AppError('INVALID_REQUEST');
  if (new Set(request.rows.map((row) => canonicalJson(row))).size !== request.rows.length) throw new AppError('INVALID_REQUEST');
  const listings = listingsOf(request, profile);
  return request.columns.map((id) => {
    const column = tableColumnOf(request.tab, id);
    if (column === undefined) throw new AppError('INVALID_REQUEST');
    if (column.kind === 'property' && !listings.some((listing) => listing.properties.includes(column.key))) throw new AppError('INVALID_REQUEST');
    return column;
  });
}

const COMPUTED_COLUMNS: ReadonlySet<string> = new Set(['lastObserved', 'neighbors']);

/**
 * The supporting relationships are only for the computed columns of the Entities tab, and each must touch a listed entity: an aggregate's ends and a stored one's end types are checked here,
 * before any read; a stored one's ends are known only once it is read (`touchesListed`).
 */
export function checkSupporting(request: TableExportRequest): void {
  const { supporting } = request;
  if (supporting === undefined) return;
  if (request.tab !== 'entities' || !request.columns.some((id) => COMPUTED_COLUMNS.has(id))) throw new AppError('INVALID_REQUEST');
  const refs = entityRefsOf(request);
  const listed = new Set(refs.map(tableEntityKey));
  const listedTypes = new Set(refs.map((ref) => ref.entityType));
  if (!supporting.aggregates.every(({ aggregate }) => listed.has(tableEntityKey(aggregate.from)) || listed.has(tableEntityKey(aggregate.to)))) throw new AppError('INVALID_REQUEST');
  if (!supporting.edges.every((edge) => listedTypes.has(edge.from) || listedTypes.has(edge.to))) throw new AppError('INVALID_REQUEST');
}

/** Whether every read supporting relationship has an end among the listed entities. */
export function touchesListed(refs: readonly ElementRef[], edges: readonly GraphEdge[]): boolean {
  const listed = new Set(refs.map(tableEntityKey));
  return edges.every((edge) => listed.has(tableEntityKey(edge.from)) || listed.has(tableEntityKey(edge.to)));
}

/** The read entities in the order of the request; `undefined` when one of them did not come back. */
export function inRequestOrder(refs: readonly ElementRef[], nodes: readonly GraphNode[]): readonly GraphNode[] | undefined {
  const byKey = new Map(nodes.map((node) => [canonicalJson({ entityType: node.ref.entityType, stableId: node.ref.stableId }), node]));
  const ordered: GraphNode[] = [];
  for (const ref of refs) {
    const node = byKey.get(canonicalJson({ entityType: ref.entityType, stableId: ref.stableId }));
    if (node === undefined) return undefined;
    ordered.push(node);
  }
  return ordered;
}

function fileOf(header: TableHeader, lines: readonly string[]): Buffer {
  const all = [...header.lines.map((line) => csvCell(`# ${line}`)), ...lines];
  return Buffer.from(`${BYTE_ORDER_MARK}${all.join(LINE_END)}${LINE_END}`, 'utf8');
}

/** The Entities file: the header lines, the heading row, then one row for each read entity in the request's order, its cells by the rule the table's copy uses. */
export function entitiesTableFileOf(header: TableHeader, columns: readonly TableColumn[], nodes: readonly GraphNode[], context: TableRowContext): Buffer {
  const typeNames = new Map(context.profile.entityTypes.map((type) => [type.type, type.displayName]));
  const rows = nodes.map((node) => entityTableCells({ node, state: 'read', title: node.display.title, typeName: typeNames.get(node.ref.entityType) ?? node.ref.entityType }, columns, context));
  const headings = tableHeadings(columns, entityListings(context.profile, nodes.map((node) => node.ref)));
  return fileOf(header, tableCsvLines(headings, rows));
}


/**
 * The ends the request names, checked before any read: none twice, each an end type of a listed stored relationship or an end of a listed aggregate or rule-derived one, and every listed stored
 * relationship one the mapping has, in its direction. `undefined` when they do not fit; their reading is checked by `endsOfRead`.
 */
export function checkEnds(request: TableExportRequest, profile: SourceProfile): readonly ElementRef[] | undefined {
  const ends = request.ends ?? [];
  if (new Set(ends.map(tableEntityKey)).size !== ends.length) return undefined;
  const stored = storedRefsOf(request);
  const mapped = (ref: StoredEdgeRef): boolean => profile.relationshipTypes.some((row) => !row.aggregate && row.type === ref.type && row.from === ref.from && row.to === ref.to);
  if (!stored.every(mapped)) return undefined;
  const endTypes = new Set(stored.flatMap((ref) => [ref.from, ref.to]));
  const named = new Set(
    request.rows.flatMap((row) => {
      if ('aggregate' in row) return [tableEntityKey(row.aggregate.from), tableEntityKey(row.aggregate.to)];
      if ('derived' in row) return [tableEntityKey(row.derived.from), tableEntityKey(row.derived.to)];
      return [];
    }),
  );
  return ends.every((end) => endTypes.has(end.entityType) || named.has(tableEntityKey(end))) ? ends : undefined;
}

/** The read ends by key, when every read relationship's two ends are among them and every one of them is an end of one; `undefined` otherwise. */
export function endsOfRead(edges: readonly GraphEdge[], nodes: readonly GraphNode[]): ReadonlyMap<string, GraphNode> | undefined {
  const byKey = new Map(nodes.map((node) => [tableEntityKey(node.ref), node]));
  const used = new Set(edges.flatMap((edge) => [tableEntityKey(edge.from), tableEntityKey(edge.to)]));
  if ([...used].some((key) => !byKey.has(key)) || [...byKey.keys()].some((key) => !used.has(key))) return undefined;
  return byKey;
}

/** The read relationships in the order of the request; `undefined` when one of them did not come back. */
export function edgesInRequestOrder(request: TableExportRequest, edges: readonly GraphEdge[]): readonly GraphEdge[] | undefined {
  const byRef = new Map(edges.map((edge) => [canonicalJson(edge.ref), edge]));
  const ordered: GraphEdge[] = [];
  for (const row of request.rows) {
    const edge = byRef.get(canonicalJson(row));
    if (edge === undefined) return undefined;
    ordered.push(edge);
  }
  return ordered;
}

/** The Relationships file: the header lines, the heading row, then one row for each read relationship in the request's order, its ends named by their read titles. */
export function relationshipsTableFileOf(header: TableHeader, columns: readonly TableColumn[], edges: readonly GraphEdge[], ends: ReadonlyMap<string, GraphNode>, context: TableRowContext): Buffer {
  const named = new Map([...ends].map(([key, node]) => [key, { node, title: node.display.title }]));
  const withEnds = { ...context, ends: named };
  const rows = edges.map((edge) => relationshipTableCells({ edge, state: 'read', name: edge.type, origin: relationshipOriginText(edge), lastObserved: observedInterval(edge)?.[1] }, columns, withEnds));
  const stored = edges.flatMap((edge) => ('stableId' in edge.ref && 'type' in edge.ref ? [edge.ref] : []));
  return fileOf(header, tableCsvLines(tableHeadings(columns, relationshipListings(context.profile, stored)), rows));
}
