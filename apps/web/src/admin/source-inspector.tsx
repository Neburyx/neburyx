import { Link } from 'react-router';
import type { AdminSource } from '@neburyx/contracts';
import { FailureNotice } from '../failure-notice.js';
import { useStartTest, useTestRun } from '../sources/test-runs-context.js';
import type { TestRun } from '../sources/test-runs.js';
import { ADMIN_BUDGETS_PATH, SOURCES_PATH } from '../shell/navigation.js';
import { formatUtc } from '../sources/health-facts.js';
import { COPY } from '../sources/copy.js';
import { EffectiveLimits } from './limits.js';
import { StatePill } from '../sources/state-pill.js';

type Check = NonNullable<AdminSource['lastCheck']>;
const OUTCOMES = { pass: 'Passed', warn: 'Warning', fail: 'Failed' } as const;
const METHODS = {
  'privileges-inspected': 'Privileges inspected',
  'write-probe': 'Write refused in a rolled-back test',
  writable: 'Login can write',
  unknown: 'Read-only status unknown',
} as const;
const TLS = { required: 'TLS', 'self-signed': 'TLS · self-signed', off: 'TLS off' };

// A POST may finish before the console read. Only the stored projection knows whether the
// mapping, connection and permitted view still match this report.
export function currentTest(item: AdminSource, run: TestRun): Check | null {
  const check = item.lastCheck;
  if (run.running || check === null) return null;
  if (run.failure !== undefined && (run.previousAt === undefined ||
    (run.previousAt !== null && Date.parse(check.at) <= Date.parse(run.previousAt)))) return null;
  if (run.finishedAt !== undefined && Date.parse(check.at) < Date.parse(run.finishedAt)) return null;
  return check;
}

function Connection({ item }: { readonly item: AdminSource }) {
  const address = item.connection;
  if (address === null) return <>Unavailable</>;
  const version = item.lastCheck?.version ?? '';
  return <>Neo4j{version === '' ? '' : ' ' + version} · {address.host}:{address.port} · {TLS[address.tls]}</>;
}

export function TestTime({ check }: { readonly check: Check | null }) {
  return check === null ? <>No current test</> : <time dateTime={check.at}>{formatUtc(check.at)}</time>;
}

function Verdict({ check }: { readonly check: Check | null }) {
  if (check === null) return <>Read-only status unknown</>;
  const confirmed = check.verification === 'privileges-inspected' || check.verification === 'write-probe';
  return (
    <>
      {confirmed ? <span className="badge admin-verified">Read-only verified</span> : null}
      {METHODS[check.verification]} · <TestTime check={check} />
    </>
  );
}

export function SourceInspector({ item }: { readonly item: AdminSource }) {
  const { mappingSummary } = item;
  const run = useTestRun(item.id);
  const start = useStartTest();
  const lastCheck = currentTest(item, run);
  return (
    <section className="source-inspector" id="admin-source-details" aria-labelledby="selected-source-heading">
      <header>
        <h2 id="selected-source-heading">{item.alias}</h2>
        {run.running ? null : <StatePill state={item.state} />}
        {item.synthetic ? <span className="badge">Synthetic data</span> : null}
        <Link to={SOURCES_PATH} state={{ sourceId: item.id }}>Open in Sources</Link>
        {mappingSummary === null ? null : (
          <button className="primary" type="button" aria-disabled={run.running || run.waiting === true} aria-busy={run.running} onClick={() => start(item.id, item.lastCheck?.at ?? null)}>
            {run.running ? 'Testing…' : run.waiting === true ? 'Wait to retry' : 'Test connection'}
          </button>
        )}
      </header>
      <p role="status" className="test-status">
        {run.running ? 'Testing connection' : lastCheck !== null && run.finishedAt === lastCheck.at ? OUTCOMES[lastCheck.outcome] + ' · ' + formatUtc(lastCheck.at) : null}
      </p>
      {run.failure === undefined ? null : (
        <FailureNotice failure={run.failure} prefix={lastCheck !== null ? 'A newer stored result is shown. It could belong to another test. ' : run.failure.code === 'NETWORK_UNAVAILABLE'
          ? 'No result arrived. The test may still finish. Refresh sources to see the stored result. '
          : 'The test did not return a result. '} />
      )}
      <dl>
        <dt>Connection</dt>
        <dd><Connection item={{ ...item, lastCheck }} /></dd>
        <dt>Credentials</dt>
        <dd>{item.secretReference === null ? 'Unavailable' : <>Secret reference: env <code>{item.secretReference}</code> (value never shown)</>}</dd>
        <dt>Last test</dt>
        <dd>{run.running ? 'Testing…' : lastCheck === null ? 'No current test' : OUTCOMES[lastCheck.outcome]}</dd>
        <dt>Read-only check</dt>
        <dd><Verdict check={lastCheck} /></dd>
        <dt>Mapping summary</dt>
        <dd>{mappingSummary === null ? 'Unavailable' : [COPY.entityTypes(mappingSummary.entityTypes), COPY.relationshipTypes(mappingSummary.relationshipTypes), COPY.derivedRules(mappingSummary.derivedRules)].join(' · ')}</dd>
        <dt>Limits</dt>
        <dd><EffectiveLimits limits={item.limits} /><Link to={ADMIN_BUDGETS_PATH} state={{ sourceId: item.id }}>Query budgets →</Link></dd>
      </dl>
    </section>
  );
}
