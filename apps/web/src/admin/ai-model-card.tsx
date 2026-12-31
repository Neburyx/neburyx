import { useCallback, useLayoutEffect, type ReactNode } from 'react';
import type { AdminAiDataResponse, AdminSetting, ThreadRetention, AiDataFeature, AiTracing } from '@neburyx/contracts';
import { boundedRead } from '../api/read-wait.js';
import { useApiClient } from '../api/client-context.js';
import { useRequest } from '../api/use-request.js';
import { FailureBox } from '../failure-box.js';
import { RETRY_NAMES } from '../failure-copy.js';
import { answeredData, retainedFailure, useShellData } from '../shell/shell-data.js';
import { ConnectionTestNotes, ModelHeading, useConnectionTest, type RowOutcome } from './connection-test.js';
import { ExamplesCard } from './ai-examples-card.js';
import { SentCard } from './ai-sent-card.js';
import { BLOCKERS, SETTING_NAMES } from './setting-names.js';

const PROVIDERS = { anthropic: 'Anthropic' } as const;

const stateText = (state: AiDataFeature['state']): string => (state === 'configured' ? 'Configured' : BLOCKERS[state]);

function modelLine({ model, state }: AiDataFeature, off: boolean): string {
  const words = [stateText(state), ...(off ? ['Turned off here'] : [])];
  return model === null ? words.join(' · ') : [model, ...words.map((word) => `${word.charAt(0).toLowerCase()}${word.slice(1)}`)].join(' · ');
}

function tracingText(tracing: AiTracing): string {
  switch (tracing.state) {
    case 'off':
      return 'Off';
    case 'incomplete':
      return 'Incomplete: nothing is exported';
    case 'on':
      return `On: questions, the case data the assistant reads and its replies also go to ${tracing.host ?? 'the service LANGSMITH_ENDPOINT names'}, outside this product’s audit`;
  }
}

function Model({ policy, turnedOff, outcomes }: { readonly policy: AdminAiDataResponse['policy']; readonly turnedOff: ReadonlySet<AiDataFeature['feature']>; readonly outcomes: ReadonlyMap<AiDataFeature['feature'], RowOutcome> }) {
  if (policy === null) return <p>No AI feature is part of this deployment.</p>;
  const { provider, features, tracing } = policy;
  return (
    <dl className="ai-privacy-facts">
      {provider === null ? null : (
        <div>
          <dt>Provider</dt>
          <dd>
            {PROVIDERS[provider.name]} · {provider.host}
          </dd>
        </div>
      )}
      {features.map((item) => (
        <div key={item.feature}>
          <dt>{SETTING_NAMES[`features.${item.feature}`]}</dt>
          <dd>
            {outcomes.has(item.feature) ? (
              <>
                <span>{modelLine(item, turnedOff.has(item.feature))}</span>
                <span className={outcomes.get(item.feature)?.failed === true ? 'ai-privacy-test-failed' : undefined}>{outcomes.get(item.feature)?.words}</span>
              </>
            ) : (
              modelLine(item, turnedOff.has(item.feature))
            )}
          </dd>
        </div>
      ))}
      <div>
        <dt>Set in</dt>
        <dd>deployment settings · read-only here</dd>
      </div>
      {features.some((item) => item.state === 'configured') ? (
        <div>
          <dt>Sends</dt>
          <dd>See “Data sent to the model” below</dd>
        </div>
      ) : null}
      {tracing === null ? null : (
        <div>
          <dt>Tracing of tool steps</dt>
          <dd>
            <span>{tracingText(tracing)}</span>
            {tracing.state === 'on' ? <span className="ai-privacy-state">Router, view and overview answers are not traced.</span> : null}
          </dd>
        </div>
      )}
    </dl>
  );
}

export function ModelCard({ settings, threadRetention, features, retention, changes }: { readonly settings: readonly AdminSetting[]; readonly threadRetention: ThreadRetention | null; readonly features: ReactNode; readonly retention: ReactNode; readonly changes: ReactNode }) {
  const client = useApiClient();
  // what the card says of kept chats follows the rule, so it is read again when the rule changes
  const load = useCallback((signal: AbortSignal) => boundedRead((own) => client.getAdminAiData(own), signal), [client, threadRetention]);
  const { state, reload } = useRequest(load);
  const { refuseAdminRead } = useShellData();
  const answer = answeredData(state);
  const failure = retainedFailure(state);
  const test = useConnectionTest(answer?.policy ?? null, reload);
  const lost = [failure, test.failure].find((found) => found?.code === 'ACCESS_DENIED' || found?.code === 'UNAUTHENTICATED');
  const refused = lost !== undefined;
  useLayoutEffect(() => {
    if (lost !== undefined) refuseAdminRead?.(lost);
  }, [lost, refuseAdminRead]);
  if (refused)
    return (
      <>
        <div className="ai-privacy-main">
          {features}
          {retention}
        </div>
        <div className="ai-privacy-side">{changes}</div>
      </>
    );
  const policy = answer?.policy ?? null;
  const turnedOff = new Set(
    (policy?.features ?? []).filter((item) => item.state === 'configured' && settings.some((setting) => setting.key === `features.${item.feature}` && setting.reason === 'console')).map((item) => item.feature),
  );
  const drafting = !turnedOff.has('summary') && (policy?.features ?? []).some((item) => item.feature === 'summary' && item.state === 'configured');
  return (
    <>
      <div className="ai-privacy-main">
        {features}
        <section className="ai-privacy-card ai-privacy-model" aria-labelledby="ai-model-title">
          <ModelHeading test={test} />
          <ConnectionTestNotes test={test} />
          {failure === undefined ? null : <FailureBox failure={failure} prefix={answer === undefined ? 'Could not read the model settings. ' : 'Could not refresh the model settings. '} retry={{ name: RETRY_NAMES.aiData, run: reload }} />}
          {answer === undefined ? (
            failure === undefined ? <p role="status">Loading the model settings</p> : null
          ) : (
            <>
              {failure !== undefined ? <p>Last known model settings</p> : null}
              <Model policy={answer.policy} turnedOff={turnedOff} outcomes={test.rows} />
            </>
          )}
        </section>
        {policy === null ? null : <SentCard policy={policy} turnedOff={turnedOff} />}
        {retention}
      </div>
      <div className="ai-privacy-side">
        {policy === null ? null : <ExamplesCard examples={policy.examples.filter((example) => example.needs !== 'summary' || drafting)} />}
        {changes}
      </div>
    </>
  );
}
