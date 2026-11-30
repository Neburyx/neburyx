import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useProfile } from '../canvas/profile-context.js';
import { panelId, tabId, TabList } from '../patterns/builder/tabs.js';
import { useClientState, useLoadedGraph } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { entitiesTab, noRelationshipOf, relationshipsTab, selectionStatus, sortDroppedAnnouncement, sortedAnnouncement, TABLE_COPY } from './copy.js';
import { nextSort, sortedRows } from './sort-keys.js';
import { maskedEntityColumns, maskedRelationshipColumns, personalColumns, sortDrop } from './sort-rules.js';
import type { TableTab } from '../state/presentation-state.js';
import { useBoundSourceName } from '../shell/use-current-source.js';
import { shownColumns } from './columns.js';
import { ColumnsMenu } from './columns-menu.js';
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
import { RowNoteContext, ShowRowContext, type ShowRow } from './row-openers.js';
import { useRowNote } from './use-row-note.js';
import { edgeKey, elementKey } from '../state/keys.js';
import { focusTableToggle } from './table-toggle.js';
import { useShownRows } from './use-shown-rows.js';
import { useDrawerFit, useSideways } from './use-drawer-fit.js';
import { useTablePhase } from './use-table-phase.js';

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

const TABLE_TABS: readonly TableTab[] = ['entities', 'relationships'];
const NONE: ReadonlySet<string> = new Set();

/**
 * Drops a tab's sort once its column is turned off, leaves the tab or becomes masked, through the one action that sets a sort, so a column that returns finds none; it watches
 * while the drawer is closed too. The scroll and the focus stay as they are.
 */
function SortWatch({ say }: { readonly say: (said: string) => void }) {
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
      said.push(sortDroppedAnnouncement(sort.name, reason));
    }
    if (said.length > 0) say(said.join(' '));
  }, [sorts, choices, entityShown, relationshipShown, entityMasked, relationshipMasked, personal, rereading, unsure, state, say]);
  return null;
}

function OpenDrawer({ saySort }: { readonly saySort: (said: string) => void }) {
  const state = useClientState();
  const tab = useStoreSelector(state.presentation.view, (current) => current.tableTab);
  const menuOpen = useStoreSelector(state.presentation.view, (current) => current.tableColumnsOpen);
  const compact = useStoreSelector(state.presentation.view, (current) => current.tableDensity === 'compact');
  const sorts = useStoreSelector(state.presentation.view, (current) => current.tableSort);
  const { profile, loaded, shown, entityProperties, relationshipProperties, entityShown, relationshipShown, entityMasked, relationshipMasked } = useSortableColumns();
  const scroller = useRef<HTMLDivElement>(null);
  const drawer = useRef<HTMLElement>(null);
  const height = useDrawerFit(drawer);
  const sideways = useSideways(scroller, tab);
  const rows = useMemo(() => entityRows(shown.nodes, loaded.edges, profile), [shown, loaded, profile]);
  const links = useMemo(() => relationshipRows(shown.edges, shown.nodes, profile), [shown, profile]);
  const sourceName = useBoundSourceName();
  const entityContext = useMemo((): EntityColumnsContext => ({ byKey: new Map(loaded.nodes.map((node) => [elementKey(node.ref), node])), neighbors: loadedNeighborCounts(loaded.nodes, loaded.edges), sourceName, profile, masked: entityMasked }), [loaded, sourceName, profile, entityMasked]);
  const relationshipContext = useMemo((): RelationshipColumnsContext => ({ byKey: new Map(loaded.edges.map((edge) => [edgeKey(edge.ref), edge])), sourceName, profile, masked: relationshipMasked }), [loaded, sourceName, profile, relationshipMasked]);
  // each tab's one ordered list: what the table draws, and what selection, the drill and copy read in that order
  const entityColumnList = useMemo(() => entityColumns(entityShown, entityContext), [entityShown, entityContext]);
  const relationshipColumnList = useMemo(() => relationshipColumns(relationshipShown, relationshipContext), [relationshipShown, relationshipContext]);
  const orderedRows = useMemo(() => sortedRows(rows, entityColumnList, sorts.entities), [rows, entityColumnList, sorts.entities]);
  const phase = useTablePhase();
  const unready = phase.kind === 'ready' ? undefined : phase.kind === 'reading' ? 'reading' : 'unread';
  const tabs = [
    { id: 'entities', label: entitiesTab(unready ?? shown.nodes.length) },
    { id: 'relationships', label: relationshipsTab(unready ?? shown.edges.length) },
  ];
  const announcer = useRef<Announcer>(null);
  const showRow = useRef<ShowRow>(undefined);
  const drill = useTableDrill({ ready: phase.kind === 'ready', tab, rows, links, drawer, scroller, showRow, announcer });
  const orderedLinks = useMemo(() => sortedRows(drill.listed, relationshipColumnList, sorts.relationships), [drill.listed, relationshipColumnList, sorts.relationships]);
  const listed = tab === 'entities' ? rows.length : drill.listed.length;
  const selection = useStoreSelector(state.presentation.view, (current) => current.selection);
  const names = useMemo(() => rowNames(rows, links), [rows, links]);
  const synced = selection.size === 0 ? TABLE_COPY.synced : selectionStatus(selection.size, notListed(selection, tab === 'entities' ? rows : drill.listed));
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
        <button type="button" className="table-close" aria-label={TABLE_COPY.close} onClick={close}>
          <span aria-hidden="true">⌄</span>
        </button>
      </div>
      {tab !== 'relationships' || drill.bar === undefined ? null : <DrillBar name={drill.bar.name} listed={drill.listed.length} total={links.length} onBack={drill.bar.back} onShowAll={drill.bar.showAll} />}
      {tab !== 'relationships' || drill.gone === undefined ? null : <GoneBar name={drill.gone.name} total={links.length} onDismiss={drill.gone.dismiss} />}
      {note.said === '' ? null : <NoteBar note={note.said} onDismiss={dismissNote} />}
      <SelectionAnnouncer ref={announcer} within={drawer} nameOf={(key) => names.get(key)} />
      <p className="visually-hidden table-note" role="status">
        {note.said}
      </p>
      {/* each tab has a scroller of its own, so neither takes the other's scroll position */}
      <div key={tab} role="tabpanel" id={panelId(TABS, tab)} aria-labelledby={tabId(TABS, tab)} className="table-body" ref={scroller} tabIndex={-1} data-sideways={sideways ? '' : undefined}>
        <ShowRowContext value={showRow}>
          <RowNoteContext value={note.say}>
            {tab === 'entities' ? (
              <EntityTable rows={phase.kind === 'ready' ? orderedRows : NO_ENTITY_ROWS} columns={entityColumnList} label={entitiesTab(unready ?? rows.length)} scroller={scroller} shown={entityShown} compact={compact} sort={sorts.entities} onSort={sortBy} />
            ) : (
              <RelationshipTable rows={phase.kind === 'ready' ? orderedLinks : NO_RELATIONSHIP_ROWS} columns={relationshipColumnList} label={relationshipsTab(unready ?? links.length)} scroller={scroller} shown={relationshipShown} compact={compact} sort={sorts.relationships} onSort={sortBy} />
            )}
          </RowNoteContext>
        </ShowRowContext>
        {phase.kind !== 'ready' ? (
          <UnreadView phase={phase} shown={tab === 'entities' ? entityShown : relationshipShown} />
        ) : tab === 'relationships' && drill.noneOf !== undefined ? (
          <div className="table-empty table-empty-drill">
            <p className="table-empty-text">{noRelationshipOf(drill.noneOf)}</p>
          </div>
        ) : listed === 0 ? (
          <EmptyView items={tab === 'entities' ? 'entity' : 'relationship'} onAct={() => { acted.current = true; }} />
        ) : null}
      </div>
    </section>
    {menuOpen ? <ColumnsMenu properties={tab === 'entities' ? entityProperties : relationshipProperties} hasItems={(tab === 'entities' ? loaded.nodes : loaded.edges).length > 0} /> : null}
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
  return (
    <>
      {/* the sort's own status, apart from the selection's, so neither cuts the other off; it stays while the drawer is closed, as a sort can be dropped then */}
      <p className="visually-hidden table-sort-status" role="status">
        <span key={sortSaid.count}>{sortSaid.text}</span>
      </p>
      {drill === undefined || drill.gone ? null : <DrillWatch drill={drill} />}
      {sorted ? <SortWatch say={saySort} /> : null}
      {open ? <OpenDrawer saySort={saySort} /> : null}
    </>
  );
}
