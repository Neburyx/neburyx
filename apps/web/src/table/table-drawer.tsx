import { useLayoutEffect, useMemo, useRef } from 'react';
import { useProfile } from '../canvas/profile-context.js';
import { panelId, tabId, TabList } from '../patterns/builder/tabs.js';
import { useClientState, useLoadedGraph } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { entitiesTab, relationshipsTab, selectionStatus, TABLE_COPY } from './copy.js';
import { useCurrentSource } from '../shell/use-current-source.js';
import type { CurrentSource } from '../shell/current-source.js';
import { shownColumns } from './columns.js';
import { ColumnsMenu } from './columns-menu.js';
import { EmptyView, UnreadView } from './empty-view.js';
import { EntityTable, type EntityColumnsContext } from './entity-table.js';
import { loadedNeighborCounts } from './neighbor-count.js';
import { entityPropertyColumns, relationshipPropertyColumns } from './property-columns.js';
import { RelationshipTable, type RelationshipColumnsContext } from './relationship-table.js';
import { entityRows, relationshipRows, type EntityRow, type RelationshipRow } from './row-model.js';
import { SelectionAnnouncer } from './selection-announcer.js';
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

/** The name of the investigation's one source, for the Source column: its alias once the sources are read, else its ID. */
function boundSourceName(current: CurrentSource | undefined): string {
  if (current?.kind === 'bound') return current.source.alias;
  return current?.kind === 'bound-unknown' ? current.sourceId : '';
}

function OpenDrawer() {
  const state = useClientState();
  const tab = useStoreSelector(state.presentation.view, (current) => current.tableTab);
  const choices = useStoreSelector(state.presentation.view, (current) => current.tableColumns);
  const menuOpen = useStoreSelector(state.presentation.view, (current) => current.tableColumnsOpen);
  const compact = useStoreSelector(state.presentation.view, (current) => current.tableDensity === 'compact');
  const profile = useProfile();
  const scroller = useRef<HTMLDivElement>(null);
  const drawer = useRef<HTMLElement>(null);
  const height = useDrawerFit(drawer);
  const sideways = useSideways(scroller, tab);
  const loaded = useLoadedGraph();
  const shown = useShownRows();
  const rows = useMemo(() => entityRows(shown.nodes, loaded.edges, profile), [shown, loaded, profile]);
  const links = useMemo(() => relationshipRows(shown.edges, shown.nodes, profile), [shown, profile]);
  const sourceName = boundSourceName(useCurrentSource().current);
  const entityProperties = useMemo(() => entityPropertyColumns(profile, loaded.nodes), [profile, loaded]);
  const relationshipProperties = useMemo(() => relationshipPropertyColumns(profile, loaded.edges), [profile, loaded]);
  const entityContext = useMemo((): EntityColumnsContext => ({ byKey: new Map(loaded.nodes.map((node) => [elementKey(node.ref), node])), neighbors: loadedNeighborCounts(loaded.nodes, loaded.edges), sourceName, profile }), [loaded, sourceName, profile]);
  const relationshipContext = useMemo((): RelationshipColumnsContext => ({ byKey: new Map(loaded.edges.map((edge) => [edgeKey(edge.ref), edge])), sourceName, profile }), [loaded, sourceName, profile]);
  const entityShown = useMemo(() => shownColumns('entities', choices, entityProperties), [choices, entityProperties]);
  const relationshipShown = useMemo(() => shownColumns('relationships', choices, relationshipProperties), [choices, relationshipProperties]);
  const phase = useTablePhase();
  const unready = phase.kind === 'ready' ? undefined : phase.kind === 'reading' ? 'reading' : 'unread';
  const tabs = [
    { id: 'entities', label: entitiesTab(unready ?? shown.nodes.length) },
    { id: 'relationships', label: relationshipsTab(unready ?? shown.edges.length) },
  ];
  const listed = tab === 'entities' ? rows.length : links.length;
  const selection = useStoreSelector(state.presentation.view, (current) => current.selection);
  const names = useMemo(() => rowNames(rows, links), [rows, links]);
  const synced = selection.size === 0 ? TABLE_COPY.synced : selectionStatus(selection.size, notListed(selection, tab === 'entities' ? rows : links));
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
  const showRow = useRef<ShowRow>(undefined);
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
      {note.said === '' ? null : <NoteBar note={note.said} onDismiss={dismissNote} />}
      <SelectionAnnouncer within={drawer} nameOf={(key) => names.get(key)} />
      <p className="visually-hidden table-note" role="status">
        {note.said}
      </p>
      {/* each tab has a scroller of its own, so neither takes the other's scroll position */}
      <div key={tab} role="tabpanel" id={panelId(TABS, tab)} aria-labelledby={tabId(TABS, tab)} className="table-body" ref={scroller} tabIndex={-1} data-sideways={sideways ? '' : undefined}>
        <ShowRowContext value={showRow}>
          <RowNoteContext value={note.say}>
            {tab === 'entities' ? (
              <EntityTable rows={phase.kind === 'ready' ? rows : NO_ENTITY_ROWS} label={entitiesTab(unready ?? rows.length)} scroller={scroller} shown={entityShown} compact={compact} context={entityContext} />
            ) : (
              <RelationshipTable rows={phase.kind === 'ready' ? links : NO_RELATIONSHIP_ROWS} label={relationshipsTab(unready ?? links.length)} scroller={scroller} shown={relationshipShown} compact={compact} context={relationshipContext} />
            )}
          </RowNoteContext>
        </ShowRowContext>
        {phase.kind !== 'ready' ? (
          <UnreadView phase={phase} />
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
  const open = useStoreSelector(useClientState().presentation.view, (current) => current.tableOpen);
  return open ? <OpenDrawer /> : null;
}
