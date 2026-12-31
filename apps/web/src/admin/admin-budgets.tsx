import { useCallback, useLayoutEffect, useState } from 'react';
import { useLocation } from 'react-router';
import type { AdminLimit, AdminLimitKey, SourceSummary } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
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

const LIMITS: Record<AdminLimitKey, { readonly label: string; readonly format: (value: number) => string; readonly note?: string }> = {
  maxPage: { label: 'Neighbors per expansion page', format: count },
  maxHops: { label: 'Max hops for paths', format: count },
  timeoutMs: { label: 'Request timeout', format: seconds },
  pathResultsCap: { label: 'Path results cap', format: count },
  userConcurrency: { label: 'Concurrent reads per user', format: count, note: 'per source, per user' },
  sourceConcurrency: { label: 'Concurrent reads per source', format: count, note: 'all users together' },
  queueWaitMs: { label: 'Wait for a read slot', format: seconds, note: 'then "source busy, retry"' },
  heavyOpThreshold: { label: 'Heavy-operation warning threshold', format: count, note: 'matches before a read asks to be confirmed' },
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

function Limits({ sourceId }: { readonly sourceId: string }) {
  const client = useApiClient();
  const load = useCallback((signal: AbortSignal) => boundedRead((own) => client.getAdminLimits(sourceId, own), signal), [client, sourceId]);
  const { state, reload } = useRequest(load);
  const { reloadMe, refuseAdminRead } = useShellData();
  const answer = answeredData(state);
  const failure = retainedFailure(state);
  const refused = failure?.code === 'ACCESS_DENIED' || failure?.code === 'UNAUTHENTICATED';
  useLayoutEffect(() => {
    if (failure !== undefined && refused) refuseAdminRead?.(failure);
  }, [failure, refused, refuseAdminRead]);
  if (failure !== undefined) return <FailureBox failure={failure} retry={{ name: RETRY_NAMES.limits, run: refused ? reloadMe : reload }} />;
  if (answer === undefined) return <p role="status">Loading</p>;
  return (
    <dl className="budget-limit-list">
      {answer.limits.map((limit) => (
        <LimitRow key={limit.key} limit={limit} />
      ))}
    </dl>
  );
}

function Budgets({ sources, chosen, choose }: { readonly sources: readonly SourceSummary[]; readonly chosen: SourceSummary; readonly choose: (id: string) => void }) {
  return (
    <section className="budget-card" aria-labelledby="budget-title">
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
      <Limits key={chosen.id} sourceId={chosen.id} />
    </section>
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
      {listed === undefined || chosen === undefined ? null : <Budgets sources={listed} chosen={chosen} choose={choose} />}
    </>
  );
}
