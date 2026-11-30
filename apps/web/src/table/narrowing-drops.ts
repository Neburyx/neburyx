import type { GraphEdge, GraphNode, SourceProfile } from '@neburyx/contracts';
import { isUnmappedNode } from '../draft/unmapped.js';
import type { TableColumnChoices, TableTab } from '../state/presentation-state.js';
import { maskedEntityColumns } from './sort-rules.js';
import type { ColumnSpec } from './columns.js';
import { withFilter, withSearch, type TabNarrowing } from './filter-model.js';
import { columnOffNote, maskClearedNote } from './narrowing-copy.js';

/** What the mask, turned on just now, takes from a tab: the columns of personal data, whether the search matched one of their cells just before, and whether the sort was on one, which the note counts with the rest. */
export interface MaskTurnedOn {
  readonly personal: ReadonlySet<string>;
  readonly searchMatched: boolean;
  readonly sortCleared: boolean;
}

interface DropInput {
  readonly tab: TableTab;
  readonly narrowing: TabNarrowing;
  /** The names of the columns the tab offered while they were known, for the note, as a property column leaves the tab while the graph is read again. */
  readonly names: ReadonlyMap<string, string>;
  readonly shown: readonly ColumnSpec[];
  /** The shown columns that offer a funnel now. */
  readonly filterable: ReadonlySet<string>;
  readonly choices: TableColumnChoices;
  /** No column is taken to have left while the graph is read again or the profile is not read. */
  readonly unsure: boolean;
  readonly mask: MaskTurnedOn | undefined;
}

/** The narrowing left, the note that says what went (the same narrowing and no note when nothing went), and whether the note names the sort the mask cleared, which is then not said again. */
export interface Drops {
  readonly narrowing: TabNarrowing;
  readonly note: string | undefined;
  readonly toldSort: boolean;
}

/**
 * What a tab's search and filters lose, and why, so a filter never stays on something unseen: a filter whose column is turned off (said by name), whose property left the tab
 * (said by nothing, as the column itself went), whose column lost its funnel to a masked value, or, with the mask turned on just now, whose column holds personal data. The search
 * goes when the mask is turned on and it matched a cell of personal data just before.
 */
export function narrowingDrops({ tab, narrowing, names, shown, filterable, choices, unsure, mask }: DropInput): Drops {
  let left = narrowing;
  const off: string[] = [];
  const masked: string[] = [];
  const nameOf = (column: string): string => names.get(column) ?? column;
  for (const column of narrowing.filters.keys()) {
    const isShown = shown.some((spec) => spec.id === column);
    // the mask is turned on as the graph is read again, when no property column is listed, so personal data is dropped whether its column is listed or not
    if (choices[tab][column] === false) off.push(nameOf(column));
    else if (mask?.personal.has(column) === true || (isShown && !filterable.has(column))) masked.push(nameOf(column));
    else if (isShown || unsure) continue;
    left = withFilter(left, column, undefined);
  }
  const searchGoes = mask?.searchMatched === true && narrowing.search.trim() !== '';
  if (searchGoes) left = withSearch(left, '');
  const maskNote = masked.length > 0 || searchGoes;
  const notes = [...off.map(columnOffNote), ...(maskNote ? [maskClearedNote(masked, searchGoes, mask?.sortCleared === true)] : [])];
  return { narrowing: left, note: notes.length === 0 ? undefined : notes.join(' '), toldSort: maskNote && mask?.sortCleared === true };
}

const titledWithPii = (profile: SourceProfile | undefined): ReadonlySet<string> => new Set((profile?.entityTypes ?? []).filter((type) => type.titleUsesPii).map((type) => type.type));

/** The Entities tab's columns of personal data among its listed rows: a property marked as such, **Key property** when a key is, and **Entity** when a type's title uses one. */
export function personalEntityColumns(listed: readonly GraphNode[], profile: SourceProfile | undefined): ReadonlySet<string> {
  const columns = new Set(maskedEntityColumns(listed, profile, true));
  const titled = titledWithPii(profile);
  if (listed.some((node) => !isUnmappedNode(node) && titled.has(node.ref.entityType))) columns.add('entity');
  return columns;
}

/** The Relationships tab's columns of personal data among its listed rows: **From** and **To** when the title of an end's type uses one. A relationship holds no properties marked as such. */
export function personalRelationshipColumns(listed: readonly GraphEdge[], profile: SourceProfile | undefined): ReadonlySet<string> {
  const titled = titledWithPii(profile);
  const columns = new Set<string>();
  for (const edge of listed) {
    if (titled.has(edge.from.entityType)) columns.add('from');
    if (titled.has(edge.to.entityType)) columns.add('to');
  }
  return columns;
}
