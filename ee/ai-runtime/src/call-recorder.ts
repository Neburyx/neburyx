import { isTokenCount, parseAiAuditDetail, tokenCount, type AiAuditDetail, type AuditEvent, type AuditResult } from '@neburyx/contracts';
import { AuditUnavailableError, type AuditedCallContext, type AuditedModelOptions } from './audited-contract.js';
import type { PromptRecord, TokenUsage } from './reply-contract.js';

/** A count that is not a non-negative whole number is `unknown`, never a number. */
function countOf(value: number): AiAuditDetail['tokensIn'] {
  return isTokenCount(value) ? tokenCount(value) : 'unknown';
}

export interface CallRecorder {
  /** Hands the event of one finished call to the sink; an event that cannot be built rejects with `AuditUnavailableError`. */
  readonly record: (context: AuditedCallContext, prompt: PromptRecord, outcome: CallOutcome) => Promise<void>;
}

export interface CallOutcome {
  readonly result: AuditResult;
  readonly modelRef: string;
  readonly usage: TokenUsage;
  /** On a failed call: the class and the code of the error the provider's client threw, as short codes. */
  readonly failure?: { readonly errorClass: string; readonly errorCode?: string; readonly errorType?: string };
}

export function createCallRecorder(options: Pick<AuditedModelOptions, 'sink'>): CallRecorder {
  const { sink } = options;

  function eventOf(context: AuditedCallContext, prompt: PromptRecord, outcome: CallOutcome): AuditEvent {
    const counts =
      outcome.usage.kind === 'known'
        ? {
            tokensIn: countOf(outcome.usage.inputTokens),
            tokensOut: countOf(outcome.usage.outputTokens),
            cacheReadTokens: outcome.usage.cacheReadTokens === undefined ? ('unknown' as const) : countOf(outcome.usage.cacheReadTokens),
            cacheWriteTokens: outcome.usage.cacheWriteTokens === undefined ? ('unknown' as const) : countOf(outcome.usage.cacheWriteTokens),
          }
        : { tokensIn: 'unknown' as const, tokensOut: 'unknown' as const, cacheReadTokens: 'unknown' as const, cacheWriteTokens: 'unknown' as const };
    const ai = parseAiAuditDetail({
      modelRef: outcome.modelRef,
      promptId: prompt.id,
      promptVersion: String(prompt.version),
      promptSha256: prompt.sha256,
      ...(context.runId === undefined ? {} : { runId: context.runId }),
      ...(context.patternCatalog === undefined ? {} : { patternCatalog: context.patternCatalog }),
      ...counts,
      ...(outcome.failure === undefined ? {} : { failure: outcome.failure }),
    });
    return {
      actorId: context.actorId,
      actorRole: context.actorRole,
      action: context.action,
      result: outcome.result,
      ...(context.sourceId === undefined ? {} : { sourceId: context.sourceId }),
      ...(context.investigationId === undefined ? {} : { investigationId: context.investigationId }),
      traceId: context.traceId,
      detail: { ai },
    };
  }

  /** Hands the event to the sink, which queues it: the answer of the provider does not wait for the store and is not discarded when the event cannot be written. An event that cannot be built is the only failure that withholds the answer. */
  async function record(context: AuditedCallContext, prompt: PromptRecord, outcome: CallOutcome): Promise<void> {
    let event: AuditEvent;
    try {
      event = eventOf(context, prompt, outcome);
    } catch {
      // an event that cannot be built from the call is a fault of the call itself: nothing of it leaves
      throw new AuditUnavailableError();
    }
    // the sink queues the event and counts and logs its own failures; a failure here does not discard the answer
    await sink.record(event).catch(() => undefined);
  }

  return { record };
}

