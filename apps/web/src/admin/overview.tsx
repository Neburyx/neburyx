import { useCallback, useLayoutEffect, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ADMIN_OVERVIEW_ACTIVE_DAYS, type AdminOverviewResponse, type SourceSummary } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import { boundedRead } from '../api/read-wait.js';
import { useRequest } from '../api/use-request.js';
import { FailureBox } from '../failure-box.js';
import { RETRY_NAMES } from '../failure-copy.js';
import { reasonBesideState } from '../shell/current-source.js';
import { ADMIN_SOURCES_PATH } from '../shell/navigation.js';
import { NotFound } from '../shell/not-found.js';
import { PageHeading } from '../shell/page-heading.js';
import { answeredData, overviewSources, retainedFailure, useAdministrationWhenProvided, useShellData } from '../shell/shell-data.js';
import { COPY } from '../sources/copy.js';
import { StatePill } from '../sources/state-pill.js';
import './overview.css';

function Health({ total, connected }: { readonly total: number; readonly connected: number }) {
  if (total === 0) return <p>No sources listed</p>;
  return (
    <>
      <strong>{connected} of {total}</strong>
      <p>Connected</p>
      {connected === total ? <Link to={ADMIN_SOURCES_PATH}>View sources</Link> : null}
    </>
  );
}

function Attention({ attention }: { readonly attention: readonly SourceSummary[] }) {
  return (
    <section className="overview-attention" aria-labelledby="attention-title">
      <h2 id="attention-title">Needs attention</h2>
      {attention.length === 0 ? (
        <p>All listed sources are connected.</p>
      ) : (
        <ul className="source-health-blocks">
          {attention.map((item) => {
            const reason = reasonBesideState(item);
            return (
              <li key={item.id} className="overview-notice">
                <StatePill state={item.state} />
                <h3>{item.alias}</h3>
                {reason === null ? null : <span className="state-reason">{reason}</span>}
                <Link to={ADMIN_SOURCES_PATH} state={{ sourceId: item.id }} aria-label={`View source · ${item.alias}`}>
                  View source
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function Card({ id, title, children }: { readonly id: string; readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="overview-card" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

const count = (value: number) => value.toLocaleString('en-US');

/** A part of the overview that was not read says so: it is never drawn as a zero. */
function Unread({ waiting }: { readonly waiting: boolean }) {
  return waiting ? <p role="status">Loading</p> : <p>Unavailable</p>;
}

function Users({ users, waiting }: { readonly users: AdminOverviewResponse['users'] | undefined; readonly waiting: boolean }) {
  return (
    <Card id="overview-users-title" title="Users">
      {users === undefined || users === null ? (
        <Unread waiting={waiting} />
      ) : (
        <>
          <strong>{count(users.total)}</strong>
          <p>{count(users.active)} active in the last {ADMIN_OVERVIEW_ACTIVE_DAYS} days</p>
        </>
      )}
    </Card>
  );
}

/** The numbers only the server can give, read once for each visit of the page. */
function Numbers() {
  const client = useApiClient();
  const load = useCallback((signal: AbortSignal) => boundedRead((own) => client.getAdminOverview(own), signal), [client]);
  const { state, reload } = useRequest(load);
  const { reloadMe, refuseAdminRead } = useShellData();
  const answer = answeredData(state);
  const failure = retainedFailure(state);
  const refused = failure?.code === 'ACCESS_DENIED' || failure?.code === 'UNAUTHENTICATED';
  const accessChanged = failure?.code === 'CONFLICT' && 'details' in failure && failure.details?.reason === 'read-access-changed';
  useLayoutEffect(() => {
    if (failure !== undefined && refused) refuseAdminRead?.(failure);
  }, [failure, refused, refuseAdminRead]);
  const waiting = failure === undefined && answer === undefined;
  // after a change of access nothing of an earlier answer stays
  const shown = accessChanged || refused ? undefined : answer;
  return (
    <>
      {failure === undefined ? null : (
        <div className="overview-numbers-failure">
          <FailureBox failure={failure} retry={{ name: RETRY_NAMES.overview, run: accessChanged ? reloadMe : reload }} />
        </div>
      )}
      <Users users={shown?.users} waiting={waiting} />
    </>
  );
}

export function Overview() {
  const shell = useShellData();
  const { me, sources, reloadSources } = shell;
  const allowed = useAdministrationWhenProvided();
  if (me.phase === 'loading' || me.phase === 'idle') return <p role="status">Loading</p>;
  if (!allowed || me.phase !== 'ready') return <NotFound hideSource />;

  const none = me.data.sources.length === 0;
  const failure = retainedFailure(sources);
  const items = overviewSources(shell);
  const attention = items?.filter((source) => source.state !== 'connected') ?? [];
  const waiting = sources.phase === 'loading' || sources.phase === 'idle';
  return (
    <>
      <PageHeading title="Overview" source={null} focused description="Source health reflects the sources you can access." />
      <div className="overview-cards">
        <Card id="overview-sources-title" title="Sources">
          {none ? (
            <>
              <strong>0</strong>
              <span>No sources granted</span>
            </>
          ) : (
            <>
              {waiting ? <p role="status">{COPY.loadingSources}</p> : null}
              {failure === undefined ? null : <FailureBox failure={failure} retry={{ name: RETRY_NAMES.sources, run: reloadSources }} />}
              {items !== undefined && (waiting || failure !== undefined) ? <p>Last known status</p> : null}
              {items === undefined ? null : <Health total={items.length} connected={items.length - attention.length} />}
            </>
          )}
        </Card>
        <Numbers />
      </div>
      {none || items === undefined || items.length === 0 ? null : <Attention attention={attention} />}
    </>
  );
}
