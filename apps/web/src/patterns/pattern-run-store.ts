import type { TemplateRunHeavy, TemplateRunOk } from '@neburyx/contracts';
import type { ApiClient, ApiFailure } from '../api/client.js';
import { madeOf, type Held } from '../access/gate.js';
import { runTemplateHeld } from '../access/runs-held.js';
import type { ClientState } from '../state/client-state.js';
import { UNEXPECTED } from '../api/use-request.js';
import { createStore, type ReadableStore } from '../state/store.js';
import { madeUnderOther, type Made } from '../access/held-made.js';

/** What one press of Run sends: the pattern, its parameters, and whether it continues a run that stopped as heavy. */
export interface RunAsk {
  readonly id: string;
  readonly params: Record<string, unknown>;
  readonly continue?: true;
}

export interface PatternRunView {
  readonly running: boolean;
  /** The last result that arrived; it stays while a newer run is on its way, after a failure and after a cancel. */
  readonly result: { readonly held: Held<TemplateRunOk>; readonly presetId: string | undefined } | undefined;
  /** How long the run that gave `result` took, measured here from the request to the answer. */
  readonly elapsedMs: number | undefined;
  /** The stop of a heavy run, until the person refines, continues or changes the form. */
  readonly heavy: Held<TemplateRunHeavy> | undefined;
  readonly failure: ApiFailure | undefined;
  readonly cancelled: boolean;
  /** The ask the heavy stop, the failure and the cancelled line belong to, for Continue, Retry and Run again. */
  readonly ask: RunAsk | undefined;
  /** The access the newest run was asked for under. */
  readonly made: Made | undefined;
}

export interface PatternRunStore extends ReadableStore<PatternRunView> {
  readonly run: (ask: RunAsk) => void;
  readonly cancel: () => void;
  /** Takes down the heavy stop, the failure and the cancelled line (the form changed). */
  readonly clear: () => void;
  /** Aborts a run on its way and forgets the result. */
  readonly drop: () => void;
  /** Aborts a run on its way, as leaving the panel does. */
  readonly dispose: () => void;
}

const newKey = (): string => globalThis.crypto.randomUUID();

const IDLE: PatternRunView = { running: false, result: undefined, elapsedMs: undefined, heavy: undefined, failure: undefined, cancelled: false, ask: undefined, made: undefined };

/**
 * One run at a time: a newer run, a cancel and leaving abort the older one, and an answer to an aborted run is never shown. It lives outside React, so a test of the cancellation suite drives the same store the panel uses.
 * Nothing here touches the graph; the result is a table beside it.
 */
export function createPatternRunStore(client: ApiClient, sourceId: string, mask: boolean, asked?: () => Made, state?: ClientState): PatternRunStore {
  const store = createStore<PatternRunView>(IDLE);
  let newest: AbortController | undefined;
  const patch = (change: Partial<PatternRunView>): void => store.setState({ ...store.getState(), ...change });

  const run = (ask: RunAsk): void => {
    newest?.abort();
    const controller = new AbortController();
    newest = controller;
    const made = asked?.();
    // a result of other access than this run is asked under goes now, as the run may give none
    const before = store.getState().result;
    const gone = before !== undefined && madeUnderOther(made, madeOf(before.held)) ? { result: undefined, elapsedMs: undefined } : {};
    patch({ ...gone, running: true, heavy: undefined, failure: undefined, cancelled: false, ask, made });
    const send = async (): Promise<void> => {
      const started = performance.now();
      let result: Awaited<ReturnType<typeof runTemplateHeld>>;
      try {
        result = await runTemplateHeld({ state, client, sourceId, mask }, ask.id, { sourceId, params: ask.params, ...(mask ? { mask: true } : {}), ...(ask.continue === true ? { continue: true } : {}) }, newKey(), controller.signal);
      } catch {
        result = UNEXPECTED;
      }
      if (newest !== controller) return;
      newest = undefined;
      if (!result.ok) {
        patch(result.failure.code === 'ABORTED' ? { running: false } : { running: false, failure: result.failure });
        return;
      }
      const answer = result.value;
      patch(answer.status === 'heavy' ? { running: false, heavy: answer.held } : { running: false, result: { held: answer.held, presetId: answer.presetId }, elapsedMs: performance.now() - started });
    };
    void send();
  };

  return {
    ...store,
    run,
    cancel: () => {
      if (newest === undefined) return;
      newest.abort();
      newest = undefined;
      patch({ running: false, cancelled: true });
    },
    clear: () => {
      const { heavy, failure, cancelled } = store.getState();
      if (heavy !== undefined || failure !== undefined || cancelled) patch({ heavy: undefined, failure: undefined, cancelled: false });
    },
    drop: () => {
      newest?.abort();
      newest = undefined;
      store.setState(IDLE);
    },
    dispose: () => {
      newest?.abort();
      newest = undefined;
    },
  };
}
