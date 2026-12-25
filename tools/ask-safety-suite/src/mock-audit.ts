import type { AuditEvent, ProfileExtension } from '@neburyx/contracts';
import { checkedAuditSink } from '@neburyx/contracts/testing';

/** The events the extension's model calls wrote to the durable writer. */
export const modelEvents: AuditEvent[] = [];

const CLOSING_ACTIONS: readonly string[] = ['ask.question', 'ask.continue', 'assistant.ask', 'assistant.continue'];

/** Attaches a queue and a durable writer that keep `modelEvents`, as the application attaches its own, so no database is needed; the closing events of a delivery go to `closing` (the rig's list of the events of the application) and not to `modelEvents`. */
export function attachModelAudit(extension: ProfileExtension, closing: () => AuditEvent[]): void {
  const kept = checkedAuditSink({
    record: (event: AuditEvent): Promise<void> => {
      (CLOSING_ACTIONS.includes(event.action) ? closing() : modelEvents).push(event);
      return Promise.resolve();
    },
  });
  extension.attachAudit?.(kept);
  extension.attachDurableAudit?.(kept);
}
