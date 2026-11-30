import { TABLE_HEADINGS, entityTableCells, latestObservedOf, loadedNeighborCountsOf, relationshipTableCells, tableColumnOf, tableCsvLines, tableEntityKey, type AggregateEdgeRef, type ElementRef, type GraphEdge, type GraphNode, type SourceProfile, type StoredEdgeRef, type TableExportRequest, type TableCell, type TableColumn, type TableRowState, type TableTab } from '@neburyx/contracts';
import { isNotReadEdge, isNotReadNode, isUnmappedEdge, isUnmappedNode } from '../draft/unmapped.js';
import { edgeKey, elementKey } from '../state/keys.js';
import type { ColumnSpec } from './columns.js';
import type { SentTable } from './csv-failure.js';
import type { EntityRow, RelationshipRow } from './row-model.js';

const LINE_END = '\r\n';

/** What the table lists and how: the tab, its shown columns, its listed rows in their order, and the loaded items the computed columns count. */
export interface ListedTable {
  readonly tab: TableTab;
  readonly columns: readonly ColumnSpec[];
  /** On Entities the listed rows in their order; on Relationships the shown entities, which name the ends. */
  readonly entityRows: readonly EntityRow[];
  readonly relationshipRows: readonly RelationshipRow[];
  /** How many rows the tab lists of the loaded, shown items before the table's own filters, drill and groups narrow them: the "m" of "n of m rows". */
  readonly shownRows: number;
  readonly loaded: { readonly nodes: readonly GraphNode[]; readonly edges: readonly GraphEdge[] };
  readonly profile: SourceProfile;
  readonly sourceName: string;
  /** The tab is grouped and every one of its groups is collapsed, so rows are listed but none is carried. */
  readonly allCollapsed?: boolean;
}

/** The copy of the listed table: its CSV text and how many rows and columns it carries. */
export interface TableCopy {
  readonly text: string;
  readonly rows: number;
  readonly columns: number;
}

const nodeState = (node: GraphNode): TableRowState => (isUnmappedNode(node) ? 'unmapped' : isNotReadNode(node) ? 'notRead' : 'read');
const edgeState = (edge: GraphEdge): TableRowState => (isUnmappedEdge(edge) ? 'unmapped' : isNotReadEdge(edge) ? 'notRead' : 'read');

function contractColumns(table: ListedTable): readonly TableColumn[] {
  return table.columns.flatMap((spec) => {
    const column = tableColumnOf(table.tab, spec.id);
    return column === undefined ? [] : [column];
  });
}

function entityLines(table: ListedTable, columns: readonly TableColumn[]): readonly (readonly TableCell[])[] {
  const byKey = new Map(table.loaded.nodes.map((node) => [elementKey(node.ref), node]));
  const context = {
    profile: table.profile,
    sourceName: table.sourceName,
    lastObserved: latestObservedOf(table.loaded.edges),
    neighbors: loadedNeighborCountsOf(new Set(table.loaded.nodes.map((node) => tableEntityKey(node.ref))), table.loaded.edges),
  };
  return table.entityRows.flatMap((row) => {
    const node = byKey.get(row.key);
    return node === undefined ? [] : [entityTableCells({ node, state: nodeState(node), title: row.title.text, typeName: row.typeName }, columns, context)];
  });
}

function relationshipLines(table: ListedTable, columns: readonly TableColumn[]): readonly (readonly TableCell[])[] {
  const byKey = new Map(table.loaded.edges.map((edge) => [edgeKey(edge.ref), edge]));
  const nodes = new Map(table.loaded.nodes.map((node) => [elementKey(node.ref), node]));
  const ends = new Map(
    table.entityRows.flatMap((row) => {
      const node = nodes.get(row.key);
      return node === undefined ? [] : [[tableEntityKey(node.ref), { node, title: row.title.text }] as const];
    }),
  );
  const context = { profile: table.profile, sourceName: table.sourceName, ends };
  return table.relationshipRows.flatMap((row) => {
    const edge = byKey.get(row.key);
    return edge === undefined ? [] : [relationshipTableCells({ edge, state: edgeState(edge), name: row.name, origin: row.origin, lastObserved: row.lastObserved }, columns, context)];
  });
}

/** The listed table as CSV, its cells by the rule the server's file follows: the shown headings, then the listed rows in their order. */
export function tableCopyOf(table: ListedTable): TableCopy {
  const columns = contractColumns(table);
  const rows = table.tab === 'entities' ? entityLines(table, columns) : relationshipLines(table, columns);
  const headings = table.columns.filter((spec) => tableColumnOf(table.tab, spec.id) !== undefined).map((spec) => spec.label);
  return { text: `${tableCsvLines(headings, rows).join(LINE_END)}${LINE_END}`, rows: rows.length, columns: columns.length };
}

/** The computed columns' names as a refusal too large names them (T8s): Last observed without its unit. */
const COMPUTED_NAMES: Readonly<Record<'neighbors' | 'lastObserved', string>> = { neighbors: TABLE_HEADINGS.neighbors, lastObserved: 'Last observed' };

const isStored = (ref: GraphEdge['ref']): ref is StoredEdgeRef => 'stableId' in ref;
const isAggregate = (ref: GraphEdge['ref']): ref is AggregateEdgeRef => 'aggregate' in ref;

function distinctRefs(refs: readonly ElementRef[]): readonly ElementRef[] {
  const seen = new Map(refs.map((ref) => [elementKey(ref), ref]));
  return [...seen.values()];
}

/**
 * The export request of the listed table: the references of the rows in their order and the shown columns' ids, never a value. On the Entities tab, with a computed column shown, the loaded
 * relationships that touch a listed entity (rule-derived left out, as the counts leave them out) and those of their ends that are loaded; on the Relationships tab, the ends of the listed rows.
 */
export function tableExportRequestOf(table: ListedTable, mask: boolean): { readonly request: TableExportRequest; readonly sent: SentTable } {
  const columns = table.columns.flatMap((spec) => (tableColumnOf(table.tab, spec.id) === undefined ? [] : [spec.id]));
  const nodes = new Map(table.loaded.nodes.map((node) => [elementKey(node.ref), node]));
  const flag = mask ? { mask: true } : {};
  if (table.tab === 'relationships') {
    const edges = new Map(table.loaded.edges.map((edge) => [edgeKey(edge.ref), edge]));
    const listed = table.relationshipRows.flatMap((row) => {
      const edge = edges.get(row.key);
      return edge === undefined ? [] : [edge];
    });
    const ends = distinctRefs(listed.flatMap((edge) => [edge.from, edge.to]));
    const stored = listed.filter((edge) => isStored(edge.ref)).length;
    return {
      request: { kind: 'table-csv', format: 'csv', tab: 'relationships', columns, rows: listed.map((edge) => edge.ref), ends: [...ends], ...flag },
      sent: { tab: 'relationships', entities: ends.length, relationships: stored, aggregated: listed.length - stored, supportingRelationships: 0, supportingAggregates: 0, computed: [] },
    };
  }
  const rows = table.entityRows.flatMap((row) => {
    const node = nodes.get(row.key);
    return node === undefined ? [] : [node.ref];
  });
  const computed = (['neighbors', 'lastObserved'] as const).filter((id) => columns.includes(id));
  const listedKeys = new Set(rows.map(elementKey));
  const supports = computed.length === 0 ? [] : table.loaded.edges.filter((edge) => edge.semantics !== 'derived' && (listedKeys.has(elementKey(edge.from)) || listedKeys.has(elementKey(edge.to))));
  const edges = supports.flatMap((edge) => (isStored(edge.ref) ? [edge.ref] : []));
  const aggregates = supports.flatMap((edge) => (isAggregate(edge.ref) ? [edge.ref] : []));
  const loaded = distinctRefs(supports.flatMap((edge) => [edge.from, edge.to]).filter((end) => nodes.has(elementKey(end)) && !listedKeys.has(elementKey(end))));
  return {
    request: { kind: 'table-csv', format: 'csv', tab: 'entities', columns, rows, ...(computed.length === 0 ? {} : { supporting: { edges, aggregates, loaded: [...loaded] } }), ...flag },
    sent: { tab: 'entities', entities: rows.length, relationships: 0, aggregated: 0, supportingRelationships: edges.length, supportingAggregates: aggregates.length, computed: computed.map((id) => COMPUTED_NAMES[id]) },
  };
}
