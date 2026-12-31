import { useCallback, useEffect, useRef, useState } from 'react';
import type { AdminAiConnectionTestResponse, AdminAiDataResponse, AiConnectionOutcome, AiDataFeature } from '@neburyx/contracts';
import type { ApiFailure } from '../api/client.js';
import { useApiClient } from '../api/client-context.js';
import { boundedRead, CONNECTION_TEST_WAIT_MS } from '../api/read-wait.js';
import { utcClock } from '../home/relative-time.js';

const OUTCOMES: Readonly<Record<AiConnectionOutcome, string>> = {
  ok: 'Answered',
  'timed-out': 'No answer in time',
  unreachable: 'Could not be reached',
  rejected: 'The key was refused or could not be read',
  'model-not-found': 'The provider does not know this model',
  'rate-limited': 'The provider is limiting requests',
  'provider-error': 'The provider answered with an error',
  'unusable-reply': 'The reply could not be used',
  refused: 'The model refused the test text',
  cancelled: 'Cancelled before it answered',
  'name-not-recordable': 'Not tested: the audit log cannot record this model name. Change it in the deployment settings.',
};

const NOTE = 'The test sends a short fixed text to each configured model. Your provider may charge for it.';

export interface RowOutcome {
  readonly words: string;
  readonly failed: boolean;
}

type Answered = { readonly kind: 'answered'; readonly of: string; readonly result: AdminAiConnectionTestResponse };

type Held =
  | { readonly kind: 'idle' }
  | { readonly kind: 'running'; readonly of: string; readonly earlier: Answered | undefined }
  | Answered
  | { readonly kind: 'failed'; readonly of: string; readonly failure: ApiFailure; readonly notice: string; readonly earlier: Answered | undefined };

const IDLE: Held = { kind: 'idle' };

const tooSoon = (failure: ApiFailure): boolean => failure.code === 'CONFLICT' && 'details' in failure && failure.details?.reason === 'connection-test-too-soon';

/** A time and not a count of seconds, so that it stays true while it is on screen. */
function noticeOf(failure: ApiFailure): string {
  if (failure.code === 'CONFLICT' && 'details' in failure) {
    if (failure.details?.reason === 'connection-test-running') return 'A model connection test is already running. Try again when it has finished.';
    if (failure.details?.reason === 'connection-test-too-soon') {
      // rounded up to a whole second, so that a press at the time named is not refused again
      const from = new Date(Math.ceil((Date.now() + (failure.details.retryAfterMs ?? 0)) / 1_000) * 1_000).toISOString().slice(11, 19);
      return `A model connection test has just run. You can test again from ${from} UTC.`;
    }
  }
  if (failure.code === 'AUDIT_UNAVAILABLE') return 'The audit log could not record the test, so no outcome is shown. The models may have been called. Try again.';
  if (failure.code === 'NETWORK_UNAVAILABLE') return 'No answer came. The audit log has what happened.';
  return 'The test did not finish. The audit log has what happened.';
}

/**
 * The test of the configured models, as one card holds it: what it says is about the models and states read when it was pressed, and goes when they change. An answer asks for `reread`, so an outcome is never left
 * beside settings that are no longer the deployment's.
 */
export function useConnectionTest(policy: AdminAiDataResponse['policy'], reread: () => void) {
  const client = useApiClient();
  const [held, setHeld] = useState<Held>(IDLE);
  const running = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => running.current?.abort(), []);
  const of = JSON.stringify((policy?.features ?? []).map(({ feature, state, model }) => [feature, state, model]));
  if ((held.kind === 'answered' || held.kind === 'failed') && held.of !== of) setHeld(IDLE);

  const run = useCallback(() => {
    if (running.current !== undefined) return;
    const own = new AbortController();
    running.current = own;
    const earlier = held.kind === 'answered' ? held : held.kind === 'failed' ? held.earlier : undefined;
    setHeld({ kind: 'running', of, earlier });
    void boundedRead((signal) => client.testAiConnection(signal), own.signal, CONNECTION_TEST_WAIT_MS).then((answer) => {
      if (own.signal.aborted) return;
      running.current = undefined;
      // a refusal to repeat leaves the earlier outcome standing; the settings are read again, as someone else's test ran and may have followed a change
      setHeld(answer.ok ? { kind: 'answered', of, result: answer.value } : { kind: 'failed', of, failure: answer.failure, notice: noticeOf(answer.failure), earlier: tooSoon(answer.failure) ? earlier : undefined });
      if (answer.ok || tooSoon(answer.failure)) reread();
    });
  }, [client, held, of, reread]);

  const shown = held.kind === 'answered' ? held : held.kind === 'failed' ? held.earlier : undefined;
  const result = shown !== undefined && shown.result.outcomes.length > 0 ? shown.result : undefined;
  const connected = result?.outcomes.every(({ outcome }) => outcome === 'ok') === true;
  const rows = new Map<AiDataFeature['feature'], RowOutcome>(connected ? [] : (result?.outcomes ?? []).flatMap(({ features, outcome }) => features.map((feature) => [feature, { words: OUTCOMES[outcome], failed: outcome !== 'ok' }] as const)));
  const at = result?.testedAt == null ? '' : `${utcClock(result.testedAt)} UTC`;
  return {
    offered: (policy?.features ?? []).some((item) => item.state === 'configured'),
    failure: held.kind === 'failed' ? held.failure : undefined,
    busy: held.kind === 'running',
    again: held.kind === 'failed' || (result !== undefined && !connected),
    connected,
    rows,
    message:
      held.kind === 'running'
        ? 'Testing the model connection…'
        : result === undefined
          ? ''
          : connected
            ? `The models answered at ${at}. This does not check that every feature works.`
            : result.testedAt === null
              ? 'No model was tested. Each feature shows why.'
              : `Tested at ${at}: not every model answered. Each feature shows how its model ended.`,
    notice: held.kind === 'failed' ? held.notice : '',
    run,
  };
}

type ConnectionTest = ReturnType<typeof useConnectionTest>;

export function ModelHeading({ test }: { readonly test: ConnectionTest }) {
  return (
    <div className="ai-privacy-model-head">
      <h2 id="ai-model-title">Model</h2>
      {test.connected ? <span className="ai-privacy-connected">Connected</span> : null}
      {test.offered ? (
        // aria-disabled, not disabled: the focus stays on the button while the test runs
        <button type="button" className="secondary" aria-describedby="ai-test-note" aria-disabled={test.busy ? true : undefined} onClick={test.run}>
          {test.busy ? 'Testing…' : test.again ? 'Test model connection again' : 'Test model connection'}
        </button>
      ) : null}
    </div>
  );
}

export function ConnectionTestNotes({ test }: { readonly test: ConnectionTest }) {
  if (!test.offered) return null;
  return (
    <div className="ai-privacy-test">
      <p id="ai-test-note">{NOTE}</p>
      <p role="status" className="ai-privacy-test-result">
        {test.message}
        {test.notice === '' ? null : <span className="ai-privacy-test-wait">{test.notice}</span>}
      </p>
    </div>
  );
}
