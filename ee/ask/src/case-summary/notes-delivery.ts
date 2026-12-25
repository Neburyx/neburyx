import type { AuditSink, ExtensionRequest } from '@neburyx/contracts';
import { storeThreadDelivery } from '../assistant/thread-delivery.js';

export const NOTES_READ_ACTION = 'ai.notes.read';
const COPY_ATTEMPTED_ACTION = 'ai.case-summary.copy_attempted';

/** The event of a delivery of AI notes, with no detail, stored on the durable writer before the notes are released; a writer that is not attached, that rejects or that times out refuses the read. */
export function storeNotesRead(durable: () => AuditSink | undefined, request: ExtensionRequest, scope: { readonly id: string; readonly sourceId: string }): Promise<void> {
  return storeThreadDelivery(durable, request, NOTES_READ_ACTION, scope);
}

/** The attempt event of a copy, with no detail and no count, stored on the durable writer before the append, on every call; with the writer down the copy is refused before anything is written. */
export function storeCopyAttempt(durable: () => AuditSink | undefined, request: ExtensionRequest, scope: { readonly id: string; readonly sourceId: string }): Promise<void> {
  return storeThreadDelivery(durable, request, COPY_ATTEMPTED_ACTION, scope);
}
