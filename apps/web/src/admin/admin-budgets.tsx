import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import type { AdminLimit, AdminLimitKey, AdminLimitsResponse, AdminLimitVersion, SourceSummary } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import type { ApiFailure } from '../api/client.js';
import { boundedRead } from '../api/read-wait.js';
import { useRequest } from '../api/use-request.js';
import { FailureBox } from '../failure-box.js';
import { RETRY_NAMES } from '../failure-copy.js';
import { NotFound } from '../shell/not-found.js';
import { PageHeading } from '../shell/page-heading.js';
import { answeredData, overviewSources, retainedFailure, useAdministrationWhenProvided, useShellData } from '../shell/shell-data.js';
import { COPY } from '../sources/copy.js';
import './admin-budgets.css';

const count = (value: number) => value.toLocaleString('en-US');
const seconds = (value: number) => `${value / 1000} s`;

const LIMITS: Record<AdminLimitKey, { readonly label: string; readonly short: string; readonly format: (value: number) => string; readonly note?: string }> = {
  maxPage: { label: 'Neighbors per expansion page', short: 'Neighbors per page', format: count },
  maxHops: { label: 'Max hops for paths', short: 'Max hops', format: count },
  timeoutMs: { label: 'Request timeout', short: 'Timeout', format: seconds },
  pathResultsCap: { label: 'Path results cap', short: 'Path results cap', format: count },
  userConcurrency: { label: 'Concurrent reads per user', short: 'Concurrent reads per user', format: count, note: 'per source, per user' },
  sourceConcurrency: { label: 'Concurrent reads per source', short: 'Concurrent reads per source', format: count, note: 'all users together' },
  queueWaitMs: { label: 'Wait for a read slot', short: 'Slot wait', format: seconds, note: 'then "source busy, retry"' },
  heavyOpThreshold: { label: 'Heavy-operation warning threshold', short: 'Warning threshold', format: count, note: 'matches before a read asks to be confirmed' },
};

const ORIGINS: Record<AdminLimit['origin'], string> = {
  default: 'Product default',
  mapping: 'Configuration file',
  saved: 'Saved limits',
  ceiling: 'Product ceiling',
};

function LimitRow({ limit }: { readonly limit: AdminLimit }) {
  const { label, format, note } = LIMITS[limit.key];
  const bounds = [
    limit.productCeiling === null ? undefined : `Product ceiling ${format(limit.productCeiling)}`,
    limit.mappingCeiling === null ? undefined : `Source ceiling ${format(limit.mappingCeiling)}`,
    note,
  ].filter((part) => part !== undefined);
  return (
    <div className="budget-limit">
      <dt>
        {label}
        <span>{bounds.join(' · ')}</span>
      </dt>
      <dd>
        <strong>{format(limit.value)}</strong>
        <span>{ORIGINS[limit.origin]}</span>
      </dd>
    </div>
  );
}

const AT = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
const TIME = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** Today's saves show their time and older ones their date; the whole UTC time is read out and shown on hover. */
function SavedAt({ iso }: { readonly iso: string }) {
  const at = new Date(iso);
  const day = AT.format(at);
  const whole = `${day}, ${TIME.format(at)} UTC`;
  return (
    <time dateTime={iso} title={whole}>
      <span aria-hidden="true">{day === AT.format(new Date()) ? `today ${TIME.format(at)} UTC` : day}</span>
      <span className="visually-hidden">{whole}</span>
    </time>
  );
}

function Version({ saved }: { readonly saved: AdminLimitVersion }) {
  const first = saved.changes.some((change) => change.from === null);
  return (
    <li className="budget-version">
      <span className="budget-chip">v{saved.version}</span>
      <div>
        <ul>
          {first ? <li>First saved version</li> : null}
          {saved.changes.length === 0 ? <li>No limit changed</li> : null}
          {saved.changes.map(({ key, from, to }) => (
            <li key={key}>
              {LIMITS[key].short} {from === null ? '' : `${LIMITS[key].format(from)} → `}
              {LIMITS[key].format(to)}
            </li>
          ))}
        </ul>
        <span>
          {saved.updatedBy ?? 'A removed account'} · <SavedAt iso={saved.updatedAt} />
        </span>
      </div>
    </li>
  );
}

function History({ sourceId, newest }: { readonly sourceId: string; readonly newest: AdminLimitsResponse['history'] }) {
  const client = useApiClient();
  const [pages, setPages] = useState(newest);
  const [failure, setFailure] = useState<ApiFailure>();
  const [reading, setReading] = useState(false);
  const pending = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => pending.current?.abort(), []);
  const older = async (cursor: string) => {
    const controller = new AbortController();
    pending.current = controller;
    setReading(true);
    const result = await boundedRead((own) => client.getAdminLimits(sourceId, own, cursor), controller.signal);
    if (controller.signal.aborted) return;
    setReading(false);
    setFailure(result.ok ? undefined : result.failure);
    if (result.ok) setPages((shown) => ({ items: [...shown.items, ...result.value.history.items], nextCursor: result.value.history.nextCursor }));
  };
  const cursor = pages.nextCursor;
  return (
    <section className="budget-card" aria-labelledby="budget-history-title">
      <h2 id="budget-history-title">Change history</h2>
      {pages.items.length === 0 ? (
        <p>No change has been saved.</p>
      ) : (
        <>
          <ol className="budget-versions">
            {pages.items.map((saved) => (
              <Version key={saved.version} saved={saved} />
            ))}
          </ol>
          {failure === undefined || cursor === null ? null : <FailureBox failure={failure} retry={{ name: RETRY_NAMES.budgetHistory, run: () => void older(cursor) }} />}
          {cursor === null ? null : (
            <button type="button" className="secondary" disabled={reading} onClick={() => void older(cursor)}>
              Show older
            </button>
          )}
          <p className="budget-note">Every saved version is kept with who saved it and when.</p>
        </>
      )}
    </section>
  );
}

function Limits({ sourceId, picker }: { readonly sourceId: string; readonly picker: ReactNode }) {
  const client = useApiClient();
  const load = useCallback((signal: AbortSignal) => boundedRead((own) => client.getAdminLimits(sourceId, own), signal), [client, sourceId]);
  const { state, reload } = useRequest(load);
  const { reloadMe, refuseAdminRead } = useShellData();
  // the answer of the source chosen before is not this one's
  const data = answeredData(state);
  const answer = data?.sourceId === sourceId ? data : undefined;
  const failure = retainedFailure(state);
  const refused = failure?.code === 'ACCESS_DENIED' || failure?.code === 'UNAUTHENTICATED';
  useLayoutEffect(() => {
    if (failure !== undefined && refused) refuseAdminRead?.(failure);
  }, [failure, refused, refuseAdminRead]);
  return (
    <div className="budget-columns">
      <section className="budget-card" aria-labelledby="budget-title">
        {picker}
        {failure !== undefined ? (
          <FailureBox failure={failure} retry={{ name: RETRY_NAMES.limits, run: refused ? reloadMe : reload }} />
        ) : answer === undefined ? (
          <p role="status">Loading</p>
        ) : (
          <dl className="budget-limit-list">
            {answer.limits.map((limit) => (
              <LimitRow key={limit.key} limit={limit} />
            ))}
          </dl>
        )}
      </section>
      {failure !== undefined || answer === undefined ? null : <History key={sourceId} sourceId={sourceId} newest={answer.history} />}
    </div>
  );
}

function SourcePicker({ sources, chosen, choose }: { readonly sources: readonly SourceSummary[]; readonly chosen: SourceSummary; readonly choose: (id: string) => void }) {
  return (
    <div className="budget-source">
      <h2 id="budget-title">
        <label htmlFor="budget-source">Limits for</label>
      </h2>
      <select id="budget-source" className="select-control" value={chosen.id} onChange={(event) => choose(event.target.value)}>
        {sources.map((source) => (
          <option key={source.id} value={source.id}>
            {source.alias}
          </option>
        ))}
      </select>
    </div>
  );
}

export function AdminBudgets() {
  const shell = useShellData();
  const { me, sources, reloadMe, reloadSources, adminRefusal } = shell;
  const allowed = useAdministrationWhenProvided();
  const { state: target } = useLocation();
  const [choice, choose] = useState<string | undefined>(() =>
    typeof target === 'object' && target !== null && 'sourceId' in target && typeof target.sourceId === 'string' ? target.sourceId : undefined,
  );
  if (adminRefusal !== undefined) return <FailureBox failure={adminRefusal} retry={{ name: RETRY_NAMES.limits, run: reloadMe }} />;
  if (me.phase === 'loading' || me.phase === 'idle') return <p role="status">Loading</p>;
  if (!allowed || me.phase !== 'ready') return <NotFound hideSource />;
  const listed = overviewSources(shell);
  const failure = retainedFailure(sources);
  const chosen = listed?.find((source) => source.id === choice) ?? listed?.[0];
  return (
    <>
      <PageHeading
        title="Query budgets"
        source={null}
        focused
        {...(chosen?.synthetic === true ? { tag: 'Synthetic data' } : {})}
        description="Limits that protect the production graph. Every read is held to them, including Ask and the assistant."
      />
      {me.data.sources.length === 0 ? <p>No sources granted</p> : null}
      {me.data.sources.length > 0 && listed === undefined ? (
        failure === undefined ? <p role="status">{COPY.loadingSources}</p> : <FailureBox failure={failure} retry={{ name: RETRY_NAMES.sources, run: reloadSources }} />
      ) : null}
      {listed === undefined || chosen === undefined ? null : <Limits sourceId={chosen.id} picker={<SourcePicker sources={listed} chosen={chosen} choose={choose} />} />}
    </>
  );
}
