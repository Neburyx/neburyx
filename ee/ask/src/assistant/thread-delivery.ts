import { ExtensionRefusal, type AuditEvent, type AuditSink, type ExtensionRequest } from '@neburyx/contracts';

export const THREAD_READ_ACTION = 'assistant.thread.read';
export const THREAD_LISTED_ACTION = 'assistant.thread.listed';
export const THREAD_CONTEXT_ACTION = 'assistant.thread.context';

/** The event of a delivery of stored content, with what was delivered where the caller says, stored on the durable writer before anything is released; a writer that is not attached, that rejects or that times out refuses the delivery. */
export async function storeThreadDelivery(durable: () => AuditSink | undefined, request: ExtensionRequest, action: string, scope?: { readonly id: string; readonly sourceId: string }, delivered?: Pick<AuditEvent, 'resourceType' | 'resourceRef' | 'detail'>): Promise<void> {
  const event: AuditEvent = {
    actorId: request.principalId,
    actorRole: request.principalRole,
    action,
    result: 'success',
    ...(scope === undefined ? {} : { sourceId: scope.sourceId, investigationId: scope.id }),
    ...delivered,
    traceId: request.traceId,
  };
  try {
    const writer = durable();
    if (writer === undefined) throw new Error('no durable audit writer is attached');
    await writer.record(event);
  } catch {
    throw new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
  }
}
