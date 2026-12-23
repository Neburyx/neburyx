import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { MAX_LINK_ADDRESS_LENGTH } from '@neburyx/contracts';
import { PlainPage } from '../sign-in/auth-page.js';
import { PageFrame } from '../shell/page-shell.js';
import type { ApiClient, ApiFailure } from '../api/client.js';
import { offersRetry, FailureNotice } from '../failure-notice.js';
import { PageHeading } from '../shell/page-heading.js';
import { answeredData, retainedFailure, useShellData } from '../shell/shell-data.js';
import { useSourceName } from '../shell/use-current-source.js';
import { useClientState, useMaskSettings } from '../state/context.js';
import { EXPLORE_PATH, exploreAddressOf } from '../shell/navigation.js';
import { AttemptedSource } from './attempted-source.js';
import { deepLinkPath, readDeepLink, type DeepLink } from './deep-link.js';
import { BACK_TO_HOME, LINK_FAILED_TITLE, LINK_MALFORMED_TEXT, LINK_MALFORMED_TITLE, LINK_NOT_FOUND_TEXT, LINK_NOT_FOUND_TITLE, LINK_GO_HOME, LINK_REFUSED, LINK_UNKNOWN_TYPE_TITLE, linkUnknownTypeText, OPENING_LINK, OPENING_LINK_TEXT, OPENING_LINK_TITLE, TRY_AGAIN } from './messages.js';
import { openEntity, type OpenContext, type OpenEntityOutcome } from './open-flow.js';
import { isViewOnly } from '../shell/person.js';

type Refusal = keyof typeof LINK_REFUSED;
type FollowOutcome = OpenEntityOutcome | { readonly kind: 'refused'; readonly outcome: Refusal };

interface Flight {
  /** The link and everything its open depends on: another of any of them is another open. */
  readonly identity: string;
  readonly controller: AbortController;
  readonly outcome: Promise<FollowOutcome>;
}

type Status =
  | { readonly kind: 'opening' }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'refused'; readonly outcome: Refusal }
  | { readonly kind: 'unknown-type'; readonly sourceId: string }
  | { readonly kind: 'failed'; readonly failure: ApiFailure; readonly sourceId?: string };

const OPENING: Status = { kind: 'opening' };

function Message({ title, text, source }: { readonly title: string; readonly text: string; readonly source: string | null }) {
  return (
    <section>
      <PageHeading title={title} description={text} source={source} focused />
      <p>
        <Link to="/">{BACK_TO_HOME}</Link>
      </p>
    </section>
  );
}

/** A link that may not be opened: a card over the whole window that says which of the two it is and names nothing of the link. */
function RefusedLink({ outcome }: { readonly outcome: Refusal }) {
  const navigate = useNavigate();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), [outcome]);
  return (
    <PlainPage>
      <h1 ref={heading} tabIndex={-1} className="auth-title">
        {LINK_REFUSED[outcome].title}
      </h1>
      <p className="auth-plain-text">{LINK_REFUSED[outcome].text}</p>
      <button type="button" className="primary auth-submit" onClick={() => void navigate('/')}>
        {LINK_GO_HOME}
      </button>
    </PlainPage>
  );
}

/** Whether an address says it is signed, as far as it can be read. */
function namesSigning(search: string): boolean {
  // the bound of a link comes before anything of it is decoded
  if (search.length > MAX_LINK_ADDRESS_LENGTH) return false;
  const query = new URLSearchParams(search);
  return query.has('expires') || query.has('signature');
}

function UnknownType({ sourceId }: { readonly sourceId: string }) {
  return <Message title={LINK_UNKNOWN_TYPE_TITLE} text={linkUnknownTypeText(useSourceName(sourceId))} source={null} />;
}

interface Following {
  readonly client: ApiClient;
  readonly state: ReturnType<typeof useClientState>;
  readonly link: DeepLink;
  readonly context: OpenContext;
  /** Where people sign in, the server judges the link before anything is read for it. */
  readonly check: boolean;
}

/** Opens what a link names, once the check of the link accepts it: with exactly the values that were checked. */
async function follow({ client, state, link, context, check }: Following, signal: AbortSignal): Promise<FollowOutcome> {
  const { sourceId, entityType, stableId, caseRef, expires, signature } = link;
  if (check) {
    // a link with no signature has nothing to judge, so none of it is sent
    const answer = await client.verifyLink(expires === undefined && signature === undefined ? {} : link, signal);
    if (!answer.ok) return answer.failure.code === 'INVALID_REQUEST' ? { kind: 'refused', outcome: 'not-valid' } : { kind: 'failed', failure: answer.failure };
    if (answer.value.outcome !== 'accepted') return { kind: 'refused', outcome: answer.value.outcome };
    if (signal.aborted) return { kind: 'failed', failure: { code: 'ABORTED' } };
  }
  const request = { sourceId, entity: { sourceId, entityType, stableId }, ...(caseRef === undefined ? {} : { caseRef }) };
  return openEntity(client, state, request, context, signal);
}

/** The open as it stands: under way, failed, or answered with nothing to show. */
function Progress({ status, principalFailure, onRetry }: { readonly status: Status; readonly principalFailure: ApiFailure | undefined; readonly onRetry: () => void }) {
  if (status.kind === 'not-found') return <Message title={LINK_NOT_FOUND_TITLE} text={LINK_NOT_FOUND_TEXT} source={null} />;
  if (status.kind === 'unknown-type') return <UnknownType sourceId={status.sourceId} />;
  const failure = status.kind === 'failed' ? status.failure : principalFailure;
  return (
    <section>
      <PageHeading title={failure === undefined ? OPENING_LINK_TITLE : LINK_FAILED_TITLE} description={OPENING_LINK_TEXT} focused={failure !== undefined} />
      {failure === undefined ? (
        <p role="status">{OPENING_LINK}</p>
      ) : (
        <div role="group" aria-label="Opening failed">
          <FailureNotice failure={failure} />
          {status.kind === 'failed' && status.sourceId !== undefined ? <AttemptedSource sourceId={status.sourceId} /> : null}
          {offersRetry(failure) ? (
            <button type="button" className="secondary" onClick={onRetry}>
              {TRY_AGAIN}
            </button>
          ) : null}
          <p>
            <Link to="/">{BACK_TO_HOME}</Link>
          </p>
        </div>
      )}
    </section>
  );
}

/** The page of a deep link: opens the entity it names as an investigation and replaces its own address with the investigation's. */
export function DeepLinkPage({ client }: { readonly client: ApiClient }) {
  const location = useLocation();
  const navigate = useNavigate();
  const state = useClientState();
  const settings = useMaskSettings();
  const shell = useShellData();
  const principalId = answeredData(shell.me)?.principal.id;
  const viewOnly = isViewOnly(answeredData(shell.me));
  const identityMode = answeredData(shell.me)?.identityMode;
  const check = identityMode !== undefined && identityMode !== 'none';
  // what this page can refuse by itself: where people sign in a referral it cannot read, and where nobody does a signed one, which nothing can judge
  const unreadable = identityMode !== undefined && (check ? !readDeepLink(`${location.pathname}${location.search}`, window.location.origin).ok : namesSigning(location.search));
  const principalFailure = principalId === undefined ? retainedFailure(shell.me) : undefined;
  const read = readDeepLink(`${location.pathname}${location.search}`, window.location.origin);
  const key = read.ok ? deepLinkPath(read.link) : undefined;
  const [attempt, setAttempt] = useState(0);
  const [tracked, setTracked] = useState<{ readonly key: string | undefined; readonly status: Status }>({ key, status: OPENING });
  const status = tracked.key === key ? tracked.status : OPENING;
  const flight = useRef<Flight | undefined>(undefined);
  const runs = useRef(0);

  useEffect(() => {
    if (!read.ok || key === undefined || principalId === undefined || unreadable) return undefined;
    const { link } = read;
    const run = (runs.current += 1);
    let current = true;
    const setStatus = (next: Status): void => setTracked({ key, status: next });
    const identity = JSON.stringify([key, principalId, settings, viewOnly, check]);
    if (flight.current?.identity !== identity || flight.current.controller.signal.aborted) {
      flight.current?.controller.abort();
      const controller = new AbortController();
      flight.current = { identity, controller, outcome: follow({ client, state, link, context: { principalId, viewOnly }, check }, controller.signal) };
    }
    const { controller, outcome } = flight.current;
    setStatus(OPENING);
    void outcome.then((answer) => {
      if (!current || controller.signal.aborted) return;
      if (answer.kind === 'refused') return setStatus({ kind: 'refused', outcome: answer.outcome });
      if (answer.kind === 'held') return void navigate(state.investigation.getState().id === null ? '/' : `${EXPLORE_PATH}/${state.investigation.getState().id}`, { replace: true });
      if (answer.kind === 'shown') navigate(exploreAddressOf(answer.id), { replace: true, state: { resumed: answer.created === false } });
      else if (answer.failure.code === 'NOT_FOUND') setStatus({ kind: 'not-found' });
      else if (answer.failure.code === 'INVALID_REQUEST') setStatus({ kind: 'unknown-type', sourceId: link.sourceId });
      else setStatus({ kind: 'failed', failure: answer.failure, ...(answer.sourceId === undefined ? {} : { sourceId: answer.sourceId }) });
    });
    // the replayed effect of StrictMode runs this cleanup and then the effect again: only a cleanup that no effect run follows ends the open
    return () => {
      current = false;
      void Promise.resolve().then(() => {
        if (runs.current === run) controller.abort();
      });
    };
  }, [client, state, key, principalId, settings, viewOnly, check, unreadable, attempt]);

  const retry = (): void => {
    flight.current = undefined;
    if (principalId === undefined) shell.reload();
    setAttempt((count) => count + 1);
  };

  const refusal = unreadable ? 'not-valid' : status.kind === 'refused' ? status.outcome : undefined;
  if (refusal !== undefined) return <RefusedLink outcome={refusal} />;
  return (
    <PageFrame>
      {!read.ok && identityMode !== undefined ? (
        <Message title={LINK_MALFORMED_TITLE} text={LINK_MALFORMED_TEXT} source={null} />
      ) : (
        <Progress status={status} principalFailure={principalFailure} onRetry={retry} />
      )}
    </PageFrame>
  );
}
