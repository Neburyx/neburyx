import './tracing-guard-load.js';
import '@neburyx-kit/agent-kit';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { createAnthropicChatModel as createLibraryAnthropicChatModel, createOpenAiCompatibleChatModel as createLibraryOpenAiChatModel } from '@neburyx-kit/llm-providers';
import { AuditUnavailableError as LibraryAuditUnavailableError, createCallRecorder, usageOf as libraryUsageOf, type AuditedModelHook as LibraryHook, type CallTrace as LibraryTrace } from '@neburyx-kit/llm-runtime';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { assertRecordable, productUsageOf, readProviderKey, type AuditedCallContext, type PromptRecord, type ProductAuditAdapter, type ProductCallAudit, type ProviderConfiguration, type TokenUsage } from '@neburyx/ee-ai-runtime';
import { clearTracingVariables } from './tracing-guard.js';

export { registerProfiles } from '@neburyx-kit/agent-kit';
/** The audited chat wrapper, its failure and the helpers that read a call are the model runtime's; the usage below is the one that says `kind`, as every caller of the product reads it. */
export { AUDITED_MODEL_NAME, AuditedModelFailure, auditChatModel, failureCodeOf, systemTextOf } from '@neburyx-kit/llm-runtime';

/** LangChain counts the cached tokens inside `input_tokens`; the usage holds what the provider counts after the last cache breakpoint. */
export function usageOf(metadata: unknown): TokenUsage {
  return productUsageOf(libraryUsageOf(metadata));
}

/** What a caller keeps of one call besides its audit event: the record of the turn's calls, with the fixed instructions, the messages sent and what came back. */
export interface CallTrace {
  received(answer: { readonly text: string; readonly usage: TokenUsage; readonly model: string; readonly prompt: PromptRecord }): void;
  end(outcome: { readonly error?: unknown; readonly aborted: boolean; readonly failure?: { readonly code: string; readonly errorClass: string; readonly errorType?: string; readonly errorCode?: string } }): void;
}

/** The address of the service; a test points the model at a stub on the loopback address instead, and the environment's own base address is never used. */
const ANTHROPIC_BASE_URL = 'https://api.anthropic.com';

/** What the host says of the call a model serves: who asked, which prompt, and, if it keeps one, the record of each call. Nothing about the audit sink: the adapter holds it. */
export interface ChatCallHook {
  /** Who asked and where the call belongs; read at each call, so one model can serve one turn. */
  readonly context: () => AuditedCallContext;
  readonly promptId: string;
  readonly promptVersion: number;
  /** The configured model, the reference every event of this model is recorded under. */
  readonly modelRef: string;
  /** Starts the record of one call, with the system text, the SHA-256 of it and the rest of the messages as text. */
  readonly trace?: (call: Parameters<NonNullable<LibraryHook['trace']>>[0]) => CallTrace;
}

export interface AuditedChatModelOptions {
  readonly configuration: Pick<ProviderConfiguration, 'model' | 'key' | 'limits' | 'cache'>;
  /** Where a key given as an environment variable is read, when the model is made. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Only a test sets this, to a stub on the loopback address. */
  readonly baseUrl?: string;
  readonly audit: ProductAuditAdapter;
  readonly hook: ChatCallHook;
  readonly now?: () => string;
  readonly newEventId?: () => string;
}

const NO_TRACE: LibraryTrace = { received: () => undefined, end: () => undefined };

function libraryTraceOf(trace: CallTrace | undefined): LibraryTrace {
  if (trace === undefined) return NO_TRACE;
  return { received: (answer) => trace.received({ ...answer, usage: productUsageOf(answer.usage) }), end: (outcome) => trace.end(outcome) };
}

/**
 * The hook of the model runtime over the product audit adapter. The wrapper calls `trace` before the inner model and `context` after it, and gives the second no identity of the call; so the adapter is asked for one `forCall`
 * in `trace`, where an invalid scope refuses the call before the model is called, and that result is kept in the async context of the call, where `context` and `onFailure` read it: calls in flight together never share one.
 */
export function libraryHookOf(options: Pick<AuditedChatModelOptions, 'audit' | 'hook' | 'now' | 'newEventId'> & { readonly credential?: string }): LibraryHook {
  const bound = new AsyncLocalStorage<ProductCallAudit>();
  const { hook } = options;
  return {
    recorder: createCallRecorder({
      sink: { record: () => Promise.reject(new LibraryAuditUnavailableError()) },
      now: options.now ?? (() => new Date().toISOString()),
      newEventId: options.newEventId ?? randomUUID,
    }),
    context: () => {
      const current = bound.getStore();
      if (current === undefined) throw new LibraryAuditUnavailableError();
      const given = hook.context();
      return { action: given.action, actorId: given.actorId, traceId: given.traceId, sink: current.sink };
    },
    promptId: hook.promptId,
    promptVersion: hook.promptVersion,
    modelRef: hook.modelRef,
    trace: (call) => {
      // the product's trace opens the run that gives the scope its run ID, so it comes first; the scope is read after it
      const traced = libraryTraceOf(hook.trace?.(call));
      const given = hook.context();
      try {
        assertRecordable(given);
        bound.enterWith(
          options.audit.forCall({
            actorRole: given.actorRole,
            ...(given.sourceId === undefined ? {} : { sourceId: given.sourceId }),
            ...(given.investigationId === undefined ? {} : { investigationId: given.investigationId }),
            ...(given.runId === undefined ? {} : { runId: given.runId }),
            ...(given.patternCatalog === undefined ? {} : { patternCatalog: given.patternCatalog }),
          }),
        );
      } catch (error) {
        traced.end({ error, aborted: false });
        throw error;
      }
      return traced;
    },
    // an error type that holds the credential, which a server could echo in a form that passes the short-code check, is recorded as unrecognized
    onFailure: (failure) => bound.getStore()?.onFailure(options.credential !== undefined && options.credential !== '' && failure.errorType?.includes(options.credential) === true ? { ...failure, errorType: 'unrecognized' } : failure),
  };
}

/**
 * The chat model of one turn over the provider configuration the operator already set: the same model, key, timeout, output-token limit and effort, no retries, and the product's audit event for every call. Undefined when the
 * key cannot be read; the reason is never kept, since it could name a path. The tracing variables are removed before the model is made.
 */
export async function createAuditedChatModel(options: AuditedChatModelOptions): Promise<BaseChatModel | undefined> {
  clearTracingVariables();
  const { configuration } = options;
  const key = await readProviderKey(configuration, options.env);
  if (key === undefined) return undefined;
  return createLibraryAnthropicChatModel({
    model: configuration.model,
    baseUrl: options.baseUrl ?? ANTHROPIC_BASE_URL,
    credential: () => key,
    limits: { timeoutMs: configuration.limits.timeoutMs, maxTokens: configuration.limits.maxTokens, effort: configuration.limits.effort },
    cache: configuration.cache,
    hook: libraryHookOf({ ...options, credential: key }),
  });
}

export interface AuditedOpenAiChatModelOptions {
  readonly model: string;
  /** The endpoint of an OpenAI-compatible server, without the `/v1` path; a lone trailing slash is allowed. */
  readonly baseUrl: string;
  readonly limits: { readonly timeoutMs: number; readonly maxTokens: number };
  /** A key, only when the endpoint wants one. */
  readonly key?: string;
  readonly audit: ProductAuditAdapter;
  readonly hook: ChatCallHook;
  readonly now?: () => string;
  readonly newEventId?: () => string;
}

/**
 * The chat model for an OpenAI-compatible endpoint (a self-hosted server) with the same timeout and output-token limit as the Anthropic one, no retries, and the product's audit event for every call. A blank key
 * is no key: the placeholder is sent, never a blank value. The tracing variables are removed before the model is made.
 */
export async function createAuditedOpenAiChatModel(options: AuditedOpenAiChatModelOptions): Promise<BaseChatModel | undefined> {
  clearTracingVariables();
  const key = options.key?.trim() === '' ? undefined : options.key;
  return createLibraryOpenAiChatModel({
    model: options.model,
    baseUrl: options.baseUrl,
    limits: options.limits,
    ...(key === undefined ? {} : { credential: () => key }),
    hook: libraryHookOf(key === undefined ? options : { ...options, credential: key }),
  });
}
