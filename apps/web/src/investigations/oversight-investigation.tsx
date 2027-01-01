import { useEffect, useLayoutEffect, useState } from 'react';
import { useShownTitle } from '../access/use-covered.js';
import { useParams } from 'react-router';
import type { ApiClient } from '../api/client.js';
import { MappingChangeBanner } from '../draft/mapping-banner.js';
import { draftSyncOf } from '../draft/draft-sync.js';
import { DraftAnnouncer, DraftStatusLine } from '../draft/draft-status.js';
import { SOME_ITEMS_UNAVAILABLE } from '../draft/copy.js';
import { offersRetry, ConsolePage, FailureNotice } from '../failure-notice.js';
import { ReadOnlyBannerSync } from '../lifecycle/read-only-banner.js';
import { NotFound } from '../shell/not-found.js';
import { PageFrame } from '../shell/page-shell.js';
import { answeredData, retainedFailure, useShellData } from '../shell/shell-data.js';
import { useClientState } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { TableCsvAnnouncer } from '../table/table-csv-section.js';
import { useMaskFailureNotice } from '../workspace/mask-failure-notice.js';
import { WorkspaceShell } from '../workspace/workspace-shell.js';
import { AttemptedSource } from './attempted-source.js';
import { InvestigationMessage } from './investigation-message.js';
import { NOT_FOUND_TEXT, NOT_FOUND_TITLE, OPENING, openingOver, TRY_AGAIN } from './messages.js';
import { forgetHandedRow, handedRow, type OversightRow } from './oversight-row.js';
import { ownWorkShown } from './open-flow.js';
import { dropOutsideReads } from './outside-reads.js';
import { RefusedSource } from './refused-source.js';
import { useOpenInvestigation } from './use-open-investigation.js';

/** Leaving the page, another address of it, or no longer being an Administrator leaves nothing of the investigation behind: it is never the current one and there is nothing to resume. */
function useLeftBehind(client: ApiClient, investigationId: string | undefined): void {
  const state = useClientState();
  useLayoutEffect(() => {
    if (investigationId === undefined) return undefined;
    return () => {
      // only another person's work is left behind: one's own, on screen or held, stays as it was
      if (state.holdsOversight(investigationId)) {
        draftSyncOf(state, client).discard(investigationId);
        state.forget(investigationId);
      }
      if (ownWorkShown(state)) return;
      dropOutsideReads(state);
      state.unbindSource();
    };
  }, [client, state, investigationId]);
}

/** The row chosen for this open, if one was: a later visit of the address, or a reload, finds none. */
function useChosenRow(investigationId: string | undefined, personId: string | undefined): OversightRow | undefined {
  const state = useClientState();
  const [chosen, setChosen] = useState(() => handedRow(state));
  useEffect(() => forgetHandedRow(state), [state]);
  if (chosen !== undefined && chosen.investigationId !== investigationId) setChosen(undefined);
  return chosen?.investigationId === investigationId && chosen?.personId === personId ? chosen?.row : undefined;
}

/** `/explore/oversight/{id}`: another person's investigation, read-only, for an Administrator. Nobody else has the page, and it asks the server for nothing before it knows who is asking. */
export function OversightInvestigation({ client }: { readonly client: ApiClient }) {
  const { investigationId } = useParams();
  const shell = useShellData();
  const person = answeredData(shell.me);
  const reviewer = person !== undefined && person.identityMode !== 'none' && person.principal.role === 'administrator';
  useLeftBehind(client, reviewer ? investigationId : undefined);
  const { status, again } = useOpenInvestigation(client, investigationId, reviewer ? person.principal.id : undefined, { oversight: true });
  const maskNotice = useMaskFailureNotice(client);
  const row = useChosenRow(investigationId, person?.principal.id);
  const state = useClientState();
  const sync = draftSyncOf(state, client);
  // until the answer arrives the graph on screen is the person's own: it is named, and what became of its saving is still said
  const onScreen = useStoreSelector(state.investigation, (held) => held);
  const shownTitle = useShownTitle(state);
  const ownTitle = onScreen.id !== null && onScreen.id !== investigationId && onScreen.record?.oversight !== true ? (shownTitle ?? null) : null;
  const draftKind = useStoreSelector(sync.status, (current) => current.kind);
  const ownShown = onScreen.record?.oversight !== true;
  const ownUnsaved = ownShown && draftKind !== 'idle' && draftKind !== 'conflict';
  // read as the page is opened: a source that is lost is not listed afterwards
  const [synthetic] = useState(() => answeredData(shell.sources)?.items.some((source) => source.id === row?.sourceId && source.synthetic) === true);
  if (person !== undefined && !reviewer) {
    return (
      <PageFrame>
        <NotFound />
      </PageFrame>
    );
  }
  // the person's record, read after the refusal, no longer names the source of the row that was chosen; no other refusal says why
  const refusedSource = status.kind === 'not-found' && status.takesFocus !== true && row !== undefined && person !== undefined && !person.sources.some((source) => source.sourceId === row.sourceId) ? row : undefined;
  if (refusedSource !== undefined) return <RefusedSource row={refusedSource} synthetic={synthetic} />;
  if (status.kind === 'not-found') return <InvestigationMessage title={NOT_FOUND_TITLE} text={NOT_FOUND_TEXT} source={null} attempted={status.sourceId} focused={status.takesFocus === true} />;
  const failure = status.kind === 'failed' ? status.failure : person === undefined ? retainedFailure(shell.me) : undefined;
  const retry = (): void => {
    if (person === undefined) shell.reload();
    again();
  };
  const statusLine = status.kind === 'loading' && failure === undefined ? <p role="status">{ownTitle === null ? OPENING : openingOver(ownTitle)}</p> : status.kind === 'ready' && status.someMissing === true ? <p role="status">{SOME_ITEMS_UNAVAILABLE}</p> : undefined;
  return (
    <>
      <WorkspaceShell
        notice={
          failure !== undefined ? (
            <div role="group" aria-label="Opening failed">
              <ConsolePage value>
                <FailureNotice failure={failure} />
              </ConsolePage>
              {status.kind === 'failed' && status.sourceId !== undefined ? <AttemptedSource sourceId={status.sourceId} /> : null}
              {offersRetry(failure) ? (
                <button type="button" className="secondary" onClick={retry}>
                  {TRY_AGAIN}
                </button>
              ) : null}
            </div>
          ) : maskNotice
        }
        busy={status.kind === 'loading' && failure === undefined}
        status={ownUnsaved ? <>{statusLine}<DraftStatusLine sync={sync} /></> : statusLine}
      />
      {ownShown ? <DraftAnnouncer sync={sync} /> : null}
      <TableCsvAnnouncer />
      <ReadOnlyBannerSync client={client} />
      <MappingChangeBanner />
    </>
  );
}
