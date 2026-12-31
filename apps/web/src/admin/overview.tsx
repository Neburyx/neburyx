import { useCallback, useLayoutEffect, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ADMIN_OVERVIEW_ACTIVE_DAYS, AUDIT_ROLE_NAMES, actionName, type AdminOverviewResponse, type SourceSummary } from '@neburyx/contracts';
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

const count = (value: number) => value.toLocaleString('en-US');

/** A source answers when it is connected or degraded: a degraded one is slower or less precise, not away. */
const answers = (source: SourceSummary) => source.state === 'connected' || source.state === 'degraded';

const NEEDS_ATTENTION = [
  { state: 'unavailable', words: 'unavailable' },
  { state: 'degraded', words: 'degraded' },
  { state: 'unknown', words: 'not checked' },
] as const;

/** The one line under the number: the worst state among the sources, by name. */
function healthLine(items: readonly SourceSummary[]): { readonly text: string; readonly failing: boolean } {
  for (const { state, words } of NEEDS_ATTENTION) {
    const [first, ...others] = items.filter((source) => source.state === state);
    if (first === undefined) continue;
    const more = others.length === 0 ? '' : ` and ${count(others.length)} more`;
    return { text: `${first.alias}${more} ${words}`, failing: state === 'unavailable' };
  }
  return { text: 'All connected', failing: false };
}

function Health({ items }: { readonly items: readonly SourceSummary[] }) {
  if (items.length === 0) return <p>No sources listed</p>;
  const line = healthLine(items);
  return (
    <>
      <strong>{count(items.filter(answers).length)} of {count(items.length)}</strong>
      <p className={line.failing ? 'overview-failing' : undefined}>{line.text}</p>
    </>
  );
}

function Attention({ items }: { readonly items: readonly SourceSummary[] }) {
  const rows = NEEDS_ATTENTION.flatMap(({ state }) => items.filter((source) => source.state === state));
  return (
    <section className="overview-panel" aria-labelledby="attention-title">
      <h2 id="attention-title">Needs attention</h2>
      {rows.length === 0 ? (
        <p className="overview-quiet">{items.length === 0 ? 'No sources to watch.' : 'All listed sources are connected.'}</p>
      ) : (
        <ul className="overview-rows">
          {rows.map((item) => {
            const reason = reasonBesideState(item);
            const action = item.state === 'unavailable' ? 'Test connection' : 'View source';
            return (
              <li key={item.id} className="overview-row">
                <StatePill state={item.state} />
                <div>
                  <h3>{item.alias}</h3>
                  {reason === null ? null : <p className="overview-quiet">{reason}</p>}
                </div>
                <Link to={ADMIN_SOURCES_PATH} state={{ sourceId: item.id }} aria-label={`${action} · ${item.alias}`}>
                  {action} <span aria-hidden="true">→</span>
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

function ReadsToday({ reads, waiting }: { readonly reads: number | null | undefined; readonly waiting: boolean }) {
  return (
    <Card id="overview-reads-title" title="Reads today">
      {reads === undefined || reads === null ? (
        <Unread waiting={waiting} />
      ) : (
        <>
          <strong>{count(reads)}</strong>
          <p>across all users</p>
        </>
      )}
    </Card>
  );
}

function Denied({ denied, waiting }: { readonly denied: AdminOverviewResponse['denied'] | undefined; readonly waiting: boolean }) {
  const last = denied?.last ?? null;
  return (
    <Card id="overview-denied-title" title="Access denied · 24 h">
      {denied === undefined || denied === null ? (
        <Unread waiting={waiting} />
      ) : (
        <>
          <strong>{count(denied.count)}</strong>
          {last === null ? null : (
            <p>
              Last: {last.role === null ? 'No role' : AUDIT_ROLE_NAMES[last.role]} · {actionName(last.action)} · <time dateTime={last.at}>{last.at.slice(11, 16)} UTC</time>
            </p>
          )}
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
      <ReadsToday reads={shown?.readsToday} waiting={waiting} />
      <Denied denied={shown?.denied} waiting={waiting} />
    </>
  );
}

const DESCRIPTION = 'State of this installation, read through the same paths as the API. They cover what you can access; some refused and denied requests are not counted.';

export function Overview() {
  const shell = useShellData();
  const { me, sources, reloadSources } = shell;
  const allowed = useAdministrationWhenProvided();
  if (me.phase === 'loading' || me.phase === 'idle') return <p role="status">Loading</p>;
  if (!allowed || me.phase !== 'ready') return <NotFound hideSource />;

  const none = me.data.sources.length === 0;
  const failure = retainedFailure(sources);
  const items = overviewSources(shell);
  const waiting = sources.phase === 'loading' || sources.phase === 'idle';
  return (
    <>
      <PageHeading title="Overview" source={null} focused description={DESCRIPTION} />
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
              {items === undefined ? null : <Health items={items} />}
            </>
          )}
        </Card>
        <Numbers />
      </div>
      <div className="overview-panels">
        {none ? <Attention items={[]} /> : items === undefined ? null : <Attention items={items} />}
      </div>
    </>
  );
}
