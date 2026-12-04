import type { AuditEvent, ProfileExtension } from '@neburyx/contracts';

/** The events the extension's model calls wrote to the durable writer. */
export const modelEvents: AuditEvent[] = [];

/** Attaches a queue and a durable writer that keep `modelEvents`, as the application attaches its own, so no database is needed. */
export function attachModelAudit(extension: ProfileExtension): void {
  const kept = {
    record: (event: AuditEvent): Promise<void> => {
      modelEvents.push(event);
      return Promise.resolve();
    },
  };
  extension.attachAudit?.(kept);
  extension.attachDurableAudit?.(kept);
}
