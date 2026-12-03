import './tracing-guard-load.js';
import { createAnthropicModel, type ProviderFailure } from '@neburyx-kit/llm-providers';
import { promptRecordOf, type ModelAnswer as LibraryAnswer, type ModelRequest as LibraryRequest, type TextModel, type TokenUsage as LibraryUsage } from '@neburyx-kit/llm-runtime';
import type { ProviderConfiguration } from './provider-configuration.js';
import { readProviderKey } from './provider-key.js';
import type { ModelAnswer, ModelProvider, ModelRequest, TokenUsage } from './provider.js';

/** The address of the service. A test points the model at a stub instead; the environment's own base address is never used. */
const ANTHROPIC_BASE_URL = 'https://api.anthropic.com';

export interface TextModelOptions {
  readonly configuration: Pick<ProviderConfiguration, 'model' | 'key' | 'limits' | 'cache'>;
  /** Where a key given as an environment variable is read, at each call. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Only a test sets this, to a stub on the loopback address. */
  readonly baseUrl?: string;
  /** Called once for each failed call, with the code, the status and a short error type, never any text. */
  readonly onFailure?: (failure: ProviderFailure) => void;
}

/**
 * The `TextModel` of the model runtime over Neburyx's provider configuration. The credential is resolved here, from the environment or the key file, before the library's deadline starts and at each call, and the
 * library model is built for that call over the resolved value: the library reads no variable and no file. A key that cannot be read answers `rejected` and sends no request.
 */
export function createTextModel(options: TextModelOptions): TextModel {
  const { configuration } = options;
  const baseUrl = options.baseUrl ?? ANTHROPIC_BASE_URL;
  const build = (key: string | undefined): TextModel =>
    createAnthropicModel({ model: configuration.model, baseUrl, credential: () => key, limits: configuration.limits, cache: configuration.cache, ...(options.onFailure === undefined ? {} : { onFailure: withoutKey(options.onFailure, key) }) });
  // a destination the library refuses is a setting error when the model is made, not at the first call
  build(undefined);
  return {
    async complete(request: LibraryRequest, signal: AbortSignal): Promise<LibraryAnswer> {
      const key = await readProviderKey(configuration, options.env);
      if (key === undefined) return { status: 'failed', code: 'rejected', usage: { state: 'unknown' }, prompt: promptRecordOf(request) };
      const answer = await build(key).complete(request, signal);
      // a reply that names the model with the credential is recorded under the configured model instead
      return answer.status === 'ok' && answer.model.includes(key) ? { ...answer, model: configuration.model } : answer;
    },
  };
}

/** A report whose error type holds the credential, which a server could echo in a form that passes the short-code check, says `unrecognized` instead. */
function withoutKey(report: (failure: ProviderFailure) => void, key: string | undefined): (failure: ProviderFailure) => void {
  if (key === undefined) return report;
  return (failure) => report(failure.errorType?.includes(key) === true ? { ...failure, errorType: 'unrecognized' } : failure);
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

/** A text model as the provider the product's callers take: the same call, the answer in the product's shape. */
export function productProviderOf(model: TextModel): ModelProvider {
  return { complete: async (request: ModelRequest, signal: AbortSignal) => productAnswerOf(await model.complete(request, signal)) };
}
