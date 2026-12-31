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
};

const NOTE = 'The test sends a short fixed text to each configured model. Your provider may charge for it.';

type Held =
  | { readonly kind: 'idle' }
  | { readonly kind: 'running'; readonly of: string }
  | { readonly kind: 'answered'; readonly of: string; readonly result: AdminAiConnectionTestResponse }
  | { readonly kind: 'failed'; readonly of: string; readonly failure: ApiFailure };

const IDLE: Held = { kind: 'idle' };

function noticeOf(failure: ApiFailure): string {
  if (failure.code === 'CONFLICT' && 'details' in failure) {
    if (failure.details?.reason === 'connection-test-running') return 'A model connection test is already running. Try again when it has finished.';
    if (failure.details?.reason === 'connection-test-too-soon') {
      const seconds = Math.ceil((failure.details.retryAfterMs ?? 0) / 1_000);
      return `A model connection test has just run. Try again in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}.`;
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
    setHeld({ kind: 'running', of });
    void boundedRead((signal) => client.testAiConnection(signal), own.signal, CONNECTION_TEST_WAIT_MS).then((answer) => {
      if (own.signal.aborted) return;
      running.current = undefined;
      setHeld(answer.ok ? { kind: 'answered', of, result: answer.value } : { kind: 'failed', of, failure: answer.failure });
      if (answer.ok) reread();
    });
  }, [client, of, reread]);

  const result = held.kind === 'answered' && held.result.outcomes.length > 0 ? held.result : undefined;
  const connected = result?.outcomes.every(({ outcome }) => outcome === 'ok') === true;
  const rows = new Map<AiDataFeature['feature'], string>(connected ? [] : (result?.outcomes ?? []).flatMap(({ features, outcome }) => features.map((feature) => [feature, OUTCOMES[outcome]] as const)));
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
        : held.kind === 'failed'
          ? noticeOf(held.failure)
          : result === undefined
            ? ''
            : connected
              ? `The models answered at ${at}. This does not check that every feature works.`
              : `Tested at ${at}: not every model answered. Each feature shows how its model ended.`,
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
      </p>
    </div>
  );
}
