import { type AuditEvent, type AuditSink, type ExtensionLogger, type ExtensionRequest } from '@neburyx/contracts';
import { productUsageOf, type TokenUsage } from '@neburyx/ee-ai-runtime';
import { AuditUnavailableError as LibraryAuditUnavailableError } from '@neburyx-kit/llm-runtime';

export const AUDIT_REFUSED_EVENT = 'ai.audit_refused';
const AUDIT_REFUSED_MESSAGE = 'a model call was refused because its record could not be stored, and the refusal itself could not be stored';

/** What the error of a refused call says of the call: the ID of its event and the token counts, never text. Both are absent for a call refused before the provider was reached. */
export interface RefusalFacts {
  readonly eventId?: string;
  readonly usage?: TokenUsage;
}

/** The facts of a refused call from the library error, or from the product error that carries it as its cause. */
export function refusalFactsOf(error: unknown): RefusalFacts {
  const library = error instanceof LibraryAuditUnavailableError ? error : error instanceof Error && error.cause instanceof LibraryAuditUnavailableError ? error.cause : undefined;
  if (library === undefined) return {};
  return { ...(library.eventId === undefined ? {} : { eventId: library.eventId }), ...(library.usage === undefined ? {} : { usage: productUsageOf(library.usage) }) };
}

/** The token counts of a refused call that reached the provider, for the same counters an answered call fills; nothing when the counts are unknown or the call never reached the provider. */
export function refusedTokensOf(error: unknown): { readonly tokensIn: number; readonly tokensOut: number } | undefined {
  const { usage } = refusalFactsOf(error);
  return usage?.kind === 'known' ? { tokensIn: usage.inputTokens, tokensOut: usage.outputTokens } : undefined;
}

interface RefusalInput {
  readonly facts: RefusalFacts;
  /** The closing event of the path with result `refused` and no detail. */
  readonly closing: AuditEvent;
  /** Ids the line carries beside the event's (a turn's id and route); never text. */
  readonly ids?: Readonly<Record<string, string>>;
}

export interface RefusalRecorder {
  /** One attempt to store the refusal row on the durable writer; when it cannot be stored, one log line and one count through the application's own `failed`. Never throws. */
  record(input: RefusalInput): Promise<void>;
}

export interface RefusalSinks {
  readonly durable: () => AuditSink | undefined;
  /** The application's own sink, whose `failed` counts and logs an event by its ids. */
  readonly counter: () => AuditSink | undefined;
  readonly logger: () => ExtensionLogger | undefined;
}

export function createRefusalRecorder(sinks: RefusalSinks): RefusalRecorder {
  return {
    async record(input) {
      try {
        const durable = sinks.durable();
        if (durable === undefined) throw new Error('no durable audit writer is attached');
        await durable.record(input.closing);
        return;
      } catch {
        // the store stays down: the refusal is counted and logged, once
      }
      try {
        sinks.counter()?.failed?.(input.closing);
      } catch {
        // a counter that fails changes nothing
      }
      try {
        const { usage } = input.facts;
        sinks.logger()?.warn(
          {
            event: AUDIT_REFUSED_EVENT,
            code: 'AUDIT_UNAVAILABLE',
            action: input.closing.action,
            ...(input.facts.eventId === undefined ? {} : { eventId: input.facts.eventId }),
            ...(usage?.kind === 'known' ? { tokensIn: usage.inputTokens, tokensOut: usage.outputTokens } : {}),
            ...input.ids,
          },
          AUDIT_REFUSED_MESSAGE,
        );
      } catch {
        // a logger that fails changes nothing
      }
    },
  };
}

/** The refusal row of a path: its closing action with result `refused`, the request's actor and trace, and no detail. */
export function refusalRowOf(request: ExtensionRequest, action: string, scope: { readonly sourceId?: string; readonly investigationId?: string }): AuditEvent {
  return { actorId: request.principalId, actorRole: request.principalRole, action, result: 'refused', ...(scope.sourceId === undefined ? {} : { sourceId: scope.sourceId }), ...(scope.investigationId === undefined ? {} : { investigationId: scope.investigationId }), traceId: request.traceId };
}
