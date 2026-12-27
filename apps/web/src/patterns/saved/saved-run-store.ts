import type { PatternRunHeavy, PatternRunOk, PatternUnavailable, TemplateRunHeavy, TemplateRunOk } from '@neburyx/contracts';
import type { ApiClient, ApiFailure } from '../../api/client.js';
import { madeOf, type Held } from '../../access/gate.js';
import { runSavedHeld } from '../../access/runs-held.js';
import type { ClientState } from '../../state/client-state.js';
import { UNEXPECTED } from '../../api/use-request.js';
import { createStore, type ReadableStore } from '../../state/store.js';
import { madeUnderOther, type Made } from '../../access/held-made.js';

export { savedRunRequest } from '../../access/runs-held.js';

/** What one press of Run on a saved pattern sends: the pattern, the entity it starts from when it holds none, and whether it continues a run that stopped as heavy. */
/** Whether the saved pattern is a built-in run, whose answer is a template answer: the kind the person pressed Run on says which to expect. */
type SavedKind = 'definition' | 'preset-run';

export interface SavedAsk {
  readonly id: string;
  readonly kind: SavedKind;
  readonly anchor?: { readonly entityType: string; readonly stableId: string };
  readonly continue?: { readonly limit: number };
}

/** The answer of a saved run, as the kind of the pattern says: the answer of a built pattern or of a built-in run. */
type SavedResult = { readonly kind: 'pattern'; readonly held: Held<PatternRunOk> } | { readonly kind: 'template'; readonly held: Held<TemplateRunOk> };
type SavedHeavy = Held<SavedStop>;
export type SavedStop = PatternRunHeavy | TemplateRunHeavy;

export interface SavedRunView {
  readonly running: boolean;
  readonly result: { readonly ask: SavedAsk; readonly answer: SavedResult; readonly elapsedMs: number } | undefined;
  readonly heavy: SavedHeavy | undefined;
  /** The pattern could not run against the current mapping: no source was read. */
  readonly unavailable: { readonly id: string; readonly answer: PatternUnavailable } | undefined;
  readonly failure: ApiFailure | undefined;
  readonly cancelled: boolean;
  /** The ask the heavy stop, the failure and the cancelled line belong to. */
  readonly ask: SavedAsk | undefined;
  /** The access the newest run was asked for under. */
  readonly made: Made | undefined;
}

export interface SavedRunStore extends ReadableStore<SavedRunView> {
  readonly run: (ask: SavedAsk) => void;
  readonly cancel: () => void;
  /** Takes down what a run left: the heavy stop, the failure, the cancelled line and a result. */
  readonly clear: () => void;
  readonly dispose: () => void;
}

const newKey = (): string => globalThis.crypto.randomUUID();
const IDLE: SavedRunView = { running: false, result: undefined, heavy: undefined, unavailable: undefined, failure: undefined, cancelled: false, ask: undefined, made: undefined };

/**
 * One saved run at a time: a newer run, a cancel and leaving abort the older one, and an answer to an aborted run is never shown. The source and the mask are the investigation's. It lives outside React, as the other run stores do.
 */
export function createSavedRunStore(client: ApiClient, sourceId: string | null, mask: boolean, asked?: () => Made, state?: ClientState): SavedRunStore {
  const store = createStore<SavedRunView>(IDLE);
  let newest: AbortController | undefined;
  const patch = (change: Partial<SavedRunView>): void => store.setState({ ...store.getState(), ...change });

  const run = (ask: SavedAsk): void => {
    newest?.abort();
    const controller = new AbortController();
    newest = controller;
    const made = asked?.();
    // a result of other access than this run is asked under goes now, as the run may give none
    const before = store.getState().result;
    const gone = before !== undefined && madeUnderOther(made, madeOf(before.answer.held as Held<unknown>)) ? { result: undefined } : {};
    patch({ ...gone, running: true, heavy: undefined, unavailable: undefined, failure: undefined, cancelled: false, ask, made });
    const send = async (): Promise<void> => {
      const started = performance.now();
      let result: Awaited<ReturnType<typeof runSavedHeld>>;
      try {
        const body = { ...(ask.anchor === undefined ? {} : { anchor: ask.anchor }), ...(mask ? { mask: true } : {}), ...(ask.continue === undefined ? {} : { continue: true, limit: ask.continue.limit }) };
        result = await runSavedHeld({ state, client, sourceId, mask }, ask.kind === 'preset-run', ask.id, body, newKey(), controller.signal);
      } catch {
        result = UNEXPECTED;
      }
      if (newest !== controller) return;
      newest = undefined;
      if (!result.ok) {
        patch(result.failure.code === 'ABORTED' ? { running: false } : { running: false, failure: result.failure });
        return;
      }
      const answered = result.value;
      if ('status' in answered) return patch({ running: false, unavailable: { id: ask.id, answer: answered.answer } });
      const { answer } = answered;
      if (answer.status === 'unavailable') return patch({ running: false, unavailable: { id: ask.id, answer: answer.answer } });
      if (answer.status === 'heavy') return patch({ running: false, heavy: answer.held as SavedHeavy });
      const held = answered.kind === 'template' ? { kind: answered.kind, held: answer.held as Held<TemplateRunOk> } : { kind: answered.kind, held: answer.held as Held<PatternRunOk> };
      patch({ running: false, result: { ask, answer: held, elapsedMs: performance.now() - started } });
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
