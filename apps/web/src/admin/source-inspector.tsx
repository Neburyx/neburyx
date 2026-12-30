import type { AdminSource } from '@neburyx/contracts';
import { Link } from 'react-router';
import { SOURCES_PATH } from '../shell/navigation.js';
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
  const { mappingSummary, lastCheck } = item;
  return (
    <section className="source-inspector" id="admin-source-details" aria-labelledby="selected-source-heading">
      <header>
        <h2 id="selected-source-heading">{item.alias}</h2>
        <StatePill state={item.state} />
        {item.synthetic ? <span className="badge">Synthetic data</span> : null}
        <Link to={SOURCES_PATH} state={{ sourceId: item.id }}>Open in Sources</Link>
      </header>
      <dl>
        <dt>Connection</dt>
        <dd><Connection item={item} /></dd>
        <dt>Credentials</dt>
        <dd>{item.secretReference === null ? 'Unavailable' : <>Secret reference: env <code>{item.secretReference}</code> (value never shown)</>}</dd>
        <dt>Last test</dt>
        <dd>{lastCheck === null ? 'No current test' : OUTCOMES[lastCheck.outcome]}</dd>
        <dt>Read-only check</dt>
        <dd><Verdict check={lastCheck} /></dd>
        <dt>Mapping summary</dt>
        <dd>{mappingSummary === null ? 'Unavailable' : [COPY.entityTypes(mappingSummary.entityTypes), COPY.relationshipTypes(mappingSummary.relationshipTypes), COPY.derivedRules(mappingSummary.derivedRules)].join(' · ')}</dd>
        <dt>Limits</dt>
        <dd><EffectiveLimits limits={item.limits} /></dd>
      </dl>
    </section>
  );
}
