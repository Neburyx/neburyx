import type { AuditEvent, AuditSink } from '@neburyx/contracts';
import { AppError } from '../errors.js';

/**
 * Stores the event of a read that is answered without a gate read of its own (a cached answer, a coverage figure, a read by references, a source link), and refuses the answer when the store does not take it.
 * `sink` is the durable sink of reads; the answer is released only after this resolves.
 */
export async function recordDelivery(sink: AuditSink, event: AuditEvent, logger: { warn(fields: object, message: string): void }): Promise<void> {
  try {
    await sink.record(event);
  } catch {
    logger.warn({ event: 'delivery.audit_failed', action: event.action, traceId: event.traceId }, 'the event of an answer could not be stored');
    throw new AppError('AUDIT_UNAVAILABLE');
  }
}

/** The action of the event of a stored answer that is handed out again for a repeated idempotency key; `resourceType` names the route. */
const REPLAY_AUDIT_ACTION = 'request.replay';

/** What a route gives `runOnce` as `onReplay`: stores the event of the delivery, and refuses the replay when the store does not take it. */
export function replayDelivery(input: { readonly sink: AuditSink; readonly logger: { warn(fields: object, message: string): void }; readonly route: string; readonly traceId: string; readonly principal: { readonly id: string; readonly role: AuditEvent['actorRole'] }; readonly sourceId: string }): () => Promise<void> {
  return () => recordDelivery(input.sink, { actorId: input.principal.id, actorRole: input.principal.role, action: REPLAY_AUDIT_ACTION, result: 'success', sourceId: input.sourceId, resourceType: input.route, traceId: input.traceId }, input.logger);
}
