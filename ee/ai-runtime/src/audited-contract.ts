import { ERROR_TABLE, type AuditEvent, type AuditSink, type ErrorCode } from '@neburyx/contracts';
import type { ProviderConfiguration } from './provider-configuration.js';
import type { ModelAnswer, ModelProvider, ModelRequest } from './reply-contract.js';

/** Who asked and where it belongs: a model request carries none of it. */
export interface AuditedCallContext {
  /** The action the audit event of the call carries. */
  readonly action: string;
  readonly actorId: string;
  readonly actorRole: AuditEvent['actorRole'];
  readonly traceId: string;
  readonly investigationId?: string;
  readonly sourceId?: string;
  /** The record of the click this call belongs to, named in the call's event; Ask has none. */
  readonly runId?: string;
  /** Called with the provider's answer the moment it returns, before the audit event is written, so a record of the call can hold the answer even when the event cannot be written. Never part of an event. */
  readonly onProviderAnswer?: (answer: ModelAnswer) => void;
  /** The saved patterns the request offered: their number and the SHA-256 of the text sent, never a pattern. */
  readonly patternCatalog?: { readonly count: number; readonly sha256: string };
}

/** Thrown when a model call could not be recorded: the answer is discarded and never carried by the error. */
export class AuditUnavailableError extends Error {
  readonly code: Extract<ErrorCode, 'AUDIT_UNAVAILABLE'> = 'AUDIT_UNAVAILABLE';

  constructor() {
    super(ERROR_TABLE.AUDIT_UNAVAILABLE.message);
  }
}

export interface AuditedModelOptions {
  readonly provider: ModelProvider;
  /** The configuration the provider was built from: its model is the one a refused or failed call is recorded under. */
  readonly configuration: Pick<ProviderConfiguration, 'model'>;
  readonly sink: AuditSink;
}

export interface AuditedModelCall {
  /** The configured model, the reference a failed or refused call is recorded under. */
  readonly modelRef: string;
  readonly call: (request: ModelRequest, context: AuditedCallContext, signal: AbortSignal) => Promise<ModelAnswer>;
  /**
   * The same call as a provider, for one context. Unlike a bare provider it can reject with `AuditUnavailableError` (the event could not be written, or the answer's prompt differs from the one sent),
   * and it rethrows what the provider threw after recording the failure; a route that takes it as a provider maps both.
   */
  readonly asProvider: (context: AuditedCallContext) => ModelProvider;
}

