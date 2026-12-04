import type { AuditEvent, ProfileExtension } from '@neburyx/contracts';

/** The events the extension's own audit sink received (the classification's model calls). */
export const modelEvents: AuditEvent[] = [];

/** Attaches the sink that keeps `modelEvents`, as the application attaches its queue, so no database is needed. */
export function attachModelAudit(extension: ProfileExtension): void {
  extension.attachAudit?.({
    record: (event: AuditEvent): Promise<void> => {
      modelEvents.push(event);
      return Promise.resolve();
    },
  });
}
