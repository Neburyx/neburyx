import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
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
    <li className="budget-version" tabIndex={-1}>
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

/** A refusal takes away what was read, so it is never kept as the last answer. */
const isRefused = (failure: ApiFailure) => failure.code === 'ACCESS_DENIED' || failure.code === 'UNAUTHENTICATED';

interface HistoryProps {
  readonly sourceId: string;
  readonly newest: AdminLimitsResponse['history'];
  /** Told of an answer that says nothing more may be shown here. */
  readonly refused: (failure: ApiFailure) => void;
  readonly reload: () => void;
  /** Set where the person asked for the history to be read again: it is drawn anew and its heading takes the focus. */
  readonly refocus: RefObject<boolean>;
}

function History({ sourceId, newest, refused, reload, refocus }: HistoryProps) {
  const client = useApiClient();
  const [pages, setPages] = useState(newest);
  const [failure, setFailure] = useState<ApiFailure>();
  const [reading, setReading] = useState(false);
  const pending = useRef<AbortController | undefined>(undefined);
  const list = useRef<HTMLOListElement>(null);
  const firstNew = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (firstNew.current === undefined) return;
    (list.current?.children[firstNew.current] as HTMLElement | undefined)?.focus();
    firstNew.current = undefined;
  }, [pages]);
  useEffect(() => () => pending.current?.abort(), []);
  const heading = useRef<HTMLHeadingElement>(null);
  const reloadButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    heading.current?.focus();
  }, [refocus]);
  const expired = failure?.code === 'CURSOR_INVALIDATED';
  useLayoutEffect(() => {
    if (expired) reloadButton.current?.focus();
  }, [expired]);
  const older = async (cursor: string) => {
    if (reading) return;
    const controller = new AbortController();
    pending.current = controller;
    setReading(true);
    const result = await boundedRead((own) => client.getAdminLimits(sourceId, own, cursor), controller.signal);
    if (controller.signal.aborted) return;
    setReading(false);
    if (!result.ok) {
      if (isRefused(result.failure) || result.failure.code === 'NOT_FOUND') refused(result.failure);
      else setFailure(result.failure);
      return;
    }
    setFailure(undefined);
    firstNew.current = pages.items.length;
    setPages({ items: [...pages.items, ...result.value.history.items], nextCursor: result.value.history.nextCursor });
  };
  const cursor = pages.nextCursor;
  return (
    <section className="budget-card" aria-labelledby="budget-history-title">
      <h2 id="budget-history-title" ref={heading} tabIndex={-1}>
        Change history
      </h2>
      {pages.items.length === 0 ? (
        <p>No change has been saved.</p>
      ) : (
        <>
          <ol className="budget-versions" ref={list}>
            {pages.items.map((saved) => (
              <Version key={saved.version} saved={saved} />
            ))}
          </ol>
          {expired ? (
            <div className="failure-box" role="alert">
              <p>The history must be reloaded.</p>
              <button
                type="button"
                className="secondary"
                ref={reloadButton}
                onClick={() => {
                  refocus.current = true;
                  reload();
                }}
              >
                Reload history
              </button>
            </div>
          ) : (
            <>
              {failure === undefined || cursor === null ? null : <FailureBox failure={failure} prefix="Showing the last answer." retry={{ name: RETRY_NAMES.budgetHistory, run: () => void older(cursor) }} />}
              {cursor === null ? null : (
                <button type="button" className="secondary" aria-disabled={reading} onClick={() => void older(cursor)}>
                  Show older
                </button>
              )}
            </>
          )}
          <p className="budget-note">Every saved version is kept with who saved it and when.</p>
        </>
      )}
    </section>
  );
}

function Limits({ sourceId, picker, gone }: { readonly sourceId: string; readonly picker: ReactNode; readonly gone: (sourceId: string) => void }) {
  const client = useApiClient();
  const load = useCallback((signal: AbortSignal) => boundedRead((own) => client.getAdminLimits(sourceId, own), signal), [client, sourceId]);
  const { state, reload } = useRequest(load);
  const { reloadMe, refuseAdminRead } = useShellData();
  const answer = answeredData(state);
  const failure = retainedFailure(state);
  const refused = failure !== undefined && isRefused(failure);
  // a refusal takes away what was read; any other failure leaves the last answer on screen
  const withdrawn = refused || failure?.code === 'NOT_FOUND';
  const shown = withdrawn ? undefined : answer;
  const historyFocus = useRef(false);
  const refuse = useCallback(
    (reason: ApiFailure) => {
      if (reason.code === 'NOT_FOUND') gone(sourceId);
      else refuseAdminRead?.(reason);
    },
    [gone, refuseAdminRead, sourceId],
  );
  const loading = state.phase === 'loading';
  useLayoutEffect(() => {
    if (!loading && failure !== undefined && (isRefused(failure) || failure.code === 'NOT_FOUND')) refuse(failure);
  }, [failure, loading, refuse]);
  return (
    <div className="budget-columns">
      <section className="budget-card" aria-labelledby="budget-title">
        {picker}
        {failure === undefined ? null : <FailureBox failure={failure} {...(shown === undefined ? {} : { prefix: 'Showing the last answer.' })} retry={{ name: RETRY_NAMES.limits, run: refused ? reloadMe : reload }} />}
        {shown !== undefined ? (
          <dl className="budget-limit-list">
            {shown.limits.map((limit) => (
              <LimitRow key={limit.key} limit={limit} />
            ))}
          </dl>
        ) : failure === undefined ? (
          <p role="status">Loading</p>
        ) : null}
      </section>
      {shown === undefined || loading ? null : <History sourceId={sourceId} newest={shown.history} refused={refuse} reload={reload} refocus={historyFocus} />}
    </div>
  );
}

interface PickerProps {
  readonly sources: readonly SourceSummary[];
  readonly chosen: SourceSummary;
  readonly choose: (id: string) => void;
  /** Set where the person has just chosen here: the picker is drawn anew with the source's limits and takes the focus back. */
  readonly refocus: RefObject<boolean>;
}

function SourcePicker({ sources, chosen, choose, refocus }: PickerProps) {
  const picker = useRef<HTMLSelectElement>(null);
  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    picker.current?.focus();
  }, [refocus]);
  return (
    <div className="budget-source">
      <h2 id="budget-title">
        <label htmlFor="budget-source">Limits for</label>
      </h2>
      <select
        id="budget-source"
        ref={picker}
        className="select-control"
        value={chosen.id}
        onChange={(event) => {
          refocus.current = true;
          choose(event.target.value);
        }}
      >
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
  const refocus = useRef(false);
  const [left, setLeft] = useState<readonly string[]>([]);
  const gone = useCallback(
    (sourceId: string) => {
      setLeft((before) => (before.includes(sourceId) ? before : [...before, sourceId]));
      // the sidebar and the other pages hold the source too: they are told by reading again who the person is and what they see
      reloadMe();
      reloadSources();
    },
    [reloadMe, reloadSources],
  );
  if (adminRefusal !== undefined) return <FailureBox failure={adminRefusal} retry={{ name: RETRY_NAMES.limits, run: reloadMe }} />;
  if (me.phase === 'loading' || me.phase === 'idle') return <p role="status">Loading</p>;
  if (!allowed || me.phase !== 'ready') return <NotFound hideSource />;
  const listed = overviewSources(shell)?.filter((source) => !left.includes(source.id));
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
      {left.length === 0 ? null : <p role="status">A source is no longer available to you.</p>}
      {me.data.sources.length === 0 || listed?.length === 0 ? <p>No sources granted</p> : null}
      {me.data.sources.length > 0 && listed === undefined ? (
        failure === undefined ? <p role="status">{COPY.loadingSources}</p> : <FailureBox failure={failure} retry={{ name: RETRY_NAMES.sources, run: reloadSources }} />
      ) : null}
      {listed === undefined || chosen === undefined ? null : <Limits key={chosen.id} sourceId={chosen.id} gone={gone} picker={<SourcePicker sources={listed} chosen={chosen} choose={choose} refocus={refocus} />} />}
    </>
  );
}
