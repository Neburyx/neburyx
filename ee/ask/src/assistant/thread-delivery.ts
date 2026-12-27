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

/**
 * A chat is read or cleared, and a screening read, only while the person holds the grant of the investigation's source, a source since removed included. Without that it is `NOT_FOUND`, as an investigation that is not theirs, with one `denied` event of the route's action:
 * queued, so the refusal stands when it cannot be stored. Nothing stored is read or changed before it.
 */
export async function requireThreadSource(request: ExtensionRequest, action: string, scope: { readonly id: string; readonly sourceId: string }): Promise<void> {
  if (request.sourceGranted === undefined) throw new ExtensionRefusal({ code: 'ASK_UNSUPPORTED', reason: 'not-in-this-edition' });
  if (await request.sourceGranted(scope.sourceId, action)) return;
  const event: AuditEvent = { actorId: request.principalId, actorRole: request.principalRole, action, result: 'denied', sourceId: scope.sourceId, investigationId: scope.id, traceId: request.traceId };
  await request.audit.record(event).catch(() => undefined);
  throw new ExtensionRefusal({ code: 'NOT_FOUND' });
}
