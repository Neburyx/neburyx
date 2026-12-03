import './tracing-guard-load.js';
import { BudgetReached, percentileOf, recordingModel, replayModel, type ReplayAnswer, type Usage } from '@neburyx-kit/llm-runtime';
import { libraryModelOf, productProviderOf, type ModelProvider } from './reply-contract.js';

/** Recording and replay of the model runtime over the provider the product's callers hold: the names, the counts and the clock are the ones the evaluation tools have always used, and the budget error is the runtime's. */
export { BudgetReached, percentileOf, type ReplayAnswer, type Usage };

export interface Recording {
  readonly provider: ModelProvider;
  readonly answers: () => ReadonlyMap<string, ReplayAnswer>;
  readonly usage: () => Usage;
}

/**
 * Wraps a provider for a recording run: every call is counted before it is made and never passes the budget, and the answer to each question is kept in the form a replay reads.
 * The request is never kept beyond the question that is its key. `now` gives milliseconds, `Date.now` unless a run supplies its own clock.
 */
export function recordingProvider(inner: ModelProvider, budget: number, now: () => number = Date.now): Recording {
  const recording = recordingModel(libraryModelOf(inner), budget, now);
  return { provider: productProviderOf(recording.model), answers: recording.answers, usage: recording.usage };
}

/** A provider that answers a question with what was recorded for it, and holds no key and makes no network call; a question with no entry is answered as a failed call. */
export function replayProvider(answers: ReadonlyMap<string, ReplayAnswer>): ModelProvider {
  return productProviderOf(replayModel(answers));
}
