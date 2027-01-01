import { useCallback, useLayoutEffect, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ADMIN_AUDIT_MAX_DAYS, ADMIN_OVERVIEW_ACTIVE_DAYS, AUDIT_ROLE_NAMES, actionName, type AdminOverviewResponse, type OverviewEmergencySignIns, type SourceSummary } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import { boundedRead } from '../api/read-wait.js';
import { useRequest } from '../api/use-request.js';
import { FailureBox } from '../failure-box.js';
import { RETRY_NAMES } from '../failure-copy.js';
import { reasonBesideState } from '../shell/current-source.js';
import { ADMIN_AUDIT_PATH, ADMIN_SOURCES_PATH } from '../shell/navigation.js';
import { NotFound } from '../shell/not-found.js';
import { PageHeading } from '../shell/page-heading.js';
import { answeredData, overviewSources, retainedFailure, useAdministrationWhenProvided, useShellData } from '../shell/shell-data.js';
import { COPY } from '../sources/copy.js';
import { StatePill } from '../sources/state-pill.js';
import { auditAddress } from './audit-address.js';
import { utcDay } from './audit-labels.js';
import { changeText } from './change-text.js';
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

const EMERGENCY_SIGN_IN = 'auth.break_glass.signin';

const signInsOf = (from: string, to: string) => auditAddress({ from, to, action: EMERGENCY_SIGN_IN, result: 'success' });

function lastDayOf(month: string): string {
  const [year, number] = month.split('-').map(Number);
  return new Date(Date.UTC(year ?? 0, number ?? 0, 0)).toISOString().slice(0, 10);
}

/** The newest sign-in with the emergency account, and the months that hold others. */
function EmergencySignIn({ signIns }: { readonly signIns: OverviewEmergencySignIns }) {
  const { newest, months } = signIns;
  if (newest === null) return null;
  const day = newest.at.slice(0, 10);
  // more than one sign-in in a single month: that month is opened, so that none is left out
  const [only] = months.length === 1 ? months : [];
  return (
    <li className="overview-row">
      <span className="pill overview-notice-pill">Notice</span>
      <div>
        <h3>Break-glass sign-in</h3>
        <p className="overview-quiet">
          Emergency administrator signed in · <time dateTime={newest.at}>{utcDay(newest.at)} {newest.at.slice(11, 16)} UTC</time>
          {newest.clientAddress === null ? null : <> · from {newest.clientAddress}</>}
        </p>
        {months.length < 2 ? null : (
          <p className="overview-months">
            Months with one:{' '}
            {months.map((month) => (
              <Link key={month} to={signInsOf(`${month}-01`, lastDayOf(month))}>{utcDay(`${month}-01`).slice(2)}</Link>
            ))}
          </p>
        )}
      </div>
      <Link to={only === undefined ? signInsOf(day, day) : signInsOf(`${only}-01`, lastDayOf(only))} aria-label="Open audit log · Break-glass sign-in">
        Open audit log <span aria-hidden="true">→</span>
      </Link>
    </li>
  );
}

interface AttentionProps {
  /** Nothing while the sources are not known. */
  readonly items: readonly SourceSummary[] | undefined;
  readonly signIns: AdminOverviewResponse['emergencySignIns'] | undefined;
  readonly waiting: boolean;
}

function Attention({ items, signIns, waiting }: AttentionProps) {
  const rows = NEEDS_ATTENTION.flatMap(({ state }) => (items ?? []).filter((source) => source.state === state));
  const signedIn = (signIns?.newest ?? null) !== null;
  return (
    <section className="overview-panel" aria-labelledby="attention-title">
      <h2 id="attention-title">Needs attention</h2>
      {rows.length > 0 || items === undefined ? null : <p className="overview-quiet">{items.length === 0 ? 'No sources to watch.' : 'All listed sources are connected.'}</p>}
      {signIns !== undefined && signIns !== null ? null : waiting ? <p role="status">Checking emergency sign-ins</p> : <p className="overview-quiet">The emergency sign-ins could not be checked.</p>}
      {rows.length === 0 && !signedIn ? null : (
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
          {signIns === undefined || signIns === null ? null : <EmergencySignIn signIns={signIns} />}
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
            <p className="overview-denied">
              Last: {last.role === null ? 'No role' : AUDIT_ROLE_NAMES[last.role]} · {actionName(last.action)} · <time dateTime={last.at}>{last.at.slice(11, 16)} UTC</time>
            </p>
          )}
        </>
      )}
    </Card>
  );
}

/** The time of a change: the clock for today's, then the day. */
function when(at: string): string {
  const day = at.slice(0, 10);
  const today = new Date().setUTCHours(0, 0, 0, 0);
  if (day === new Date(today).toISOString().slice(0, 10)) return `${at.slice(11, 16)} UTC`;
  return day === new Date(today - 86_400_000).toISOString().slice(0, 10) ? 'Yesterday' : utcDay(at);
}

function Changes({ changes, waiting }: { readonly changes: AdminOverviewResponse['recentChanges'] | undefined; readonly waiting: boolean }) {
  return (
    <section className="overview-panel" aria-labelledby="changes-title">
      <h2 id="changes-title">Recent changes</h2>
      {changes === undefined || changes === null ? (
        waiting ? <p role="status">Loading</p> : <p className="overview-quiet">The changes could not be read.</p>
      ) : changes.length === 0 ? (
        <p className="overview-quiet">No changes to show in the last {ADMIN_AUDIT_MAX_DAYS} days</p>
      ) : (
        <ul className="overview-rows">
          {changes.map((change) => (
            <li key={change.id} className="overview-row overview-change">
              <time dateTime={change.at}>{when(change.at)}</time>
              <div>
                <Link to={auditAddress({ from: change.at.slice(0, 10), to: change.at.slice(0, 10), action: change.action, result: 'success' })}>{changeText(change)}</Link>
                <p className="overview-quiet">{change.actor.name}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
      <Link className="overview-more" to={ADMIN_AUDIT_PATH}>
        Open audit log <span aria-hidden="true">→</span>
      </Link>
    </section>
  );
}

/** What only the server can give, read once for each visit of the page. */
function useOverviewAnswer() {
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
  const retry = { name: RETRY_NAMES.overview, run: accessChanged ? reloadMe : reload };
  return { shown, waiting, failed: failure === undefined ? null : <FailureBox failure={failure} retry={retry} /> };
}

const DESCRIPTION = 'State of this installation, read through the same paths as the API. The counts cover what you can access; some refused and denied requests are not counted.';

function OverviewPage() {
  const shell = useShellData();
  const { shown, waiting: unread, failed } = useOverviewAnswer();
  const { me, sources, reloadSources } = shell;
  const none = me.phase === 'ready' && me.data.sources.length === 0;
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
        {failed === null ? null : <div className="overview-numbers-failure">{failed}</div>}
        <Users users={shown?.users} waiting={unread} />
        <ReadsToday reads={shown?.readsToday} waiting={unread} />
        <Denied denied={shown?.denied} waiting={unread} />
      </div>
      <div className="overview-panels">
        <Attention items={none ? [] : items} signIns={shown?.emergencySignIns} waiting={unread} />
        <Changes changes={shown?.recentChanges} waiting={unread} />
      </div>
    </>
  );
}

export function Overview() {
  const { me, adminRefusal, reloadMe } = useShellData();
  const allowed = useAdministrationWhenProvided();
  if (adminRefusal !== undefined) return <FailureBox failure={adminRefusal} retry={{ name: RETRY_NAMES.overview, run: reloadMe }} />;
  if (me.phase === 'loading' || me.phase === 'idle') return <p role="status">Loading</p>;
  if (!allowed || me.phase !== 'ready') return <NotFound hideSource />;
  return <OverviewPage />;
}
