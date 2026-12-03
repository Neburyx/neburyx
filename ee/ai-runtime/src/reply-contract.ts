import './tracing-guard-load.js';
import {
  FAILURE_CODES,
  promptRecordOf,
  type FailureCode,
  type ModelAnswer as LibraryAnswer,
  type ModelRequest,
  type PromptRecord,
  type TextModel,
  type TokenUsage as LibraryUsage,
} from '@neburyx-kit/llm-runtime';

/** The request, the prompt record and the failure codes are the model runtime's, one definition; the usage and the answer below say `kind`, where the runtime says `state`, as every caller of the product reads them. */
export { FAILURE_CODES, promptRecordOf, type FailureCode, type ModelRequest, type PromptRecord };

/** `inputTokens` is what the provider counts after the last cache breakpoint; a cache count the provider did not state is absent, never zero. */
export type TokenUsage =
  | { readonly kind: 'known'; readonly inputTokens: number; readonly outputTokens: number; readonly cacheReadTokens?: number; readonly cacheWriteTokens?: number }
  | { readonly kind: 'unknown' };

/**
 * `received` is the text a reply held when the provider turned it into a refusal or a failure, for the record of the calls; it is never part of a response, a log line or an event, and a caller that does not
 * keep such a record ignores it.
 */
export type ModelAnswer =
  | { readonly status: 'ok'; readonly text: string; readonly usage: TokenUsage; readonly model: string; readonly prompt: PromptRecord }
  | { readonly status: 'refused'; readonly usage: TokenUsage; readonly prompt: PromptRecord; readonly received?: string }
  | { readonly status: 'failed'; readonly code: FailureCode; readonly usage?: TokenUsage; readonly prompt: PromptRecord; readonly received?: string };

export interface ModelProvider {
  readonly complete: (request: ModelRequest, signal: AbortSignal) => Promise<ModelAnswer>;
}

/** The usage of the model runtime in the product's shape: `kind` where the library says `state`. */
export function productUsageOf(usage: LibraryUsage): TokenUsage {
  if (usage.state === 'unknown') return { kind: 'unknown' };
  return {
    kind: 'known',
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    ...(usage.cacheReadTokens === undefined ? {} : { cacheReadTokens: usage.cacheReadTokens }),
    ...(usage.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: usage.cacheWriteTokens }),
  };
}

/** The usage of the product in the shape of the model runtime: `state` where the product says `kind`. */
export function libraryUsageOf(usage: TokenUsage): LibraryUsage {
  if (usage.kind === 'unknown') return { state: 'unknown' };
  return {
    state: 'known',
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    ...(usage.cacheReadTokens === undefined ? {} : { cacheReadTokens: usage.cacheReadTokens }),
    ...(usage.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: usage.cacheWriteTokens }),
  };
}

/** The answer of the model runtime in the shape the product's callers read: the usage says `kind`, where the library says `state`. */
export function productAnswerOf(answer: LibraryAnswer): ModelAnswer {
  switch (answer.status) {
    case 'ok':
      return { status: 'ok', text: answer.text, usage: productUsageOf(answer.usage), model: answer.model, prompt: answer.prompt };
    case 'refused':
      return { status: 'refused', usage: productUsageOf(answer.usage), prompt: answer.prompt, ...(answer.received === undefined ? {} : { received: answer.received }) };
    case 'failed':
      return {
        status: 'failed',
        code: answer.code,
        ...(answer.usage === undefined ? {} : { usage: productUsageOf(answer.usage) }),
        prompt: answer.prompt,
        ...(answer.received === undefined ? {} : { received: answer.received }),
      };
    default: {
      const unreachable: never = answer;
      return unreachable;
    }
  }
}

/** The answer of the product in the shape of the model runtime. */
export function libraryAnswerOf(answer: ModelAnswer): LibraryAnswer {
  switch (answer.status) {
    case 'ok':
      return { status: 'ok', text: answer.text, usage: libraryUsageOf(answer.usage), model: answer.model, prompt: answer.prompt };
    case 'refused':
      return { status: 'refused', usage: libraryUsageOf(answer.usage), prompt: answer.prompt, ...(answer.received === undefined ? {} : { received: answer.received }) };
    case 'failed':
      return {
        status: 'failed',
        code: answer.code,
        ...(answer.usage === undefined ? {} : { usage: libraryUsageOf(answer.usage) }),
        prompt: answer.prompt,
        ...(answer.received === undefined ? {} : { received: answer.received }),
      };
    default: {
      const unreachable: never = answer;
      return unreachable;
    }
  }
}

/** A text model as the provider the product's callers take: the same call, the answer in the product's shape. */
export function productProviderOf(model: TextModel): ModelProvider {
  return { complete: async (request: ModelRequest, signal: AbortSignal) => productAnswerOf(await model.complete(request, signal)) };
}

/** A provider of the product as a text model of the model runtime: the same call, the answer in the library's shape. */
export function libraryModelOf(provider: ModelProvider): TextModel {
  return { complete: async (request: ModelRequest, signal: AbortSignal) => libraryAnswerOf(await provider.complete(request, signal)) };
}
