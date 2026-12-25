import { csvRow, cutCellText, type CsvCell } from './csv-cell.js';
import type { Count, GraphEdge, GraphNode, GraphProperty } from './graph.js';
import { observedInterval } from './observed-time.js';
import type { SourceProfile } from './profile.js';

export const TABLE_TABS = ['entities', 'relationships'] as const;
export type TableTab = (typeof TABLE_TABS)[number];

export const ENTITY_TABLE_COLUMNS = ['entity', 'type', 'keyProperty', 'lastObserved', 'source', 'neighbors'] as const;
export const RELATIONSHIP_TABLE_COLUMNS = ['relationship', 'from', 'to', 'origin', 'lastObserved', 'source'] as const;
export const PROPERTY_COLUMN_PREFIX = 'property:';

type EntityColumn = (typeof ENTITY_TABLE_COLUMNS)[number];
type RelationshipColumn = (typeof RELATIONSHIP_TABLE_COLUMNS)[number];
type BuiltInColumn = EntityColumn | RelationshipColumn;

/** The headings the table draws for its built-in columns; a file and a copy use them as they are. */
export const TABLE_HEADINGS: Readonly<Record<BuiltInColumn, string>> = {
  entity: 'Entity',
  type: 'Type',
  keyProperty: 'Key property',
  lastObserved: 'Last observed (UTC)',
  source: 'Source',
  neighbors: 'Neighbors (loaded)',
  relationship: 'Relationship',
  from: 'From',
  to: 'To',
  origin: 'Origin',
};

const KEY_SEPARATOR = ' · ';

/** A column of a table export: a built-in one, or a property the mapping lists, by its key. */
export type TableColumn = { readonly kind: 'builtIn'; readonly id: BuiltInColumn } | { readonly kind: 'property'; readonly key: string };

const builtInColumns = (tab: TableTab): readonly BuiltInColumn[] => (tab === 'entities' ? ENTITY_TABLE_COLUMNS : RELATIONSHIP_TABLE_COLUMNS);

/** The column an id names on a tab, or `undefined` when the tab has no such column. */
export function tableColumnOf(tab: TableTab, id: string): TableColumn | undefined {
  if (id.startsWith(PROPERTY_COLUMN_PREFIX)) {
    const key = id.slice(PROPERTY_COLUMN_PREFIX.length);
    return key.length === 0 ? undefined : { kind: 'property', key };
  }
  const found = builtInColumns(tab).find((column) => column === id);
  return found === undefined ? undefined : { kind: 'builtIn', id: found };
}

/** The latest observed instant of each entity among the given relationships, at either end, by `tableEntityKey`; an entity with no dated relationship has none. */
export function latestObservedOf(edges: readonly GraphEdge[]): ReadonlyMap<string, number> {
  const latest = new Map<string, number>();
  for (const edge of edges) {
    const last = observedInterval(edge)?.[1];
    if (last === undefined) continue;
    for (const end of [edge.from, edge.to]) {
      const key = tableEntityKey(end);
      latest.set(key, Math.max(last, latest.get(key) ?? last));
    }
  }
  return latest;
}

/**
 * The distinct loaded entities each entity is joined to by a relationship that is not rule-derived, by `tableEntityKey`. An entity is not its own neighbour, and an end that `loaded` does not hold
 * is not counted, so a caller that knows every loaded entity passes them all.
 */
export function loadedNeighborCountsOf(loaded: ReadonlySet<string>, edges: readonly GraphEdge[]): ReadonlyMap<string, number> {
  const neighbors = new Map<string, Set<string>>();
  const join = (one: string, other: string): void => {
    const held = neighbors.get(one) ?? new Set<string>();
    held.add(other);
    neighbors.set(one, held);
  };
  for (const edge of edges) {
    if (edge.semantics === 'derived') continue;
    const from = tableEntityKey(edge.from);
    const to = tableEntityKey(edge.to);
    if (from === to || !loaded.has(from) || !loaded.has(to)) continue;
    join(from, to);
    join(to, from);
  }
  return new Map([...loaded].map((key) => [key, neighbors.get(key)?.size ?? 0]));
}

/** What a cell of a table export holds: text, a number written as a number, or nothing. */
export type TableCell = { readonly kind: 'text'; readonly text: string } | { readonly kind: 'number'; readonly value: number } | { readonly kind: 'empty' };

const EMPTY: TableCell = { kind: 'empty' };
const textCell = (text: string): TableCell => (text.length === 0 ? EMPTY : { kind: 'text', text });

/** How far a row was read: a read item, a saved item not read again, or an item of a type the mapping no longer lists. Only the browser holds the last two. */
export type TableRowState = 'read' | 'notRead' | 'unmapped';

const ZONE_NAME = /\[[^\]]*\]$/;

/** An instant as ISO 8601 in UTC to the second, the form a spreadsheet reads: `2026-10-28T09:40:12Z`. */
export function tableInstantText(instant: number): string {
  return new Date(instant).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function plainText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value) ?? '';
}

/** A property's value as a cell: a value over the byte limit with its marker, a mask as it came, a zoned date time in UTC, a finite number as a number, anything else as its text. */
function valueCell(property: GraphProperty): TableCell {
  const { value } = property;
  if (property.truncated !== undefined && !property.masked) return textCell(cutCellText(typeof value === 'string' ? value : undefined, property.truncated.limit));
  if (value === undefined || value === null) return EMPTY;
  if (property.masked) return textCell(plainText(value));
  if (typeof value === 'number' && Number.isFinite(value)) return { kind: 'number', value };
  if (property.dataClass === 'dateTime' && typeof value === 'string') {
    const instant = Date.parse(value.replace(ZONE_NAME, ''));
    if (!Number.isNaN(instant)) return textCell(tableInstantText(instant));
  }
  return textCell(plainText(value));
}

function listedCell(properties: readonly GraphProperty[], state: TableRowState, key: string): TableCell {
  if (state !== 'read') return EMPTY;
  const property = properties.find((candidate) => candidate.key === key);
  return property === undefined ? EMPTY : valueCell(property);
}

const titleText = (title: string, node: GraphNode): string => (node.display.truncated === undefined ? title : cutCellText(title, node.display.truncated.limit));

type EntityTypeProfile = SourceProfile['entityTypes'][number];
type RelationshipTypeProfile = SourceProfile['relationshipTypes'][number];

const entityTypeOf = (profile: SourceProfile, node: GraphNode): EntityTypeProfile | undefined => profile.entityTypes.find((entry) => entry.type === node.ref.entityType);

/** The mapping rows that list properties for a relationship: none for an aggregate or a rule-derived one. */
export function relationshipRowsOf(profile: SourceProfile, edge: GraphEdge): readonly RelationshipTypeProfile[] {
  const { ref } = edge;
  if ('aggregate' in ref || 'derived' in ref || edge.semantics === 'derived') return [];
  return profile.relationshipTypes.filter((row) => !row.aggregate && row.type === edge.type && row.from === ref.from && row.to === ref.to);
}

/** The key the computed columns and the ends are looked up by. */
export const tableEntityKey = (ref: { readonly entityType: string; readonly stableId: string }): string => `${ref.entityType}\u0000${ref.stableId}`;

export interface TableRowContext {
  readonly profile: SourceProfile;
  /** The name of the investigation's source, the same in every row. */
  readonly sourceName: string;
  /** The latest observed instant of each entity among the loaded relationships, by `tableEntityKey`. */
  readonly lastObserved?: ReadonlyMap<string, number>;
  /** The distinct loaded neighbours of each entity, by `tableEntityKey`; `unknown` where the number would count what the file does not list and the reader may not be told of. */
  readonly neighbors?: ReadonlyMap<string, number | 'unknown'>;
  /** The entities a relationship row names at its ends, by `tableEntityKey`. */
  readonly ends?: ReadonlyMap<string, { readonly node: GraphNode; readonly title: string }>;
}

export interface EntityTableRow {
  readonly node: GraphNode;
  readonly state: TableRowState;
  /** The title as the table names the entity: the read title, or what stands for an item that was not read. */
  readonly title: string;
  /** The type as the table names it. */
  readonly typeName: string;
}

function entityCell(row: EntityTableRow, column: TableColumn, context: TableRowContext): TableCell {
  if (column.kind === 'property') {
    const type = row.state === 'unmapped' ? undefined : entityTypeOf(context.profile, row.node);
    return type?.properties.includes(column.key) === true ? listedCell(row.node.properties, row.state, column.key) : EMPTY;
  }
  const key = tableEntityKey(row.node.ref);
  switch (column.id) {
    case 'entity':
      return textCell(row.state === 'read' ? titleText(row.title, row.node) : row.title);
    case 'type':
      return textCell(row.typeName);
    case 'keyProperty': {
      if (row.state !== 'read') return EMPTY;
      const names = entityTypeOf(context.profile, row.node)?.keyProperties ?? [];
      const values = names.flatMap((name) => {
        const property = row.node.properties.find((candidate) => candidate.key === name);
        const cell = property === undefined ? EMPTY : valueCell(property);
        return cell.kind === 'text' ? [cell.text] : cell.kind === 'number' ? [String(cell.value)] : [];
      });
      return textCell(values.join(KEY_SEPARATOR));
    }
    case 'lastObserved': {
      const instant = context.lastObserved?.get(key);
      return instant === undefined ? EMPTY : textCell(tableInstantText(instant));
    }
    case 'source':
      return textCell(context.sourceName);
    case 'neighbors': {
      const count = context.neighbors?.get(key);
      if (count === 'unknown') return textCell(count);
      return count === undefined ? EMPTY : { kind: 'number', value: count };
    }
    default:
      return EMPTY;
  }
}

/** The cells of one Entities row, in the order of `columns`. */
export const entityTableCells = (row: EntityTableRow, columns: readonly TableColumn[], context: TableRowContext): readonly TableCell[] => columns.map((column) => entityCell(row, column, context));

const COUNT_FORMAT = new Intl.NumberFormat('en-US');

/** An aggregate's Origin as the table words it, with the member count's quality. */
export function aggregateOriginText(count: Count): string {
  if (count.value === undefined) return 'Aggregate · members';
  const number = COUNT_FORMAT.format(count.value);
  const members = count.value === 1 ? 'member' : 'members';
  switch (count.quality) {
    case 'exact':
      return `Aggregate · ${number} ${members} · exact`;
    case 'estimated':
      return `Aggregate · ~ ${number} ${members} (estimated)`;
    case 'lowerBound':
      return `Aggregate · ≥ ${number} ${members} · lower bound`;
    case 'unknown':
      return 'Aggregate · members';
    default: {
      const unreachable: never = count.quality;
      return unreachable;
    }
  }
}

export const derivedOriginText = (rule: { readonly ruleId: string; readonly ruleVersion: number } | undefined): string => (rule === undefined ? 'Rule-derived' : `Rule-derived · ${rule.ruleId} v${rule.ruleVersion}`);

/** The words the table gives a stored relationship and one whose origin the source does not state. */
export const ORIGIN_WORDS = { stored: 'Stored', notStated: 'Origin not stated' } as const;

/** A read relationship's Origin as the table words it. */
export function relationshipOriginText(edge: GraphEdge): string {
  if ('aggregate' in edge.ref && edge.memberCount !== undefined) return aggregateOriginText(edge.memberCount);
  switch (edge.semantics) {
    case 'stored':
      return ORIGIN_WORDS.stored;
    case 'derived':
      return derivedOriginText(edge.derivation);
    case 'unknown':
      return ORIGIN_WORDS.notStated;
    default: {
      const unreachable: never = edge.semantics;
      return unreachable;
    }
  }
}

export interface RelationshipTableRow {
  readonly edge: GraphEdge;
  readonly state: TableRowState;
  /** The relationship as the table names it. */
  readonly name: string;
  /** Origin as the table words it. */
  readonly origin: string;
  /** The latest observed instant of the relationship itself. */
  readonly lastObserved: number | undefined;
}

function endCell(end: { readonly entityType: string; readonly stableId: string }, context: TableRowContext): TableCell {
  const named = context.ends?.get(tableEntityKey(end));
  return textCell(named === undefined ? end.stableId : titleText(named.title, named.node));
}

function relationshipCell(row: RelationshipTableRow, column: TableColumn, context: TableRowContext): TableCell {
  if (column.kind === 'property') {
    if (row.state === 'unmapped') return EMPTY;
    const listed = relationshipRowsOf(context.profile, row.edge).some((mapping) => mapping.properties.includes(column.key));
    return listed ? listedCell(row.edge.properties, row.state, column.key) : EMPTY;
  }
  switch (column.id) {
    case 'relationship':
      return textCell(row.name);
    case 'from':
      return endCell(row.edge.from, context);
    case 'to':
      return endCell(row.edge.to, context);
    case 'origin':
      return textCell(row.origin);
    case 'lastObserved':
      return row.lastObserved === undefined ? EMPTY : textCell(tableInstantText(row.lastObserved));
    case 'source':
      return textCell(context.sourceName);
    default:
      return EMPTY;
  }
}

/** The cells of one Relationships row, in the order of `columns`. */
export const relationshipTableCells = (row: RelationshipTableRow, columns: readonly TableColumn[], context: TableRowContext): readonly TableCell[] => columns.map((column) => relationshipCell(row, column, context));

/** One value the listings agree on, or nothing when one gives none or two differ. */
function agreed(values: readonly (string | undefined)[]): string | undefined {
  const [first] = values;
  return first !== undefined && values.every((value) => value === first) ? first : undefined;
}

/** A property column's heading over the mapping listings of the rows' types: the agreed label or the key, then the agreed unit in parentheses. */
export function propertyHeading(listings: readonly Pick<EntityTypeProfile, 'properties' | 'propertyDisplay'>[], key: string): string {
  const display = listings.filter((listing) => listing.properties.includes(key)).map((listing) => listing.propertyDisplay?.[key]);
  const name = agreed(display.map((entry) => entry?.label)) ?? key;
  const unit = agreed(display.map((entry) => entry?.unit));
  return unit === undefined ? name : `${name} (${unit})`;
}

/** The headings of the columns, a property's over the listings of the types the rows hold. */
export function tableHeadings(columns: readonly TableColumn[], listings: readonly Pick<EntityTypeProfile, 'properties' | 'propertyDisplay'>[]): readonly string[] {
  return columns.map((column) => (column.kind === 'builtIn' ? TABLE_HEADINGS[column.id] : propertyHeading(listings, column.key)));
}

const csvValueOf = (cell: TableCell): CsvCell => (cell.kind === 'text' ? cell.text : cell.kind === 'number' ? cell.value : null);

/** The heading row and the rows as CSV lines, every text guarded against spreadsheet formulas. */
export const tableCsvLines = (headings: readonly string[], rows: readonly (readonly TableCell[])[]): readonly string[] => [csvRow(headings), ...rows.map((cells) => csvRow(cells.map(csvValueOf)))];
