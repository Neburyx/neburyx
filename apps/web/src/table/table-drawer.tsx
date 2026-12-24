import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useProfile } from '../canvas/profile-context.js';
import { panelId, tabId, TabList } from '../patterns/builder/tabs.js';
import { useClientState, useLoadedGraph } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { entitiesTab, noRelationshipOf, relationshipsTab, selectionStatus, sortDroppedAnnouncement, sortedAnnouncement, TABLE_COPY } from './copy.js';
import { nextSort, sortedRows } from './sort-keys.js';
import { maskedEntityColumns, maskedRelationshipColumns, personalColumns, sortDrop } from './sort-rules.js';
import type { TableTab } from '../state/presentation-state.js';
import { columnsOfTab } from './columns.js';
import { NO_NARROWING, withFilter, withSearch, type ColumnFilter, type TabNarrowing } from './filter-model.js';
import { holdsSearchWord, isNarrowing, narrowRows, narrows } from './filter-match.js';
import { valueEntries, type ValueEntry } from './filter-values.js';
import { FilterHost, type CloseTo } from './filter-host.js';
import { matchingRows } from './narrowing-copy.js';
import { NarrowingCount, NoMatch, SearchRows } from './narrowing-controls.js';
import { narrowingDrops, personalEntityColumns, personalRelationshipColumns, type MaskTurnedOn } from './narrowing-drops.js';
import { cellReading, type Column, type Funnels } from './row-table.js';
import { useDrawerWidth } from './use-drawer-width.js';
import { useBoundSourceName } from '../shell/use-current-source.js';
import { shownColumns } from './columns.js';
import { ColumnsMenu } from './columns-menu.js';
import type { ListedTable } from './table-csv.js';
import { EmptyView, UnreadView } from './empty-view.js';
import { entityColumns, EntityTable, type EntityColumnsContext } from './entity-table.js';
import { loadedNeighborCounts } from './neighbor-count.js';
import { entityPropertyColumns, relationshipPropertyColumns } from './property-columns.js';
import { relationshipColumns, RelationshipTable, type RelationshipColumnsContext } from './relationship-table.js';
import { entityRows, relationshipRows, type EntityRow, type RelationshipRow } from './row-model.js';
import { SelectionAnnouncer, type Announcer } from './selection-announcer.js';
import { DrillBar, GoneBar } from './drill-bar.js';
import { DrillWatch } from './drill-watch.js';
import { useTableDrill } from './use-table-drill.js';
import { notListed, rowNames } from './selected-rows.js';
import { NoteBar } from './note-bar.js';
import { cutBand, withCutValue } from './cut-copy.js';
import { cutCountsOf } from './cut-counts.js';
import { CutMatchContext } from './cut-match-context.js';
import { cutNarrowing } from './cut-matches.js';
import { RowNoteContext, ShowRowContext, type ShowRow } from './row-openers.js';
import { useRowNote } from './use-row-note.js';
import { edgeKey, elementKey } from '../state/keys.js';
import { focusTableToggle } from './table-toggle.js';
import { useShownRows } from './use-shown-rows.js';
import { useDrawerFit, useSideways } from './use-drawer-fit.js';
import { useTablePhase } from './use-table-phase.js';
import { choiceName, GroupBy, NO_GROUPING } from './group-by.js';
import { GROUP_COPY, groupedAnnouncement, groupingDroppedAnnouncement, maskClearedGrouping } from './group-copy.js';
import { groupRows, typeGroupCell, type GroupCell } from './row-groups.js';
import { entityReader, relationshipReader } from './group-columns.js';
import { useTabGroups } from './use-tab-groups.js';
import { useTableGrouping } from './use-table-grouping.js';
import { carriedRows } from './group-tree.js';
import type { TableGrouping } from '../state/presentation-state.js';
import { useNothingAnswered } from '../workspace/use-nothing-answered.js';

const TABS = 'table';
const NO_ENTITY_ROWS: readonly EntityRow[] = [];
const NO_RELATIONSHIP_ROWS: readonly RelationshipRow[] = [];

/** The columns each tab shows and the ones that offer no sort, as the drawer and the sort's watch both read them. */
function useSortableColumns() {
  const state = useClientState();
  const choices = useStoreSelector(state.presentation.view, (current) => current.tableColumns);
  const masking = useStoreSelector(state.mask, (mask) => mask);
  const profile = useProfile();
  const loaded = useLoadedGraph();
  const shown = useShownRows();
  const entityProperties = useMemo(() => entityPropertyColumns(profile, loaded.nodes), [profile, loaded]);
  const relationshipProperties = useMemo(() => relationshipPropertyColumns(profile, loaded.edges), [profile, loaded]);
  const entityShown = useMemo(() => shownColumns('entities', choices, entityProperties), [choices, entityProperties]);
  const relationshipShown = useMemo(() => shownColumns('relationships', choices, relationshipProperties), [choices, relationshipProperties]);
  const entityMasked = useMemo(() => maskedEntityColumns(shown.nodes, profile, masking), [shown, profile, masking]);
  const relationshipMasked = useMemo(() => maskedRelationshipColumns(shown.edges), [shown]);
  return { choices, profile, loaded, shown, entityProperties, relationshipProperties, entityShown, relationshipShown, entityMasked, relationshipMasked };
}

/** Each tab's rows and the columns that read them, built once from the loaded graph, the profile and the shown columns. */
function useTableModel() {
  const base = useSortableColumns();
  const { profile, loaded, shown, entityShown, relationshipShown, entityMasked, relationshipMasked } = base;
  const sourceName = useBoundSourceName();
  const rows = useMemo(() => entityRows(shown.nodes, loaded.edges, profile), [shown, loaded, profile]);
  const links = useMemo(() => relationshipRows(shown.edges, shown.nodes, profile), [shown, profile]);
  const entityContext = useMemo((): EntityColumnsContext => ({ byKey: new Map(loaded.nodes.map((node) => [elementKey(node.ref), node])), neighbors: loadedNeighborCounts(loaded.nodes, loaded.edges), sourceName, profile, masked: entityMasked }), [loaded, sourceName, profile, entityMasked]);
  const relationshipContext = useMemo((): RelationshipColumnsContext => ({ byKey: new Map(loaded.edges.map((edge) => [edgeKey(edge.ref), edge])), sourceName, profile, masked: relationshipMasked }), [loaded, sourceName, profile, relationshipMasked]);
  // each tab's one ordered list: what the table draws, and what selection, the drill and copy read in that order
  const entityColumnList = useMemo(() => entityColumns(entityShown, entityContext), [entityShown, entityContext]);
  const relationshipColumnList = useMemo(() => relationshipColumns(relationshipShown, relationshipContext), [relationshipShown, relationshipContext]);
  return { ...base, sourceName, rows, links, entityColumnList, relationshipColumnList };
}

/** The shown columns of a tab as the search and the filters read them, by ID. */
function shownReaders<Row>(columns: readonly Column<Row>[], shown: readonly { readonly id: string }[]): ReadonlyMap<string, Column<Row>> {
  return new Map(shown.flatMap((spec) => columns.filter((column) => column.id === spec.id).map((column) => [column.id, column] as const)));
}

/** The rows the tab's own search and filters leave, in the order they came. */
function useNarrowed<Row>(rows: readonly Row[], columns: readonly Column<Row>[], shown: readonly { readonly id: string }[], narrowing: TabNarrowing) {
  const readers = useMemo(() => shownReaders(columns, shown), [columns, shown]);
  const readCell = useCallback((row: Row, column: string) => {
    const reader = readers.get(column);
    return reader === undefined ? { blank: 'empty' as const } : cellReading(reader, row);
  }, [readers]);
  const ids = useMemo(() => [...readers.keys()], [readers]);
  const narrowed = useMemo(() => narrowRows(rows, narrowing, ids, readCell), [rows, narrowing, ids, readCell]);
  return useMemo(() => ({ narrowed, readCell, ids }), [narrowed, readCell, ids]);
}

/** Whether a search word is in a cell of personal data of the tab's rows, read before the mask is turned on. */
function searchTouches<Row>(search: string, rows: readonly Row[], columns: readonly Column<Row>[], personal: ReadonlySet<string>): boolean {
  if (search.trim() === '') return false;
  const held = columns.filter((column) => personal.has(column.id));
  return held.length > 0 && rows.some((row) => held.some((column) => holdsSearchWord(search, cellReading(column, row))));
}

/**
 * Drops what a tab's search and filters can no longer stand on, through the one action that sets them, and says what went in the note bar: a filter whose column is turned off or
 * left the tab or took a masked value, and, when the mask is turned on, every filter on personal data and a search that matched it. It watches while the drawer is closed too.
 */
/** Set by the narrowing's watch when its note named the sort the mask cleared, so the sort's own watch does not say it again; read once, in the same commit. */
type SortTold = { current: boolean };

function NarrowingWatch({ onDrop, sortTold }: { readonly onDrop: (note: string) => void; readonly sortTold: SortTold }) {
  const state = useClientState();
  const narrowings = useStoreSelector(state.presentation.view, (current) => current.tableNarrowing);
  const sorts = useStoreSelector(state.presentation.view, (current) => current.tableSort);
  const masking = useStoreSelector(state.mask, (mask) => mask);
  const rereading = useStoreSelector(state.rereading, (current) => current);
  const { choices, profile, shown, entityProperties, relationshipProperties, entityShown, relationshipShown, rows, links, entityColumnList, relationshipColumnList } = useTableModel();
  const unsure = rereading || profile === undefined;
  // what the mask would take, as it stands while the mask is off; kept for the moment it is turned on, when the graph is read again and nothing is listed
  const reading = useMemo((): Readonly<Record<TableTab, MaskTurnedOn>> | undefined => {
    if (masking || rereading) return undefined;
    const entityPersonal = personalEntityColumns(shown.nodes, profile);
    const relationshipPersonal = personalRelationshipColumns(shown.edges, profile);
    return {
      entities: { personal: entityPersonal, searchMatched: searchTouches(narrowings.entities.search, rows, entityColumnList, entityPersonal), sortCleared: sorts.entities !== undefined && personalColumns(profile).has(sorts.entities.column) },
      relationships: { personal: relationshipPersonal, searchMatched: searchTouches(narrowings.relationships.search, links, relationshipColumnList, relationshipPersonal), sortCleared: false },
    };
  }, [masking, rereading, shown, profile, narrowings, rows, links, entityColumnList, relationshipColumnList, sorts]);
  const before = useRef(reading);
  const wasMasking = useRef(masking);
  const names = useRef(new Map<string, string>());
  useLayoutEffect(() => {
    const turnedOn = masking && !wasMasking.current;
    wasMasking.current = masking;
    const said: string[] = [];
    sortTold.current = false;
    for (const tab of TABLE_TABS) for (const spec of columnsOfTab(tab, tab === 'entities' ? entityProperties : relationshipProperties)) names.current.set(spec.id, spec.label);
    for (const tab of TABLE_TABS) {
      const list: readonly Column<never>[] = tab === 'entities' ? entityColumnList : relationshipColumnList;
      const drops = narrowingDrops({
        tab,
        narrowing: narrowings[tab],
        names: names.current,
        shown: tab === 'entities' ? entityShown : relationshipShown,
        filterable: new Set(list.filter((column) => column.filter !== undefined).map((column) => column.id)),
        choices,
        unsure,
        mask: turnedOn ? before.current?.[tab] : undefined,
      });
      if (drops.narrowing !== narrowings[tab]) state.presentation.setTableNarrowing(tab, drops.narrowing);
      if (drops.note !== undefined) said.push(drops.note);
      if (drops.toldSort) sortTold.current = true;
    }
    if (reading !== undefined) before.current = reading;
    if (said.length > 0) onDrop(said.join(' '));
  }, [masking, narrowings, entityColumnList, relationshipColumnList, entityProperties, relationshipProperties, entityShown, relationshipShown, choices, unsure, reading, state, onDrop, sortTold]);
  return null;
}

const TABLE_TABS: readonly TableTab[] = ['entities', 'relationships'];
const NONE: ReadonlySet<string> = new Set();

/**
 * Drops a tab's sort once its column is turned off, leaves the tab or becomes masked, through the one action that sets a sort, so a column that returns finds none; it watches
 * while the drawer is closed too. The scroll and the focus stay as they are.
 */
function SortWatch({ say, sortTold }: { readonly say: (said: string) => void; readonly sortTold: SortTold }) {
  const state = useClientState();
  const sorts = useStoreSelector(state.presentation.view, (current) => current.tableSort);
  const { choices, profile, entityShown, relationshipShown, entityMasked, relationshipMasked } = useSortableColumns();
  const rereading = useStoreSelector(state.rereading, (current) => current);
  const masking = useStoreSelector(state.mask, (mask) => mask);
  // while the graph is read again no row is listed, so the profile says which entity columns the mask turned on hides; a relationship has no personal data
  const personal = useMemo(() => (rereading && masking ? personalColumns(profile) : new Set<string>()), [rereading, masking, profile]);
  const unsure = rereading || profile === undefined;
  useLayoutEffect(() => {
    const said: string[] = [];
    for (const tab of TABLE_TABS) {
      const sort = sorts[tab];
      const reason = tab === 'entities' ? sortDrop(sort, tab, entityShown, choices, rereading ? personal : entityMasked, unsure) : sortDrop(sort, tab, relationshipShown, choices, rereading ? NONE : relationshipMasked, unsure);
      if (sort === undefined || reason === undefined) continue;
      state.presentation.setTableSort(tab, undefined);
      // the mask's note already named this sort
      if (reason === 'masked' && sortTold.current) continue;
      said.push(sortDroppedAnnouncement(sort.name, reason));
    }
    sortTold.current = false;
    if (said.length > 0) say(said.join(' '));
  }, [sorts, choices, entityShown, relationshipShown, entityMasked, relationshipMasked, personal, rereading, unsure, state, say, sortTold]);
  return null;
}

/**
 * Drops a tab's grouping by a property once no loaded type lists the property, said in the grouping's status, and when the mask turned on hides it, said in the note bar, through
 * the one action that sets a grouping; it watches while the drawer is closed too. A grouping by type is never dropped.
 */
function GroupingWatch({ say, onDrop }: { readonly say: (said: string) => void; readonly onDrop: (note: string) => void }) {
  const state = useClientState();
  const groupings = useStoreSelector(state.presentation.view, (current) => current.tableGrouping);
  const { profile, entityProperties, relationshipProperties } = useSortableColumns();
  const rereading = useStoreSelector(state.rereading, (current) => current);
  const masking = useStoreSelector(state.mask, (mask) => mask);
  // while the graph is read again no row is listed, so the profile says which entity columns the mask turned on hides; a relationship has no personal data
  const personal = useMemo(() => (rereading && masking ? personalColumns(profile) : NONE), [rereading, masking, profile]);
  const unsure = rereading || profile === undefined;
  useLayoutEffect(() => {
    for (const tab of TABLE_TABS) {
      const grouping = groupings[tab]?.grouping;
      if (grouping?.by !== 'property') continue;
      if (tab === 'entities' && personal.has(grouping.column)) {
        state.presentation.setTableGrouping(tab, undefined);
        onDrop(maskClearedGrouping(grouping.name));
        continue;
      }
      if (unsure || columnsOfTab(tab, tab === 'entities' ? entityProperties : relationshipProperties).some((spec) => spec.id === grouping.column)) continue;
      state.presentation.setTableGrouping(tab, undefined);
      say(groupingDroppedAnnouncement(grouping.name, 'gone'));
    }
  }, [groupings, personal, unsure, entityProperties, relationshipProperties, state, say, onDrop]);
  return null;
}

interface NarrowingNote {
  readonly text: string;
  readonly dismiss: () => void;
  /** Says the tab's count, once typing has paused. */
  readonly sayCount: (count: string) => void;
}

/** Which column's filter popover is open, on which tab; one at a time. */
interface OpenFilter {
  readonly tab: TableTab;
  readonly column: string;
}

const COUNT_PAUSE = 1000;

const relationshipTypeCell = (row: RelationshipRow): GroupCell => typeGroupCell(row.name, row.name);
const countGroups = <Row,>(rows: readonly Row[], cellOf: ((row: Row) => GroupCell) | undefined): number => (cellOf === undefined ? 0 : groupRows(rows, cellOf).length);

/** The ID the menu gives a grouping. */
const choiceOf = (grouping: TableGrouping | undefined): string => (grouping === undefined ? NO_GROUPING : grouping.by === 'type' ? 'type' : grouping.column);

function OpenDrawer({ saySort, sayGroup, narrowingNote }: { readonly saySort: (said: string) => void; readonly sayGroup: (said: string) => void; readonly narrowingNote: NarrowingNote }) {
  const state = useClientState();
  const tab = useStoreSelector(state.presentation.view, (current) => current.tableTab);
  const menuOpen = useStoreSelector(state.presentation.view, (current) => current.tableColumnsOpen);
  const compact = useStoreSelector(state.presentation.view, (current) => current.tableDensity === 'compact');
  const sorts = useStoreSelector(state.presentation.view, (current) => current.tableSort);
  const narrowings = useStoreSelector(state.presentation.view, (current) => current.tableNarrowing);
  const groupings = useStoreSelector(state.presentation.view, (current) => current.tableGrouping);
  const { profile, sourceName, loaded, shown, entityProperties, relationshipProperties, entityShown, relationshipShown, rows, links, entityColumnList, relationshipColumnList } = useTableModel();
  const scroller = useRef<HTMLDivElement>(null);
  const drawer = useRef<HTMLElement>(null);
  const height = useDrawerFit(drawer);
  const sideways = useSideways(scroller, tab);
  const width = useDrawerWidth(drawer);
  const narrow = width !== 'wide';
  // shown, then the tab's own search and filters, then the sort
  const entityNarrowing = useNarrowed(rows, entityColumnList, entityShown, narrowings.entities);
  const orderedRows = useMemo(() => sortedRows(entityNarrowing.narrowed, entityColumnList, sorts.entities), [entityNarrowing.narrowed, entityColumnList, sorts.entities]);
  const phase = useTablePhase();
  const nothing = useNothingAnswered();
  const unready = nothing ? 'unread' : phase.kind === 'ready' ? undefined : phase.kind === 'reading' ? 'reading' : 'unread';
  const tabs = [
    { id: 'entities', label: entitiesTab(unready ?? shown.nodes.length) },
    { id: 'relationships', label: relationshipsTab(unready ?? shown.edges.length) },
  ];
  const announcer = useRef<Announcer>(null);
  const showRow = useRef<ShowRow>(undefined);
  const drill = useTableDrill({ ready: phase.kind === 'ready', tab, rows, links, drawer, scroller, showRow, announcer });
  const relationshipNarrowing = useNarrowed(drill.listed, relationshipColumnList, relationshipShown, narrowings.relationships);
  const orderedLinks = useMemo(() => sortedRows(relationshipNarrowing.narrowed, relationshipColumnList, sorts.relationships), [relationshipNarrowing.narrowed, relationshipColumnList, sorts.relationships]);
  const cutMatches = useMemo(
    () =>
      tab === 'entities'
        ? cutNarrowing(rows, entityNarrowing.narrowed, narrowings.entities, entityNarrowing.ids, entityNarrowing.readCell)
        : cutNarrowing(drill.listed, relationshipNarrowing.narrowed, narrowings.relationships, relationshipNarrowing.ids, relationshipNarrowing.readCell),
    [tab, rows, drill.listed, entityNarrowing, relationshipNarrowing, narrowings],
  );
  const cutCounts = useMemo(
    () => (tab === 'entities' ? cutCountsOf(orderedRows, entityColumnList, entityShown, sorts.entities) : cutCountsOf(orderedLinks, relationshipColumnList, relationshipShown, sorts.relationships)),
    [tab, orderedRows, orderedLinks, entityColumnList, relationshipColumnList, entityShown, relationshipShown, sorts],
  );
  // the groups are over the rows the search and filters leave, in the sort's order; the mask rule is judged over those rows
  const masking = useStoreSelector(state.mask, (mask) => mask);
  const nodesByKey = useMemo(() => new Map(loaded.nodes.map((node) => [elementKey(node.ref), node])), [loaded]);
  const edgesByKey = useMemo(() => new Map(loaded.edges.map((edge) => [edgeKey(edge.ref), edge])), [loaded]);
  const entityRead = useMemo(() => entityReader(profile, nodesByKey), [profile, nodesByKey]);
  const relationshipRead = useMemo(() => relationshipReader(profile, edgesByKey), [profile, edgesByKey]);
  const entityListedMasked = useMemo(() => maskedEntityColumns(entityNarrowing.narrowed.flatMap((row) => nodesByKey.get(row.key) ?? []), profile, masking), [entityNarrowing.narrowed, nodesByKey, profile, masking]);
  const relationshipListedMasked = useMemo(() => maskedRelationshipColumns(relationshipNarrowing.narrowed.flatMap((row) => edgesByKey.get(row.key) ?? [])), [relationshipNarrowing.narrowed, edgesByKey]);
  const entityTypeCell = useCallback((row: EntityRow) => typeGroupCell(nodesByKey.get(row.key)?.ref.entityType ?? row.typeName, row.typeName), [nodesByKey]);
  const entityGrouping = useTableGrouping({ tab: 'entities', grouping: groupings.entities?.grouping, typeCell: entityTypeCell, reader: entityRead, properties: entityProperties, shown: entityShown, masked: entityListedMasked });
  const relationshipGrouping = useTableGrouping({ tab: 'relationships', grouping: groupings.relationships?.grouping, typeCell: relationshipTypeCell, reader: relationshipRead, properties: relationshipProperties, shown: relationshipShown, masked: relationshipListedMasked });
  const entityGroups = useTabGroups({ tab: 'entities', rows: orderedRows, grouping: groupings.entities, cellOf: entityGrouping.cellOf, summariesOf: entityGrouping.summariesOf, narrow, say: sayGroup });
  const relationshipGroups = useTabGroups({ tab: 'relationships', rows: orderedLinks, grouping: groupings.relationships, cellOf: relationshipGrouping.cellOf, summariesOf: relationshipGrouping.summariesOf, narrow, say: sayGroup });
  const grouped = (tab === 'entities' ? entityGroups : relationshipGroups) !== undefined;
  const groupChoices = tab === 'entities' ? entityGrouping.choices : relationshipGrouping.choices;
  const groupBy = (id: string): void => {
    const choice = groupChoices.find((candidate) => candidate.id === id);
    if (id === NO_GROUPING || choice === undefined) {
      state.presentation.setTableGrouping(tab, undefined);
      sayGroup(GROUP_COPY.removed);
      return;
    }
    const name = choiceName(choice);
    const grouping: TableGrouping = id === 'type' ? { by: 'type', name } : { by: 'property', column: id, name };
    const count = tab === 'entities' ? countGroups(orderedRows, entityGrouping.cellFor(grouping)) : countGroups(orderedLinks, relationshipGrouping.cellFor(grouping));
    state.presentation.setTableGrouping(tab, grouping);
    sayGroup(groupedAnnouncement(name, count));
  };
  // a grouping whose property takes a masked value in a listed row, as a filter is cleared or rows arrive, is dropped and said
  useLayoutEffect(() => {
    if (phase.kind !== 'ready') return;
    for (const [at, masked] of [['entities', entityListedMasked], ['relationships', relationshipListedMasked]] as const) {
      const grouping = groupings[at]?.grouping;
      if (grouping?.by !== 'property' || !masked.has(grouping.column)) continue;
      state.presentation.setTableGrouping(at, undefined);
      sayGroup(groupingDroppedAnnouncement(grouping.name, 'masked'));
    }
  }, [phase.kind, groupings, entityListedMasked, relationshipListedMasked, state, sayGroup]);
  // the tab's shown rows, inside a drill the rows it lists, and how many of them its own search and filters leave
  const listed = tab === 'entities' ? rows.length : drill.listed.length;
  const narrowing = narrowings[tab];
  const narrowed = narrows(narrowing);
  const matching = tab === 'entities' ? entityNarrowing.narrowed.length : relationshipNarrowing.narrowed.length;
  const selection = useStoreSelector(state.presentation.view, (current) => current.selection);
  const names = useMemo(() => rowNames(rows, links), [rows, links]);
  // the rows drawn: while grouped, those of expanded groups, group by group
  const carriedEntities = useMemo(() => (entityGroups === undefined ? orderedRows : carriedRows(entityGroups.groups, entityGroups.folded)), [entityGroups, orderedRows]);
  const carriedLinks = useMemo(() => (relationshipGroups === undefined ? orderedLinks : carriedRows(relationshipGroups.groups, relationshipGroups.folded)), [relationshipGroups, orderedLinks]);
  // what Copy and Export carry: the tab's rows after its search, filters, drill and sort, in the order drawn, and while grouped the rows of expanded groups only, group by group; on Relationships the shown entities name the ends
  const listedTable = useMemo((): ListedTable | undefined => {
    if (phase.kind !== 'ready' || profile === undefined) return undefined;
    const entities = tab === 'entities';
    const groups = entities ? entityGroups : relationshipGroups;
    const allCollapsed = groups !== undefined && groups.groups.length > 0 && groups.groups.every((group) => groups.folded.has(group.key));
    return { tab, columns: entities ? entityShown : relationshipShown, entityRows: entities ? carriedEntities : rows, relationshipRows: entities ? [] : carriedLinks, shownRows: entities ? rows.length : links.length, loaded, profile, sourceName, allCollapsed };
  }, [phase.kind, profile, tab, entityShown, relationshipShown, carriedEntities, rows, carriedLinks, links, loaded, sourceName, entityGroups, relationshipGroups]);
  // a selected row inside a folded group is not drawn, so the status counts it as not listed
  const drawnRows: readonly { readonly key: string }[] = tab === 'entities' ? carriedEntities : carriedLinks;
  const synced = selection.size === 0 ? TABLE_COPY.synced : selectionStatus(selection.size, notListed(selection, drawnRows));
  const searchField = useRef<HTMLInputElement>(null);
  const [openFilter, setOpenFilter] = useState<OpenFilter | undefined>(undefined);
  const { dismiss: dismissNarrowingNote, sayCount } = narrowingNote;
  const narrowTo = (next: TabNarrowing): void => {
    state.presentation.setTableNarrowing(tab, next);
    // a note about what a change took away stays until the next change
    dismissNarrowingNote();
  };
  const clearAll = (): void => {
    setOpenFilter(undefined);
    narrowTo(NO_NARROWING);
    searchField.current?.focus();
  };
  // the count is said once typing has paused, not at each key
  const countSaid = narrowed && phase.kind === 'ready' ? matchingRows(matching, listed) : '';
  useEffect(() => {
    if (countSaid === '') return undefined;
    const waiting = window.setTimeout(() => sayCount(countSaid), COUNT_PAUSE);
    return () => window.clearTimeout(waiting);
  }, [countSaid, narrowing, sayCount]);
  // a row that holds the focus and is the last one left out by the search or a filter gives it to **Clear all** under the no-match words
  const onEmptied = useCallback((): boolean => {
    const clear = scroller.current?.querySelector<HTMLElement>('.table-no-match button');
    clear?.focus();
    return clear !== null && clear !== undefined;
  }, []);
  const tabColumns: readonly Column<never>[] = tab === 'entities' ? entityColumnList : relationshipColumnList;
  const tabShown = tab === 'entities' ? entityShown : relationshipShown;
  // a popover is open only over rows that are read, on its own tab, while its column is shown and offers its funnel
  const filterColumn = phase.kind === 'ready' && openFilter?.tab === tab && tabShown.some((spec) => spec.id === openFilter.column) ? tabColumns.find((column) => column.id === openFilter.column && column.filter !== undefined) : undefined;
  // a popover whose funnel went, as its column took a masked value, closes; the focus it held goes to the column's heading
  useLayoutEffect(() => {
    if (openFilter === undefined || filterColumn !== undefined) return;
    setOpenFilter(undefined);
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    const heading = [...(scroller.current?.querySelectorAll<HTMLElement>('[role="columnheader"]') ?? [])].find((candidate) => candidate.dataset.columnId === openFilter.column);
    heading?.focus({ preventScroll: true });
  }, [openFilter, filterColumn]);
  const funnels = useMemo((): Funnels => ({
    active: new Set([...narrowing.filters].filter(([, filter]) => isNarrowing(filter)).map(([column]) => column)),
    open: filterColumn?.id,
    onToggle: (column) => {
      if (phase.kind === 'ready') setOpenFilter((held) => (held?.tab === tab && held.column === column ? undefined : { tab, column }));
    },
  }), [narrowing, filterColumn, tab, phase.kind]);
  const closeFilter = useCallback((to: CloseTo): void => {
    const column = openFilter?.column;
    setOpenFilter(undefined);
    if (column === undefined || to === 'stay') return;
    const funnel = [...(scroller.current?.querySelectorAll<HTMLElement>('.table-funnel') ?? [])].find((candidate) => candidate.dataset.funnel === column);
    const heading = [...(scroller.current?.querySelectorAll<HTMLElement>('[role="columnheader"]') ?? [])].find((candidate) => candidate.dataset.columnId === column);
    const target = to === 'funnel' ? funnel : heading;
    target?.focus({ preventScroll: true });
  }, [openFilter]);
  const setFilter = (column: string, filter: ColumnFilter | undefined): void => narrowTo(withFilter(narrowing, column, filter));
  // the values of the open popover's column among the rows the other filters and the search leave, counted once for each change of them
  const valuesColumn = filterColumn !== undefined && (narrowing.filters.get(filterColumn.id)?.kind ?? filterColumn.filter?.kind) === 'values' ? filterColumn.id : undefined;
  const { readCell: readEntity, ids: entityIds } = entityNarrowing;
  const { readCell: readLink, ids: linkIds } = relationshipNarrowing;
  const values = useMemo((): readonly ValueEntry[] => {
    if (valuesColumn === undefined) return [];
    const chosen = narrowing.filters.get(valuesColumn);
    const chosenValues = chosen?.kind === 'values' ? chosen.chosen : [];
    if (tab === 'entities') return valueEntries(narrowRows(rows, narrowing, entityIds, readEntity, valuesColumn).map((row) => readEntity(row, valuesColumn)), chosenValues);
    return valueEntries(narrowRows(drill.listed, narrowing, linkIds, readLink, valuesColumn).map((row) => readLink(row, valuesColumn)), chosenValues);
  }, [valuesColumn, narrowing, tab, rows, drill.listed, entityIds, readEntity, linkIds, readLink]);
  const controls = phase.kind === 'failed' ? null : (
    <div className={narrow ? 'table-controls table-controls-row' : 'table-controls'} data-width={width}>
      {/* while the rows are read again the tabs count "…", so no figure stands here */}
      {narrowed && phase.kind === 'ready' ? <NarrowingCount listed={matching} shown={listed} onClearAll={clearAll} untested={cutMatches.untested} /> : null}
      <GroupBy choices={groupChoices} chosen={choiceOf(groupings[tab]?.grouping)} onChoose={groupBy} />
      <SearchRows text={narrowing.search} onText={(text) => narrowTo(withSearch(narrowing, text))} fieldRef={searchField} />
    </div>
  );
  // a control of the empty table goes away with what it undid, so the focus is moved to what took its place
  const acted = useRef(false);
  useLayoutEffect(() => {
    if (!acted.current) return;
    acted.current = false;
    const box = scroller.current;
    const next = box?.querySelector<HTMLElement>('[data-row="0"]') ?? box?.querySelector<HTMLElement>('.table-empty button') ?? box;
    next?.focus();
  });
  const note = useRowNote(selection);
  // the bar takes height from the list, which must not take the row it is about out of view
  useLayoutEffect(() => {
    const [about] = state.presentation.view.getState().selection;
    if (note.said === '' || about === undefined) return undefined;
    let stale = false;
    // showing a row draws it at once, which React refuses during a commit; a microtask still runs before the paint
    queueMicrotask(() => {
      if (!stale) showRow.current?.(about);
    });
    return () => {
      stale = true;
    };
  }, [note.said, state]);
  // the bar goes with its button, so the focus goes back to the row the note was about
  const dismissNote = (): void => {
    note.dismiss();
    const [about] = selection;
    if (about !== undefined) showRow.current?.(about)?.focus();
  };
  // a sort is chosen at a heading, which stays in the fixed heading row with the focus, so the list shows the first row of the new order
  const sortBy = (column: string, name: string): void => {
    const next = nextSort(sorts[tab], column, name);
    state.presentation.setTableSort(tab, next);
    saySort(sortedAnnouncement(name, next?.direction));
    if (scroller.current !== null) scroller.current.scrollTop = 0;
  };
  const close = (): void => {
    state.presentation.setTableOpen(false);
    focusTableToggle();
  };
  return (
    <>
    <section className="table-drawer" aria-label={TABLE_COPY.region} ref={drawer} style={{ flexBasis: height }}>
      <div className="table-tabs">
        <TabList label={TABLE_COPY.tabs} idPrefix={TABS} className="table-tablist" tabs={tabs} selected={tab} onSelect={(id) => state.presentation.setTableTab(id === 'relationships' ? 'relationships' : 'entities')} />
        {phase.kind === 'failed' ? null : <span className="table-synced">{phase.kind === 'reading' ? TABLE_COPY.readingStatus : synced}</span>}
        {phase.kind !== 'ready' || cutCounts.rows === 0 ? null : <span className="table-synced table-cut-count">{withCutValue(cutCounts.rows)}</span>}
        <button type="button" className="table-close" aria-label={TABLE_COPY.close} onClick={close}>
          <span aria-hidden="true">⌄</span>
        </button>
        {narrow ? null : controls}
      </div>
      {narrow ? controls : null}
      {tab !== 'relationships' || drill.bar === undefined ? null : <DrillBar name={drill.bar.name} listed={drill.listed.length} total={links.length} onBack={drill.bar.back} onShowAll={drill.bar.showAll} />}
      {tab !== 'relationships' || drill.gone === undefined ? null : <GoneBar name={drill.gone.name} total={links.length} onDismiss={drill.gone.dismiss} />}
      {phase.kind !== 'ready' || cutCounts.sorted === 0 || !grouped ? null : <p className="table-cut-band">{cutBand(cutCounts.sorted)}</p>}
      {narrowingNote.text === '' ? null : <NoteBar note={narrowingNote.text} onDismiss={narrowingNote.dismiss} />}
      {note.said === '' ? null : <NoteBar note={note.said} onDismiss={dismissNote} />}
      <SelectionAnnouncer ref={announcer} within={drawer} nameOf={(key) => names.get(key)} />
      <p className="visually-hidden table-note" role="status">
        {note.said}
      </p>
      {/* each tab has a scroller of its own, so neither takes the other's scroll position */}
      <div
        key={tab}
        role="tabpanel"
        id={panelId(TABS, tab)}
        aria-labelledby={tabId(TABS, tab)}
        className="table-body"
        ref={scroller}
        tabIndex={-1}
        data-sideways={sideways ? '' : undefined}
      >
        <CutMatchContext value={cutMatches.matched}>
        <ShowRowContext value={showRow}>
          <RowNoteContext value={note.say}>
            {tab === 'entities' ? (
              <EntityTable rows={phase.kind === 'ready' ? orderedRows : NO_ENTITY_ROWS} columns={entityColumnList} label={entitiesTab(unready ?? rows.length)} scroller={scroller} shown={entityShown} compact={compact} sort={sorts.entities} onSort={sortBy} funnels={funnels} onEmptied={onEmptied} groups={entityGroups} />
            ) : (
              <RelationshipTable rows={phase.kind === 'ready' ? orderedLinks : NO_RELATIONSHIP_ROWS} columns={relationshipColumnList} label={relationshipsTab(unready ?? links.length)} scroller={scroller} shown={relationshipShown} compact={compact} sort={sorts.relationships} onSort={sortBy} funnels={funnels} onEmptied={onEmptied} groups={relationshipGroups} />
            )}
          </RowNoteContext>
        </ShowRowContext>
        </CutMatchContext>
        {phase.kind !== 'ready' ? (
          <UnreadView phase={phase} shown={tab === 'entities' ? entityShown : relationshipShown} />
        ) : tab === 'relationships' && drill.noneOf !== undefined ? (
          <div className="table-empty table-empty-drill">
            <p className="table-empty-text">{noRelationshipOf(drill.noneOf)}</p>
          </div>
        ) : listed === 0 ? (
          <EmptyView items={tab === 'entities' ? 'entity' : 'relationship'} onAct={() => { acted.current = true; }} />
        ) : narrowed && matching === 0 ? (
          <NoMatch onClearAll={clearAll} />
        ) : null}
      </div>
    </section>
    {filterColumn?.filter === undefined ? null : (
      <FilterHost
        key={`${tab} ${filterColumn.id}`}
        id={filterColumn.id}
        name={filterColumn.headerName ?? filterColumn.header}
        spec={filterColumn.filter}
        filter={narrowing.filters.get(filterColumn.id)}
        entries={values}
        drawer={drawer}
        scroller={scroller}
        onFilter={(filter) => setFilter(filterColumn.id, filter)}
        onClose={closeFilter}
      />
    )}
    {menuOpen ? <ColumnsMenu properties={tab === 'entities' ? entityProperties : relationshipProperties} hasItems={(tab === 'entities' ? loaded.nodes : loaded.edges).length > 0} listed={listedTable} /> : null}
    </>
  );
}

export function TableDrawer() {
  const view = useClientState().presentation.view;
  const open = useStoreSelector(view, (current) => current.tableOpen);
  const drill = useStoreSelector(view, (current) => current.tableDrill);
  const sorted = useStoreSelector(view, (current) => current.tableSort.entities !== undefined || current.tableSort.relationships !== undefined);
  // each announcement is a new node in the status, so the same sentence said twice is read twice
  const [sortSaid, setSortSaid] = useState({ text: '', count: 0 });
  const saySort = useCallback((text: string): void => setSortSaid((before) => ({ text, count: before.count + 1 })), []);
  const narrowed = useStoreSelector(view, (current) => current.tableNarrowing.entities !== NO_NARROWING || current.tableNarrowing.relationships !== NO_NARROWING);
  // what the search and filters lost: shown in the note bar until dismissed or the next change, and said once
  const [narrowingNote, setNarrowingNote] = useState('');
  const [narrowingSaid, setNarrowingSaid] = useState({ text: '', count: 0 });
  const sayNarrowing = useCallback((text: string): void => setNarrowingSaid((before) => ({ text, count: before.count + 1 })), []);
  // what the watches took away in one change, said together in one note once they have all run
  const dropped = useRef<string[]>([]);
  const [drops, setDrops] = useState(0);
  const onDrop = useCallback((note: string): void => {
    dropped.current.push(note);
    setDrops((count) => count + 1);
  }, []);
  useLayoutEffect(() => {
    if (dropped.current.length === 0) return;
    const note = dropped.current.join(' ');
    dropped.current = [];
    setNarrowingNote(note);
    sayNarrowing(note);
  }, [drops, sayNarrowing]);
  const dismissNarrowingNote = useCallback((): void => setNarrowingNote(''), []);
  const [groupSaid, setGroupSaid] = useState({ text: '', count: 0 });
  const sayGroup = useCallback((text: string): void => setGroupSaid((before) => ({ text, count: before.count + 1 })), []);
  const groupedByProperty = useStoreSelector(view, (current) => current.tableGrouping.entities?.grouping.by === 'property' || current.tableGrouping.relationships?.grouping.by === 'property');
  const sortTold = useRef(false);
  const note = useMemo((): NarrowingNote => ({ text: narrowingNote, dismiss: dismissNarrowingNote, sayCount: sayNarrowing }), [narrowingNote, dismissNarrowingNote, sayNarrowing]);
  return (
    <>
      {/* the sort's own status, apart from the selection's, so neither cuts the other off; it stays while the drawer is closed, as a sort can be dropped then */}
      <p className="visually-hidden table-sort-status" role="status">
        <span key={sortSaid.count}>{sortSaid.text}</span>
      </p>
      {/* the search's and filters' own status: what they lost, and the count once typing has paused */}
      <p className="visually-hidden table-narrowing-status" role="status">
        <span key={narrowingSaid.count}>{narrowingSaid.text}</span>
      </p>
      {/* the grouping's own status: a grouping chosen, removed or dropped, and a group folded or unfolded */}
      <p className="visually-hidden table-group-status" role="status">
        <span key={groupSaid.count}>{groupSaid.text}</span>
      </p>
      {drill === undefined || drill.gone ? null : <DrillWatch drill={drill} />}
      {narrowed ? <NarrowingWatch onDrop={onDrop} sortTold={sortTold} /> : null}
      {groupedByProperty ? <GroupingWatch say={sayGroup} onDrop={onDrop} /> : null}
      {sorted ? <SortWatch say={saySort} sortTold={sortTold} /> : null}
      {open ? <OpenDrawer saySort={saySort} sayGroup={sayGroup} narrowingNote={note} /> : null}
    </>
  );
}
