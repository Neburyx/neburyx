import { useLayoutEffect } from 'react';
import { useParams } from 'react-router';
import type { ApiClient } from '../api/client.js';
import { MappingChangeBanner } from '../draft/mapping-banner.js';
import { draftSyncOf } from '../draft/draft-sync.js';
import { SOME_ITEMS_UNAVAILABLE } from '../draft/copy.js';
import { offersRetry, FailureNotice } from '../failure-notice.js';
import { ReadOnlyBannerSync } from '../lifecycle/read-only-banner.js';
import { NotFound } from '../shell/not-found.js';
import { PageFrame } from '../shell/page-shell.js';
import { answeredData, retainedFailure, useShellData } from '../shell/shell-data.js';
import { useClientState } from '../state/context.js';
import { TableCsvAnnouncer } from '../table/table-csv-section.js';
import { useMaskFailureNotice } from '../workspace/mask-failure-notice.js';
import { WorkspaceShell } from '../workspace/workspace-shell.js';
import { AttemptedSource } from './attempted-source.js';
import { InvestigationMessage } from './investigation-message.js';
import { NOT_FOUND_TEXT, NOT_FOUND_TITLE, OPENING, TRY_AGAIN } from './messages.js';
import { dropOutsideReads } from './outside-reads.js';
import { useOpenInvestigation } from './use-open-investigation.js';

/** Leaving the page, or another address of it, leaves nothing of the investigation behind: it is never the current one and there is nothing to resume. */
function useLeftBehind(client: ApiClient, investigationId: string | undefined): void {
  const state = useClientState();
  useLayoutEffect(() => {
    if (investigationId === undefined) return undefined;
    return () => {
      draftSyncOf(state, client).discard(investigationId);
      state.forget(investigationId);
      dropOutsideReads(state);
      state.unbindSource();
    };
  }, [client, state, investigationId]);
}

/** `/explore/oversight/{id}`: another person's investigation, read-only, for an Administrator. Nobody else has the page, and it asks the server for nothing before it knows who is asking. */
export function OversightInvestigation({ client }: { readonly client: ApiClient }) {
  const { investigationId } = useParams();
  const shell = useShellData();
  const person = answeredData(shell.me);
  const reviewer = person !== undefined && person.identityMode !== 'none' && person.principal.role === 'administrator';
  useLeftBehind(client, investigationId);
  const { status, again } = useOpenInvestigation(client, investigationId, reviewer ? person.principal.id : undefined, { oversight: true });
  const maskNotice = useMaskFailureNotice(client);
  if (person !== undefined && !reviewer) {
    return (
      <PageFrame>
        <NotFound />
      </PageFrame>
    );
  }
  if (status.kind === 'not-found') return <InvestigationMessage title={NOT_FOUND_TITLE} text={NOT_FOUND_TEXT} source={null} attempted={status.sourceId} focused={status.takesFocus === true} />;
  const failure = status.kind === 'failed' ? status.failure : person === undefined ? retainedFailure(shell.me) : undefined;
  const retry = (): void => {
    if (person === undefined) shell.reload();
    again();
  };
  return (
    <>
      <WorkspaceShell
        notice={
          failure !== undefined ? (
            <div role="group" aria-label="Opening failed">
              <FailureNotice failure={failure} />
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
        status={status.kind === 'loading' && failure === undefined ? <p role="status">{OPENING}</p> : status.kind === 'ready' && status.someMissing === true ? <p role="status">{SOME_ITEMS_UNAVAILABLE}</p> : undefined}
      />
      <TableCsvAnnouncer />
      <ReadOnlyBannerSync client={client} />
      <MappingChangeBanner />
    </>
  );
}
