import { useCallback, useLayoutEffect } from 'react';
import type { AdminSetting, AdminSettingsResponse, SettingBlocker, SettingChange, SettingKey } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import { boundedRead } from '../api/read-wait.js';
import { useRequest } from '../api/use-request.js';
import { FailureBox } from '../failure-box.js';
import { RETRY_NAMES } from '../failure-copy.js';
import { NotFound } from '../shell/not-found.js';
import { PageHeading } from '../shell/page-heading.js';
import { answeredData, retainedFailure, useAdministrationWhenProvided, useShellData } from '../shell/shell-data.js';
import { formatUtc } from '../sources/health-facts.js';
import './ai-privacy.css';

const FEATURES: Readonly<Record<SettingKey, { readonly name: string; readonly about: string }>> = {
  'features.ask': { name: 'Ask', about: 'Typed questions answered from the source, with citations' },
  'features.summary': { name: 'AI case summary', about: 'A cited, reviewable draft of the current view' },
  'features.assistant': { name: 'Investigation assistant', about: 'Chat that answers from the view or proposes a plan to confirm' },
};

const BLOCKERS: Readonly<Record<SettingBlocker, string>> = {
  deployment: 'Turned off in the deployment settings',
  'no-provider': 'No model provider is configured',
  'not-configured': 'Not fully set up in the deployment settings',
  console: 'Turned off here',
};

const onOrOff = (on: boolean): string => (on ? 'on' : 'off');

function Feature({ item }: { readonly item: AdminSetting }) {
  const { name, about } = FEATURES[item.key];
  const id = item.key.replace('.', '-');
  return (
    <li>
      <div>
        <h3 id={`${id}-name`}>{name}</h3>
        <p id={`${id}-about`}>{about}</p>
        {item.reason === null ? null : (
          <p id={`${id}-reason`} className="ai-privacy-reason">
            {BLOCKERS[item.reason]}
          </p>
        )}
      </div>
      <input type="checkbox" role="switch" checked={item.available} disabled readOnly aria-labelledby={`${id}-name`} aria-describedby={item.reason === null ? `${id}-about` : `${id}-about ${id}-reason`} />
    </li>
  );
}

function Change({ change }: { readonly change: SettingChange }) {
  return (
    <li>
      <span className="badge">v{change.version}</span>
      <div>
        <p>
          {FEATURES[change.key].name}: {onOrOff(change.from)} → {onOrOff(change.to)}
        </p>
        <p className="ai-privacy-reason">
          {change.by ?? 'Unknown'} · <time dateTime={change.at}>{formatUtc(change.at)}</time>
        </p>
      </div>
    </li>
  );
}

function Cards({ settings }: { readonly settings: AdminSettingsResponse }) {
  return (
    <div className="ai-privacy">
      <section className="ai-privacy-card" aria-labelledby="ai-features-title">
        <h2 id="ai-features-title">Features</h2>
        <ul className="ai-privacy-features">
          {settings.items.map((item) => (
            <Feature key={item.key} item={item} />
          ))}
        </ul>
      </section>
      <section className="ai-privacy-card" aria-labelledby="ai-changes-title">
        <h2 id="ai-changes-title">Latest changes</h2>
        {settings.changes.length === 0 ? (
          <p>No changes yet</p>
        ) : (
          <ol className="ai-privacy-changes">
            {settings.changes.map((change) => (
              <Change key={`${change.key} ${change.version}`} change={change} />
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

function Settings() {
  const client = useApiClient();
  const load = useCallback((signal: AbortSignal) => boundedRead((own) => client.getAdminSettings(own), signal), [client]);
  const { state, reload } = useRequest(load);
  const { reloadMe, refuseAdminRead } = useShellData();
  const answer = answeredData(state);
  const failure = retainedFailure(state);
  const refused = failure?.code === 'ACCESS_DENIED' || failure?.code === 'UNAUTHENTICATED';
  useLayoutEffect(() => {
    if (failure !== undefined && refused) refuseAdminRead?.(failure);
  }, [failure, refused, refuseAdminRead]);
  if (refused) return <FailureBox failure={failure} retry={{ name: RETRY_NAMES.settings, run: reloadMe }} />;
  return (
    <>
      {failure === undefined ? null : <FailureBox failure={failure} prefix={answer === undefined ? undefined : 'Could not refresh the settings.'} retry={{ name: RETRY_NAMES.settings, run: reload }} />}
      {answer === undefined ? (
        failure === undefined ? <p role="status">Loading the settings</p> : null
      ) : (
        <>
          {failure !== undefined ? <p>Last known settings</p> : state.phase === 'loading' ? <p role="status">Showing the last answer while refreshing</p> : null}
          <Cards settings={answer} />
        </>
      )}
    </>
  );
}

export function AiPrivacy() {
  const { me, reloadMe, adminRefusal } = useShellData();
  const allowed = useAdministrationWhenProvided();
  if (adminRefusal !== undefined) return <FailureBox failure={adminRefusal} retry={{ name: RETRY_NAMES.settings, run: reloadMe }} />;
  if (me.phase === 'loading' || me.phase === 'idle') return <p role="status">Loading</p>;
  if (!allowed || me.phase !== 'ready') return <NotFound hideSource />;
  return (
    <>
      <PageHeading title="AI and privacy" source={null} focused description="Which AI features are on. The model endpoint and key are set in config and never shown." />
      <Settings key={me.data.principal.id} />
    </>
  );
}
