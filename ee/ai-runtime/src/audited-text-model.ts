import './tracing-guard-load.js';
import { randomUUID } from 'node:crypto';
import { AuditUnavailableError as LibraryAuditUnavailableError, createAuditedModelCall as createLibraryAuditedModelCall, type TextModel } from '@neburyx-kit/llm-runtime';
import { isAuditUnavailable, type ProductAuditAdapter } from './audit-adapter.js';
import { AuditUnavailableError, type AuditedCallContext, type AuditedModelCall } from './audited.js';
import { productAnswerOf } from './reply-contract.js';

export interface AuditedTextModelOptions {
  readonly model: TextModel;
  /** The configured model, the reference a refused, failed or cancelled call is recorded under. */
  readonly modelRef: string;
  readonly adapter: ProductAuditAdapter;
  /** The instant of an event as the neutral contract writes it; the product event holds none. */
  readonly now?: () => string;
  readonly newEventId?: () => string;
}

/**
 * The audited call of the model runtime over the product audit adapter, with the call and the context the product's callers use today: the answer in the product's shape, the product's `AuditUnavailableError`, and the
 * scope of the call (role, source, investigation, run, catalogue) given to the adapter, once for each call, before the model is called.
 */
export function createAuditedTextModel(options: AuditedTextModelOptions): AuditedModelCall {
  const library = createLibraryAuditedModelCall({
    model: options.model,
    modelRef: options.modelRef,
    // every call carries its own sink, made by the adapter for that call, so this default is never used
    sink: { record: () => Promise.reject(new LibraryAuditUnavailableError()) },
    now: options.now ?? (() => new Date().toISOString()),
    newEventId: options.newEventId ?? randomUUID,
  });

  async function call(request: Parameters<AuditedModelCall['call']>[0], context: AuditedCallContext, signal: AbortSignal) {
    const audit = options.adapter.forCall({
      actorRole: context.actorRole,
      ...(context.sourceId === undefined ? {} : { sourceId: context.sourceId }),
      ...(context.investigationId === undefined ? {} : { investigationId: context.investigationId }),
      ...(context.runId === undefined ? {} : { runId: context.runId }),
      ...(context.patternCatalog === undefined ? {} : { patternCatalog: context.patternCatalog }),
    });
    try {
      const answer = await library.call(
        request,
        {
          action: context.action,
          actorId: context.actorId,
          traceId: context.traceId,
          sink: audit.sink,
          ...(context.onProviderAnswer === undefined ? {} : { onProviderAnswer: (given) => context.onProviderAnswer?.(productAnswerOf(given)) }),
        },
        signal,
      );
      return productAnswerOf(answer);
    } catch (error) {
      if (isAuditUnavailable(error) && !(error instanceof AuditUnavailableError)) throw new AuditUnavailableError();
      throw error;
    }
  }

  return { modelRef: options.modelRef, call, asProvider: (context) => ({ complete: (request, signal) => call(request, context, signal) }) };
}
