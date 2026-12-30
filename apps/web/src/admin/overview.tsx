import { Link } from 'react-router';
import type { SourceSummary } from '@neburyx/contracts';
import { FailureBox } from '../failure-box.js';
import { RETRY_NAMES } from '../failure-copy.js';
import { reasonBesideState } from '../shell/current-source.js';
import { ADMIN_SOURCES_PATH } from '../shell/navigation.js';
import { NotFound } from '../shell/not-found.js';
import { PageHeading } from '../shell/page-heading.js';
import { overviewSources, retainedFailure, useAdministrationWhenProvided, useShellData } from '../shell/shell-data.js';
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
      <section className="overview-sources" aria-labelledby="overview-sources-title">
        <h2 id="overview-sources-title">Sources</h2>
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
      </section>
      {none || items === undefined || items.length === 0 ? null : <Attention attention={attention} />}
    </>
  );
}
