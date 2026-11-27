import { entityTableCells, latestObservedOf, loadedNeighborCountsOf, relationshipTableCells, tableColumnOf, tableCsvLines, tableEntityKey, type GraphEdge, type GraphNode, type SourceProfile, type TableCell, type TableColumn, type TableRowState, type TableTab } from '@neburyx/contracts';
import { isNotReadEdge, isNotReadNode, isUnmappedEdge, isUnmappedNode } from '../draft/unmapped.js';
import { edgeKey, elementKey } from '../state/keys.js';
import type { ColumnSpec } from './columns.js';
import type { EntityRow, RelationshipRow } from './row-model.js';

const LINE_END = '\r\n';

/** What the table lists and how: the tab, its shown columns, its listed rows in their order, and the loaded items the computed columns count. */
export interface ListedTable {
  readonly tab: TableTab;
  readonly columns: readonly ColumnSpec[];
  readonly entityRows: readonly EntityRow[];
  readonly relationshipRows: readonly RelationshipRow[];
  readonly loaded: { readonly nodes: readonly GraphNode[]; readonly edges: readonly GraphEdge[] };
  readonly profile: SourceProfile;
  readonly sourceName: string;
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
