import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { useApiClient } from '../api/client-context.js';
import type { ApiFailure } from '../api/client.js';
import { offersRetry, ConsolePage, FailureNotice } from '../failure-notice.js';
import { boundedRead } from '../api/read-wait.js';
import { messageOf } from '../lifecycle/status-flow.js';
import { DIALOG_BEHIND_ATTRIBUTE } from '../lifecycle/dialog-behind.js';
import { PageHeading } from '../shell/page-heading.js';
import { answeredData, usePeopleSignInWhenProvided, useShellData, useViewOnlyWhenProvided, retainedFailure } from '../shell/shell-data.js';
import { CANNOT_RESTORE, CLEAR_FILTERS, COULD_NOT_DOWNLOAD_PACK, COULD_NOT_READ, EMPTY, NO_DELETED, OVERSIGHT_BANNER, OVERSIGHT_EMPTY_TEXT, OVERSIGHT_EMPTY_TITLE, RESTORED, EVIDENCE_UNAVAILABLE_TAB, EVIDENCE_TAB_WHY, GO_HOME, LOADING, LOADING_MORE, MORE_FAILED, NO_MATCH, NOT_GRANTED_ADMINISTRATOR, NOT_GRANTED_OTHERS, NOT_GRANTED_TITLE, NOTHING_YET_START, NOTHING_YET_TITLE, NOTHING_YET_VIEWER, PAGE_DESCRIPTION, PAGE_TITLE, SHOW_MORE, TABS_LABEL, TAB_EVIDENCE_PACKS, TAB_INVESTIGATIONS, TAB_SAVED_VIEWS, TRY_AGAIN, showing, tabWithCount, VIEWS_FOOTNOTE } from './copy.js';
import { DeletedTable } from './deleted-table.js';
import { EmptyPanel } from './empty-panel.js';
import { useGrantCheck } from './use-grant-check.js';
import { NO_SOURCE_GRANTED } from '../sign-in/copy.js';
import { FilterBar } from './filter-bar.js';
import { InvestigationsTable } from './investigations-table.js';
import { EvidencePackDrawer } from './evidence-pack-drawer.js';
import { EvidencePacksRolePanel, EvidencePacksTab } from './evidence-packs-tab.js';
import { useRows } from '../access/list-held.js';
import { downloadListedPack } from '../access/packs-held.js';
import { clearedFileLine } from '../exports/copy.js';
import { useClientStateWhenProvided } from '../state/context.js';
import { SavedViewsTab } from './saved-views-tab.js';
import { useEvidencePacks } from './use-evidence-packs.js';
import { Tabs } from './tabs.js';
import { NO_ROW_LEFT, ownRows, useInvestigationList, type ListFilters } from './use-investigation-list.js';
import { useRowLabels } from './use-row-labels.js';
import { useSourceProfiles } from './use-source-profiles.js';
import { TableShape } from '../waiting.js';

const TABS = { investigations: 'investigations', views: 'views', evidence: 'evidence' } as const;
type TabId = (typeof TABS)[keyof typeof TABS];

const STATUSES = ['open', 'closed', 'archived'] as const;

function tabOf(value: string | null): TabId {
  return value === TABS.views || value === TABS.evidence ? value : TABS.investigations;
}

function filtersOf(params: URLSearchParams): ListFilters {
  const deleted = params.get('deleted') === '1';
  const status = deleted ? 'open' : (STATUSES.find((candidate) => candidate === params.get('status')) ?? 'open');
  const source = params.get('source');
  const text = params.get('q');
  return { status, ...(deleted ? { deleted } : {}), ...(!deleted && params.get('oversight') === '1' ? { oversight: true } : {}), sourceId: source === null || source === '' ? undefined : source, text: text === null || text.trim() === '' ? undefined : text };
}

const isUnfiltered = (filters: ListFilters): boolean => filters.status === 'open' && filters.sourceId === undefined && filters.text === undefined;
const isDefault = (filters: ListFilters): boolean => isUnfiltered(filters) && filters.deleted !== true && filters.oversight !== true;

/** The note a deletion from the workspace left in the address state, to be said once on arrival. */
function arrivalNoteOf(state: unknown): string | undefined {
  if (typeof state !== 'object' || state === null || !('notice' in state)) return undefined;
  return typeof state.notice === 'string' ? state.notice : undefined;
}

/** `/investigations`: the caller's investigations a page at a time, with filters and a menu on each row, their named views across investigations, and the Evidence packs tab, which this edition locks. */
export function InvestigationsPage() {
  const client = useApiClient();
  const [params, setParams] = useSearchParams();
  const tab = tabOf(params.get('tab'));
  const viewOnly = useViewOnlyWhenProvided();
  const signedIn = usePeopleSignInWhenProvided();
  const packs = useEvidencePacks(client, tab === TABS.evidence && !viewOnly);
  const [openPack, setOpenPack] = useState<{ readonly packId: string; readonly opener: HTMLElement | undefined } | undefined>(undefined);
  const [downloadFailure, setDownloadFailure] = useState<ApiFailure | undefined>(undefined);
  // the line of a pack that arrived and was not saved, as access changed or could not be checked
  const [downloadRefused, setDownloadRefused] = useState<string | undefined>(undefined);
  const { markChanged } = packs;
  const clientState = useClientStateWhenProvided();
  const access = useRows(clientState);
  const [downloading, setDownloading] = useState<string | undefined>(undefined);
  const downloadAbort = useRef<AbortController | undefined>(undefined);
  const { retry: reloadPacks } = packs;
  // a pack that is no longer there (purged, or its investigation gone): the drawer closes and the list is read again
  const packGone = useCallback(() => {
    setOpenPack(undefined);
    reloadPacks();
  }, [reloadPacks]);
  const downloadPack = useCallback(
    (packId: string) => {
      if (downloadAbort.current !== undefined) return;
      const controller = new AbortController();
      downloadAbort.current = controller;
      setDownloadFailure(undefined);
      setDownloadRefused(undefined);
      setDownloading(packId);
      const sourceId = packs.state.rows?.find((row) => row.id === packId)?.held.sourceId ?? undefined;
      void downloadListedPack(clientState, client, packId, sourceId, controller.signal).then((result) => {
        if (controller.signal.aborted) return;
        downloadAbort.current = undefined;
        setDownloading(undefined);
        if (result.ok) {
          const released = result.value;
          if (!released.saved && released.why !== 'not-wanted') setDownloadRefused(clearedFileLine(released.why === 'unchecked' ? 'unresolved' : released.why, 'pack'));
          return;
        }
        if (result.failure.code === 'EVIDENCE_PACK_DAMAGED') markChanged(packId);
        else if (result.failure.code === 'NOT_FOUND') packGone();
        else setDownloadFailure(result.failure);
      });
    },
    [clientState, client, markChanged, packGone, packs.state.rows],
  );
  useEffect(() => () => downloadAbort.current?.abort(), []);
  const closePack = useCallback(() => {
    setOpenPack(undefined);
    setDownloadFailure(undefined);
    setDownloadRefused(undefined);
  }, []);
  // the page is inert while the drawer is open: the focus goes back to the row once the drawer has gone
  const lastOpener = useRef<HTMLElement | undefined>(undefined);
  const renames = useRef(new Map<string, string>()).current;
  // a list read again may no longer hold the open pack
  const drawerGone = openPack !== undefined && packs.state.rows !== undefined && !packs.state.rows.some((row) => row.id === openPack.packId);
  useEffect(() => {
    if (drawerGone) setOpenPack(undefined);
  }, [drawerGone]);
  useEffect(() => {
    if (openPack !== undefined) lastOpener.current = openPack.opener;
    else {
      const opener = lastOpener.current;
      // a list read again can have dropped the row the drawer was opened from: the focus then goes to the first pack that is left, or to the tab
      if (opener?.isConnected === true) opener.focus();
      else if (opener !== undefined) (document.querySelector<HTMLElement>('.evidence-packs-open') ?? document.getElementById(TABS.evidence))?.focus();
      lastOpener.current = undefined;
    }
  }, [openPack]);
  const drawerRow = openPack === undefined ? undefined : packs.state.rows?.find((row) => row.id === openPack.packId);
  // a total counts rows that may not be shown, and where a type is restricted it is not said at all
  const uncounted = access.restricted || packs.state.rows?.some((row) => access.content(row.held) === undefined) === true;
  const packsCount = packs.state.count === undefined || uncounted ? undefined : `${packs.state.count.value}${packs.state.count.quality === 'exact' ? '' : '+'}`;
  const shell = useShellData();
  const person = answeredData(shell.me);
  const listedSources = answeredData(shell.sources)?.items ?? [];
  // the sources read earlier can still name one whose grant has since been removed
  const sources = signedIn && person !== undefined ? listedSources.filter((source) => person.sources.some((grant) => grant.sourceId === source.id)) : listedSources;
  const role = person?.principal.role;
  const administrator = signedIn && role === 'administrator';
  const asked = useMemo(() => filtersOf(params), [params]);
  // the switch of the address counts for an Administrator only; until who is asking is known, nothing is listed
  const filters = useMemo(() => (asked.oversight === true && !administrator ? { ...asked, oversight: undefined } : asked), [asked, administrator]);
  const awaitingPerson = asked.oversight === true && person === undefined;
  const { reloadMe, reloadSources } = shell;
  const readGrantsAgain = useCallback(() => {
    countRequest.current += 1;
    setCounted(undefined);
    reloadMe();
    reloadSources();
  }, [reloadMe, reloadSources]);
  // what the investigations are told holds for the saved views read earlier too: their tab starts over
  const [viewsReadOver, setViewsReadOver] = useState(0);
  const listInvalidated = useCallback(() => {
    readGrantsAgain();
    setViewsReadOver((held) => held + 1);
  }, [readGrantsAgain]);
  // this page reads the list again itself when a source is no longer listed
  const list = useInvestigationList(client, filters, awaitingPerson, listInvalidated, { lostSourcesReadElsewhere: true });
  const { invalidate, dropRows } = list;
  // what the saved views are told holds for the investigations read earlier too
  const viewsInvalidated = useCallback(
    (left: boolean) => {
      readGrantsAgain();
      invalidate();
      // the tab was left, so the one shown since holds views read before this was known
      if (left) setViewsReadOver((held) => held + 1);
    },
    [readGrantsAgain, invalidate],
  );
  // the list of everyone is held until who is asking is known; where that read failed, the page says so instead of waiting
  const unidentified = awaitingPerson ? retainedFailure(shell.me) : undefined;
  const [onlySource, ...otherSources] = sources;
  const location = useLocation();
  // a count of saved views read since the list's answer numbered `answer`, which it stands in front of until the list answers again
  const [counted, setCounted] = useState<{ readonly answer: number; readonly count: number | undefined } | undefined>(undefined);
  const listAnswer = useRef(0);
  // a recount answered after a later count, or after what may be read changed, is let go
  const countRequest = useRef(0);
  const countViews = useCallback((count: number | undefined, answer = listAnswer.current) => {
    countRequest.current += 1;
    setCounted({ answer, count });
  }, []);
  const navigate = useNavigate();
  const [arrival, setArrival] = useState<string | undefined>(() => arrivalNoteOf(location.state));
  // said once: a reload or Back must not announce it again
  useEffect(() => {
    if (arrivalNoteOf(location.state) !== undefined) void navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
  }, [location.pathname, location.search, location.state, navigate]);
  const [notice, setNotice] = useState<ApiFailure | undefined>(undefined);
  const { state } = list;
  // an Administrator who is one no longer is refused the list: the person's record, read again, says what they may see now
  const refusedOversight = filters.oversight === true && state.failure?.failure.code === 'ACCESS_DENIED';
  useEffect(() => {
    if (refusedOversight) reloadMe();
  }, [refusedOversight, reloadMe]);
  listAnswer.current = state.answer;
  // the Saved views tab counts what the server answered last, to this list or to its own
  const savedViews = counted?.answer === state.answer ? counted.count : state.savedViews;
  // a deleted investigation takes its views with it, and a restored one brings them back
  const countViewsAgain = useCallback(() => {
    countRequest.current += 1;
    const mine = countRequest.current;
    const answer = listAnswer.current;
    void boundedRead((signal) => client.listOwnedViews({ limit: 1 }, signal)).then((result) => {
      if (countRequest.current === mine) countViews(result.ok ? result.value.count.value : undefined, answer);
    });
  }, [client, countViews]);
  // how often a grant has been lost: what was read of a source for the rows before is not shown after
  const [grantsLost, setGrantsLost] = useState(0);
  const profiles = useSourceProfiles(client, state.items, grantsLost);
  // a deleted investigation is not read from its source, so its row carries no label
  const labels = useRowLabels(client, filters.deleted === true ? undefined : state.items, JSON.stringify([filters.status, filters.sourceId, filters.text, filters.oversight]), grantsLost, list.mayAsk);

  const changeFilters = useCallback(
    (next: ListFilters): void => {
      setNotice(undefined);
      setArrival(undefined);
      setParams(
        (held) => {
          const updated = new URLSearchParams(held);
          for (const name of ['status', 'source', 'q', 'deleted', 'oversight']) updated.delete(name);
          if (next.oversight === true) updated.set('oversight', '1');
          if (next.deleted === true) updated.set('deleted', '1');
          else if (next.status !== 'open') updated.set('status', next.status);
          if (next.sourceId !== undefined) updated.set('source', next.sourceId);
          if (next.text !== undefined) updated.set('q', next.text);
          return updated;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  const selectTab = (id: string): void => {
    setParams(
      (held) => {
        const updated = new URLSearchParams(held);
        if (id === TABS.investigations) updated.delete('tab');
        else updated.set('tab', id);
        return updated;
      },
      { replace: false },
    );
  };

  // what was listed before a grant was removed can hold rows of that source, other people's among them: all of it is dropped, and read again while a grant is left or once one is given back
  const namedSources = useRef<ReadonlySet<string>>(new Set());
  const leftWithNone = useRef(false);
  useEffect(() => {
    if (!signedIn || person === undefined) return;
    const listed = new Set(person.sources.map((grant) => grant.sourceId));
    const lost = [...namedSources.current].some((sourceId) => !listed.has(sourceId));
    namedSources.current = listed;
    const givenBack = leftWithNone.current && listed.size > 0;
    if (!lost && !givenBack) return;
    leftWithNone.current = listed.size === 0;
    if (lost) setGrantsLost((held) => held + 1);
    countRequest.current += 1;
    setCounted(undefined);
    reloadSources();
    setViewsReadOver((held) => held + 1);
    if (listed.size === 0) dropRows();
    else invalidate();
  }, [signedIn, person, reloadSources, invalidate, dropRows]);

  // a filter on a source the person is no longer granted is let go; with no grant at all there is no filter to show
  const lostFilter = signedIn && person !== undefined && person.sources.length > 0 && filters.sourceId !== undefined && !person.sources.some((grant) => grant.sourceId === filters.sourceId);
  useEffect(() => {
    if (lostFilter) changeFilters({ ...filters, sourceId: undefined });
  }, [lostFilter, filters, changeFilters]);

  const items = state.items;
  // an empty oversight list says nothing about the grants of a person who has investigations of their own
  const grants = useGrantCheck(signedIn && (state.all === 0 || (filters.oversight === true && state.items?.length === 0)) ? state.answer : undefined, state.loading);
  // a record that names no source cannot stand beside work listed for the person: one of the two is out of date, so what is held is dropped and both are read again
  const contradicted = signedIn && person?.sources.length === 0 && !state.loading && (state.all ?? 0) > 0;
  const granted = signedIn && (person?.sources.length ?? 0) > 0;
  // once for the filters shown, or again once a record has named a source: two answers which keep disagreeing do not read for ever, and a read that failed is tried again
  const readOverContradiction = useRef<ListFilters | undefined>(undefined);
  useEffect(() => {
    if (granted) readOverContradiction.current = undefined;
    if (!contradicted || readOverContradiction.current === filters) return;
    readOverContradiction.current = filters;
    listInvalidated();
    invalidate();
  }, [contradicted, granted, filters, listInvalidated, invalidate]);
  const notGranted = grants.status === 'read' && person?.sources.length === 0;
  const emptyMessage = useRef<HTMLParagraphElement>(null);
  const { focusId, focusTaken } = { focusId: state.focusId, focusTaken: list.focusTaken };
  useEffect(() => {
    if (focusId !== NO_ROW_LEFT || items === undefined || items.length > 0 || state.refocusFirst) return;
    emptyMessage.current?.focus();
    focusTaken();
  }, [focusId, items, focusTaken, state.refocusFirst]);
  // a count must not stand over rows that are not there
  const covered = items?.some((item) => !list.mayDraw(item)) === true;
  // with no grant left, what was said of a row names work the person may no longer read
  const statusText = notGranted
    ? ''
    : (state.note ?? arrival ?? (items === undefined || grants.status === 'reading' ? (state.failure === undefined && unidentified === undefined ? LOADING : '') : items.length === 0 || state.matching === undefined || covered ? '' : showing(items.length, state.matching)));

  // a signed-in person with nothing at all, on the list they arrive at
  const nothingYet = signedIn && isDefault(filters) && grants.status === 'read' && !notGranted && items?.length === 0 && !state.loading && !state.refocusFirst && state.failure === undefined;
  const hadFocus = useRef(false);

  const investigationsPanel = (
    <div
      className="investigations-panel"
      onFocus={() => {
        hadFocus.current = true;
      }}
      onBlur={(event) => {
        if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) hadFocus.current = false;
      }}
    >
      {notGranted || (nothingYet && role !== 'administrator') ? null : <FilterBar filters={filters} sources={sources} onChange={changeFilters} retentionDays={state.retentionDays} signedIn={signedIn} oversight={administrator} />}
      {notGranted || filters.oversight !== true ? null : <p className="investigations-oversight-banner">{OVERSIGHT_BANNER}</p>}
      <p role="status" className="investigations-status">
        {statusText}
      </p>
      {(items === undefined || grants.status === 'reading') && state.failure === undefined && unidentified === undefined ? (
        <div aria-busy="true">
          <div className="loading-shape" aria-hidden="true">
            <TableShape rows={7} owned={signedIn && filters.deleted !== true} />
          </div>
        </div>
      ) : null}
      {notice === undefined ? null : (
        <p role="alert" className="investigations-notice">
          {messageOf(notice)}
        </p>
      )}
      {unidentified === undefined ? null : (
        <div className="investigations-failure">
          <p>{COULD_NOT_READ}</p>
          <FailureNotice failure={unidentified} />
          {offersRetry(unidentified) ? (
            <button type="button" className="secondary" onClick={shell.reload}>
              {TRY_AGAIN}
            </button>
          ) : null}
        </div>
      )}
      {state.failure === undefined ? null : (
        <div className="investigations-failure">
          <p>{state.failure.where === 'more' ? MORE_FAILED : COULD_NOT_READ}</p>
          {/* the list of everyone's work is a console page of its own */}
          <ConsolePage value={filters.oversight === true}>
            <FailureNotice failure={state.failure.failure} />
          </ConsolePage>
          {offersRetry(state.failure.failure) ? (
            <button type="button" className="secondary" onClick={state.failure.where === 'more' ? list.showMore : list.retry}>
              {TRY_AGAIN}
            </button>
          ) : null}
        </div>
      )}
      {grants.status === 'failed' && state.failure === undefined ? (
        <div className="investigations-failure">
          <p>{COULD_NOT_READ}</p>
          <FailureNotice failure={grants.failure} />
          {offersRetry(grants.failure) ? (
            <button type="button" className="secondary" onClick={grants.retry}>
              {TRY_AGAIN}
            </button>
          ) : null}
        </div>
      ) : null}
      {items === undefined || grants.status === 'reading' || grants.status === 'failed' || (notGranted && state.failure !== undefined) ? null : notGranted ? (
        <>
          <EmptyPanel title={NOT_GRANTED_TITLE} text={role === 'administrator' ? NOT_GRANTED_ADMINISTRATOR : NOT_GRANTED_OTHERS} hadFocus={hadFocus} />
          <p className="investigations-footnote investigations-list-footnote">{VIEWS_FOOTNOTE}</p>
        </>
      ) : nothingYet ? (
        <>
          {viewOnly ? (
            <EmptyPanel title={NOTHING_YET_TITLE} text={NOTHING_YET_VIEWER} hadFocus={hadFocus} />
          ) : (
            <EmptyPanel title={NOTHING_YET_TITLE} text={NOTHING_YET_START} hadFocus={hadFocus}>
              <div className="empty-state-actions">
                <Link className="secondary" to="/">
                  {GO_HOME}
                </Link>
              </div>
            </EmptyPanel>
          )}
          <p className="investigations-footnote investigations-list-footnote">{VIEWS_FOOTNOTE}</p>
        </>
      ) : items.length === 0 ? (
        state.loading || state.refocusFirst || state.failure !== undefined ? null : filters.oversight === true && isUnfiltered(filters) ? (
          <>
            <EmptyPanel title={OVERSIGHT_EMPTY_TITLE} text={OVERSIGHT_EMPTY_TEXT} hadFocus={hadFocus} />
            <p className="investigations-footnote investigations-list-footnote">{VIEWS_FOOTNOTE}</p>
          </>
        ) : filters.deleted === true && filters.sourceId === undefined && filters.text === undefined ? (
          <p ref={emptyMessage} tabIndex={-1} className="investigations-empty">
            {NO_DELETED}
          </p>
        ) : isDefault(filters) ? (
          <p ref={emptyMessage} tabIndex={-1} className="investigations-empty">
            {EMPTY} <Link to="/">{GO_HOME}</Link>
          </p>
        ) : (
          <p ref={emptyMessage} tabIndex={-1} className="investigations-empty">
            {NO_MATCH}{' '}
            <button type="button" className="secondary" onClick={() => changeFilters({ status: 'open', sourceId: undefined, text: undefined, ...(filters.oversight === true ? { oversight: true } : {}) })}>
              {CLEAR_FILTERS}
            </button>
          </p>
        )
      ) : (
        <>
          {filters.deleted === true ? (
            <DeletedTable
              items={ownRows(items)}
              profiles={profiles}
              busy={state.loading}
              focusId={state.focusId}
              onFocusTaken={list.focusTaken}
              client={client}
              held={list}
              onRestored={(item) => {
                list.removeRow(item.id, RESTORED);
                countViewsAgain();
              }}
              onGone={(item) => list.removeRow(item.id, CANNOT_RESTORE)}
              onStale={list.retry}
              onNotice={setNotice}
            />
          ) : (
          <InvestigationsTable
            items={items}
            profiles={profiles}
            labels={labels}
            busy={state.loading}
            owned={signedIn}
            held={list}
            focusId={state.focusId}
            onFocusTaken={list.focusTaken}
            client={client}
            statusFilter={filters.status}
            onChanged={list.replaceRow}
            onLeft={(item, note) => list.removeRow(item.id, note)}
            onNotice={setNotice}
            onDeleted={(item, note) => {
              list.removeRow(item.id, note);
              countViewsAgain();
            }}
            onGone={(item) => {
              list.removeRow(item.id, '');
              list.retry();
            }}
            onStale={list.retry}
            renames={renames}
          />
          )}
          {state.nextCursor === null ? null : (
            <button type="button" className="secondary investigations-more" aria-busy={state.loadingMore ? true : undefined} onClick={list.showMore}>
              {state.loadingMore ? LOADING_MORE : SHOW_MORE}
            </button>
          )}
          {filters.deleted === true ? null : <p className="investigations-footnote investigations-list-footnote">{VIEWS_FOOTNOTE}</p>}
        </>
      )}
    </div>
  );

  return (
    <section className="investigations-page" {...{ [DIALOG_BEHIND_ATTRIBUTE]: '' }}>
        <PageHeading title={PAGE_TITLE} description={PAGE_DESCRIPTION} source={notGranted ? NO_SOURCE_GRANTED : onlySource !== undefined && otherSources.length === 0 ? { alias: onlySource.alias, synthetic: onlySource.synthetic } : null} />
        <Tabs
          idBase="investigations"
          label={TABS_LABEL}
          active={tab}
          onSelect={selectTab}
          tabs={[
            { id: TABS.investigations, label: tabWithCount(TAB_INVESTIGATIONS, notGranted ? 0 : items === undefined || filters.deleted === true || covered ? undefined : state.matching), panel: investigationsPanel },
            { id: TABS.views, label: tabWithCount(TAB_SAVED_VIEWS, notGranted ? 0 : savedViews), panel: <SavedViewsTab key={viewsReadOver} onCount={countViews} onInvalidated={viewsInvalidated} /> },
            viewOnly
              ? { id: TABS.evidence, label: EVIDENCE_UNAVAILABLE_TAB, panel: <EvidencePacksRolePanel /> }
              : packs.state.status?.available === false
              ? { id: TABS.evidence, label: EVIDENCE_UNAVAILABLE_TAB, unavailable: EVIDENCE_TAB_WHY, panel: <EvidencePacksTab packs={packs} onOpen={(packId, opener) => setOpenPack({ packId, opener })} onDownload={downloadPack} downloading={downloading} sources={sources} refused={drawerRow === undefined ? downloadRefused : undefined} /> }
              : { id: TABS.evidence, label: packsCount === undefined ? TAB_EVIDENCE_PACKS : `${TAB_EVIDENCE_PACKS} (${packsCount})`, panel: <EvidencePacksTab packs={packs} onOpen={(packId, opener) => setOpenPack({ packId, opener })} onDownload={downloadPack} downloading={downloading} sources={sources} refused={drawerRow === undefined ? downloadRefused : undefined} /> },
          ]}
        />
      {drawerRow === undefined && downloadFailure !== undefined ? (
        <div className="investigations-failure">
          <p>{COULD_NOT_DOWNLOAD_PACK}</p>
          <FailureNotice failure={downloadFailure} />
        </div>
      ) : null}
      {drawerRow === undefined ? null : <EvidencePackDrawer client={client} row={drawerRow} found={packs.state.changed.has(drawerRow.id)} onClose={closePack} onChanged={markChanged} onGone={packGone} onDownload={downloadPack} downloading={downloading} downloadFailure={downloadFailure} downloadRefused={downloadRefused} />}
    </section>
  );
}
