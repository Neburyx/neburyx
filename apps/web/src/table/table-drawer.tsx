import { useMemo, useRef } from 'react';
import { useProfile } from '../canvas/profile-context.js';
import { panelId, tabId, TabList } from '../patterns/builder/tabs.js';
import { useClientState, useLoadedGraph } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { entitiesTab, relationshipsTab, TABLE_COPY } from './copy.js';
import { EntityTable } from './entity-table.js';
import { RelationshipTable } from './relationship-table.js';
import { entityRows, relationshipRows } from './row-model.js';
import { focusTableToggle } from './table-toggle.js';
import { useShownRows } from './use-shown-rows.js';

const TABS = 'table';

function OpenDrawer() {
  const state = useClientState();
  const tab = useStoreSelector(state.presentation.view, (current) => current.tableTab);
  const profile = useProfile();
  const scroller = useRef<HTMLDivElement>(null);
  const loaded = useLoadedGraph();
  const shown = useShownRows();
  const rows = useMemo(() => entityRows(shown.nodes, loaded.edges, profile), [shown, loaded, profile]);
  const links = useMemo(() => relationshipRows(shown.edges, shown.nodes, profile), [shown, profile]);
  const tabs = [
    { id: 'entities', label: entitiesTab(shown.nodes.length) },
    { id: 'relationships', label: relationshipsTab(shown.edges.length) },
  ];
  const close = (): void => {
    state.presentation.setTableOpen(false);
    focusTableToggle();
  };
  return (
    <section className="table-drawer" aria-label={TABLE_COPY.region}>
      <div className="table-tabs">
        <TabList label={TABLE_COPY.tabs} idPrefix={TABS} className="table-tablist" tabs={tabs} selected={tab} onSelect={(id) => state.presentation.setTableTab(id === 'relationships' ? 'relationships' : 'entities')} />
        <span className="table-synced">{TABLE_COPY.synced}</span>
        <button type="button" className="table-close" aria-label={TABLE_COPY.close} onClick={close}>
          <span aria-hidden="true">⌄</span>
        </button>
      </div>
      {/* each tab has a scroller of its own, so neither takes the other's scroll position */}
      <div key={tab} role="tabpanel" id={panelId(TABS, tab)} aria-labelledby={tabId(TABS, tab)} className="table-body" ref={scroller}>
        {tab === 'entities' ? <EntityTable rows={rows} label={entitiesTab(rows.length)} scroller={scroller} /> : <RelationshipTable rows={links} label={relationshipsTab(links.length)} scroller={scroller} />}
      </div>
    </section>
  );
}

/** The drawer under the canvas, drawn only while it is open. */
export function TableDrawer() {
  const open = useStoreSelector(useClientState().presentation.view, (current) => current.tableOpen);
  return open ? <OpenDrawer /> : null;
}
